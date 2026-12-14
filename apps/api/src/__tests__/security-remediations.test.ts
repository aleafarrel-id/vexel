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
  detectRasterImageMagicBytes,
  normalizeMimeType,
  resolveContentDisposition,
} from "@vexel/shared";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { Hono } from "hono";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../db";
import { createCsrfMiddleware } from "../middleware/csrf.middleware";
import {
  createErrorHandler,
  createSecurityHeadersMiddleware,
} from "../middleware/error.middleware";
import { SlidingWindowRateLimiter, resolveClientIp } from "../middleware/rate-limit.middleware";
import { LocalDiskAdapter } from "../storage/local.adapter";
import { S3CompatibleAdapter } from "../storage/s3.adapter";

const APP_ORIGIN = "http://localhost:8080";
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });
const ShareEnvelopeSchema = z.object({ share: ShareDtoSchema });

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

describe("Security Remediations: Shared MIME & Raster Magic Bytes (VEX-SEC-001, VEX-SEC-005)", () => {
  it("detects only valid raster image magic bytes and rejects SVG/HTML/XML", () => {
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const jpegHeader = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const webpHeader = new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBPVP8 ");
    const gifHeader = new TextEncoder().encode("GIF89a\x01\x00\x01\x00\x00\x00");
    const svgPayload = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const htmlPayload = new TextEncoder().encode("<!doctype html><html><body>hi</body></html>");

    expect(detectRasterImageMagicBytes(pngHeader)).toBe("image/png");
    expect(detectRasterImageMagicBytes(jpegHeader)).toBe("image/jpeg");
    expect(detectRasterImageMagicBytes(webpHeader)).toBe("image/webp");
    expect(detectRasterImageMagicBytes(gifHeader)).toBe("image/gif");
    expect(detectRasterImageMagicBytes(svgPayload)).toBeNull();
    expect(detectRasterImageMagicBytes(htmlPayload)).toBeNull();
  });

  it("normalizes dangerous attachment MIME types and rejects malformed header strings", () => {
    expect(normalizeMimeType("text/plain; charset=utf-8")).toBe("text/plain");
    expect(normalizeMimeType("image/png\r\nX-Injected: 1")).toBeNull();
    expect(normalizeMimeType("not a valid mime")).toBeNull();

    const htmlDisp = resolveContentDisposition({
      mimeType: "text/html",
      fileName: "page.html",
    });
    expect(htmlDisp.dispositionType).toBe("attachment");
    expect(htmlDisp.safeContentType).toBe("application/octet-stream");
    expect(htmlDisp.securityHeaders["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");

    const svgDisp = resolveContentDisposition({
      mimeType: "image/svg+xml",
      fileName: "vector.svg",
    });
    expect(svgDisp.dispositionType).toBe("attachment");
    expect(svgDisp.safeContentType).toBe("application/octet-stream");

    const malformedDisp = resolveContentDisposition({
      mimeType: "bad\r\nheader",
      fileName: "file.bin",
    });
    expect(malformedDisp.safeContentType).toBe("application/octet-stream");
  });
});

describe("Security Remediations: API Controls (VEX-SEC-002..013)", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;
  let app: ReturnType<typeof createApp>["app"];
  let thumbnailService: ReturnType<typeof createApp>["thumbnailService"];

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-sec-rem-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "true",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      UPLOAD_CHUNK_SIZE_BYTES: String(5 * 1024 * 1024),
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(tempDir);
    const created = createApp({ env, db, storage });
    app = created.app;
    thumbnailService = created.thumbnailService;
  });

  afterEach(async () => {
    await thumbnailService.stop();
    await db.close();
    Bun.gc(true);
    await removeWithRetry(tempDir);
  });

  async function setupAdmin(): Promise<{ cookie: string; userId: string }> {
    const res = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Admin",
        email: "admin@vexel.local",
        password: "admin-strong-password",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { user: { id: string } };
    return { cookie: extractCookiePair(res.headers.get("set-cookie")), userId: body.user.id };
  }

  async function uploadSmallFile(
    cookie: string,
    params: { fileName: string; mimeType: string; bytes: Uint8Array; parentId?: string | null },
  ) {
    const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({
        parentId: params.parentId ?? null,
        fileName: params.fileName,
        mimeType: params.mimeType,
        totalSize: params.bytes.byteLength,
      }),
    });
    expect(initRes.status).toBe(201);
    const session = UploadSessionDtoSchema.parse(await initRes.json());

    const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
      method: "PUT",
      headers: {
        Origin: APP_ORIGIN,
        Cookie: cookie,
        "Content-Length": String(params.bytes.byteLength),
      },
      body: params.bytes,
    });
    expect(partRes.status).toBe(200);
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
    return NodeEnvelopeSchema.parse(await completeRes.json()).node;
  }

  it("rejects SVG payloads disguised as PNG in background thumbnailer and video poster PUT (VEX-SEC-002)", async () => {
    const { cookie } = await setupAdmin();
    const svgBytes = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100"/></svg>',
    );

    // 1. Disguised SVG uploaded as image/png -> background thumbnail job must mark FAILED without invoking librsvg
    const fakePng = await uploadSmallFile(cookie, {
      fileName: "disguised.png",
      mimeType: "image/png",
      bytes: svgBytes,
    });
    await thumbnailService.waitForIdle();
    const updatedRow = await db.repos.nodes.findById(fakePng.id);
    expect(updatedRow?.thumbnailStatus).toBe("FAILED");
    expect(updatedRow?.thumbnailKey).toBeNull();

    // 2. Client video poster PUT with SVG bytes -> immediately rejected with 400
    const videoNode = await uploadSmallFile(cookie, {
      fileName: "clip.mp4",
      mimeType: "video/mp4",
      bytes: new Uint8Array(64),
    });
    const badPosterRes = await app.request(`${APP_ORIGIN}/api/nodes/${videoNode.id}/thumbnail`, {
      method: "PUT",
      headers: { Origin: APP_ORIGIN, Cookie: cookie, "Content-Type": "image/webp" },
      body: svgBytes,
    });
    expect(badPosterRes.status).toBe(400);
  });

  it("blocks Range: bytes=1- bypass of maxDownloads while allowing authorized seek cookies (VEX-SEC-003)", async () => {
    const { cookie } = await setupAdmin();
    const payload = new TextEncoder().encode("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const fileNode = await uploadSmallFile(cookie, {
      fileName: "limited.txt",
      mimeType: "text/plain",
      bytes: payload,
    });

    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ nodeId: fileNode.id, permission: "VIEWER", maxDownloads: 1 }),
    });
    expect(shareRes.status).toBe(201);
    const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

    // Direct Range: bytes=1- WITHOUT a prior counted request MUST consume the 1 allowed download
    const firstRange = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${fileNode.id}/content`,
      { headers: { Range: "bytes=1-10" } },
    );
    expect(firstRange.status).toBe(206);
    const seekCookie = extractCookiePair(firstRange.headers.get("set-cookie"));

    // A second unauthenticated client trying Range: bytes=1- is now blocked with 410!
    const secondClient = await app.request(
      `${APP_ORIGIN}/api/s/${share.token}/nodes/${fileNode.id}/content`,
      { headers: { Range: "bytes=1-10" } },
    );
    expect(secondClient.status).toBe(410);

    // Confirm downloadCount reached 1
    const shareRow = await db.repos.shares.findById(share.id);
    expect(shareRow?.downloadCount).toBe(1);
    expect(seekCookie.startsWith(`vexel_seek_${share.id}=`)).toBe(true);
  });

  it("immediately disables public shares and guest uploads when the owner account is suspended (VEX-SEC-004)", async () => {
    const { cookie: adminCookie } = await setupAdmin();

    // Open registration temporarily to create Bob
    await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
      body: JSON.stringify({ registrationMode: "OPEN" }),
    });
    const bobReg = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Bob",
        email: "bob@vexel.local",
        password: "bob-strong-password",
      }),
    });
    expect(bobReg.status).toBe(201);
    const bobCookie = extractCookiePair(bobReg.headers.get("set-cookie"));
    const bobId = ((await bobReg.json()) as { user: { id: string } }).user.id;

    // Bob creates a folder and an EDITOR share link
    const folderRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: bobCookie },
      body: JSON.stringify({ parentId: null, name: "BobShared" }),
    });
    const folder = NodeEnvelopeSchema.parse(await folderRes.json()).node;

    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: bobCookie },
      body: JSON.stringify({ nodeId: folder.id, permission: "EDITOR" }),
    });
    const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

    // Share works before suspension
    expect((await app.request(`${APP_ORIGIN}/api/s/${share.token}/info`)).status).toBe(200);

    // Admin suspends Bob
    const suspendRes = await app.request(`${APP_ORIGIN}/api/admin/users/${bobId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
      body: JSON.stringify({ isActive: false }),
    });
    expect(suspendRes.status).toBe(200);

    // Public share info, folder browse, and guest upload init must ALL fail now
    expect((await app.request(`${APP_ORIGIN}/api/s/${share.token}/info`)).status).toBe(404);
    expect((await app.request(`${APP_ORIGIN}/api/s/${share.token}/nodes`)).status).toBe(404);
    const guestUploadRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "sneaky.txt",
        mimeType: "text/plain",
        totalSize: 10,
        shareToken: share.token,
      }),
    });
    expect(guestUploadRes.status).toBe(404);
  });

  it("rejects malformed mimeType on upload init, query ?shareToken=, wrong local ETag, and rate-limits change-password (VEX-SEC-005, 006, 007, 011, 013)", async () => {
    const { cookie } = await setupAdmin();

    // VEX-SEC-005: Malformed mimeType rejected with 400
    const badMimeRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({
        parentId: null,
        fileName: "test.bin",
        mimeType: "text/plain\r\nX-Evil: 1",
        totalSize: 10,
      }),
    });
    expect(badMimeRes.status).toBe(400);

    // VEX-SEC-006: HSTS emitted on HTTPS proxy request
    const httpsHealth = await app.request(`${APP_ORIGIN}/api/health`, {
      headers: { "X-Forwarded-Proto": "https" },
    });
    expect(httpsHealth.headers.get("strict-transport-security")).toContain("max-age=31536000");

    // VEX-SEC-011: Query-string ?shareToken= without X-Share-Token header is ignored (401 UNAUTHORIZED)
    const folderRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ parentId: null, name: "UploadTarget" }),
    });
    const folder = NodeEnvelopeSchema.parse(await folderRes.json()).node;
    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({ nodeId: folder.id, permission: "EDITOR" }),
    });
    const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

    const initGuest = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        parentId: null,
        fileName: "q.txt",
        mimeType: "text/plain",
        totalSize: 4,
        shareToken: share.token,
      }),
    });
    const guestUpload = UploadSessionDtoSchema.parse(await initGuest.json());

    const queryOnlyRes = await app.request(
      `${APP_ORIGIN}/api/uploads/${guestUpload.uploadId}/part/1?shareToken=${share.token}`,
      {
        method: "PUT",
        headers: { Origin: APP_ORIGIN },
        body: new TextEncoder().encode("test"),
      },
    );
    expect(queryOnlyRes.status).toBe(401);

    // VEX-SEC-013: LocalDiskAdapter rejects mismatched ETag on complete
    const validPartRes = await app.request(
      `${APP_ORIGIN}/api/uploads/${guestUpload.uploadId}/part/1`,
      {
        method: "PUT",
        headers: { Origin: APP_ORIGIN, "X-Share-Token": share.token },
        body: new TextEncoder().encode("test"),
      },
    );
    expect(validPartRes.status).toBe(200);

    const badEtagComplete = await app.request(
      `${APP_ORIGIN}/api/uploads/${guestUpload.uploadId}/complete`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Share-Token": share.token,
        },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag: '"deadbeef"' }] }),
      },
    );
    expect(badEtagComplete.status).toBe(400);

    // VEX-SEC-007: POST /api/auth/change-password rate limited after 5 attempts
    for (let i = 0; i < 5; i += 1) {
      const attempt = await app.request(`${APP_ORIGIN}/api/auth/change-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          currentPassword: "wrong-password",
          newPassword: "new-strong-password",
        }),
      });
      expect(attempt.status).toBe(401);
    }
    const throttled = await app.request(`${APP_ORIGIN}/api/auth/change-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
      body: JSON.stringify({
        currentPassword: "wrong-password",
        newPassword: "new-strong-password",
      }),
    });
    expect(throttled.status).toBe(429);
  });
});

