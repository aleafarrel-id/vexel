import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "hono/bun";
import { type AppEnv, extractRightmostHeaderValue } from "../config/env";
import { AppError } from "../errors/app-error";

const MAX_RATE_LIMIT_BUCKETS = 10_000;
const MIN_PRUNE_INTERVAL_MS = 5_000;
const SAFE_IP_LITERAL_REGEX = /^[0-9a-fA-F.:]{2,64}$/;

function sanitizeIpCandidate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return SAFE_IP_LITERAL_REGEX.test(trimmed) ? trimmed : undefined;
}

interface RateLimitBucket {
  timestamps: number[];
  windowMs: number;
}

export function resolveClientIp(c: Context, env: AppEnv): string {
  if (env.TRUST_PROXY) {
    if (env.TRUST_CLOUDFLARE) {
      const cfIp = sanitizeIpCandidate(c.req.header("cf-connecting-ip"));
      if (cfIp) return cfIp;
    }

    // Prefer the rightmost X-Forwarded-For entry appended by the trusted edge proxy
    // over X-Real-IP, because Caddy/Traefik/Cloudflare/ALB append X-Forwarded-For
    // without stripping a client-spoofed X-Real-IP header.
    const forwardedFor = c.req.header("x-forwarded-for");
    const rightmostIp = sanitizeIpCandidate(extractRightmostHeaderValue(forwardedFor));
    if (rightmostIp) return rightmostIp;

    // Fallback to X-Real-IP only when X-Forwarded-For is absent (e.g. custom Nginx).
    if (!forwardedFor) {
      const realIp = sanitizeIpCandidate(c.req.header("x-real-ip"));
      if (realIp) return realIp;
    }
  }
  try {
    const remoteAddress = getConnInfo(c).remote.address?.trim();
    if (remoteAddress) return remoteAddress;
  } catch {
    // Fallback when invoked outside Bun.serve (e.g. unit tests calling app.request)
  }
  return "direct-local";
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, RateLimitBucket>();
  private readonly maxBuckets: number;
  private opsSinceCleanup = 0;
  private lastPruneAt = 0;

  constructor(maxBuckets = MAX_RATE_LIMIT_BUCKETS) {
    this.maxBuckets = Math.max(16, maxBuckets);
  }

  public get size(): number {
    return this.buckets.size;
  }

  public consume(params: {
    key: string;
    maxRequests: number;
    windowMs: number;
    now?: number;
  }): { allowed: boolean; retryAfterSec: number } {
    const now = params.now ?? Date.now();
    const cutoff = now - params.windowMs;

    this.opsSinceCleanup += 1;
    if (this.opsSinceCleanup >= 500) {
      this.opsSinceCleanup = 0;
      this.prune(now);
    }

    const existing = this.buckets.get(params.key);
    const active = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

    if (active.length >= params.maxRequests) {
      this.buckets.delete(params.key);
      this.buckets.set(params.key, { timestamps: active, windowMs: params.windowMs });
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + params.windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    if (!existing && this.buckets.size >= this.maxBuckets) {
      if (now - this.lastPruneAt >= MIN_PRUNE_INTERVAL_MS) {
        this.prune(now);
      }
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    active.push(now);
    this.buckets.delete(params.key);
    this.buckets.set(params.key, { timestamps: active, windowMs: params.windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  private prune(now: number): void {
    this.lastPruneAt = now;
    for (const [key, bucket] of this.buckets.entries()) {
      const cutoff = now - bucket.windowMs;
      const filtered = bucket.timestamps.filter((ts) => ts > cutoff);
      if (filtered.length === 0) {
        this.buckets.delete(key);
      } else {
        bucket.timestamps = filtered;
      }
    }
  }
}

export interface AsyncRateLimitStore {
  consume(params: {
    readonly key: string;
    readonly maxRequests: number;
    readonly windowMs: number;
    readonly now?: number;
  }): Promise<{ readonly allowed: boolean; readonly retryAfterSec: number }>;
}

/**
 * Computes a bounded progressive backoff delay (ms) for distributed credential-stuffing
 * mitigation without hard-locking legitimate users on clean IP addresses.
 */
export function computeProgressiveDelayMs(params: {
  readonly failures: number;
  readonly threshold?: number;
  readonly stepMs?: number;
  readonly maxMs?: number;
}): number {
  const threshold = params.threshold ?? 10;
  const stepMs = params.stepMs ?? 150;
  const maxMs = params.maxMs ?? 1_500;
  if (params.failures < threshold) return 0;
  return Math.min(maxMs, (params.failures - threshold + 1) * stepMs);
}

export function createRateLimitMiddleware(params: {
  limiter: SlidingWindowRateLimiter;
  persistentStore?: AsyncRateLimitStore | undefined;
  env: AppEnv;
  keyPrefix: string;
  maxRequests: number;
  windowMs: number;
  extraKey?: (c: Context) => string;
}): MiddlewareHandler {
  return async (c, next) => {
    const ip = resolveClientIp(c, params.env);
    const suffix = params.extraKey ? `:${params.extraKey(c)}` : "";
    const key = `${params.keyPrefix}:${ip}${suffix}`;

    const result = params.persistentStore
      ? await params.persistentStore.consume({
          key,
          maxRequests: params.maxRequests,
          windowMs: params.windowMs,
        })
      : params.limiter.consume({
          key,
          maxRequests: params.maxRequests,
          windowMs: params.windowMs,
        });

    if (!result.allowed) {
      c.header("Retry-After", result.retryAfterSec.toString());
      throw new AppError(
        "RATE_LIMITED",
        429,
        "Too many requests. Please wait a moment before trying again.",
        { retryAfterSec: result.retryAfterSec },
      );
    }

    return next();
  };
}
