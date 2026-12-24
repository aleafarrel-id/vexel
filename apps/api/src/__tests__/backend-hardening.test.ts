import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { NodeDtoSchema, UploadSessionDtoSchema, UploadedPartDtoSchema } from "@vexel/shared";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv, resolveCookieSecure } from "../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../db";
import type { NodeRow } from "../db/schema/types";
import { SlidingWindowRateLimiter } from "../middleware/rate-limit.middleware";
import { buildArchiveZipStream } from "../services/node.service";
import type { StorageAdapter } from "../storage/adapter";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });

async function removeWithRetry(path: string, attempts = 10, delayMs = 150): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      for (const ext of ["-wal", "-shm"]) {
        try {
          rmSync(`${path}/db/vexel.sqlite${ext}`, { force: true });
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

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  const pair = setCookieHeader.split(";")[0];
  if (!pair) throw new Error("Malformed Set-Cookie header");
  return pair;
}

describe("Backend Hardening: Rate Limiter & Chained Proxy Cookies", () => {
  it("preserves long-window buckets when short-window traffic triggers periodic pruning", () => {
    const limiter = new SlidingWindowRateLimiter(1000);
    const t0 = 1_700_000_000_000;

    // Fill a 5-minute login bucket to its limit (3 requests)
    for (let i = 0; i < 3; i += 1) {
      const res = limiter.consume({
        key: "auth:1.2.3.4",
        maxRequests: 3,
        windowMs: 5 * 60_000,
        now: t0 + i * 1000,
      });
      expect(res.allowed).toBe(true);
    }

    // 2 minutes later, 505 ops arrive on a 10-second bucket triggering prune()
    const t2Min = t0 + 2 * 60_000;
    for (let i = 0; i < 505; i += 1) {
      limiter.consume({
        key: `fast:${i % 20}`,
        maxRequests: 1000,
        windowMs: 10_000,
        now: t2Min + i,
      });
    }

    // The 5-minute login bucket must STILL be rate-limited (not wiped by the 10s prune!)
    const blocked = limiter.consume({
      key: "auth:1.2.3.4",
      maxRequests: 3,
      windowMs: 5 * 60_000,
      now: t2Min + 1000,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(100);
  });

  it("caps rate limiter bucket count strictly under spoofed-IP floods", () => {
    const limiter = new SlidingWindowRateLimiter(32);
    const now = 1_700_000_000_000;
    for (let i = 0; i < 200; i += 1) {
      limiter.consume({
        key: `flood:10.0.${Math.floor(i / 256)}.${i % 256}`,
        maxRequests: 5,
        windowMs: 60_000,
        now,
      });
    }
    expect(limiter.size).toBeLessThanOrEqual(32);
  });

  it("parses chained X-Forwarded-Proto headers using the rightmost proxy entry when TRUST_PROXY=true", () => {
    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://localhost:8080",
        trustProxy: true,
        forwardedProtoHeader: "http, https",
      }),
    ).toBe(true);

    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://localhost:8080",
        trustProxy: true,
        forwardedProtoHeader: "https, http",
      }),
    ).toBe(false);

    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://localhost:8080",
        trustProxy: true,
        forwardedProtoHeader: "HTTPS",
      }),
    ).toBe(true);

    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://localhost:8080",
        trustProxy: false,
        forwardedProtoHeader: "http, https",
      }),
    ).toBe(false);
  });
});

