import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  NodeDtoSchema,
  ShareDtoSchema,
  UploadSessionDtoSchema,
  UploadedPartDtoSchema,
} from "@vexel/shared";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { Hono } from "hono";
import pino from "pino";
import sharp from "sharp";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../db";
import type { AnyPgDatabase } from "../db/schema/pg-client";
import { HousekeepingJob } from "../jobs/housekeeping.job";
import { resolveClientIp } from "../middleware/rate-limit.middleware";
import { ThumbnailService } from "../services/thumbnail.service";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });
const ShareEnvelopeSchema = z.object({ share: ShareDtoSchema });

type TestDialect = "sqlite" | "postgres";

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  return setCookieHeader.split(";")[0] ?? "";
}

async function removeWithRetry(path: string, attempts = 8, delayMs = 100): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      if (i === attempts - 1) return;
      await Bun.sleep(delayMs);
    }
  }
}

async function seedAdminUser(db: DatabaseContext, email: string): Promise<string> {
  const userId = Bun.randomUUIDv7();
  const outcome = await db.repos.users.createFirstAdminWithSession({
    user: {
      id: userId,
      email,
      passwordHash: "hash",
      name: "Worker",
      role: "ADMIN",
      storageQuota: -1,
    },
    session: {
      id: Bun.randomUUIDv7(),
      tokenHash: `tok-${userId}`,
      expiresAt: Date.now() + 86_400_000,
    },
  });
  if (!outcome.ok) throw new Error(`Failed to seed admin: ${outcome.reason}`);
  return userId;
}

async function createDialectDb(dialect: TestDialect, tempDir: string): Promise<DatabaseContext> {
  if (dialect === "sqlite") {
    const env = parseEnv({
      NODE_ENV: "test",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "test.sqlite"),
      DATA_DIR: tempDir,
    });
    return initializeDatabase(env);
  }

  const client = new PGlite();
  const db = drizzlePglite(client) as unknown as AnyPgDatabase;
  await migratePglite(drizzlePglite(client), { migrationsFolder: PG_MIGRATIONS_FOLDER });
  return {
    driver: "postgres",
    repos: createPgRepositories(db),
    ping: async () => true,
    close: async () => {
      await client.close();
    },
  };
}

