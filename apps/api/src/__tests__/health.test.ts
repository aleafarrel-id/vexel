import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ErrorEnvelopeSchema,
  NodeDtoSchema,
  PublicUserSchema,
  SystemStatusSchema,
  SystemStorageStatusSchema,
} from "@vexel/shared";
import { unzipSync } from "fflate";
import { hc } from "hono/client";
import { z } from "zod";
import { type AppType, createApp } from "../app";
import { parseEnv, resolveCookieSecure } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import { LocalDiskAdapter } from "../storage/local.adapter";
import { S3CompatibleAdapter } from "../storage/s3.adapter";

const APP_ORIGIN = "http://localhost:8080";

const AuthUserEnvelopeSchema = z.object({ user: PublicUserSchema });
const NodeEnvelopeSchema = z.object({ node: NodeDtoSchema });

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  const pair = setCookieHeader.split(";")[0];
  if (!pair) throw new Error("Malformed Set-Cookie header");
  return pair;
}

describe("@vexel/api Phase 1 Core Security, Auth, Isolation & Streaming", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;
  let app: ReturnType<typeof createApp>["app"];
  let thumbnailService: ReturnType<typeof createApp>["thumbnailService"];

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-api-test-"));
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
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
    for (let i = 0; i < 10; i += 1) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
        return;
      } catch {
        if (i === 9) return;
        await Bun.sleep(100);
      }
    }
  });

  it("reports healthy status via Hono RPC client, completes first-run setup once, and handles LAN vs HTTPS cookies", async () => {
    const rpc = hc<AppType>(APP_ORIGIN, {
      fetch: (input: string | URL | Request, init?: RequestInit) => app.request(input, init),
    });

    const healthRes = await rpc.api.health.$get();
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(healthRes.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
    if (healthRes.status === 200) {
      const healthJson = await healthRes.json();
      expect(healthJson).toEqual({
        status: "ok",
        db: "ok",
        dbDriver: "sqlite",
        storage: "ok",
        storageDriver: "local",
      });
    }

    const statusRes = await rpc.api.system.status.$get();
    const statusBefore = SystemStatusSchema.parse(await statusRes.json());
    expect(statusBefore.needsSetup).toBe(true);

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({
        name: "Owner Admin",
        email: "owner@vexel.local",
        password: "correct-horse-battery-staple",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setCookie = setupRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("vexel_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).not.toContain("Secure");

    // Second setup attempt must be permanently locked (403)
    const secondSetup = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({
        name: "Intruder",
        email: "intruder@vexel.local",
        password: "intruder-password-123",
      }),
    });
    expect(secondSetup.status).toBe(403);
    const errBody = ErrorEnvelopeSchema.parse(await secondSetup.json());
    expect(errBody.error.code).toBe("SETUP_ALREADY_COMPLETED");

    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://192.168.1.50:8080",
        trustProxy: true,
        forwardedProtoHeader: "https",
      }),
    ).toBe(true);
  });

  it("blocks cross-origin CSRF mutations and rate-limits repeated login attempts", async () => {
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Admin",
        email: "admin@vexel.local",
        password: "strong-admin-password",
      }),
    });
    const adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    // Cross-origin POST with valid session cookie must be rejected with 403 CSRF_ORIGIN_MISMATCH
    const csrfAttempt = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        Origin: "https://evil-attacker.example",
      },
      body: JSON.stringify({ parentId: null, name: "Pwned" }),
    });
    expect(csrfAttempt.status).toBe(403);
    expect(ErrorEnvelopeSchema.parse(await csrfAttempt.json()).error.code).toBe(
      "CSRF_ORIGIN_MISMATCH",
    );

    // Authenticated POST omitting Origin/Referer completely must also be rejected
    const missingOriginAttempt = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
      },
      body: JSON.stringify({ parentId: null, name: "NoOrigin" }),
    });
    expect(missingOriginAttempt.status).toBe(403);

    // Zero-config CasaOS LAN IP same-origin request (Host === Origin) must succeed even when APP_URL is localhost
    const lanOriginAllowed = await app.request("http://192.168.1.50:8080/api/nodes/folder", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "192.168.1.50:8080",
        Origin: "http://192.168.1.50:8080",
        "Sec-Fetch-Site": "same-origin",
        Cookie: adminCookie,
      },
      body: JSON.stringify({ parentId: null, name: "LanFolder" }),
    });
    expect(lanOriginAllowed.status).toBe(201);

    // Stateless cloud production requires explicit APP_SECRET >= 32 chars
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DB_DRIVER: "postgres",
        DATABASE_URL: "postgresql://user:pass@localhost:5432/vexel",
        STORAGE_DRIVER: "s3",
        S3_BUCKET: "vexel-prod",
        S3_ACCESS_KEY_ID: "key",
        S3_SECRET_ACCESS_KEY: "secret",
      }),
    ).toThrow(/APP_SECRET/);

    // Rate limit login endpoint after 10 attempts
    for (let i = 0; i < 10; i += 1) {
      const res = await app.request(`${APP_ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
        body: JSON.stringify({ email: "admin@vexel.local", password: "wrong-password" }),
      });
      expect(res.status).toBe(401);
    }

    const eleventh = await app.request(`${APP_ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({ email: "admin@vexel.local", password: "wrong-password" }),
    });
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get("retry-after")).toBeTruthy();
    expect(ErrorEnvelopeSchema.parse(await eleventh.json()).error.code).toBe("RATE_LIMITED");
  });

  it("enforces strict cross-user isolation, blocks circular moves, prevents SVG XSS, and streams Range & ZIP", async () => {
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Alice",
        email: "alice@vexel.local",
        password: "alice-secure-password",
      }),
    });
    const aliceCookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const aliceUser = AuthUserEnvelopeSchema.parse(await setupRes.json()).user;

    await db.repos.settings.set("registration_mode", "OPEN");

    const bobReg = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Bob",
        email: "bob@vexel.local",
        password: "bob-secure-password",
      }),
    });
    expect(bobReg.status).toBe(201);
    const bobCookie = extractCookiePair(bobReg.headers.get("set-cookie"));

    // Alice creates nested folders: /Docs -> /Docs/Specs
    const docsRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: aliceCookie,
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({ parentId: null, name: "Docs" }),
    });
    expect(docsRes.status).toBe(201);
    const docsFolder = NodeEnvelopeSchema.parse(await docsRes.json()).node;

    const specsRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: aliceCookie,
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({ parentId: docsFolder.id, name: "Specs" }),
    });
    const specsFolder = NodeEnvelopeSchema.parse(await specsRes.json()).node;

    // Moving Docs into its own child Specs must fail (400 INVALID_NODE_MOVE)
    const circularMove = await app.request(`${APP_ORIGIN}/api/nodes/move`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: aliceCookie,
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({
        nodeIds: [docsFolder.id],
        targetParentId: specsFolder.id,
      }),
    });
    expect(circularMove.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await circularMove.json()).error.code).toBe(
      "INVALID_NODE_MOVE",
    );

    // Store an SVG payload and an MP4 video payload in Alice's Specs folder
    const svgId = Bun.randomUUIDv7();
    const svgKey = `blobs/${svgId}`;
    const svgBytes = new TextEncoder().encode("<svg><script>alert(1)</script></svg>");
    await storage.putStream({
      key: svgKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(svgBytes);
          c.close();
        },
      }),
    });
    await db.repos.nodes.insertFileNodeWithQuota({
      id: svgId,
      ownerId: aliceUser.id,
      parentId: specsFolder.id,
      type: "FILE",
      name: "diagram.svg",
      path: `/${docsFolder.id}/${specsFolder.id}/${svgId}/`,
      size: svgBytes.byteLength,
      mimeType: "image/svg+xml",
      storageKey: svgKey,
    });

    const mp4Id = Bun.randomUUIDv7();
    const mp4Key = `blobs/${mp4Id}`;
    const mp4Bytes = new TextEncoder().encode("MP4_HEADER_0123456789_TRAILER");
    await storage.putStream({
      key: mp4Key,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(mp4Bytes);
          c.close();
        },
      }),
    });
    await db.repos.nodes.insertFileNodeWithQuota({
      id: mp4Id,
      ownerId: aliceUser.id,
      parentId: specsFolder.id,
      type: "FILE",
      name: "demo.mp4",
      path: `/${docsFolder.id}/${specsFolder.id}/${mp4Id}/`,
      size: mp4Bytes.byteLength,
      mimeType: "video/mp4",
      storageKey: mp4Key,
    });

    // Horizontal IDOR check: Bob cannot view, rename, trash, delete, or download Alice's nodes
    const bobStealDownload = await app.request(`${APP_ORIGIN}/api/nodes/${mp4Id}/content`, {
      headers: { Cookie: bobCookie },
    });
    expect(bobStealDownload.status).toBe(404);

    const bobStealDelete = await app.request(`${APP_ORIGIN}/api/nodes/permanent`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Cookie: bobCookie,
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({ nodeIds: [docsFolder.id] }),
    });
    expect(bobStealDelete.status).toBe(404);

    // Anti-XSS check: Alice requesting diagram.svg gets forced attachment + CSP sandbox
    const svgContentRes = await app.request(`${APP_ORIGIN}/api/nodes/${svgId}/content`, {
      headers: { Cookie: aliceCookie },
    });
    expect(svgContentRes.status).toBe(200);
    expect(svgContentRes.headers.get("content-disposition")).toStartWith("attachment;");
    expect(svgContentRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(svgContentRes.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );

    // HTTP Range check: Alice seeking demo.mp4 gets 206 Partial Content
    const rangeRes = await app.request(`${APP_ORIGIN}/api/nodes/${mp4Id}/content`, {
      headers: {
        Cookie: aliceCookie,
        Range: "bytes=11-20",
      },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-disposition")).toStartWith("inline;");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 11-20/${mp4Bytes.byteLength}`);
    expect(await rangeRes.text()).toBe("0123456789");

    // Streaming ZIP Archive check: Alice archives top-level Docs folder
    const zipRes = await app.request(`${APP_ORIGIN}/api/nodes/archive`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: aliceCookie,
        Origin: APP_ORIGIN,
      },
      body: JSON.stringify({ nodeIds: [docsFolder.id] }),
    });
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get("content-type")).toBe("application/zip");
    expect(Number(zipRes.headers.get("x-archive-file-count"))).toBe(2);
    expect(Number(zipRes.headers.get("x-archive-estimated-bytes"))).toBeGreaterThan(0);
    const zipBuffer = new Uint8Array(await zipRes.arrayBuffer());
    const extracted = unzipSync(zipBuffer);
    expect(Object.keys(extracted).sort()).toEqual([
      "Docs/Specs/demo.mp4",
      "Docs/Specs/diagram.svg",
    ]);
    expect(new TextDecoder().decode(extracted["Docs/Specs/demo.mp4"])).toBe(
      "MP4_HEADER_0123456789_TRAILER",
    );
  });

  it("issues 302 redirects to signed URLs with anti-XSS disposition when S3_DIRECT_TRANSFER is enabled", async () => {
    const s3Adapter = new S3CompatibleAdapter({
      bucket: "vexel-cloud",
      region: "auto",
      endpoint: "http://minio:9000",
      publicEndpoint: "https://files.vexel.example",
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      forcePathStyle: true,
      directTransfer: true,
      keyPrefix: "tenant-a",
    });

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      COOKIE_SECURE: "auto",
      TRUST_PROXY: "false",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "s3",
      S3_BUCKET: "vexel-cloud",
      S3_ENDPOINT: "http://minio:9000",
      S3_PUBLIC_ENDPOINT: "https://files.vexel.example",
      S3_ACCESS_KEY_ID: "test-access-key",
      S3_SECRET_ACCESS_KEY: "test-secret-key",
      S3_DIRECT_TRANSFER: "true",
    });

    const cloudApp = createApp({ env, db, storage: s3Adapter }).app;

    const setupRes = await cloudApp.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Cloud Admin",
        email: "cloud@vexel.local",
        password: "cloud-secure-password",
      }),
    });
    const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const admin = AuthUserEnvelopeSchema.parse(await setupRes.json()).user;

    const mp4Id = Bun.randomUUIDv7();
    await db.repos.nodes.insertFileNodeWithQuota({
      id: mp4Id,
      ownerId: admin.id,
      parentId: null,
      type: "FILE",
      name: "clip.mp4",
      path: `/${mp4Id}/`,
      size: 128,
      mimeType: "video/mp4",
      storageKey: `blobs/${mp4Id}`,
    });

    const svgId = Bun.randomUUIDv7();
    await db.repos.nodes.insertFileNodeWithQuota({
      id: svgId,
      ownerId: admin.id,
      parentId: null,
      type: "FILE",
      name: "vector.svg",
      path: `/${svgId}/`,
      size: 64,
      mimeType: "image/svg+xml",
      storageKey: `blobs/${svgId}`,
    });

    const mp4Res = await cloudApp.request(`${APP_ORIGIN}/api/nodes/${mp4Id}/content`, {
      headers: { Cookie: cookie },
    });
    expect(mp4Res.status).toBe(302);
    expect(mp4Res.headers.get("cache-control")).toBe("private, no-store");
    const mp4Loc = new URL(mp4Res.headers.get("location") ?? "");
    expect(mp4Loc.origin).toBe("https://files.vexel.example");
    expect(mp4Loc.pathname).toContain(`/vexel-cloud/tenant-a/blobs/${mp4Id}`);
    expect(mp4Loc.searchParams.get("response-content-disposition")).toStartWith("inline;");

    const svgRes = await cloudApp.request(`${APP_ORIGIN}/api/nodes/${svgId}/content`, {
      headers: { Cookie: cookie },
    });
    expect(svgRes.status).toBe(302);
    const svgLoc = new URL(svgRes.headers.get("location") ?? "");
    expect(svgLoc.origin).toBe("https://files.vexel.example");
    expect(svgLoc.searchParams.get("response-content-disposition")).toStartWith("attachment;");
  });

  it("supports profile update, self-service password rotation revoking other sessions, and emptying trash", async () => {
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Original Name",
        email: "user@vexel.local",
        password: "initial-strong-password",
      }),
    });
    expect(setupRes.status).toBe(201);
    const primaryCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    // Log in from a second device
    const login2Res = await app.request(`${APP_ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        email: "user@vexel.local",
        password: "initial-strong-password",
      }),
    });
    expect(login2Res.status).toBe(200);
    const secondaryCookie = extractCookiePair(login2Res.headers.get("set-cookie"));

    // Update display name
    const profileRes = await app.request(`${APP_ORIGIN}/api/auth/profile`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: primaryCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ name: "Updated Display Name" }),
    });
    expect(profileRes.status).toBe(200);
    expect(AuthUserEnvelopeSchema.parse(await profileRes.json()).user.name).toBe(
      "Updated Display Name",
    );

    // Wrong current password rejected
    const badPwdRes = await app.request(`${APP_ORIGIN}/api/auth/change-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: primaryCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        currentPassword: "wrong-password",
        newPassword: "rotated-strong-password",
      }),
    });
    expect(badPwdRes.status).toBe(401);

    // Valid password change rotates the current session cookie & revokes both old primary and secondary sessions
    const changePwdRes = await app.request(`${APP_ORIGIN}/api/auth/change-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: primaryCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({
        currentPassword: "initial-strong-password",
        newPassword: "rotated-strong-password",
      }),
    });
    expect(changePwdRes.status).toBe(200);
    const rotatedCookie = extractCookiePair(changePwdRes.headers.get("set-cookie"));
    expect(rotatedCookie).not.toBe(primaryCookie);

    expect(
      (await app.request(`${APP_ORIGIN}/api/auth/me`, { headers: { Cookie: rotatedCookie } }))
        .status,
    ).toBe(200);
    expect(
      (await app.request(`${APP_ORIGIN}/api/auth/me`, { headers: { Cookie: primaryCookie } }))
        .status,
    ).toBe(401);
    expect(
      (await app.request(`${APP_ORIGIN}/api/auth/me`, { headers: { Cookie: secondaryCookie } }))
        .status,
    ).toBe(401);

    // Empty Trash permanently deletes trashed blobs and leaves active files untouched
    const me = AuthUserEnvelopeSchema.parse(
      await (
        await app.request(`${APP_ORIGIN}/api/auth/me`, { headers: { Cookie: rotatedCookie } })
      ).json(),
    ).user;

    const keepId = Bun.randomUUIDv7();
    const trashId = Bun.randomUUIDv7();
    for (const [id, name, content] of [
      [keepId, "keep.txt", "ACTIVE"],
      [trashId, "discard.txt", "TRASH_BYTES"],
    ] as const) {
      const data = new TextEncoder().encode(content);
      await storage.putStream({
        key: `blobs/${id}`,
        stream: new ReadableStream({
          start(c) {
            c.enqueue(data);
            c.close();
          },
        }),
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id,
        ownerId: me.id,
        parentId: null,
        type: "FILE",
        name,
        path: `/${id}/`,
        size: data.byteLength,
        storageKey: `blobs/${id}`,
      });
    }

    const trashRes = await app.request(`${APP_ORIGIN}/api/nodes/trash`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rotatedCookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeIds: [trashId] }),
    });
    expect(trashRes.status).toBe(200);

    const emptyRes = await app.request(`${APP_ORIGIN}/api/nodes/trash/empty`, {
      method: "DELETE",
      headers: { Cookie: rotatedCookie, Origin: APP_ORIGIN },
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ deletedCount: 1, freedBytes: 11 });
    expect(await storage.stat(`blobs/${trashId}`)).toBeNull();
    expect(await storage.stat(`blobs/${keepId}`)).not.toBeNull();
    expect((await db.repos.users.findById(me.id))?.storageUsed).toBe(6);
  });

  it("exposes local disk space only to authenticated admin or unlimited accounts", async () => {
    // Unauthenticated callers must never receive host disk geometry.
    const unauthRes = await app.request(`${APP_ORIGIN}/api/system/storage`);
    expect(unauthRes.status).toBe(401);

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Owner Admin",
        email: "owner@vexel.local",
        password: "correct-horse-battery-staple",
      }),
    });
    expect(setupRes.status).toBe(201);
    const adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));

    const adminStorageRes = await app.request(`${APP_ORIGIN}/api/system/storage`, {
      headers: { Cookie: adminCookie },
    });
    expect(adminStorageRes.status).toBe(200);
    const adminStorage = SystemStorageStatusSchema.parse(await adminStorageRes.json());
    expect(adminStorage.driver).toBe("local");
    expect(adminStorage.disk).not.toBeNull();
    if (adminStorage.disk) {
      expect(adminStorage.disk.totalBytes).toBeGreaterThan(0);
      expect(adminStorage.disk.availableBytes).toBeLessThanOrEqual(adminStorage.disk.totalBytes);
      expect(adminStorage.disk.usedBytes).toBe(
        adminStorage.disk.totalBytes - adminStorage.disk.availableBytes,
      );
    }

    // Standard quota-limited user must not receive host disk geometry.
    await db.repos.settings.set("registration_mode", "OPEN");
    const regRes = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Quota User",
        email: "quota@vexel.local",
        password: "user-password-1234",
      }),
    });
    expect(regRes.status).toBe(201);
    const userCookie = extractCookiePair(regRes.headers.get("set-cookie"));

    const userStorageRes = await app.request(`${APP_ORIGIN}/api/system/storage`, {
      headers: { Cookie: userCookie },
    });
    expect(userStorageRes.status).toBe(200);
    const userStorage = SystemStorageStatusSchema.parse(await userStorageRes.json());
    expect(userStorage).toEqual({
      driver: "local",
      disk: null,
      planCapacityBytes: null,
      workspaceStorageUsed: null,
    });

    // S3 object storage has no local filesystem capacity.
    const s3Adapter = new S3CompatibleAdapter({
      bucket: "test-bucket",
      region: "us-east-1",
      endpoint: "http://127.0.0.1:9000",
      accessKeyId: "test",
      secretAccessKey: "test",
      forcePathStyle: true,
      directTransfer: true,
    });
    expect(await s3Adapter.getDiskSpace()).toBeNull();
  });

  it("copies files and folders recursively, auto-disambiguates names, blocks circular copies, and enforces quota", async () => {
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Copy Tester",
        email: "copy@vexel.local",
        password: "copy-secure-password",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const user = AuthUserEnvelopeSchema.parse(await setupRes.json()).user;

    // Create /Projects and /Archive
    const projectsRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ parentId: null, name: "Projects" }),
    });
    const projects = NodeEnvelopeSchema.parse(await projectsRes.json()).node;

    const archiveRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ parentId: null, name: "Archive" }),
    });
    const archive = NodeEnvelopeSchema.parse(await archiveRes.json()).node;

    // Store a file inside /Projects
    const fileId = Bun.randomUUIDv7();
    const fileKey = `blobs/${fileId}`;
    const payload = new TextEncoder().encode("hello vexel copy");
    await storage.putStream({
      key: fileKey,
      stream: new ReadableStream({
        start(c) {
          c.enqueue(payload);
          c.close();
        },
      }),
    });
    await db.repos.nodes.insertFileNodeWithQuota({
      id: fileId,
      ownerId: user.id,
      parentId: projects.id,
      type: "FILE",
      name: "notes.txt",
      path: `/${projects.id}/${fileId}/`,
      size: payload.byteLength,
      mimeType: "text/plain",
      storageKey: fileKey,
    });

    // 1) Copying a file into the same folder auto-renames to "notes (copy).txt"
    const sameFolderCopyRes = await app.request(`${APP_ORIGIN}/api/nodes/copy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeIds: [fileId], targetParentId: projects.id }),
    });
    expect(sameFolderCopyRes.status).toBe(201);
    const sameFolderCopyBody = (await sameFolderCopyRes.json()) as {
      copiedCount: number;
      nodes: Array<{ id: string; name: string; size: number }>;
    };
    expect(sameFolderCopyBody.copiedCount).toBe(1);
    expect(sameFolderCopyBody.nodes[0]?.name).toBe("notes (copy).txt");
    expect(sameFolderCopyBody.nodes[0]?.id).not.toBe(fileId);

    // Verify copied file content is readable from its own blob
    const copiedContentRes = await app.request(
      `${APP_ORIGIN}/api/nodes/${sameFolderCopyBody.nodes[0]?.id}/content?proxy=1`,
      { headers: { Cookie: cookie } },
    );
    expect(copiedContentRes.status).toBe(200);
    expect(await copiedContentRes.text()).toBe("hello vexel copy");

    // 2) Copying a folder into itself must fail with 400 INVALID_NODE_MOVE
    const circularCopyRes = await app.request(`${APP_ORIGIN}/api/nodes/copy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeIds: [projects.id], targetParentId: projects.id }),
    });
    expect(circularCopyRes.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await circularCopyRes.json()).error.code).toBe(
      "INVALID_NODE_MOVE",
    );

    // 3) Copying /Projects into /Archive recursively copies its 2 files
    const folderCopyRes = await app.request(`${APP_ORIGIN}/api/nodes/copy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeIds: [projects.id], targetParentId: archive.id }),
    });
    expect(folderCopyRes.status).toBe(201);
    const folderCopyBody = (await folderCopyRes.json()) as {
      copiedCount: number;
      nodes: Array<{ id: string; name: string }>;
    };
    expect(folderCopyBody.copiedCount).toBe(1);
    const copiedProjectsId = folderCopyBody.nodes[0]?.id;
    expect(copiedProjectsId).toBeTruthy();

    const listCopiedRes = await app.request(
      `${APP_ORIGIN}/api/nodes?parentId=${copiedProjectsId}`,
      { headers: { Cookie: cookie } },
    );
    expect(listCopiedRes.status).toBe(200);
    const listCopiedBody = (await listCopiedRes.json()) as { items: Array<{ name: string }> };
    expect(listCopiedBody.items.map((item) => item.name).sort()).toEqual([
      "notes (copy).txt",
      "notes.txt",
    ]);

    // 4) Enforce storage quota on copy (413 QUOTA_EXCEEDED)
    const quotaUpdateRes = await app.request(`${APP_ORIGIN}/api/admin/users/${user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ storageQuota: payload.byteLength * 4 }),
    });
    expect(quotaUpdateRes.status).toBe(200);
    const quotaFailRes = await app.request(`${APP_ORIGIN}/api/nodes/copy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_ORIGIN },
      body: JSON.stringify({ nodeIds: [fileId], targetParentId: archive.id }),
    });
    expect(quotaFailRes.status).toBe(413);
    expect(ErrorEnvelopeSchema.parse(await quotaFailRes.json()).error.code).toBe("QUOTA_EXCEEDED");
  });
});