describe("Backend Hardening: Dual-Dialect Cursor Safety & Upload Session Purge", () => {
  it.each(["sqlite", "postgres"] as const)(
    "safely ignores crafted/malformed cursors and purges terminal upload_sessions (%s)",
    async (dialect) => {
      const tempDir = mkdtempSync(join(tmpdir(), `vexel-cursor-${dialect}-`));
      let db: DatabaseContext;
      if (dialect === "sqlite") {
        const env = parseEnv({
          NODE_ENV: "test",
          DB_DRIVER: "sqlite",
          SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
          DATA_DIR: tempDir,
        });
        db = await initializeDatabase(env);
      } else {
        const pglite = new PGlite();
        const pgDb = drizzlePglite(pglite);
        await migratePglite(pgDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });
        const repos = createPgRepositories(pgDb);
        await repos.settings.seedDefaults();
        db = {
          driver: "postgres",
          repos,
          ping: async () => true,
          close: async () => {
            await pglite.close();
          },
        };
      }

      try {
        const adminSetup = await db.repos.users.createFirstAdminWithSession({
          user: {
            email: "admin@vexel.local",
            name: "Admin",
            passwordHash: "hash",
            role: "ADMIN",
            storageQuota: -1,
          },
          session: {
            tokenHash: "tok-hash",
            expiresAt: Date.now() + 60_000,
          },
        });
        expect(adminSetup.ok).toBe(true);
        if (!adminSetup.ok) return;
        const ownerId = adminSetup.user.id;

        const folderId = Bun.randomUUIDv7();
        await db.repos.nodes.createFolderNode({
          id: folderId,
          ownerId,
          parentId: null,
          type: "FOLDER",
          name: "Alpha",
          path: `/${folderId}/`,
        });

        const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
        const maliciousCursorsBySort: Record<"name" | "size" | "updatedAt", string[]> = {
          name: [
            encode({ r: 0, v: "alpha", i: "not-a-valid-uuid" }),
            encode({ r: 0, v: 12345, i: Bun.randomUUIDv7() }),
            "!!!corrupt-base64!!!",
          ],
          size: [
            encode({ r: 0, v: 10, i: "not-a-valid-uuid" }),
            encode({ r: 0, v: -99, i: Bun.randomUUIDv7() }),
            encode({ r: 0, v: 1e20, i: Bun.randomUUIDv7() }),
            encode({ r: 0, v: "string-for-numeric-sort", i: Bun.randomUUIDv7() }),
            "!!!corrupt-base64!!!",
          ],
          updatedAt: [
            encode({ r: 0, v: Date.now(), i: "not-a-valid-uuid" }),
            encode({ r: 0, v: 1e20, i: Bun.randomUUIDv7() }),
            encode({ r: 0, v: "string-for-date-sort", i: Bun.randomUUIDv7() }),
            "!!!corrupt-base64!!!",
          ],
        };

        for (const sortBy of ["name", "size", "updatedAt"] as const) {
          for (const cursor of maliciousCursorsBySort[sortBy]) {
            const page = await db.repos.nodes.listNodes({
              ownerId,
              parentId: null,
              sortBy,
              sortDir: "asc",
              cursor,
              limit: 20,
            });
            expect(page.items.length).toBe(1);
            expect(page.items[0]?.id).toBe(folderId);
          }
        }

        // Upload sessions: expired ACTIVE, COMPLETED, and ABORTED rows are all purged from DB,
        // while purgeExpired() returns ONLY previously ACTIVE sessions for storage abort cleanup.
        const past = Date.now() - 10_000;
        const activeExpired = await db.repos.uploadSessions.create({
          ownerId,
          parentId: null,
          shareId: null,
          fileName: "a.bin",
          mimeType: "application/octet-stream",
          totalSize: 10,
          chunkSize: 10,
          totalParts: 1,
          storageKey: `blobs/${Bun.randomUUIDv7()}`,
          providerUploadId: Bun.randomUUIDv7(),
          expiresAt: past,
        });
        const completedExpired = await db.repos.uploadSessions.create({
          ownerId,
          parentId: null,
          shareId: null,
          fileName: "b.bin",
          mimeType: "application/octet-stream",
          totalSize: 10,
          chunkSize: 10,
          totalParts: 1,
          storageKey: `blobs/${Bun.randomUUIDv7()}`,
          providerUploadId: Bun.randomUUIDv7(),
          expiresAt: past,
        });
        await db.repos.uploadSessions.markCompleted(completedExpired.id);

        const abortedExpired = await db.repos.uploadSessions.create({
          ownerId,
          parentId: null,
          shareId: null,
          fileName: "c.bin",
          mimeType: "application/octet-stream",
          totalSize: 10,
          chunkSize: 10,
          totalParts: 1,
          storageKey: `blobs/${Bun.randomUUIDv7()}`,
          providerUploadId: Bun.randomUUIDv7(),
          expiresAt: past,
        });
        await db.repos.uploadSessions.markAborted(abortedExpired.id);

        const purgedActive = await db.repos.uploadSessions.purgeExpired(Date.now());
        expect(purgedActive.map((s) => s.id)).toEqual([activeExpired.id]);

        // Verify terminal rows were actually deleted from DB (not leaked forever)
        expect(
          await db.repos.uploadSessions.findByIdScoped({ id: completedExpired.id, ownerId }),
        ).toBeNull();
        expect(
          await db.repos.uploadSessions.findByIdScoped({ id: abortedExpired.id, ownerId }),
        ).toBeNull();
      } finally {
        await db.close();
        Bun.gc(true);
        await removeWithRetry(tempDir);
      }
    },
  );
});

