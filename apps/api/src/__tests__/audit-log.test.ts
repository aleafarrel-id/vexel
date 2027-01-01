import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { initializeDatabase } from "../db";
import { LocalDiskAdapter } from "../storage/local.adapter";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface CapturedAuditRecord {
  readonly level: "info" | "warn" | "error";
  readonly payload: Record<string, unknown>;
  readonly message: string;
}

function createAuditSpyLogger(): {
  readonly logger: Logger;
  readonly records: CapturedAuditRecord[];
} {
  const records: CapturedAuditRecord[] = [];
  const capture = (level: "info" | "warn" | "error") => (objOrMsg: unknown, maybeMsg?: string) => {
    if (
      objOrMsg &&
      typeof objOrMsg === "object" &&
      (objOrMsg as Record<string, unknown>).audit === true
    ) {
      records.push({
        level,
        payload: objOrMsg as Record<string, unknown>,
        message: maybeMsg ?? "",
      });
    }
  };

  const spy = {
    info: capture("info"),
    warn: capture("warn"),
    error: capture("error"),
    debug: () => undefined,
    trace: () => undefined,
    fatal: capture("error"),
    child: () => spy,
  } as unknown as Logger;

  return { logger: spy, records };
}

describe("Lightweight Structured Security & Mutation Audit Logging", () => {
  it("emits audit:true events for auth, destructive node ops, shares, and guest EDITOR without leaking secrets or logging reads", async () => {
    const dataDir = makeTempDir("vexel-audit-");
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: "http://localhost:8080",
      APP_SECRET: "a".repeat(64),
      DB_DRIVER: "sqlite",
      SQLITE_PATH: ":memory:",
      DATA_DIR: dataDir,
    });
    const db = await initializeDatabase(env);
    const storage = new LocalDiskAdapter(dataDir);
    const { logger, records } = createAuditSpyLogger();

    try {
      const { app } = createApp({ env, db, storage, logger });
      const secretPassword = "SuperSecretPassword123!";
      const sharePassword = "ShareSecretPassword99!";

      // 1. Setup first admin
      const setupRes = await app.request("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
        body: JSON.stringify({
          email: "admin@audit.test",
          password: secretPassword,
          name: "Audit Admin",
        }),
      });
      expect(setupRes.status).toBe(201);
      const cookie = setupRes.headers.get("set-cookie")?.split(";")[0] ?? "";
      const { user } = (await setupRes.json()) as { user: { id: string } };

      // 2. Failed login (warn) + Successful login (info)
      const badLogin = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
        body: JSON.stringify({ email: "admin@audit.test", password: "WrongPassword99!" }),
      });
      expect(badLogin.status).toBe(401);

      const goodLogin = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
        body: JSON.stringify({ email: "admin@audit.test", password: secretPassword }),
      });
      expect(goodLogin.status).toBe(200);

      // 3. Read hot path emits ZERO audit events
      const countBeforeRead = records.length;
      const listRes = await app.request("/api/nodes", { headers: { Cookie: cookie } });
      expect(listRes.status).toBe(200);
      expect(records.length).toBe(countBeforeRead);

      // 4. Create folder -> Trash -> Restore -> Trash -> Permanent delete
      const folderRes = await app.request("/api/nodes/folder", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({ parentId: null, name: "SharedRoot" }),
      });
      expect(folderRes.status).toBe(201);
      const { node: rootFolder } = (await folderRes.json()) as { node: { id: string } };

      const trashRes = await app.request("/api/nodes/trash", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({ nodeIds: [rootFolder.id] }),
      });
      expect(trashRes.status).toBe(200);

      const restoreRes = await app.request("/api/nodes/restore", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({ nodeIds: [rootFolder.id] }),
      });
      expect(restoreRes.status).toBe(200);

      // 5. Create password-protected EDITOR share -> failed unlock -> unlock -> guest folder + delete -> revoke
      const shareRes = await app.request("/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({
          nodeId: rootFolder.id,
          permission: "EDITOR",
          allowDownload: true,
          password: sharePassword,
        }),
      });
      expect(shareRes.status).toBe(201);
      const { share } = (await shareRes.json()) as { share: { id: string; token: string } };

      const badUnlock = await app.request(`/api/s/${share.token}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
        body: JSON.stringify({ password: "WrongSharePassword!" }),
      });
      expect(badUnlock.status).toBe(401);

      const okUnlock = await app.request(`/api/s/${share.token}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
        body: JSON.stringify({ password: sharePassword }),
      });
      expect(okUnlock.status).toBe(200);
      const unlockCookie = okUnlock.headers.get("set-cookie")?.split(";")[0] ?? "";

      const guestFolderRes = await app.request(`/api/s/${share.token}/folder`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: unlockCookie,
        },
        body: JSON.stringify({ name: "GuestSub", parentId: null }),
      });
      expect(guestFolderRes.status).toBe(201);
      const { node: guestFolder } = (await guestFolderRes.json()) as { node: { id: string } };

      const guestDelRes = await app.request(`/api/s/${share.token}/nodes/${guestFolder.id}`, {
        method: "DELETE",
        headers: { Origin: "http://localhost:8080", Cookie: unlockCookie },
      });
      expect(guestDelRes.status).toBe(200);

      const revokeRes = await app.request(`/api/shares/${share.id}`, {
        method: "DELETE",
        headers: { Origin: "http://localhost:8080", Cookie: cookie },
      });
      expect(revokeRes.status).toBe(200);

      // 6. Admin issues password reset link -> anonymous caller consumes it -> targetId must be attributed
      const resetLinkRes = await app.request(`/api/admin/users/${user.id}/reset-link`, {
        method: "POST",
        headers: { Origin: "http://localhost:8080", Cookie: cookie },
      });
      expect(resetLinkRes.status).toBe(201);
      const { resetUrl } = (await resetLinkRes.json()) as { resetUrl: string };
      const resetToken = new URL(resetUrl).searchParams.get("token") ?? "";
      expect(resetToken.length).toBeGreaterThan(10);

      const newResetPassword = "BrandNewResetPassword99!";
      const resetRes = await app.request("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
        body: JSON.stringify({ token: resetToken, newPassword: newResetPassword }),
      });
      expect(resetRes.status).toBe(200);

      // Verify all expected audit actions were emitted with proper structure
      const actions = records.map((r) => r.payload.action);
      expect(actions).toEqual([
        "auth.setup",
        "auth.login.failed",
        "auth.login.success",
        "node.trashed",
        "node.restored",
        "share.created",
        "share.unlock.failed",
        "share.guest.folder_created",
        "share.guest.node_deleted",
        "share.revoked",
        "admin.password_reset_issued",
        "auth.password_reset",
      ]);

      // Verify warn level for security failures
      const loginFail = records.find((r) => r.payload.action === "auth.login.failed");
      const unlockFail = records.find((r) => r.payload.action === "share.unlock.failed");
      expect(loginFail?.level).toBe("warn");
      expect(unlockFail?.level).toBe("warn");

      // Verify password reset links anonymous caller to targetId without leaking token/password
      const resetIssuedAudit = records.find(
        (r) => r.payload.action === "admin.password_reset_issued",
      );
      const resetAudit = records.find((r) => r.payload.action === "auth.password_reset");
      expect(resetIssuedAudit?.payload.targetId).toBe(user.id);
      expect(resetAudit?.payload.actorType).toBe("anonymous");
      expect(resetAudit?.payload.actorId).toBeUndefined();
      expect(resetAudit?.payload.targetId).toBe(user.id);
      expect(resetAudit?.payload.requestId).toBeString();

      // Verify guest deletion links opaque shareId + targetId + ownerId
      const guestDelAudit = records.find((r) => r.payload.action === "share.guest.node_deleted");
      expect(guestDelAudit?.payload.actorType).toBe("guest");
      expect(guestDelAudit?.payload.shareId).toBe(share.id);
      expect(guestDelAudit?.payload.targetId).toBe(guestFolder.id);
      expect(guestDelAudit?.payload.requestId).toBeString();
      expect((guestDelAudit?.payload.meta as Record<string, unknown>)?.ownerId).toBe(user.id);

      // Secret redaction invariant: NO audit record may ever contain raw passwords or raw share/reset tokens!
      const serialized = JSON.stringify(records);
      expect(serialized).not.toContain(secretPassword);
      expect(serialized).not.toContain(sharePassword);
      expect(serialized).not.toContain(newResetPassword);
      expect(serialized).not.toContain("WrongPassword99!");
      expect(serialized).not.toContain("WrongSharePassword!");
      expect(serialized).not.toContain(share.token);
      expect(serialized).not.toContain(resetToken);
    } finally {
      await db.close();
    }
  });
});
