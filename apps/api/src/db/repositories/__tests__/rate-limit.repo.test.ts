import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { parseEnv } from "../../../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../../index";

async function removeWithRetry(path: string, attempts = 10, delayMs = 200): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      for (const ext of ["-wal", "-shm"]) {
        try {
          rmSync(`${path}/db/test.sqlite${ext}`, { force: true });
        } catch {
          // ignore
        }
      }
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      if (i === attempts - 1) return;
      await Bun.sleep(delayMs);
    }
  }
}

type TestDialect = "sqlite" | "postgres";

async function createDialectTestDb(
  dialect: TestDialect,
  tempDir: string,
): Promise<DatabaseContext> {
  if (dialect === "sqlite") {
    const env = parseEnv({
      NODE_ENV: "test",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "test.sqlite"),
      DATA_DIR: tempDir,
    });
    return initializeDatabase(env);
  }

  const pglite = new PGlite();
  const pgDb = drizzlePglite(pglite);
  await migratePglite(pgDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });
  const repos = createPgRepositories(pgDb);
  return {
    driver: "postgres",
    repos,
    async ping() {
      return true;
    },
    async close() {
      await pglite.close();
    },
  };
}

describe.each<TestDialect>(["sqlite", "postgres"])(
  "RateLimitRepository Contract Suite (%s dialect)",
  (dialect) => {
    let tempDir: string;
    let db: DatabaseContext;

    beforeEach(async () => {
      tempDir = mkdtempSync(join(tmpdir(), `vexel-rl-${dialect}-`));
      db = await createDialectTestDb(dialect, tempDir);
    });

    afterEach(async () => {
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    });

    it("atomically enforces maxRequests, caps count under flood, resets after expiry, and purges expired rows", async () => {
      const t0 = 1_700_000_000_000;
      const windowMs = 60_000;

      // 5 allowed requests
      for (let i = 1; i <= 5; i += 1) {
        const res = await db.repos.rateLimits.consume({
          key: "auth:203.0.113.10",
          maxRequests: 5,
          windowMs,
          now: t0 + i * 100,
        });
        expect(res.allowed).toBe(true);
        expect(res.count).toBe(i);
        expect(res.retryAfterSec).toBe(0);
      }

      // 6th and 7th denied; count stays capped at maxRequests + 1 (6)
      const sixth = await db.repos.rateLimits.consume({
        key: "auth:203.0.113.10",
        maxRequests: 5,
        windowMs,
        now: t0 + 1_000,
      });
      expect(sixth.allowed).toBe(false);
      expect(sixth.count).toBe(6);
      expect(sixth.retryAfterSec).toBeGreaterThanOrEqual(59);

      const seventh = await db.repos.rateLimits.consume({
        key: "auth:203.0.113.10",
        maxRequests: 5,
        windowMs,
        now: t0 + 2_000,
      });
      expect(seventh.allowed).toBe(false);
      expect(seventh.count).toBe(6);

      // Different key remains completely isolated
      const otherIp = await db.repos.rateLimits.consume({
        key: "auth:203.0.113.11",
        maxRequests: 5,
        windowMs,
        now: t0 + 2_000,
      });
      expect(otherIp.allowed).toBe(true);
      expect(otherIp.count).toBe(1);

      // After window expires, counter resets cleanly to 1
      const afterExpiry = await db.repos.rateLimits.consume({
        key: "auth:203.0.113.10",
        maxRequests: 5,
        windowMs,
        now: t0 + windowMs + 500,
      });
      expect(afterExpiry.allowed).toBe(true);
      expect(afterExpiry.count).toBe(1);

      // purgeExpired removes only expired rows
      const purged = await db.repos.rateLimits.purgeExpired(t0 + windowMs + 10_000);
      expect(purged).toBe(1); // auth:203.0.113.11 expired; .10 was refreshed
    });

    it("serializes concurrent consume() bursts atomically without exceeding maxRequests", async () => {
      const t0 = 1_700_000_000_000;
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          db.repos.rateLimits.consume({
            key: "auth:burst-ip",
            maxRequests: 5,
            windowMs: 60_000,
            now: t0,
          }),
        ),
      );
      const allowedCount = results.filter((r) => r.allowed).length;
      const deniedCount = results.filter((r) => !r.allowed).length;
      expect(allowedCount).toBe(5);
      expect(deniedCount).toBe(7);
    });

    it("supports non-writing peek(), capped recordFailure(), and reset()", async () => {
      const t0 = 1_700_000_000_000;
      const key = "auth-ip-email:203.0.113.1:abc";

      expect(await db.repos.rateLimits.peek(key, t0)).toEqual({ count: 0, retryAfterSec: 0 });

      for (let i = 1; i <= 5; i += 1) {
        const recorded = await db.repos.rateLimits.recordFailure({
          key,
          windowMs: 120_000,
          cap: 3,
          now: t0 + i * 100,
        });
        expect(recorded.count).toBe(Math.min(i, 3));
      }

      const peeked = await db.repos.rateLimits.peek(key, t0 + 1_000);
      expect(peeked.count).toBe(3);
      expect(peeked.retryAfterSec).toBeGreaterThan(0);

      // Expired peek returns zero without mutating
      expect(await db.repos.rateLimits.peek(key, t0 + 200_000)).toEqual({
        count: 0,
        retryAfterSec: 0,
      });

      await db.repos.rateLimits.reset(key);
      expect(await db.repos.rateLimits.peek(key, t0 + 1_000)).toEqual({
        count: 0,
        retryAfterSec: 0,
      });
    });
  },
);