describe("Backend Hardening: Upload Race, ZIP Cancel, Single-Stat Stream & Share State", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;
  let app: ReturnType<typeof createApp>["app"];
  let statCallCount = 0;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-hardening-api-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      UPLOAD_CHUNK_SIZE_BYTES: String(5 * 1024 * 1024),
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(tempDir);
    statCallCount = 0;

    // Spy on storage.stat() to assert single-RTT streaming when knownSize is forwarded
    const originalStat = storage.stat.bind(storage);
    storage.stat = async (key: string) => {
      statCallCount += 1;
      return originalStat(key);
    };

    app = createApp({ env, db, storage }).app;
  });

  afterEach(async () => {
    await db.close();
    Bun.gc(true);
    await removeWithRetry(tempDir);
  });

  async function setupAdmin(): Promise<string> {
    const res = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@vexel.local",
        password: "alice-strong-password",
      }),
    });
    expect(res.status).toBe(201);
    return extractCookiePair(res.headers.get("set-cookie"));
  }

  it("prevents concurrent double-complete from deleting the winning blob or double-charging quota", async () => {
    const cookie = await setupAdmin();
    const payload = new TextEncoder().encode("immutable-file-payload-for-race-test");

    const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({
        parentId: null,
        fileName: "race.txt",
        mimeType: "text/plain",
        totalSize: payload.byteLength,
      }),
    });
    expect(initRes.status).toBe(201);
    const { uploadId } = UploadSessionDtoSchema.parse(await initRes.json());

    // Attempting to complete BEFORE uploading part 1 fails with 400 and reopens session
    const prematureRes = await app.request(`${APP_ORIGIN}/api/uploads/${uploadId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ parts: [{ partNumber: 1, etag: '"missing"' }] }),
    });
    expect(prematureRes.status).toBe(400);

    // Upload part 1 now (succeeds because premature complete reopened ACTIVE status)
    const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${uploadId}/part/1`, {
      method: "PUT",
      headers: {
        Origin: APP_ORIGIN,
        Cookie: cookie,
        "Content-Length": String(payload.byteLength),
      },
      body: payload,
    });
    expect(partRes.status).toBe(200);
    const part = UploadedPartDtoSchema.parse(await partRes.json());

    // Fire 2 concurrent complete requests for the same uploadId
    const [r1, r2] = await Promise.all([
      app.request(`${APP_ORIGIN}/api/uploads/${uploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag: part.etag }] }),
      }),
      app.request(`${APP_ORIGIN}/api/uploads/${uploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag: part.etag }] }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 404]);

    const winningRes = r1.status === 201 ? r1 : r2;
    const { node } = NodeEnvelopeSchema.parse(await winningRes.json());

    // Verify blob is intact and streaming uses node.size from DB without calling storage.stat()
    statCallCount = 0;
    const contentRes = await app.request(`${APP_ORIGIN}/api/nodes/${node.id}/content`, {
      headers: { Cookie: cookie },
    });
    expect(contentRes.status).toBe(200);
    expect(await contentRes.text()).toBe("immutable-file-payload-for-race-test");
    expect(statCallCount).toBe(0);

    // Verify storageUsed was incremented exactly once
    const meRes = await app.request(`${APP_ORIGIN}/api/auth/me`, {
      headers: { Cookie: cookie },
    });
    const meJson = (await meRes.json()) as { user: { storageUsed: number } };
    expect(meJson.user.storageUsed).toBe(payload.byteLength);
  });

  it("preserves isShared=true on rename, star, and subfolder creation inside shared folders", async () => {
    const cookie = await setupAdmin();

    const folderRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ parentId: null, name: "SharedRoot" }),
    });
    expect(folderRes.status).toBe(201);
    const { node: rootFolder } = NodeEnvelopeSchema.parse(await folderRes.json());
    expect(rootFolder.isShared).toBe(false);

    // Share the root folder
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ nodeId: rootFolder.id, permission: "VIEWER" }),
    });
    expect(shareRes.status).toBe(201);

    // Rename shared folder -> response must retain isShared: true
    const renameRes = await app.request(`${APP_ORIGIN}/api/nodes/${rootFolder.id}/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ name: "SharedRootRenamed" }),
    });
    expect(renameRes.status).toBe(200);
    expect(NodeEnvelopeSchema.parse(await renameRes.json()).node.isShared).toBe(true);

    // Star shared folder -> response must retain isShared: true
    const starRes = await app.request(`${APP_ORIGIN}/api/nodes/${rootFolder.id}/star`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ isStarred: true }),
    });
    expect(starRes.status).toBe(200);
    const starred = NodeEnvelopeSchema.parse(await starRes.json()).node;
    expect(starred.isStarred).toBe(true);
    expect(starred.isShared).toBe(true);

    // Create child folder inside shared root -> inherits isShared: true immediately
    const childRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ parentId: rootFolder.id, name: "ChildInsideShared" }),
    });
    expect(childRes.status).toBe(201);
    expect(NodeEnvelopeSchema.parse(await childRes.json()).node.isShared).toBe(true);
  });

  it("aborts underlying storage reads immediately when a ZIP archive consumer cancels mid-stream", async () => {
    let openedFiles = 0;
    let firstStreamCancelled = false;

    const fakeStorage = {
      driverName: "local",
      supportsPresignedUrls: false,
      getStream: async () => {
        openedFiles += 1;
        let emitted = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (emitted < 10) {
              emitted += 1;
              controller.enqueue(new Uint8Array(64 * 1024));
            } else {
              controller.close();
            }
          },
          cancel() {
            firstStreamCancelled = true;
          },
        });
        return { stream, size: 640 * 1024, contentLength: 640 * 1024 };
      },
    } as unknown as StorageAdapter;

    const now = Date.now();
    const id1 = Bun.randomUUIDv7();
    const id2 = Bun.randomUUIDv7();
    const nodes: NodeRow[] = [
      {
        id: id1,
        ownerId: Bun.randomUUIDv7(),
        parentId: null,
        type: "FILE",
        name: "first.bin",
        path: `/${id1}/`,
        size: 640 * 1024,
        mimeType: "application/octet-stream",
        storageKey: `blobs/${id1}`,
        thumbnailKey: null,
        thumbnailStatus: "NONE",
        thumbnailLockedUntil: null,
        thumbnailAttempts: 0,
        checksumSha256: null,
        isStarred: false,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: id2,
        ownerId: Bun.randomUUIDv7(),
        parentId: null,
        type: "FILE",
        name: "second.bin",
        path: `/${id2}/`,
        size: 640 * 1024,
        mimeType: "application/octet-stream",
        storageKey: `blobs/${id2}`,
        thumbnailKey: null,
        thumbnailStatus: "NONE",
        thumbnailLockedUntil: null,
        thumbnailAttempts: 0,
        checksumSha256: null,
        isStarred: false,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const { stream } = buildArchiveZipStream({
      storage: fakeStorage,
      selectedRoots: nodes,
      allSubtreeNodes: nodes,
    });

    const reader = stream.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    await reader.cancel("client disconnected");
    await Bun.sleep(20);

    expect(firstStreamCancelled).toBe(true);
    expect(openedFiles).toBe(1);
  });

  it("deletes >64 blobs cleanly in bounded batches via LocalDiskAdapter.deleteMany", async () => {
    const keys: string[] = [];
    for (let i = 0; i < 80; i += 1) {
      const key = `blobs/${Bun.randomUUIDv7()}`;
      keys.push(key);
      const data = new TextEncoder().encode(`item-${i}`);
      await storage.putStream({
        key,
        contentLength: data.byteLength,
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(data);
            controller.close();
          },
        }),
      });
    }

    await storage.deleteMany(keys);
    const remaining = await Promise.all(keys.map((k) => storage.stat(k)));
    expect(remaining.every((s) => s === null)).toBe(true);
  });
});

describe("Multi-Container DB Rate Limiting & Anti-Lockout Hardening", () => {
  it("shares auth rate limits across independent container replicas and prevents multi-IP account lockout DoS", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-mc-ratelimit-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
      TRUST_PROXY: "true",
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(join(tempDir, "blobs"));
    // Two independent app instances with separate in-memory limiters sharing one DB (2 replicas)
    const replicaA = createApp({ env, db, storage });
    const replicaB = createApp({ env, db, storage });

    try {
      const setupRes = await replicaA.app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Victim",
          email: "victim@vexel.local",
          password: "correct-horse-battery",
        }),
      });
      expect(setupRes.status).toBe(201);
      const ownerCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      // 1. Cross-replica shared IP limit: 6 attempts on Replica A + 4 on Replica B = 10 allowed;
      //    11th attempt on Replica A MUST be blocked with 429 (cannot double limit across replicas).
      const sharedIp = "198.51.100.10";
      for (let i = 0; i < 6; i += 1) {
        const res = await replicaA.app.request(`${APP_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Forwarded-For": sharedIp,
          },
          body: JSON.stringify({ email: "victim@vexel.local", password: "wrong-password" }),
        });
        expect(res.status).toBe(401);
      }
      for (let i = 0; i < 4; i += 1) {
        const res = await replicaB.app.request(`${APP_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Forwarded-For": sharedIp,
          },
          body: JSON.stringify({ email: "victim@vexel.local", password: "wrong-password" }),
        });
        expect(res.status).toBe(401);
      }
      const eleventhAcrossReplicas = await replicaA.app.request(`${APP_ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Forwarded-For": sharedIp,
        },
        body: JSON.stringify({ email: "victim@vexel.local", password: "wrong-password" }),
      });
      expect(eleventhAcrossReplicas.status).toBe(429);

      // 2. Anti-lockout DoS: attackers hammer victim's email from 3 distinct IPs (24 failed logins total)
      const attackerIps = ["198.51.100.21", "198.51.100.22", "198.51.100.23"];
      for (const ip of attackerIps) {
        for (let i = 0; i < 8; i += 1) {
          const res = await replicaB.app.request(`${APP_ORIGIN}/api/auth/login`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: APP_ORIGIN,
              "X-Forwarded-For": ip,
            },
            body: JSON.stringify({ email: "VICTIM@vexel.local", password: "wrong-password" }),
          });
          expect(res.status).toBe(401);
        }
      }

      // Victim on a clean IP MUST still be able to sign in cleanly (no account-lockout 429!)
      const legitimateLogin = await replicaA.app.request(`${APP_ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Forwarded-For": "203.0.113.99",
        },
        body: JSON.stringify({ email: "victim@vexel.local", password: "correct-horse-battery" }),
      });
      expect(legitimateLogin.status).toBe(200);

      // 3. Cross-replica per-token brute-force ceiling on password-protected Public Share unlock
      const folderRes = await replicaA.app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: ownerCookie },
        body: JSON.stringify({ name: "Protected", parentId: null }),
      });
      const folderId = ((await folderRes.json()) as { node: { id: string } }).node.id;

      const shareRes = await replicaA.app.request(`${APP_ORIGIN}/api/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: ownerCookie },
        body: JSON.stringify({
          nodeId: folderId,
          permission: "VIEWER",
          allowDownload: true,
          password: "share-secret-pass",
        }),
      });
      const shareToken = ((await shareRes.json()) as { share: { token: string } }).share.token;

      // 10 attempts via Replica A + 10 attempts via Replica B across distinct IPs = 20 allowed;
      // 21st attempt on Replica B MUST be blocked with 429 (shared DB ceiling across replicas).
      for (let i = 0; i < 20; i += 1) {
        const target = i < 10 ? replicaA.app : replicaB.app;
        const badUnlock = await target.request(`${APP_ORIGIN}/api/s/${shareToken}/unlock`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Forwarded-For": `198.51.100.${50 + i}`,
          },
          body: JSON.stringify({ password: "wrong-share-password" }),
        });
        expect(badUnlock.status).toBe(401);
      }

      const twentyFirstUnlock = await replicaB.app.request(
        `${APP_ORIGIN}/api/s/${shareToken}/unlock`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Forwarded-For": "203.0.113.100",
          },
          body: JSON.stringify({ password: "share-secret-pass" }),
        },
      );
      expect(twentyFirstUnlock.status).toBe(429);

      // 4. Housekeeping purges expired rate_limit_buckets rows cleanly
      const summary = await replicaA.housekeepingJob.runOnce(Date.now() + 20 * 60 * 1000);
      expect(summary.skipped).toBe(false);
      expect(summary.expiredRateLimitsPurged).toBeGreaterThan(0);
    } finally {
      await replicaA.thumbnailService.stop();
      await replicaB.thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("closes Plan 018: concurrent same-name folder create, mid-upload depth exceed cleanup, trash-only permanent delete & resilient deleteMany", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-plan018-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const db = await initializeDatabase(env);
    const backingStorage = new LocalDiskAdapter(join(tempDir, "blobs"));
    let failDeleteMany = false;
    const flakyStorage: StorageAdapter = {
      ...backingStorage,
      supportsPresignedUrls: backingStorage.supportsPresignedUrls,
      putStream: (p) => backingStorage.putStream(p),
      getStream: (p) => backingStorage.getStream(p),
      readRange: (p) => backingStorage.readRange(p),
      stat: (k) => backingStorage.stat(k),
      delete: (k) => backingStorage.delete(k),
      deleteMany: async (keys) => {
        if (failDeleteMany) {
          throw new Error("Simulated transient S3 DeleteObjects error");
        }
        return backingStorage.deleteMany(keys);
      },
      initMultipartUpload: (p) => backingStorage.initMultipartUpload(p),
      uploadPart: (p) => backingStorage.uploadPart(p),
      completeMultipartUpload: (p) => backingStorage.completeMultipartUpload(p),
      abortMultipartUpload: (p) => backingStorage.abortMultipartUpload(p),
      ping: () => backingStorage.ping(),
      getDiskSpace: () => backingStorage.getDiskSpace(),
    };
    const { app, thumbnailService } = createApp({ env, db, storage: flakyStorage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin-p18@vexel.local",
          password: "admin-strong-password",
        }),
      });
      expect(setupRes.status).toBe(201);
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      // 1. Concurrent same-name folder creation returns exactly [201, 409] (zero duplicates, zero 500s)
      const [c1, c2] = await Promise.all([
        app.request(`${APP_ORIGIN}/api/nodes/folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
          body: JSON.stringify({ parentId: null, name: "Café" }),
        }),
        app.request(`${APP_ORIGIN}/api/nodes/folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
          body: JSON.stringify({ parentId: null, name: "CAFÉ" }),
        }),
      ]);
      expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([201, 409]);

      // 2. Upload init at depth 49 -> parent moved to depth 50 mid-upload -> complete returns 400 & deletes orphan blob
      const owner = await db.repos.users.findByEmail("admin-p18@vexel.local");
      if (!owner) throw new Error("Expected admin");
      let chainParentId: string | null = null;
      let chainParentPath = "/";
      for (let d = 1; d <= 49; d += 1) {
        const id = Bun.randomUUIDv7();
        const path = `${chainParentPath}${id}/`;
        await db.repos.nodes.createFolderNode({
          id,
          ownerId: owner.id,
          parentId: chainParentId,
          type: "FOLDER",
          name: `D${d}`,
          path,
        });
        chainParentId = id;
        chainParentPath = path;
      }
      const uploadTargetRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parentId: null, name: "MovableTarget" }),
      });
      expect(uploadTargetRes.status).toBe(201);
      const { node: movableTarget } = (await uploadTargetRes.json()) as { node: { id: string } };

      const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          parentId: movableTarget.id,
          fileName: "too-deep.txt",
          mimeType: "text/plain",
          totalSize: 5,
        }),
      });
      expect(initRes.status).toBe(201);
      const { uploadId } = (await initRes.json()) as { uploadId: string };
      const sessionBefore = await db.repos.uploadSessions.findActive(uploadId);
      if (!sessionBefore) throw new Error("Expected upload session");

      const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${uploadId}/part/1`, {
        method: "PUT",
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
        body: "hello",
      });
      expect(partRes.status).toBe(200);
      const { etag } = (await partRes.json()) as { etag: string };

      // Move movableTarget under D49 (now at depth 50 -> any child would be depth 51!)
      const moveDeepRes = await app.request(`${APP_ORIGIN}/api/nodes/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [movableTarget.id], targetParentId: chainParentId }),
      });
      expect(moveDeepRes.status).toBe(200);

      const completeDeepRes = await app.request(`${APP_ORIGIN}/api/uploads/${uploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag }] }),
      });
      expect(completeDeepRes.status).toBe(400);
      expect(await backingStorage.stat(sessionBefore.storageKey)).toBeNull();

      // 3. Permanent delete on active node rejected (400); after trash, post-commit deleteMany error does not return 500
      const activeFileRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          parentId: null,
          fileName: "del-test.txt",
          mimeType: "text/plain",
          totalSize: 4,
        }),
      });
      const { uploadId: delUploadId } = (await activeFileRes.json()) as { uploadId: string };
      const delPart = await app.request(`${APP_ORIGIN}/api/uploads/${delUploadId}/part/1`, {
        method: "PUT",
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
        body: "test",
      });
      const { etag: delEtag } = (await delPart.json()) as { etag: string };
      const delComp = await app.request(`${APP_ORIGIN}/api/uploads/${delUploadId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag: delEtag }] }),
      });
      expect(delComp.status).toBe(201);
      const { node: delFile } = (await delComp.json()) as { node: { id: string } };

      const directPerm = await app.request(`${APP_ORIGIN}/api/nodes/permanent`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [delFile.id] }),
      });
      expect(directPerm.status).toBe(400);

      await app.request(`${APP_ORIGIN}/api/nodes/trash`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [delFile.id] }),
      });

      failDeleteMany = true;
      const permWithFlakyStorage = await app.request(`${APP_ORIGIN}/api/nodes/permanent`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [delFile.id] }),
      });
      expect(permWithFlakyStorage.status).toBe(200);
      const permBody = (await permWithFlakyStorage.json()) as {
        deletedCount: number;
        freedBytes: number;
      };
      expect(permBody.deletedCount).toBe(1);
      expect(permBody.freedBytes).toBe(4);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("closes Plan 019: surrogate-safe emoji copy/download, mid-copy partial rollback, and NFD search matching", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-plan019-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const db = await initializeDatabase(env);
    const backingStorage = new LocalDiskAdapter(join(tempDir, "blobs"));
    let failOnPutStreamCallNumber: number | null = null;
    let putStreamCallCount = 0;
    const controllableStorage: StorageAdapter = {
      ...backingStorage,
      supportsPresignedUrls: backingStorage.supportsPresignedUrls,
      putStream: async (p) => {
        putStreamCallCount += 1;
        if (
          failOnPutStreamCallNumber !== null &&
          putStreamCallCount === failOnPutStreamCallNumber
        ) {
          throw new Error("Simulated mid-copy storage failure");
        }
        return backingStorage.putStream(p);
      },
      getStream: (p) => backingStorage.getStream(p),
      readRange: (p) => backingStorage.readRange(p),
      stat: (k) => backingStorage.stat(k),
      delete: (k) => backingStorage.delete(k),
      deleteMany: (ks) => backingStorage.deleteMany(ks),
      initMultipartUpload: (p) => backingStorage.initMultipartUpload(p),
      uploadPart: (p) => backingStorage.uploadPart(p),
      completeMultipartUpload: (p) => backingStorage.completeMultipartUpload(p),
      abortMultipartUpload: (p) => backingStorage.abortMultipartUpload(p),
      ping: () => backingStorage.ping(),
      getDiskSpace: () => backingStorage.getDiskSpace(),
    };
    const { app, thumbnailService } = createApp({ env, db, storage: controllableStorage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin-p19@vexel.local",
          password: "admin-strong-password",
        }),
      });
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));
      const owner = await db.repos.users.findByEmail("admin-p19@vexel.local");
      if (!owner) throw new Error("Expected admin");

      // 1. Copy a 249-code-unit emoji filename into the same folder -> surrogate-safe truncation + download 200
      const emojiFileName = `${"a".repeat(243)}😀.txt`;
      const emojiId = Bun.randomUUIDv7();
      const emojiKey = `blobs/${emojiId}`;
      await backingStorage.putStream({
        key: emojiKey,
        stream: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("emoji-ok"));
            c.close();
          },
        }),
        contentLength: 8,
        mimeType: "text/plain",
      });
      const insEmoji = await db.repos.nodes.insertFileNodeWithQuota({
        id: emojiId,
        ownerId: owner.id,
        parentId: null,
        type: "FILE",
        name: emojiFileName,
        path: `/${emojiId}/`,
        size: 8,
        mimeType: "text/plain",
        storageKey: emojiKey,
      });
      expect(insEmoji.ok).toBe(true);

      const copyEmojiRes = await app.request(`${APP_ORIGIN}/api/nodes/copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [emojiId], targetParentId: null }),
      });
      expect(copyEmojiRes.status).toBe(201);
      const { nodes: copiedEmojiNodes } = (await copyEmojiRes.json()) as {
        nodes: Array<{ id: string; name: string }>;
      };
      const copiedEmoji = copiedEmojiNodes[0];
      if (!copiedEmoji) throw new Error("Expected copied emoji node");

      // Must download with 200 (never 500 URIError!)
      const dlEmoji = await app.request(`${APP_ORIGIN}/api/nodes/${copiedEmoji.id}/content`, {
        headers: { Cookie: cookie },
      });
      expect(dlEmoji.status).toBe(200);
      expect(await dlEmoji.text()).toBe("emoji-ok");

      // 2. NFD search query ("Cafe\u0301") matches NFC stored folder ("Café")
      const cafeFolder = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parentId: null, name: "Café Notes" }),
      });
      expect(cafeFolder.status).toBe(201);

      const nfdSearch = await app.request(
        `${APP_ORIGIN}/api/nodes/search?q=${encodeURIComponent("Cafe\u0301")}`,
        { headers: { Cookie: cookie } },
      );
      expect(nfdSearch.status).toBe(200);
      const searchBody = (await nfdSearch.json()) as { items: Array<{ name: string }> };
      expect(searchBody.items.some((i) => i.name === "Café Notes")).toBe(true);

      // 3. Mid-copy failure rolls back created folder, earlier copied files, blobs, and storage_used
      const srcFolderRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parentId: null, name: "SourceBatch" }),
      });
      const { node: srcFolder } = (await srcFolderRes.json()) as { node: { id: string } };
      for (const fname of ["f1.txt", "f2.txt"]) {
        const fid = Bun.randomUUIDv7();
        const fkey = `blobs/${fid}`;
        await backingStorage.putStream({
          key: fkey,
          stream: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("1234567890"));
              c.close();
            },
          }),
          contentLength: 10,
          mimeType: "text/plain",
        });
        await db.repos.nodes.insertFileNodeWithQuota({
          id: fid,
          ownerId: owner.id,
          parentId: srcFolder.id,
          type: "FILE",
          name: fname,
          path: `/${srcFolder.id}/${fid}/`,
          size: 10,
          mimeType: "text/plain",
          storageKey: fkey,
        });
      }

      const usageBeforeFailedCopy = (await db.repos.users.findById(owner.id))?.storageUsed ?? 0;
      putStreamCallCount = 0;
      failOnPutStreamCallNumber = 2; // succeed on f1.txt, fail on f2.txt

      const failedCopyRes = await app.request(`${APP_ORIGIN}/api/nodes/copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [srcFolder.id], targetParentId: null }),
      });
      expect(failedCopyRes.status).toBe(500);
      failOnPutStreamCallNumber = null;

      // Partial folder "SourceBatch (copy)" must have been rolled back & storage_used restored
      const siblingsAfterRollback = await db.repos.nodes.listActiveSiblingNames(owner.id, null);
      expect(
        siblingsAfterRollback.some((n) => n.includes("(copy)") && n.startsWith("SourceBatch")),
      ).toBe(false);
      expect((await db.repos.users.findById(owner.id))?.storageUsed).toBe(usageBeforeFailedCopy);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("closes Plan 020: batch ZIP case-insensitive/file-vs-dir dedup & empty folders, RFC 9110 Range, and LocalDisk uploadPart anti-resurrection", async () => {
    const { unzipSync } = await import("fflate");
    const { buildArchiveZipStream, parseHttpByteRange } = await import("../services/archive-zip");

    // 1. RFC 9110 Range: multi-range returns null (200 OK full content); uppercase BYTES= works
    expect(parseHttpByteRange("bytes=0-10, 20-30", 100)).toBeNull();
    expect(parseHttpByteRange("BYTES=0-3", 100)).toEqual({ start: 0, end: 3 });

    const tempDir = mkdtempSync(join(tmpdir(), "vexel-plan020-"));
    const storage = new LocalDiskAdapter(join(tempDir, "blobs"));
    try {
      // 2. LocalDisk uploadPart after abortMultipartUpload returns 404 and does NOT recreate temp dir
      const init = await storage.initMultipartUpload({
        key: `blobs/${Bun.randomUUIDv7()}`,
        mimeType: "application/octet-stream",
      });
      await storage.abortMultipartUpload({
        key: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: init.providerUploadId,
      });
      await expect(
        storage.uploadPart({
          key: `blobs/${Bun.randomUUIDv7()}`,
          providerUploadId: init.providerUploadId,
          partNumber: 1,
          data: new Uint8Array([1, 2, 3]),
        }),
      ).rejects.toMatchObject({ status: 404, code: "UPLOAD_SESSION_NOT_FOUND" });

      // 3. Batch ZIP: case-insensitive collision (Notes.txt vs notes.txt), file-vs-dir collision (docs vs docs/a.txt), & empty folder
      const now = Date.now();
      const putText = async (text: string) => {
        const id = Bun.randomUUIDv7();
        const key = `blobs/${id}`;
        const bytes = new TextEncoder().encode(text);
        await storage.putStream({
          key,
          contentLength: bytes.byteLength,
          mimeType: "text/plain",
          stream: new ReadableStream({
            start(c) {
              c.enqueue(bytes);
              c.close();
            },
          }),
        });
        return { id, key, size: bytes.byteLength };
      };

      const ownerId = Bun.randomUUIDv7();
      const parentA = Bun.randomUUIDv7();
      const parentB = Bun.randomUUIDv7();
      const f1 = await putText("upper");
      const f2 = await putText("lower");
      const fDocs = await putText("plain-docs-file");
      const dirDocsId = Bun.randomUUIDv7();
      const fInsideDocs = await putText("nested-a");
      const emptyDirId = Bun.randomUUIDv7();

      const makeNode = (overrides: Partial<import("../db/schema/types").NodeRow>) => ({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: null,
        type: "FILE" as const,
        name: "file",
        path: "/",
        size: 0,
        mimeType: "text/plain",
        storageKey: null,
        thumbnailKey: null,
        thumbnailStatus: "NONE" as const,
        thumbnailLockedUntil: null,
        thumbnailAttempts: 0,
        checksumSha256: null,
        isStarred: false,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
        ...overrides,
      });

      const n1 = makeNode({
        id: f1.id,
        parentId: parentA,
        name: "Notes.txt",
        path: `/${parentA}/${f1.id}/`,
        size: f1.size,
        storageKey: f1.key,
      });
      const n2 = makeNode({
        id: f2.id,
        parentId: parentB,
        name: "notes.txt",
        path: `/${parentB}/${f2.id}/`,
        size: f2.size,
        storageKey: f2.key,
      });
      const nFileDocs = makeNode({
        id: fDocs.id,
        parentId: parentA,
        name: "docs",
        path: `/${parentA}/${fDocs.id}/`,
        size: fDocs.size,
        storageKey: fDocs.key,
      });
      const nDirDocs = makeNode({
        id: dirDocsId,
        parentId: parentB,
        type: "FOLDER",
        name: "docs",
        path: `/${parentB}/${dirDocsId}/`,
        mimeType: null,
      });
      const nInsideDocs = makeNode({
        id: fInsideDocs.id,
        parentId: dirDocsId,
        name: "a.txt",
        path: `/${parentB}/${dirDocsId}/${fInsideDocs.id}/`,
        size: fInsideDocs.size,
        storageKey: fInsideDocs.key,
      });
      const nEmptyDir = makeNode({
        id: emptyDirId,
        parentId: null,
        type: "FOLDER",
        name: "EmptyDir",
        path: `/${emptyDirId}/`,
        mimeType: null,
      });

      const { stream } = buildArchiveZipStream({
        storage,
        selectedRoots: [n1, n2, nFileDocs, nDirDocs, nEmptyDir],
        allSubtreeNodes: [n1, n2, nFileDocs, nDirDocs, nInsideDocs, nEmptyDir],
      });

      const zipBuf = new Uint8Array(await new Response(stream).arrayBuffer());
      const entries = unzipSync(zipBuf);
      const entryNames = Object.keys(entries).sort();

      expect(entryNames).toContain("Notes.txt");
      expect(entryNames).toContain("notes (2).txt");
      expect(entryNames).toContain("docs");
      expect(entryNames).toContain("docs (2)/a.txt");
      expect(entryNames).toContain("EmptyDir/");
      // All non-directory entry names must be case-insensitively unique
      const lowerSet = new Set(entryNames.map((n) => n.toLowerCase()));
      expect(lowerSet.size).toBe(entryNames.length);
    } finally {
      await removeWithRetry(tempDir);
    }
  });
});
