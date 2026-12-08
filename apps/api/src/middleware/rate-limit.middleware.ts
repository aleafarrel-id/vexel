import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "hono/bun";
import type { AppEnv } from "../config/env";
import { AppError } from "../errors/app-error";

const MAX_RATE_LIMIT_BUCKETS = 10_000;

interface RateLimitBucket {
  timestamps: number[];
  windowMs: number;
}

export function resolveClientIp(c: Context, env: AppEnv): string {
  if (env.TRUST_PROXY) {
    if (env.TRUST_CLOUDFLARE) {
      const cfIp = c.req.header("cf-connecting-ip")?.trim();
      if (cfIp) return cfIp;
    }

    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;

    const forwardedFor = c.req.header("x-forwarded-for");
    if (forwardedFor) {
      // Use the rightmost entry appended by the trusted edge proxy rather than the
      // client-spoofable leftmost entry.
      const entries = forwardedFor
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const rightmostIp = entries[entries.length - 1];
      if (rightmostIp) return rightmostIp;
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
      this.prune(now);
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

export function createRateLimitMiddleware(params: {
  limiter: SlidingWindowRateLimiter;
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

    const result = params.limiter.consume({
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
