import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../config/env";
import { AppError } from "../errors/app-error";

export function resolveClientIp(c: Context, env: AppEnv): string {
  if (env.TRUST_PROXY) {
    const cfIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;

    const forwardedFor = c.req.header("x-forwarded-for");
    if (forwardedFor) {
      const firstIp = forwardedFor.split(",")[0]?.trim();
      if (firstIp) return firstIp;
    }
  }
  return "direct-local";
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private opsSinceCleanup = 0;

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
      this.prune(now, params.windowMs);
    }

    const existing = this.buckets.get(params.key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= params.maxRequests) {
      this.buckets.set(params.key, active);
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + params.windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    active.push(now);
    this.buckets.set(params.key, active);
    return { allowed: true, retryAfterSec: 0 };
  }

  private prune(now: number, maxWindowMs: number): void {
    const cutoff = now - maxWindowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      const filtered = timestamps.filter((ts) => ts > cutoff);
      if (filtered.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, filtered);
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