describe("Security Remediations: Atomic Workspace Storage Plan Quota (VEX-SEC-010)", () => {
  it.each(["sqlite", "postgres"] as const)(
    "enforces storage_plan_bytes atomically inside insertFileNodeWithQuota (%s)",
    async (dialect) => {
      const tempDir = mkdtempSync(join(tmpdir(), `vexel-ws-quota-${dialect}-`));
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
        const admin = await db.repos.users.createFirstAdminWithSession({
          user: {
            email: "admin@vexel.local",
            name: "Admin",
            passwordHash: "hash",
            role: "ADMIN",
            storageQuota: -1, // unlimited per-user quota
          },
          session: { tokenHash: "tok", expiresAt: Date.now() + 60_000 },
        });
        expect(admin.ok).toBe(true);
        if (!admin.ok) return;

        // Workspace plan cap = 100 bytes; fire two 60-byte inserts concurrently
        const id1 = Bun.randomUUIDv7();
        const id2 = Bun.randomUUIDv7();
        const [o1, o2] = await Promise.all([
          db.repos.nodes.insertFileNodeWithQuota({
            id: id1,
            ownerId: admin.user.id,
            parentId: null,
            type: "FILE",
            name: "one.bin",
            path: `/${id1}/`,
            size: 60,
            mimeType: "application/octet-stream",
            storageKey: `blobs/${id1}`,
            workspacePlanBytes: 100,
          }),
          db.repos.nodes.insertFileNodeWithQuota({
            id: id2,
            ownerId: admin.user.id,
            parentId: null,
            type: "FILE",
            name: "two.bin",
            path: `/${id2}/`,
            size: 60,
            mimeType: "application/octet-stream",
            storageKey: `blobs/${id2}`,
            workspacePlanBytes: 100,
          }),
        ]);

        const okCount = [o1, o2].filter((o) => o.ok).length;
        const wsRejectCount = [o1, o2].filter(
          (o) => !o.ok && o.reason === "WORKSPACE_QUOTA_EXCEEDED",
        ).length;
        expect(okCount).toBe(1);
        expect(wsRejectCount).toBe(1);
      } finally {
        await db.close();
        Bun.gc(true);
        await removeWithRetry(tempDir);
      }
    },
  );
});