for (const dialect of ["sqlite", "postgres"] as const) {
  describe(`Multi-container leases & thumbnail claims (${dialect})`, () => {
    let tempDir: string;
    let db: DatabaseContext;

    beforeEach(async () => {
      tempDir = mkdtempSync(join(tmpdir(), `vexel-mc-${dialect}-`));
      db = await createDialectDb(dialect, tempDir);
    });

    afterEach(async () => {
      await db.close();
      await removeWithRetry(tempDir);
    });

    it("enforces exclusive job_locks leases, TTL takeover, and owner-only renewal/release", async () => {
      const t0 = 1_700_000_000_000;

      // 1. Instance A acquires the lease
      expect(await db.repos.jobLocks.tryAcquireLease("housekeeping", "inst-A", 60_000, t0)).toBe(
        true,
      );

      // 2. Instance B is rejected while lease is active
      expect(
        await db.repos.jobLocks.tryAcquireLease("housekeeping", "inst-B", 60_000, t0 + 10_000),
      ).toBe(false);

      // 3. Instance B cannot renew or release A's lease
      expect(
        await db.repos.jobLocks.renewLease("housekeeping", "inst-B", 60_000, t0 + 10_000),
      ).toBe(false);
      await db.repos.jobLocks.releaseLease("housekeeping", "inst-B");
      expect(
        await db.repos.jobLocks.tryAcquireLease("housekeeping", "inst-B", 60_000, t0 + 20_000),
      ).toBe(false);

      // 4. Instance A renews its own lease
      expect(
        await db.repos.jobLocks.renewLease("housekeeping", "inst-A", 60_000, t0 + 30_000),
      ).toBe(true);

      // 5. After TTL expires (t0 + 90_001 > t0 + 30_000 + 60_000), Instance B takes over
      expect(
        await db.repos.jobLocks.tryAcquireLease("housekeeping", "inst-B", 60_000, t0 + 90_001),
      ).toBe(true);

      // 6. Releasing all leases for B lets A acquire immediately
      await db.repos.jobLocks.releaseAllForInstance("inst-B");
      expect(
        await db.repos.jobLocks.tryAcquireLease("housekeeping", "inst-A", 60_000, t0 + 95_000),
      ).toBe(true);
    });

    it("atomically claims thumbnail jobs once, recovers stuck jobs, enforces max retries, and never mutates updatedAt", async () => {
      const userId = await seedAdminUser(db, "worker@example.com");

      const originalUpdatedAt = 1_700_000_000_000;
      const nodeId = Bun.randomUUIDv7();
      const inserted = await db.repos.nodes.insertFileNodeWithQuota({
        id: nodeId,
        ownerId: userId,
        parentId: null,
        type: "FILE",
        name: "sample.png",
        path: `/${nodeId}/`,
        size: 1024,
        mimeType: "image/png",
        storageKey: `blobs/${nodeId}`,
        thumbnailStatus: "PENDING",
        createdAt: originalUpdatedAt,
        updatedAt: originalUpdatedAt,
      });
      expect(inserted.ok).toBe(true);

      // 1. Two parallel claims on the same PENDING node: strictly 1 succeeds
      const [claim1, claim2] = await Promise.all([
        db.repos.nodes.claimThumbnailJob({
          ownerId: userId,
          nodeId,
          leaseMs: 60_000,
          maxAttempts: 3,
          now: originalUpdatedAt + 5_000,
        }),
        db.repos.nodes.claimThumbnailJob({
          ownerId: userId,
          nodeId,
          leaseMs: 60_000,
          maxAttempts: 3,
          now: originalUpdatedAt + 5_000,
        }),
      ]);
      const successes = [claim1, claim2].filter((c) => c.claimed);
      expect(successes).toHaveLength(1);
      expect(successes[0]?.attempts).toBe(1);

      const afterClaim = await db.repos.nodes.findByIdForOwner(userId, nodeId);
      expect(afterClaim?.thumbnailStatus).toBe("PROCESSING");
      expect(afterClaim?.thumbnailAttempts).toBe(1);
      expect(afterClaim?.thumbnailLockedUntil).toBe(originalUpdatedAt + 65_000);
      expect(afterClaim?.updatedAt).toBe(originalUpdatedAt);

      // 2. Stuck PROCESSING recovery after lease expiry resets node to PENDING without mutating updatedAt
      const recovered = await db.repos.nodes.recoverStuckThumbnails({
        pendingBeforeMs: originalUpdatedAt + 100_000,
        maxAttempts: 3,
        now: originalUpdatedAt + 70_000,
      });
      expect(recovered.failedCount).toBe(0);
      expect(recovered.requeued.map((n) => n.id)).toContain(nodeId);

      const afterRecover = await db.repos.nodes.findByIdForOwner(userId, nodeId);
      expect(afterRecover?.thumbnailStatus).toBe("PENDING");
      expect(afterRecover?.thumbnailLockedUntil).toBeNull();
      expect(afterRecover?.updatedAt).toBe(originalUpdatedAt);

      // 3. Exhaust retries (attempts 2 and 3, then 4th attempt marks FAILED)
      const claimAttempt2 = await db.repos.nodes.claimThumbnailJob({
        ownerId: userId,
        nodeId,
        leaseMs: 10_000,
        maxAttempts: 3,
        now: originalUpdatedAt + 80_000,
      });
      expect(claimAttempt2).toEqual({ claimed: true, exhausted: false, attempts: 2 });

      const claimAttempt3 = await db.repos.nodes.claimThumbnailJob({
        ownerId: userId,
        nodeId,
        leaseMs: 10_000,
        maxAttempts: 3,
        now: originalUpdatedAt + 95_000,
      });
      expect(claimAttempt3).toEqual({ claimed: true, exhausted: false, attempts: 3 });

      // While attempt 3's lease is STILL ACTIVE (t = +100_000 < +105_000), neither a competing
      // claim nor recoverStuckThumbnails may prematurely mark the active job FAILED!
      const competingDuringActive3 = await db.repos.nodes.claimThumbnailJob({
        ownerId: userId,
        nodeId,
        leaseMs: 10_000,
        maxAttempts: 3,
        now: originalUpdatedAt + 100_000,
      });
      expect(competingDuringActive3).toEqual({ claimed: false, exhausted: false, attempts: 0 });

      const recoverDuringActive3 = await db.repos.nodes.recoverStuckThumbnails({
        pendingBeforeMs: originalUpdatedAt + 100_000,
        maxAttempts: 3,
        now: originalUpdatedAt + 100_000,
      });
      expect(recoverDuringActive3.failedCount).toBe(0);
      expect(recoverDuringActive3.requeued).toHaveLength(0);

      const stillProcessing = await db.repos.nodes.findByIdForOwner(userId, nodeId);
      expect(stillProcessing?.thumbnailStatus).toBe("PROCESSING");

      // Once attempts === maxAttempts and lease expires, recovery marks FAILED permanently
      const exhaustedRecover = await db.repos.nodes.recoverStuckThumbnails({
        pendingBeforeMs: originalUpdatedAt + 100_000,
        maxAttempts: 3,
        now: originalUpdatedAt + 120_000,
      });
      expect(exhaustedRecover.failedCount).toBe(1);
      expect(exhaustedRecover.requeued).toHaveLength(0);

      const failedRow = await db.repos.nodes.findByIdForOwner(userId, nodeId);
      expect(failedRow?.thumbnailStatus).toBe("FAILED");
      expect(failedRow?.thumbnailLockedUntil).toBeNull();
      expect(failedRow?.updatedAt).toBe(originalUpdatedAt);
    });
  });
}

