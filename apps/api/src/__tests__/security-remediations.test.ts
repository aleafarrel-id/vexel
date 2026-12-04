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
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../db";
import { LocalDiskAdapter } from "../storage/local.adapter";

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