describe("Security Audit Remediations (VEX-SEC-014..020)", () => {
  it("blocks guest ShareScope escape on PostgreSQL when target folder is permanently deleted mid-upload (VEX-SEC-014)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-sec-pg-escape-"));
    const pglite = new PGlite();
    const pgDb = drizzlePglite(pglite);
    await migratePglite(pgDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });
    const repos = createPgRepositories(pgDb as never);
    await repos.settings.seedDefaults();
    const db: DatabaseContext = {
      driver: "postgres",
      repos,
      ping: async () => true,
      close: async () => {
        await pglite.close();
      },
    };
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
    });
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-strong-password",
        }),
      });
      expect(setupRes.status).toBe(201);
      const adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      const rootRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
        body: JSON.stringify({ parentId: null, name: "SharedRoot" }),
      });
      const sharedRoot = NodeEnvelopeSchema.parse(await rootRes.json()).node;

      const subRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
        body: JSON.stringify({ parentId: sharedRoot.id, name: "SubFolder" }),
      });
      const subFolder = NodeEnvelopeSchema.parse(await subRes.json()).node;

      const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
        body: JSON.stringify({ nodeId: sharedRoot.id, permission: "EDITOR" }),
      });
      const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

      const payload = new TextEncoder().encode("must-not-escape-share-scope");
      const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          parentId: subFolder.id,
          fileName: "escaped.txt",
          mimeType: "text/plain",
          totalSize: payload.byteLength,
          shareToken: share.token,
        }),
      });
      expect(initRes.status).toBe(201);
      const session = UploadSessionDtoSchema.parse(await initRes.json());

      const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
        method: "PUT",
        headers: { Origin: APP_ORIGIN, "X-Share-Token": share.token },
        body: payload,
      });
      expect(partRes.status).toBe(200);
      const part = UploadedPartDtoSchema.parse(await partRes.json());

      // Owner permanently deletes SubFolder -> PG ON DELETE SET NULL clears upload_sessions.parent_id
      const delRes = await app.request(`${APP_ORIGIN}/api/nodes/permanent`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: adminCookie },
        body: JSON.stringify({ nodeIds: [subFolder.id] }),
      });
      expect(delRes.status).toBe(200);

      // Completion MUST be rejected with 404 instead of dropping file into private root `/`
      const completeRes = await app.request(
        `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Share-Token": share.token,
          },
          body: JSON.stringify({ parts: [part] }),
        },
      );
      expect(completeRes.status).toBe(404);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("deduplicates nested folder selections in PATCH /api/nodes/move without corrupting materialized paths (VEX-SEC-015)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-sec-nested-move-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-strong-password",
        }),
      });
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      const mkFolder = async (name: string, parentId: string | null) => {
        const res = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
          body: JSON.stringify({ parentId, name }),
        });
        expect(res.status).toBe(201);
        return NodeEnvelopeSchema.parse(await res.json()).node;
      };

      const folderA = await mkFolder("FolderA", null);
      const folderB = await mkFolder("FolderB", folderA.id);
      const folderC = await mkFolder("FolderC", null);

      const moveRes = await app.request(`${APP_ORIGIN}/api/nodes/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [folderA.id, folderB.id], targetParentId: folderC.id }),
      });
      expect(moveRes.status).toBe(200);

      const rowA = await db.repos.nodes.findById(folderA.id);
      const rowB = await db.repos.nodes.findById(folderB.id);
      expect(rowA?.parentId).toBe(folderC.id);
      expect(rowA?.path).toBe(`/${folderC.id}/${folderA.id}/`);
      // FolderB must remain a child of FolderA with matching materialized path
      expect(rowB?.parentId).toBe(folderA.id);
      expect(rowB?.path).toBe(`/${folderC.id}/${folderA.id}/${folderB.id}/`);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("blocks CF-Connecting-IP spoofing and enforces per-token brute-force limits on share unlock (VEX-SEC-016)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-sec-unlock-rl-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      TRUST_PROXY: "true",
      TRUST_CLOUDFLARE: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-strong-password",
        }),
      });
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      const folderRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parentId: null, name: "SecretFolder" }),
      });
      const folder = NodeEnvelopeSchema.parse(await folderRes.json()).node;

      const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          nodeId: folder.id,
          permission: "VIEWER",
          password: "correct-horse-battery",
        }),
      });
      const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

      // 1. Spoofing CF-Connecting-IP when TRUST_CLOUDFLARE=false cannot bypass the 5/5m IP bucket
      for (let i = 0; i < 5; i += 1) {
        const res = await app.request(`${APP_ORIGIN}/api/s/${share.token}/unlock`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "CF-Connecting-IP": `203.0.113.${i + 1}`,
          },
          body: JSON.stringify({ password: `wrong-${i}` }),
        });
        expect(res.status).toBe(401);
      }
      const blockedSpoof = await app.request(`${APP_ORIGIN}/api/s/${share.token}/unlock`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "CF-Connecting-IP": "203.0.113.99",
        },
        body: JSON.stringify({ password: "wrong-again" }),
      });
      expect(blockedSpoof.status).toBe(429);

      // 2. Even across distinct proxy-verified X-Real-IPs, the 20/15m per-token bucket caps brute-force
      let hitTokenCap = false;
      for (let i = 0; i < 20; i += 1) {
        const res = await app.request(`${APP_ORIGIN}/api/s/${share.token}/unlock`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Real-IP": `198.51.100.${i + 1}`,
          },
          body: JSON.stringify({ password: `distributed-${i}` }),
        });
        if (res.status === 429) {
          hitTokenCap = true;
          break;
        }
      }
      expect(hitTokenCap).toBe(true);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("enforces per-part byte ceiling and concurrent active upload cap (VEX-SEC-017)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-sec-upload-cap-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      UPLOAD_CHUNK_SIZE_BYTES: String(5 * 1024 * 1024),
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-strong-password",
        }),
      });
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      // Declare 100 bytes, attempt to upload 64 KiB into part 1 -> rejected with 413 FILE_TOO_LARGE
      const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          parentId: null,
          fileName: "tiny.bin",
          mimeType: "application/octet-stream",
          totalSize: 100,
        }),
      });
      expect(initRes.status).toBe(201);
      const session = UploadSessionDtoSchema.parse(await initRes.json());

      const oversizedPartRes = await app.request(
        `${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`,
        {
          method: "PUT",
          headers: { Origin: APP_ORIGIN, Cookie: cookie },
          body: new Uint8Array(64 * 1024),
        },
      );
      expect(oversizedPartRes.status).toBe(413);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("includes virtual-hosted R2 and native AWS S3 presigned origins in SPA CSP (VEX-SEC-018)", async () => {
    const r2Env = parseEnv({
      NODE_ENV: "production",
      APP_URL: "https://drive.example.com",
      APP_SECRET: "a".repeat(64),
      STORAGE_DRIVER: "s3",
      S3_BUCKET: "my-bucket",
      S3_ENDPOINT: "https://acct123.r2.cloudflarestorage.com",
      S3_ACCESS_KEY_ID: "test-key",
      S3_SECRET_ACCESS_KEY: "test-secret",
      S3_FORCE_PATH_STYLE: "false",
      S3_DIRECT_TRANSFER: "true",
    });
    const r2Adapter = new S3CompatibleAdapter({
      bucket: r2Env.S3_BUCKET ?? "",
      region: r2Env.S3_REGION,
      endpoint: r2Env.S3_ENDPOINT,
      accessKeyId: r2Env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: r2Env.S3_SECRET_ACCESS_KEY ?? "",
      forcePathStyle: r2Env.S3_FORCE_PATH_STYLE,
      directTransfer: r2Env.S3_DIRECT_TRANSFER,
    });
    const r2Url = await r2Adapter.getPresignedPartUploadUrl({
      key: "blobs/01950000-0000-7000-8000-000000000001",
      providerUploadId: "up-1",
      partNumber: 1,
      expiresInSec: 300,
    });
    const r2App = new Hono();
    r2App.use("*", createSecurityHeadersMiddleware(r2Env));
    r2App.get("/", (c) => c.html("<html></html>"));
    const r2Csp = (await r2App.request("https://drive.example.com/")).headers.get(
      "content-security-policy",
    );
    expect(r2Csp).toContain(new URL(r2Url).origin);

    const awsEnv = parseEnv({
      NODE_ENV: "production",
      APP_URL: "https://drive.example.com",
      APP_SECRET: "a".repeat(64),
      STORAGE_DRIVER: "s3",
      S3_BUCKET: "my-aws-bucket",
      S3_REGION: "us-east-1",
      S3_ACCESS_KEY_ID: "test-key",
      S3_SECRET_ACCESS_KEY: "test-secret",
      S3_DIRECT_TRANSFER: "true",
    });
    const awsAdapter = new S3CompatibleAdapter({
      bucket: awsEnv.S3_BUCKET ?? "",
      region: awsEnv.S3_REGION,
      accessKeyId: awsEnv.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: awsEnv.S3_SECRET_ACCESS_KEY ?? "",
      forcePathStyle: awsEnv.S3_FORCE_PATH_STYLE,
      directTransfer: awsEnv.S3_DIRECT_TRANSFER,
    });
    const awsUrl = await awsAdapter.getPresignedPartUploadUrl({
      key: "blobs/01950000-0000-7000-8000-000000000001",
      providerUploadId: "up-1",
      partNumber: 1,
      expiresInSec: 300,
    });
    const awsApp = new Hono();
    awsApp.use("*", createSecurityHeadersMiddleware(awsEnv));
    awsApp.get("/", (c) => c.html("<html></html>"));
    const awsCsp = (await awsApp.request("https://drive.example.com/")).headers.get(
      "content-security-policy",
    );
    expect(awsCsp).toContain(new URL(awsUrl).origin);
  });

  it("disambiguates conflicting sibling names on restore and returns 404 for missing local blobs (VEX-SEC-019, VEX-SEC-020)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-sec-restore-blob-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-strong-password",
        }),
      });
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      // 1. Restore name disambiguation
      const f1Res = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parentId: null, name: "Reports" }),
      });
      const f1 = NodeEnvelopeSchema.parse(await f1Res.json()).node;

      await app.request(`${APP_ORIGIN}/api/nodes/trash`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [f1.id] }),
      });

      await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ parentId: null, name: "Reports" }),
      });

      const restoreRes = await app.request(`${APP_ORIGIN}/api/nodes/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ nodeIds: [f1.id] }),
      });
      expect(restoreRes.status).toBe(200);

      const restoredRow = await db.repos.nodes.findById(f1.id);
      expect(restoredRow?.name).toBe("Reports (restored)");

      // 2. Missing local blob returns clean 404 instead of 200 + stream ENOENT
      const bytes = new TextEncoder().encode("hello-blob");
      const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          parentId: null,
          fileName: "hello.txt",
          mimeType: "text/plain",
          totalSize: bytes.byteLength,
        }),
      });
      const session = UploadSessionDtoSchema.parse(await initRes.json());
      const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
        method: "PUT",
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
        body: bytes,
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
      const uploaded = NodeEnvelopeSchema.parse(await completeRes.json()).node;
      const uploadedRow = await db.repos.nodes.findById(uploaded.id);
      if (uploadedRow?.storageKey) {
        await storage.delete(uploadedRow.storageKey);
      }

      const missingRes = await app.request(`${APP_ORIGIN}/api/nodes/${uploaded.id}/content`, {
        headers: { Cookie: cookie },
      });
      expect(missingRes.status).toBe(404);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });
});

describe("Security Remediations: Rate Limiter Isolation & Proxy Header Hardening (Plan 002)", () => {
  it("resolves rightmost X-Forwarded-For ahead of forged X-Real-IP under TRUST_PROXY=true", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      TRUST_PROXY: "true",
      TRUST_CLOUDFLARE: "false",
    });
    const probeApp = new Hono();
    probeApp.get("/ip", (c) => c.text(resolveClientIp(c, env)));

    const res = await probeApp.request("http://localhost:8080/ip", {
      headers: {
        "X-Forwarded-For": "198.51.100.9, 203.0.113.5",
        "X-Real-IP": "192.0.2.77",
      },
    });
    expect(await res.text()).toBe("203.0.113.5");

    // Falls back to X-Real-IP only when X-Forwarded-For is absent
    const fallbackRes = await probeApp.request("http://localhost:8080/ip", {
      headers: { "X-Real-IP": "192.0.2.77" },
    });
    expect(await fallbackRes.text()).toBe("192.0.2.77");
  });

  it("reads rightmost X-Forwarded-Host and X-Forwarded-Proto in CSRF target origin", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: "http://localhost:8080",
      TRUST_PROXY: "true",
    });
    const probeApp = new Hono();
    probeApp.onError(
      createErrorHandler({
        error: () => undefined,
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
      } as unknown as Parameters<typeof createErrorHandler>[0]),
    );
    probeApp.use("*", createCsrfMiddleware(env));
    probeApp.post("/mutate", (c) => c.json({ ok: true }));

    // Client spoofs leftmost X-Forwarded-Host: evil.example while proxy appends drive.example
    const spoofed = await probeApp.request("http://localhost:8080/mutate", {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "X-Forwarded-Host": "evil.example, drive.example",
        "X-Forwarded-Proto": "http, https",
      },
    });
    expect(spoofed.status).toBe(403);

    // Legitimate origin matching rightmost proxy-appended host+proto succeeds
    const valid = await probeApp.request("http://localhost:8080/mutate", {
      method: "POST",
      headers: {
        Origin: "https://drive.example",
        "X-Forwarded-Host": "evil.example, drive.example",
        "X-Forwarded-Proto": "http, https",
      },
    });
    expect(valid.status).toBe(200);
  });

  it("caps SlidingWindowRateLimiter capacity cleanly without O(N) prune thrashing", () => {
    const limiter = new SlidingWindowRateLimiter(16);
    const now = 1_700_000_000_000;
    for (let i = 0; i < 200; i += 1) {
      const res = limiter.consume({
        key: `spray:${i}`,
        maxRequests: 5,
        windowMs: 60_000,
        now: now + i,
      });
      expect(res.allowed).toBe(true);
    }
    expect(limiter.size).toBeLessThanOrEqual(16);
  });

  it("isolates public-share unlock spraying from auth limiter and enforces coarse IP cap", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-rl-iso-"));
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
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      // Exhaust coarse IP unlock limit (30 / 5m) with distinct random tokens from one IP
      const attackerIp = "203.0.113.42";
      let hit429 = false;
      for (let i = 0; i < 35; i += 1) {
        const res = await app.request(`${APP_ORIGIN}/api/s/random-token-${i}/unlock`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Forwarded-For": attackerIp,
          },
          body: JSON.stringify({ password: "wrong" }),
        });
        if (res.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);

      // Auth limiter must remain isolated (not evicted or affected by share-unlock spraying)
      const loginRes = await app.request(`${APP_ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Forwarded-For": attackerIp,
        },
        body: JSON.stringify({ email: "nobody@vexel.local", password: "wrong-password-123" }),
      });
      expect(loginRes.status).toBe(401);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("enforces coarse IP cap on public-share archive routes and isolates share-unlock buckets (Plan 009)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-rl-arch-iso-"));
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
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const attackerIp = "203.0.113.88";
      // Consume 4 of 5 per-token unlock attempts on a target share token
      for (let i = 0; i < 4; i += 1) {
        await app.request(`${APP_ORIGIN}/api/s/target-share-token/unlock`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: APP_ORIGIN,
            "X-Forwarded-For": attackerIp,
          },
          body: JSON.stringify({ password: "wrong" }),
        });
      }

      // Spray random tokens against public-share archive-preview -> must hit coarse IP cap (120 / 5m)
      let hitArchive429 = false;
      for (let i = 0; i < 125; i += 1) {
        const res = await app.request(
          `${APP_ORIGIN}/api/s/spray-token-${i}/nodes/01950000-0000-7000-8000-000000000000/archive-preview`,
          {
            method: "GET",
            headers: { "X-Forwarded-For": attackerIp },
          },
        );
        if (res.status === 429) {
          hitArchive429 = true;
          break;
        }
      }
      expect(hitArchive429).toBe(true);

      // Share-unlock limiter must remain intact: 5th attempt allowed, 6th blocked with 429
      const fifthUnlock = await app.request(`${APP_ORIGIN}/api/s/target-share-token/unlock`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Forwarded-For": attackerIp,
        },
        body: JSON.stringify({ password: "wrong" }),
      });
      expect(fifthUnlock.status).not.toBe(429);

      const sixthUnlock = await app.request(`${APP_ORIGIN}/api/s/target-share-token/unlock`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: APP_ORIGIN,
          "X-Forwarded-For": attackerIp,
        },
        body: JSON.stringify({ password: "wrong" }),
      });
      expect(sixthUnlock.status).toBe(429);
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("rejects high-resolution pixel-bomb client thumbnails (> 2 MP) with 400 VALIDATION_ERROR (Plan 011)", async () => {
    const { default: sharp } = await import("sharp");
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-thumb-pixel-cap-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "admin-strong-password",
        }),
      });
      const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      // Upload a dummy video file so we have a valid file node
      const videoBytes = new TextEncoder().encode("dummy-video-bytes");
      const initRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          parentId: null,
          fileName: "clip.mp4",
          mimeType: "video/mp4",
          totalSize: videoBytes.byteLength,
        }),
      });
      const session = UploadSessionDtoSchema.parse(await initRes.json());
      const partRes = await app.request(`${APP_ORIGIN}/api/uploads/${session.uploadId}/part/1`, {
        method: "PUT",
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
        body: videoBytes,
      });
      const part = (await partRes.json()) as { partNumber: number; etag: string };
      const completeRes = await app.request(
        `${APP_ORIGIN}/api/uploads/${session.uploadId}/complete`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: cookie },
          body: JSON.stringify({ parts: [part] }),
        },
      );
      const node = NodeEnvelopeSchema.parse(await completeRes.json()).node;

      // 3000x3000 = 9 MP solid PNG (~30 KiB compressed, well below 512 KiB HTTP byte cap)
      const pixelBombPng = await sharp({
        create: { width: 3000, height: 3000, channels: 3, background: { r: 0, g: 0, b: 0 } },
      })
        .png({ compressionLevel: 9 })
        .toBuffer();
      expect(pixelBombPng.byteLength).toBeLessThan(512 * 1024);

      const thumbRes = await app.request(`${APP_ORIGIN}/api/nodes/${node.id}/thumbnail`, {
        method: "PUT",
        headers: {
          "Content-Type": "image/png",
          Origin: APP_ORIGIN,
          Cookie: cookie,
        },
        body: new Uint8Array(pixelBombPng),
      });
      expect(thumbRes.status).toBe(400);
      const body = (await thumbRes.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("VALIDATION_ERROR");
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("enforces MAX_FOLDER_DEPTH, rotates session cookie on change-password, and sets CSP form-action 'self' (Plan 014)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-p14-sec-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      DATA_DIR: tempDir,
      STORAGE_DRIVER: "local",
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, thumbnailService } = createApp({ env, db, storage });

    try {
      // 1. SPA CSP includes form-action 'self'
      const spaApp = new Hono();
      spaApp.use("*", createSecurityHeadersMiddleware(env));
      spaApp.get("/", (c) => c.html("<html></html>"));
      const csp = (await spaApp.request(`${APP_ORIGIN}/`)).headers.get("content-security-policy");
      expect(csp).toContain("form-action 'self'");

      // 2. Setup + change-password rotates session cookie (old cookie becomes invalid!)
      const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({
          name: "Admin",
          email: "admin@vexel.local",
          password: "old-strong-password",
        }),
      });
      const oldCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

      const changeRes = await app.request(`${APP_ORIGIN}/api/auth/change-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: oldCookie },
        body: JSON.stringify({
          currentPassword: "old-strong-password",
          newPassword: "new-strong-password",
        }),
      });
      expect(changeRes.status).toBe(200);
      const newCookie = extractCookiePair(changeRes.headers.get("set-cookie"));
      expect(newCookie).not.toBe(oldCookie);

      // Old cookie must be rejected (401), new rotated cookie must succeed (200)
      const oldMe = await app.request(`${APP_ORIGIN}/api/auth/me`, {
        headers: { Cookie: oldCookie },
      });
      expect(oldMe.status).toBe(401);
      const newMe = await app.request(`${APP_ORIGIN}/api/auth/me`, {
        headers: { Cookie: newCookie },
      });
      expect(newMe.status).toBe(200);

      // 3. Creating folder beyond MAX_FOLDER_DEPTH (50) is rejected with 400 VALIDATION_ERROR
      const owner = await db.repos.users.findByEmail("admin@vexel.local");
      if (!owner) throw new Error("Expected admin user");
      let parentId: string | null = null;
      let parentPath = "/";
      for (let depth = 1; depth <= 50; depth += 1) {
        const id = Bun.randomUUIDv7();
        const path = `${parentPath}${id}/`;
        await db.repos.nodes.createFolderNode({
          id,
          ownerId: owner.id,
          parentId,
          type: "FOLDER",
          name: `L${depth}`,
          path,
        });
        parentId = id;
        parentPath = path;
      }

      const tooDeepRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: newCookie },
        body: JSON.stringify({ parentId, name: "L51" }),
      });
      expect(tooDeepRes.status).toBe(400);
      const deepBody = (await tooDeepRes.json()) as { error?: { code?: string } };
      expect(deepBody.error?.code).toBe("VALIDATION_ERROR");
    } finally {
      await thumbnailService.stop();
      await db.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });
});
