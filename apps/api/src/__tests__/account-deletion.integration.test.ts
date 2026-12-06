import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ErrorEnvelopeSchema,
  NodeDtoSchema,
  PublicUserSchema,
  ShareDtoSchema,
} from "@vexel/shared";
import { z } from "zod";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";
const AuthUserEnvelopeSchema = z.object({ user: PublicUserSchema });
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

describe("Account Deletion & Danger Zone Security Integration", () => {
  let tempDir: string;
  let db: DatabaseContext;
  let storage: LocalDiskAdapter;
  let app: ReturnType<typeof createApp>["app"];
  let stopBackground: () => Promise<void>;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-delete-account-"));
    const env = parseEnv({
      NODE_ENV: "test",
      PORT: "8080",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      COOKIE_SECURE: "false",
    });
    db = await initializeDatabase(env);
    storage = new LocalDiskAdapter(join(tempDir, "storage"));
    const created = createApp({ env, db, storage });
    app = created.app;
    stopBackground = async () => {
      created.housekeepingJob.stop();
      await created.thumbnailService.stop();
    };
  });

  afterEach(async () => {
    await stopBackground();
    await db.close();
    Bun.gc(true);
    await removeWithRetry(tempDir);
  });

  async function req(
    path: string,
    init: {
      method?: string;
      cookie?: string;
      json?: unknown;
      origin?: string;
      ip?: string;
    } = {},
  ): Promise<Response> {
    const headers = new Headers();
    if (init.cookie) headers.set("Cookie", init.cookie);
    if (init.origin !== undefined) {
      if (init.origin) headers.set("Origin", init.origin);
    } else if (init.method && init.method !== "GET" && init.method !== "HEAD") {
      headers.set("Origin", APP_ORIGIN);
    }
    if (init.ip) headers.set("X-Forwarded-For", init.ip);
    let body: string | undefined;
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(init.json);
    }
    return app.request(path, {
      method: init.method ?? "GET",
      headers,
      body,
    });
  }

  async function setupAdminAndMember() {
    const setupRes = await req("/api/setup", {
      method: "POST",
      json: {
        name: "Root Admin",
        email: "admin@vexel.test",
        password: "AdminPassword123!",
      },
    });
    expect(setupRes.status).toBe(201);
    const adminCookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const { user: admin } = AuthUserEnvelopeSchema.parse(await setupRes.json());

    // Open registration for test user creation
    const settingsRes = await req("/api/admin/settings", {
      method: "PATCH",
      cookie: adminCookie,
      json: { registrationMode: "OPEN" },
    });
    expect(settingsRes.status).toBe(200);

    const regRes = await req("/api/auth/register", {
      method: "POST",
      json: {
        name: "Regular Member",
        email: "member@vexel.test",
        password: "MemberPassword123!",
      },
    });
    expect(regRes.status).toBe(201);
    const memberCookie = extractCookiePair(regRes.headers.get("set-cookie"));
    const { user: member } = AuthUserEnvelopeSchema.parse(await regRes.json());

    return { admin, adminCookie, member, memberCookie };
  }

  async function uploadSmallFile(cookie: string, fileName: string, text: string) {
    const bytes = new TextEncoder().encode(text);
    const initRes = await req("/api/uploads/init", {
      method: "POST",
      cookie,
      json: {
        parentId: null,
        fileName,
        mimeType: "text/plain",
        totalSize: bytes.byteLength,
      },
    });
    expect(initRes.status).toBe(201);
    const initBody = (await initRes.json()) as { uploadId: string };

    const partRes = await app.request(`/api/uploads/${initBody.uploadId}/part/1`, {
      method: "PUT",
      headers: {
        Cookie: cookie,
        Origin: APP_ORIGIN,
        "Content-Type": "application/octet-stream",
      },
      body: bytes,
    });
    expect(partRes.status).toBe(200);
    const partBody = (await partRes.json()) as { partNumber: number; etag: string };

    const completeRes = await req(`/api/uploads/${initBody.uploadId}/complete`, {
      method: "POST",
      cookie,
      json: { parts: [partBody] },
    });
    expect(completeRes.status).toBe(201);
    const { node } = NodeEnvelopeSchema.parse(await completeRes.json());
    const dbNode = await db.repos.nodes.findById(node.id);
    if (!dbNode?.storageKey) throw new Error("Missing storageKey for uploaded file");
    return { node, storageKey: dbNode.storageKey };
  }

  it("enforces password, email confirmation, anti-lockout, and full blob/share cleanup on self-delete", async () => {
    const { admin, adminCookie, member, memberCookie } = await setupAdminAndMember();

    // Unauthenticated self-delete is rejected
    const unauthRes = await req("/api/auth/me", {
      method: "DELETE",
      json: { currentPassword: "MemberPassword123!", confirmEmail: member.email },
    });
    expect(unauthRes.status).toBe(401);

    // Sole active admin CANNOT delete themselves (anti-lockout)
    const soleAdminRes = await req("/api/auth/me", {
      method: "DELETE",
      cookie: adminCookie,
      json: { currentPassword: "AdminPassword123!", confirmEmail: admin.email },
    });
    expect(soleAdminRes.status).toBe(400);
    const soleAdminErr = ErrorEnvelopeSchema.parse(await soleAdminRes.json());
    expect(soleAdminErr.error.code).toBe("VALIDATION_ERROR");

    // Member uploads a file and creates a public share link
    const { node, storageKey } = await uploadSmallFile(
      memberCookie,
      "secret-note.txt",
      "confidential content",
    );
    expect(await storage.stat(storageKey)).not.toBeNull();

    const shareRes = await req("/api/shares", {
      method: "POST",
      cookie: memberCookie,
      json: { nodeId: node.id, permission: "VIEWER", allowDownload: true },
    });
    expect(shareRes.status).toBe(201);
    const { share } = ShareEnvelopeSchema.parse(await shareRes.json());

    // Mismatched confirmation email is rejected
    const wrongEmailRes = await req("/api/auth/me", {
      method: "DELETE",
      cookie: memberCookie,
      json: { currentPassword: "MemberPassword123!", confirmEmail: "wrong@vexel.test" },
    });
    expect(wrongEmailRes.status).toBe(400);

    // Wrong current password is rejected
    const wrongPassRes = await req("/api/auth/me", {
      method: "DELETE",
      cookie: memberCookie,
      json: { currentPassword: "WrongPassword999!", confirmEmail: member.email },
    });
    expect(wrongPassRes.status).toBe(401);

    // Valid self-deletion succeeds, clears cookie, revokes session, purges blob & share
    const deleteRes = await req("/api/auth/me", {
      method: "DELETE",
      cookie: memberCookie,
      json: { currentPassword: "MemberPassword123!", confirmEmail: member.email },
    });
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.headers.get("set-cookie")).toContain("Max-Age=0");

    // Old session is immediately invalid
    const meAfterRes = await req("/api/auth/me", { cookie: memberCookie });
    expect(meAfterRes.status).toBe(401);

    // Physical blob is purged from disk storage
    expect(await storage.stat(storageKey)).toBeNull();

    // Public share link is immediately gone
    const shareAfterRes = await req(`/api/s/${share.token}`);
    expect(shareAfterRes.status).toBe(404);
  });

  it("enforces admin RBAC, email confirmation, self-delete redirect, and allows admin self-delete when another admin exists", async () => {
    const { admin, adminCookie, member, memberCookie } = await setupAdminAndMember();

    // Regular member CANNOT call admin delete endpoint (403 RBAC)
    const memberDeleteRes = await req(`/api/admin/users/${admin.id}`, {
      method: "DELETE",
      cookie: memberCookie,
      json: { confirmEmail: admin.email },
    });
    expect(memberDeleteRes.status).toBe(403);

    // Admin CANNOT delete themselves through /api/admin/users/:id (must use password-verified /api/auth/me)
    const adminSelfViaAdminRoute = await req(`/api/admin/users/${admin.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      json: { confirmEmail: admin.email },
    });
    expect(adminSelfViaAdminRoute.status).toBe(400);

    // Admin deleting member with mismatched confirmation email is rejected
    const badConfirmRes = await req(`/api/admin/users/${member.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      json: { confirmEmail: "someone-else@vexel.test" },
    });
    expect(badConfirmRes.status).toBe(400);

    // Member uploads a file, then admin deletes member
    const { storageKey } = await uploadSmallFile(memberCookie, "member-doc.txt", "hello");
    expect(await storage.stat(storageKey)).not.toBeNull();

    const adminDeleteMemberRes = await req(`/api/admin/users/${member.id}`, {
      method: "DELETE",
      cookie: adminCookie,
      json: { confirmEmail: member.email },
    });
    expect(adminDeleteMemberRes.status).toBe(200);
    expect(await storage.stat(storageKey)).toBeNull();
    expect((await req("/api/auth/me", { cookie: memberCookie })).status).toBe(401);

    // Register a second user and promote them to ADMIN, then original admin CAN self-delete
    const reg2Res = await req("/api/auth/register", {
      method: "POST",
      json: {
        name: "Second Admin",
        email: "admin2@vexel.test",
        password: "Admin2Password123!",
      },
    });
    expect(reg2Res.status).toBe(201);
    const admin2Cookie = extractCookiePair(reg2Res.headers.get("set-cookie"));
    const { user: admin2 } = AuthUserEnvelopeSchema.parse(await reg2Res.json());

    const promoteRes = await req(`/api/admin/users/${admin2.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      json: { role: "ADMIN" },
    });
    expect(promoteRes.status).toBe(200);

    // Now original admin can delete their own account safely
    const selfDeleteAdminRes = await req("/api/auth/me", {
      method: "DELETE",
      cookie: adminCookie,
      json: { currentPassword: "AdminPassword123!", confirmEmail: admin.email },
    });
    expect(selfDeleteAdminRes.status).toBe(200);

    // Remaining admin still has full access
    const remainingAdminMe = await req("/api/auth/me", { cookie: admin2Cookie });
    expect(remainingAdminMe.status).toBe(200);
  });

  it("rate-limits repeated failed self-deletion attempts", async () => {
    const { member, memberCookie } = await setupAdminAndMember();

    for (let i = 0; i < 5; i += 1) {
      const res = await req("/api/auth/me", {
        method: "DELETE",
        cookie: memberCookie,
        json: { currentPassword: "BadPassword123!", confirmEmail: member.email },
      });
      expect(res.status).toBe(401);
    }

    const throttled = await req("/api/auth/me", {
      method: "DELETE",
      cookie: memberCookie,
      json: { currentPassword: "MemberPassword123!", confirmEmail: member.email },
    });
    expect(throttled.status).toBe(429);
  });
});
