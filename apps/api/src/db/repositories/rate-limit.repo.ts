import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { rateLimitBucketsPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { rateLimitBucketsSqlite } from "../schema/sqlite";

export interface RateLimitConsumeResult {
  readonly allowed: boolean;
  readonly count: number;
  readonly retryAfterSec: number;
}

export interface RateLimitPeekResult {
  readonly count: number;
  readonly retryAfterSec: number;
}

/**
 * Multi-container-safe, Redis-free persistent rate-limit store backed by `rate_limit_buckets`.
 * Used strictly on low-frequency security-critical routes (auth, setup, password reset,
 * share unlock) so normal workspace browsing incurs zero extra DB queries.
 */
export interface RateLimitRepository {
  /**
   * Atomically consumes 1 token from `key` within `windowMs`.
   * Caps stored `count` at `maxRequests + 1` so denied floods never overflow int32.
   */
  consume(params: {
    readonly key: string;
    readonly maxRequests: number;
    readonly windowMs: number;
    readonly now?: number;
  }): Promise<RateLimitConsumeResult>;

  /**
   * Reads the active counter for `key` without writing to the database.
   * Returns `{ count: 0, retryAfterSec: 0 }` when absent or expired.
   */
  peek(key: string, now?: number): Promise<RateLimitPeekResult>;

  /**
   * Atomically records a failed attempt (up to `cap`) in an active window.
   */
  recordFailure(params: {
    readonly key: string;
    readonly windowMs: number;
    readonly cap?: number;
    readonly now?: number;
  }): Promise<RateLimitPeekResult>;

  /**
   * Clears a rate-limit bucket (e.g. resetting per-(IP, email) failure count after clean login).
   */
  reset(key: string): Promise<void>;

  /**
   * Purges expired rows via `idx_rate_limit_buckets_expires_at` (called by `HousekeepingJob`).
   */
  purgeExpired(now?: number): Promise<number>;
}

function toRetryAfterSec(expiresAt: number, now: number): number {
  return Math.max(1, Math.ceil((expiresAt - now) / 1000));
}

export function createSqliteRateLimitRepository(db: BunSQLiteDatabase): RateLimitRepository {
  return {
    async consume({ key, maxRequests, windowMs, now = Date.now() }) {
      const safeMax = Math.max(1, Math.floor(maxRequests));
      const safeWindowMs = Math.max(1_000, Math.floor(windowMs));
      const expiresAt = now + safeWindowMs;

      const [row] = await db
        .insert(rateLimitBucketsSqlite)
        .values({
          bucketKey: key,
          count: 1,
          windowStart: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: rateLimitBucketsSqlite.bucketKey,
          set: {
            count: sql`CASE
              WHEN ${rateLimitBucketsSqlite.expiresAt} <= ${now} THEN 1
              WHEN ${rateLimitBucketsSqlite.count} <= ${safeMax} THEN ${rateLimitBucketsSqlite.count} + 1
              ELSE ${rateLimitBucketsSqlite.count}
            END`,
            windowStart: sql`CASE
              WHEN ${rateLimitBucketsSqlite.expiresAt} <= ${now} THEN ${now}
              ELSE ${rateLimitBucketsSqlite.windowStart}
            END`,
            expiresAt: sql`CASE
              WHEN ${rateLimitBucketsSqlite.expiresAt} <= ${now} THEN ${expiresAt}
              ELSE ${rateLimitBucketsSqlite.expiresAt}
            END`,
          },
        })
        .returning({
          count: rateLimitBucketsSqlite.count,
          expiresAt: rateLimitBucketsSqlite.expiresAt,
        });

      const currentCount = row?.count ?? 1;
      const currentExpiresAt = row?.expiresAt ?? expiresAt;
      const allowed = currentCount <= safeMax;
      return {
        allowed,
        count: currentCount,
        retryAfterSec: allowed ? 0 : toRetryAfterSec(currentExpiresAt, now),
      };
    },

    async peek(key, now = Date.now()) {
      const [row] = await db
        .select({
          count: rateLimitBucketsSqlite.count,
          expiresAt: rateLimitBucketsSqlite.expiresAt,
        })
        .from(rateLimitBucketsSqlite)
        .where(
          and(eq(rateLimitBucketsSqlite.bucketKey, key), gt(rateLimitBucketsSqlite.expiresAt, now)),
        )
        .limit(1);

      if (!row) return { count: 0, retryAfterSec: 0 };
      return {
        count: row.count,
        retryAfterSec: toRetryAfterSec(row.expiresAt, now),
      };
    },

    async recordFailure({ key, windowMs, cap = 100, now = Date.now() }) {
      const safeCap = Math.max(1, Math.floor(cap));
      const safeWindowMs = Math.max(1_000, Math.floor(windowMs));
      const expiresAt = now + safeWindowMs;

      const [row] = await db
        .insert(rateLimitBucketsSqlite)
        .values({
          bucketKey: key,
          count: 1,
          windowStart: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: rateLimitBucketsSqlite.bucketKey,
          set: {
            count: sql`CASE
              WHEN ${rateLimitBucketsSqlite.expiresAt} <= ${now} THEN 1
              WHEN ${rateLimitBucketsSqlite.count} < ${safeCap} THEN ${rateLimitBucketsSqlite.count} + 1
              ELSE ${rateLimitBucketsSqlite.count}
            END`,
            windowStart: sql`CASE
              WHEN ${rateLimitBucketsSqlite.expiresAt} <= ${now} THEN ${now}
              ELSE ${rateLimitBucketsSqlite.windowStart}
            END`,
            expiresAt: sql`CASE
              WHEN ${rateLimitBucketsSqlite.expiresAt} <= ${now} THEN ${expiresAt}
              ELSE ${rateLimitBucketsSqlite.expiresAt}
            END`,
          },
        })
        .returning({
          count: rateLimitBucketsSqlite.count,
          expiresAt: rateLimitBucketsSqlite.expiresAt,
        });

      const currentCount = row?.count ?? 1;
      const currentExpiresAt = row?.expiresAt ?? expiresAt;
      return {
        count: currentCount,
        retryAfterSec: toRetryAfterSec(currentExpiresAt, now),
      };
    },

    async reset(key) {
      await db.delete(rateLimitBucketsSqlite).where(eq(rateLimitBucketsSqlite.bucketKey, key));
    },

    async purgeExpired(now = Date.now()) {
      const rows = await db
        .delete(rateLimitBucketsSqlite)
        .where(lte(rateLimitBucketsSqlite.expiresAt, now))
        .returning({ bucketKey: rateLimitBucketsSqlite.bucketKey });
      return rows.length;
    },
  };
}

export function createPgRateLimitRepository(db: AnyPgDatabase): RateLimitRepository {
  return {
    async consume({ key, maxRequests, windowMs, now = Date.now() }) {
      const safeMax = Math.max(1, Math.floor(maxRequests));
      const safeWindowMs = Math.max(1_000, Math.floor(windowMs));
      const expiresAt = now + safeWindowMs;

      const [row] = await db
        .insert(rateLimitBucketsPg)
        .values({
          bucketKey: key,
          count: 1,
          windowStart: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: rateLimitBucketsPg.bucketKey,
          set: {
            count: sql`CASE
              WHEN ${rateLimitBucketsPg.expiresAt} <= CAST(${now} AS BIGINT) THEN 1
              WHEN ${rateLimitBucketsPg.count} <= ${safeMax} THEN ${rateLimitBucketsPg.count} + 1
              ELSE ${rateLimitBucketsPg.count}
            END`,
            windowStart: sql`CASE
              WHEN ${rateLimitBucketsPg.expiresAt} <= CAST(${now} AS BIGINT) THEN CAST(${now} AS BIGINT)
              ELSE ${rateLimitBucketsPg.windowStart}
            END`,
            expiresAt: sql`CASE
              WHEN ${rateLimitBucketsPg.expiresAt} <= CAST(${now} AS BIGINT) THEN CAST(${expiresAt} AS BIGINT)
              ELSE ${rateLimitBucketsPg.expiresAt}
            END`,
          },
        })
        .returning({
          count: rateLimitBucketsPg.count,
          expiresAt: rateLimitBucketsPg.expiresAt,
        });

      const currentCount = row?.count ?? 1;
      const currentExpiresAt = row?.expiresAt ?? expiresAt;
      const allowed = currentCount <= safeMax;
      return {
        allowed,
        count: currentCount,
        retryAfterSec: allowed ? 0 : toRetryAfterSec(currentExpiresAt, now),
      };
    },

    async peek(key, now = Date.now()) {
      const [row] = await db
        .select({
          count: rateLimitBucketsPg.count,
          expiresAt: rateLimitBucketsPg.expiresAt,
        })
        .from(rateLimitBucketsPg)
        .where(and(eq(rateLimitBucketsPg.bucketKey, key), gt(rateLimitBucketsPg.expiresAt, now)))
        .limit(1);

      if (!row) return { count: 0, retryAfterSec: 0 };
      return {
        count: row.count,
        retryAfterSec: toRetryAfterSec(row.expiresAt, now),
      };
    },

    async recordFailure({ key, windowMs, cap = 100, now = Date.now() }) {
      const safeCap = Math.max(1, Math.floor(cap));
      const safeWindowMs = Math.max(1_000, Math.floor(windowMs));
      const expiresAt = now + safeWindowMs;

      const [row] = await db
        .insert(rateLimitBucketsPg)
        .values({
          bucketKey: key,
          count: 1,
          windowStart: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: rateLimitBucketsPg.bucketKey,
          set: {
            count: sql`CASE
              WHEN ${rateLimitBucketsPg.expiresAt} <= CAST(${now} AS BIGINT) THEN 1
              WHEN ${rateLimitBucketsPg.count} < ${safeCap} THEN ${rateLimitBucketsPg.count} + 1
              ELSE ${rateLimitBucketsPg.count}
            END`,
            windowStart: sql`CASE
              WHEN ${rateLimitBucketsPg.expiresAt} <= CAST(${now} AS BIGINT) THEN CAST(${now} AS BIGINT)
              ELSE ${rateLimitBucketsPg.windowStart}
            END`,
            expiresAt: sql`CASE
              WHEN ${rateLimitBucketsPg.expiresAt} <= CAST(${now} AS BIGINT) THEN CAST(${expiresAt} AS BIGINT)
              ELSE ${rateLimitBucketsPg.expiresAt}
            END`,
          },
        })
        .returning({
          count: rateLimitBucketsPg.count,
          expiresAt: rateLimitBucketsPg.expiresAt,
        });

      const currentCount = row?.count ?? 1;
      const currentExpiresAt = row?.expiresAt ?? expiresAt;
      return {
        count: currentCount,
        retryAfterSec: toRetryAfterSec(currentExpiresAt, now),
      };
    },

    async reset(key) {
      await db.delete(rateLimitBucketsPg).where(eq(rateLimitBucketsPg.bucketKey, key));
    },

    async purgeExpired(now = Date.now()) {
      const rows = await db
        .delete(rateLimitBucketsPg)
        .where(lte(rateLimitBucketsPg.expiresAt, now))
        .returning({ bucketKey: rateLimitBucketsPg.bucketKey });
      return rows.length;
    },
  };
}
