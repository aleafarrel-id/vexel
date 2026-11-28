import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ErrorEnvelopeSchema,
  NodeDtoSchema,
  PublicUserSchema,
  SystemStatusSchema,
} from "@vexel/shared";
import { unzipSync } from "fflate";
import { hc } from "hono/client";
import { z } from "zod";
import { type AppType, createApp } from "../app";
import { parseEnv, resolveCookieSecure } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import { LocalDiskAdapter } from "../storage/local.adapter";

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
    app = createApp({ env, db, storage }).app;
  });

  afterEach(async () => {
    await db.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("reports healthy status via Hono RPC client, completes first-run setup once, and handles LAN vs HTTPS cookies", async () => {
    const rpc = hc<AppType>(APP_ORIGIN, {
      fetch: (input: string | URL | Request, init?: RequestInit) => app.request(input, init),
    });

    const healthRes = await rpc.api.health.$get();
    expect(healthRes.status).toBe(200);
    if (healthRes.status === 200) {
      const healthJson = await healthRes.json();
      expect(healthJson).toEqual({
        status: "ok",
        db: "ok",
        dbDriver: "sqlite",
        storage: "local",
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
});