describe("Multi-container HTTP readiness, immutable thumbnail caching, housekeeping & proxy IP", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-mc-http-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(join(tempDir, "storage"));
  });

  afterEach(async () => {
    await db.close();
    await removeWithRetry(tempDir);
  });

  it("switches /api/health/ready from 200 to 503 immediately on markDraining() while /api/health stays 200", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
    });
    const { app, markDraining } = createApp({ env, db, storage });

    const readyBefore = await app.request(`${APP_ORIGIN}/api/health/ready`);
    expect(readyBefore.status).toBe(200);
    const bodyBefore = (await readyBefore.json()) as { status: string; ready: boolean };
    expect(bodyBefore.status).toBe("ready");
    expect(bodyBefore.ready).toBe(true);

    markDraining();

    const readyAfter = await app.request(`${APP_ORIGIN}/api/health/ready`);
    expect(readyAfter.status).toBe(503);
    const bodyAfter = (await readyAfter.json()) as { status: string; ready: boolean };
    expect(bodyAfter.status).toBe("draining");
    expect(bodyAfter.ready).toBe(false);

    // Liveness endpoint still reports alive during graceful drain
    const liveness = await app.request(`${APP_ORIGIN}/api/health`);
    expect(liveness.status).toBe(200);
  });

  it("keeps thumbnailVersion stable across rename/star and serves private immutable headers only on matching ?v=", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
    });
    const { app, thumbnailService } = createApp({ env, db, storage });

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@example.com",
        password: "Password1234!",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    const pngBytes = new Uint8Array(
      await sharp({
        create: { width: 320, height: 240, channels: 3, background: { r: 20, g: 120, b: 200 } },
      })
        .png()
        .toBuffer(),
    );

    const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({
        parentId: null,
        fileName: "sunset.png",
        totalSize: pngBytes.byteLength,
        mimeType: "image/png",
      }),
    });
    const session = UploadSessionDtoSchema.parse(await initRes.json());
    const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
      method: "PUT",
      headers: { Origin: APP_ORIGIN, Cookie: cookie },
      body: pngBytes,
    });
    const part = UploadedPartDtoSchema.parse(await partRes.json());
    const completeRes = await app.request(
      `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parts: [part] }),
      },
    );
    const { node: uploadedNode } = NodeEnvelopeSchema.parse(await completeRes.json());
    await thumbnailService.waitForIdle();

    // Fetch updated node metadata after thumbnail completes
    const listRes1 = await app.request(`${APP_ORIGIN}/api/nodes`, { headers: { Cookie: cookie } });
    const list1 = (await listRes1.json()) as { items: z.infer<typeof NodeDtoSchema>[] };
    const readyNode = list1.items.find((n) => n.id === uploadedNode.id);
    expect(readyNode?.thumbnailStatus).toBe("READY");
    expect(readyNode?.thumbnailVersion).toBeTruthy();
    const versionBefore = readyNode?.thumbnailVersion ?? "";

    // Rename and star the file -> updatedAt changes, but thumbnailVersion MUST remain identical
    await Bun.sleep(5);
    const renameRes = await app.request(`${APP_ORIGIN}/api/nodes/${uploadedNode.id}/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ name: "sunset-renamed.png" }),
    });
    expect(renameRes.status).toBe(200);
    const starRes = await app.request(`${APP_ORIGIN}/api/nodes/${uploadedNode.id}/star`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ isStarred: true }),
    });
    expect(starRes.status).toBe(200);
    const { node: renamedNode } = NodeEnvelopeSchema.parse(await starRes.json());
    expect(renamedNode.thumbnailVersion).toBe(versionBefore);
    expect(renamedNode.updatedAt).toBeGreaterThan(readyNode?.updatedAt ?? 0);

    // Matching ?v=<thumbnailVersion> -> private, max-age=31536000, immutable (NEVER public)
    const immutableThumb = await app.request(
      `${APP_ORIGIN}/api/nodes/${uploadedNode.id}/thumbnail?v=${encodeURIComponent(versionBefore)}`,
      { headers: { Cookie: cookie } },
    );
    expect(immutableThumb.status).toBe(200);
    const ccImmutable = immutableThumb.headers.get("cache-control") ?? "";
    expect(ccImmutable).toBe("private, max-age=31536000, immutable");
    expect(ccImmutable).not.toContain("public");

    // Missing or mismatched ?v= -> private, no-cache
    const unversionedThumb = await app.request(
      `${APP_ORIGIN}/api/nodes/${uploadedNode.id}/thumbnail`,
      { headers: { Cookie: cookie } },
    );
    expect(unversionedThumb.status).toBe(200);
    expect(unversionedThumb.headers.get("cache-control")).toBe("private, no-cache");

    const staleVersionThumb = await app.request(
      `${APP_ORIGIN}/api/nodes/${uploadedNode.id}/thumbnail?v=wrong-version`,
      { headers: { Cookie: cookie } },
    );
    expect(staleVersionThumb.status).toBe(200);
    expect(staleVersionThumb.headers.get("cache-control")).toBe("private, no-cache");

    // Public share thumbnail respects the exact same immutable vs no-cache contract
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ nodeId: uploadedNode.id, permission: "VIEWER" }),
    });
    const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

    const shareImmutable = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${uploadedNode.id}/thumbnail?v=${encodeURIComponent(versionBefore)}`,
    );
    expect(shareImmutable.status).toBe(200);
    expect(shareImmutable.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );

    const shareNoVersion = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${uploadedNode.id}/thumbnail`,
    );
    expect(shareNoVersion.status).toBe(200);
    expect(shareNoVersion.headers.get("cache-control")).toBe("private, no-cache");
  });

  it("coordinates HousekeepingJob across containers via job_locks and recovers stuck thumbnails", async () => {
    const userId = await seedAdminUser(db, "hk@example.com");

    const nodeId = Bun.randomUUIDv7();
    const pngBytes = new Uint8Array(
      await sharp({
        create: { width: 200, height: 200, channels: 3, background: { r: 90, g: 180, b: 120 } },
      })
        .png()
        .toBuffer(),
    );
    const storageKey = `blobs/${nodeId}`;
    await storage.putStream({
      key: storageKey,
      contentLength: pngBytes.byteLength,
      mimeType: "image/png",
      stream: new ReadableStream({
        start(c) {
          c.enqueue(pngBytes);
          c.close();
        },
      }),
    });

    const oldTimestamp = Date.now() - 20 * 60 * 1000;
    const inserted = await db.repos.nodes.insertFileNodeWithQuota({
      id: nodeId,
      ownerId: userId,
      parentId: null,
      type: "FILE",
      name: "stuck.png",
      path: `/${nodeId}/`,
      size: pngBytes.byteLength,
      mimeType: "image/png",
      storageKey,
      thumbnailStatus: "PENDING",
      createdAt: oldTimestamp,
      updatedAt: oldTimestamp,
    });
    expect(inserted.ok).toBe(true);

    const logger = pino({ level: "silent" });
    const thumbnailService = new ThumbnailService({
      repos: db.repos,
      storage,
      logger,
      maxConcurrency: 2,
    });
    const hkA = new HousekeepingJob({
      repos: db.repos,
      storage,
      logger,
      trashRetentionDays: 30,
      thumbnailService,
      instanceId: "container-A",
      stuckPendingAgeMs: 10 * 60 * 1000,
    });

    // Simulate Container B holding the housekeeping lease -> Container A must skip
    await db.repos.jobLocks.tryAcquireLease("housekeeping", "container-B", 60_000);
    const skipped = await hkA.runOnce();
    expect(skipped.skipped).toBe(true);
    expect(skipped.thumbnailsRecovered).toBe(0);

    // Release Container B's lease -> Container A acquires lease, recovers & re-enqueues stuck.png
    await db.repos.jobLocks.releaseLease("housekeeping", "container-B");
    const ran = await hkA.runOnce();
    expect(ran.skipped).toBe(false);
    expect(ran.thumbnailsRecovered).toBe(1);

    await thumbnailService.waitForIdle();
    const updated = await db.repos.nodes.findByIdForOwner(userId, nodeId);
    expect(updated?.thumbnailStatus).toBe("READY");
    expect(updated?.updatedAt).toBe(oldTimestamp);
  });

  it("extracts client IP safely based on TRUST_PROXY and TRUST_CLOUDFLARE (CF-Connecting-IP, X-Real-IP, rightmost X-Forwarded-For)", async () => {
    const trustedEnv = parseEnv({ NODE_ENV: "test", TRUST_PROXY: "true" });
    const cloudflareEnv = parseEnv({
      NODE_ENV: "test",
      TRUST_PROXY: "true",
      TRUST_CLOUDFLARE: "true",
    });
    const untrustedEnv = parseEnv({ NODE_ENV: "test", TRUST_PROXY: "false" });

    const trustedApp = new Hono();
    trustedApp.get("/ip", (c) => c.text(resolveClientIp(c, trustedEnv)));

    const cloudflareApp = new Hono();
    cloudflareApp.get("/ip", (c) => c.text(resolveClientIp(c, cloudflareEnv)));

    const untrustedApp = new Hono();
    untrustedApp.get("/ip", (c) => c.text(resolveClientIp(c, untrustedEnv)));

    // TRUST_PROXY=true + TRUST_CLOUDFLARE=true: CF-Connecting-IP takes priority
    const cfRes = await cloudflareApp.request("http://localhost/ip", {
      headers: {
        "CF-Connecting-IP": "203.0.113.10",
        "X-Forwarded-For": "198.51.100.1, 10.0.0.1",
        "X-Real-IP": "192.0.2.5",
      },
    });
    expect(await cfRes.text()).toBe("203.0.113.10");

    // TRUST_PROXY=true (non-Cloudflare): ignores spoofed CF-Connecting-IP and X-Real-IP,
    // preferring the rightmost proxy-appended IP in X-Forwarded-For
    const nonCfRes = await trustedApp.request("http://localhost/ip", {
      headers: {
        "CF-Connecting-IP": "203.0.113.10",
        "X-Forwarded-For": "198.51.100.1, 10.0.0.1",
        "X-Real-IP": "192.0.2.5",
      },
    });
    expect(await nonCfRes.text()).toBe("10.0.0.1");

    // TRUST_PROXY=true without X-Forwarded-For: falls back to X-Real-IP
    const realIpFallbackRes = await trustedApp.request("http://localhost/ip", {
      headers: {
        "X-Real-IP": "192.0.2.5",
      },
    });
    expect(await realIpFallbackRes.text()).toBe("192.0.2.5");

    // TRUST_PROXY=true without X-Real-IP: uses rightmost proxy-appended IP in X-Forwarded-For
    const xffRes = await trustedApp.request("http://localhost/ip", {
      headers: {
        "X-Forwarded-For": "198.51.100.22, 10.0.0.2",
      },
    });
    expect(await xffRes.text()).toBe("10.0.0.2");

    // TRUST_PROXY=false: ignores spoofed forwarding headers completely
    const spoofedRes = await untrustedApp.request("http://localhost/ip", {
      headers: {
        "CF-Connecting-IP": "203.0.113.10",
        "X-Forwarded-For": "198.51.100.1",
        "X-Real-IP": "192.0.2.5",
      },
    });
    expect(await spoofedRes.text()).toBe("direct-local");
  });

  it("preserves PENDING thumbnail status when uploading to an ENABLE_WORKERS=false API-only replica (Plan 003)", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      ENABLE_WORKERS: "false",
    });
    const { app, thumbnailService } = createApp({ env, db, storage });
    // Mirror index.ts ENABLE_WORKERS=false behavior
    await thumbnailService.stop();

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "ReplicaAdmin",
        email: "replica@example.com",
        password: "Password1234!",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    const pngBytes = new Uint8Array(
      await sharp({
        create: { width: 64, height: 64, channels: 3, background: { r: 80, g: 140, b: 220 } },
      })
        .png()
        .toBuffer(),
    );

    const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({
        parentId: null,
        fileName: "api-only.png",
        totalSize: pngBytes.byteLength,
        mimeType: "image/png",
      }),
    });
    const session = UploadSessionDtoSchema.parse(await initRes.json());
    const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
      method: "PUT",
      headers: { Origin: APP_ORIGIN, Cookie: cookie },
      body: pngBytes,
    });
    const part = UploadedPartDtoSchema.parse(await partRes.json());
    const completeRes = await app.request(
      `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parts: [part] }),
      },
    );
    expect(completeRes.status).toBe(201);
    const { node } = NodeEnvelopeSchema.parse(await completeRes.json());
    expect(node.thumbnailStatus).toBe("PENDING");

    const storedRow = await db.repos.nodes.findById(node.id);
    expect(storedRow?.thumbnailStatus).toBe("PENDING");
  });

  it("returns 503 degraded from GET /api/health when db.ping() rejects (Plan 003)", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
    });
    const failingDb: DatabaseContext = {
      ...db,
      ping: async () => {
        throw new Error("Simulated PostgreSQL connection refused");
      },
    };
    const { app, thumbnailService } = createApp({ env, db: failingDb, storage });
    try {
      const res = await app.request(`${APP_ORIGIN}/api/health`);
      expect(res.status).toBe(503);
      const body = (await res.json()) as { status: string; db: string; storage: string };
      expect(body.status).toBe("degraded");
      expect(body.db).toBe("error");
      expect(body.storage).toBe("ok");
    } finally {
      await thumbnailService.stop();
    }
  });

  it("prevents overlapping same-instance HousekeepingJob.runOnce() calls before lease acquisition (Plan 003)", async () => {
    const logger = pino({ level: "silent" });
    const hk = new HousekeepingJob({
      repos: db.repos,
      storage,
      logger,
      trashRetentionDays: 30,
      instanceId: "same-container-overlap",
    });

    const [r1, r2] = await Promise.all([hk.runOnce(), hk.runOnce()]);
    const skippedCount = [r1, r2].filter((r) => r.skipped).length;
    const ranCount = [r1, r2].filter((r) => !r.skipped).length;
    expect(skippedCount).toBe(1);
    expect(ranCount).toBe(1);
  });
});
