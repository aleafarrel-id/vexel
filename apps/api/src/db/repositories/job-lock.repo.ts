import { and, eq, lt, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { jobLocksPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { jobLocksSqlite } from "../schema/sqlite";

export interface JobLockRepository {
  /**
   * Atomically acquires or takes over a lease for `jobName` if no active lease exists,
   * if the existing lease expired (`locked_until < now`), or if already owned by `instanceId`.
   * Safe under PostgreSQL Transaction Pooling (no session-level advisory locks).
   */
  tryAcquireLease(
    jobName: string,
    instanceId: string,
    ttlMs: number,
    now?: number,
  ): Promise<boolean>;

  /**
   * Extends `locked_until` only if `jobName` is currently owned by `instanceId`.
   */
  renewLease(jobName: string, instanceId: string, ttlMs: number, now?: number): Promise<boolean>;

  /**
   * Releases `jobName` only if currently owned by `instanceId`.
   */
  releaseLease(jobName: string, instanceId: string): Promise<boolean>;

  /**
   * Releases all leases held by `instanceId` during graceful shutdown.
   */
  releaseAllForInstance(instanceId: string): Promise<number>;
}

export function createSqliteJobLockRepository(db: BunSQLiteDatabase): JobLockRepository {
  return {
    async tryAcquireLease(jobName, instanceId, ttlMs, now = Date.now()) {
      const lockedUntil = now + Math.max(1_000, ttlMs);
      const rows = await db
        .insert(jobLocksSqlite)
        .values({
          jobName,
          lockedBy: instanceId,
          lockedUntil,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: jobLocksSqlite.jobName,
          set: {
            lockedBy: instanceId,
            lockedUntil,
            updatedAt: now,
          },
          where: or(lt(jobLocksSqlite.lockedUntil, now), eq(jobLocksSqlite.lockedBy, instanceId)),
        })
        .returning({ jobName: jobLocksSqlite.jobName });
      return rows.length > 0;
    },

    async renewLease(jobName, instanceId, ttlMs, now = Date.now()) {
      const lockedUntil = now + Math.max(1_000, ttlMs);
      const rows = await db
        .update(jobLocksSqlite)
        .set({
          lockedUntil,
          updatedAt: now,
        })
        .where(and(eq(jobLocksSqlite.jobName, jobName), eq(jobLocksSqlite.lockedBy, instanceId)))
        .returning({ jobName: jobLocksSqlite.jobName });
      return rows.length > 0;
    },

    async releaseLease(jobName, instanceId) {
      const rows = await db
        .delete(jobLocksSqlite)
        .where(and(eq(jobLocksSqlite.jobName, jobName), eq(jobLocksSqlite.lockedBy, instanceId)))
        .returning({ jobName: jobLocksSqlite.jobName });
      return rows.length > 0;
    },

    async releaseAllForInstance(instanceId) {
      const rows = await db
        .delete(jobLocksSqlite)
        .where(eq(jobLocksSqlite.lockedBy, instanceId))
        .returning({ jobName: jobLocksSqlite.jobName });
      return rows.length;
    },
  };
}

export function createPgJobLockRepository(db: AnyPgDatabase): JobLockRepository {
  return {
    async tryAcquireLease(jobName, instanceId, ttlMs, now) {
      const safeTtlMs = Math.max(1_000, Math.floor(ttlMs));
      if (now !== undefined) {
        const lockedUntil = now + safeTtlMs;
        const rows = await db
          .insert(jobLocksPg)
          .values({
            jobName,
            lockedBy: instanceId,
            lockedUntil,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: jobLocksPg.jobName,
            set: {
              lockedBy: instanceId,
              lockedUntil,
              updatedAt: now,
            },
            where: or(lt(jobLocksPg.lockedUntil, now), eq(jobLocksPg.lockedBy, instanceId)),
          })
          .returning({ jobName: jobLocksPg.jobName });
        return rows.length > 0;
      }

      // Use PostgreSQL server clock_timestamp() so NTP skew across replicas cannot steal leases early
      const pgNowMs = sql<number>`(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint`;
      const pgLockedUntil = sql<number>`((EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint + ${safeTtlMs})`;
      const rows = await db
        .insert(jobLocksPg)
        .values({
          jobName,
          lockedBy: instanceId,
          lockedUntil: pgLockedUntil,
          updatedAt: pgNowMs,
        })
        .onConflictDoUpdate({
          target: jobLocksPg.jobName,
          set: {
            lockedBy: instanceId,
            lockedUntil: pgLockedUntil,
            updatedAt: pgNowMs,
          },
          where: or(
            sql`${jobLocksPg.lockedUntil} < ${pgNowMs}`,
            eq(jobLocksPg.lockedBy, instanceId),
          ),
        })
        .returning({ jobName: jobLocksPg.jobName });
      return rows.length > 0;
    },

    async renewLease(jobName, instanceId, ttlMs, now) {
      const safeTtlMs = Math.max(1_000, Math.floor(ttlMs));
      if (now !== undefined) {
        const lockedUntil = now + safeTtlMs;
        const rows = await db
          .update(jobLocksPg)
          .set({
            lockedUntil,
            updatedAt: now,
          })
          .where(and(eq(jobLocksPg.jobName, jobName), eq(jobLocksPg.lockedBy, instanceId)))
          .returning({ jobName: jobLocksPg.jobName });
        return rows.length > 0;
      }

      const pgNowMs = sql<number>`(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint`;
      const pgLockedUntil = sql<number>`((EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint + ${safeTtlMs})`;
      const rows = await db
        .update(jobLocksPg)
        .set({
          lockedUntil: pgLockedUntil,
          updatedAt: pgNowMs,
        })
        .where(and(eq(jobLocksPg.jobName, jobName), eq(jobLocksPg.lockedBy, instanceId)))
        .returning({ jobName: jobLocksPg.jobName });
      return rows.length > 0;
    },

    async releaseLease(jobName, instanceId) {
      const rows = await db
        .delete(jobLocksPg)
        .where(and(eq(jobLocksPg.jobName, jobName), eq(jobLocksPg.lockedBy, instanceId)))
        .returning({ jobName: jobLocksPg.jobName });
      return rows.length > 0;
    },

    async releaseAllForInstance(instanceId) {
      const rows = await db
        .delete(jobLocksPg)
        .where(eq(jobLocksPg.lockedBy, instanceId))
        .returning({ jobName: jobLocksPg.jobName });
      return rows.length;
    },
  };
}
