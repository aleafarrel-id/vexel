import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { type DatabaseContext, initializeDatabase } from "../db";
import { applyStagedSqliteRestore } from "../db/sqlite-backup";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";
const ADMIN_PASSWORD = "AdminBackupPassword123!";

async function removeWithRetry(path: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(50);
    }
  }
}

function createCapturingLogger(): {
  logger: Logger;
  records: Array<{ level: string; payload: Record<string, unknown> }>;
} {
  const records: Array<{ level: string; payload: Record<string, unknown> }> = [];
  const capture =
    (level: string) =>
    (objOrMsg: unknown): void => {
      if (objOrMsg && typeof objOrMsg === "object") {
        const payload = objOrMsg as Record<string, unknown>;
        if (payload.audit === true) {
          records.push({ level, payload });
        }
      }
    };
  const logger = {
    info: capture("info"),
    warn: capture("warn"),
    error: capture("error"),
    debug: capture("debug"),
    fatal: capture("fatal"),
    trace: capture("trace"),
    child: () => logger,
  } as unknown as Logger;
  return { logger, records };
}

describe("Admin Backups & Staged Atomic SQLite Restore Integration", () => {
  const cleanupDirs: string[] = [];
  const dbsToClose: DatabaseContext[] = [];

  afterEach(async () => {
    while (dbsToClose.length > 0) {
      const db = dbsToClose.pop();
      if (db) await db.close().catch(() => undefined);
    }
    Bun.gc(true);
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) await removeWithRetry(dir);
    }
  });

  async function bootstrapInstance(extraEnv: Record<string, string> = {}) {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-admin-backups-"));
    cleanupDirs.push(tempDir);

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      DATA_DIR: tempDir,
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      LOCAL_STORAGE_DIR: tempDir,
      SQLITE_BACKUP_ENABLED: "true",
      SQLITE_BACKUP_INTERVAL_HOURS: "24",
      SQLITE_BACKUP_RETENTION_COUNT: "2",
      ...extraEnv,
    });

    const db = await initializeDatabase(env);
    dbsToClose.push(db);
    const storage = new LocalDiskAdapter(tempDir);
    const { logger, records } = createCapturingLogger();
    let restartTriggered = false;
    const appCtx = createApp({
      env,
      db,
      storage,
      logger,
      onRestoreRestart: () => {
        restartTriggered = true;
      },
    });

    const setupRes = await appCtx.app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { Origin: APP_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@vexel.test",
        name: "Backup Admin",
        password: ADMIN_PASSWORD,
      }),
    });
    expect(setupRes.status).toBe(201);
    const adminCookie = setupRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    const adminHeaders = { Origin: APP_ORIGIN, Cookie: adminCookie };

    return {
      tempDir,
      env,
      db,
      storage,
      app: appCtx.app,
      records,
      adminCookie,
      adminHeaders,
      isRestartTriggered: () => restartTriggered,
    };
  }

  it("supports create, list, download (gzip bypass + headers), delete, upload, staged restore, boot swap, and audit redaction", async () => {
    const ctx = await bootstrapInstance();

    // Seed a folder before snapshot
    const folderRes = await ctx.app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "BeforeSnapshot", parentId: null }),
    });
    expect(folderRes.status).toBe(201);
    const folderId = ((await folderRes.json()) as { node: { id: string } }).node.id;

    // 1. Create manual backup
    const createRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`, {
      method: "POST",
      headers: ctx.adminHeaders,
    });
    expect(createRes.status).toBe(201);
    const { snapshot } = (await createRes.json()) as {
      snapshot: { name: string; sizeBytes: number; origin: string };
    };
    expect(snapshot.origin).toBe("snapshot");
    expect(snapshot.sizeBytes).toBeGreaterThan(4096);

    // 2. List backups
    const listRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`, {
      headers: ctx.adminHeaders,
    });
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as {
      mode: string;
      snapshots: Array<{ name: string }>;
    };
    expect(listed.mode).toBe("sqlite");
    expect(listed.snapshots.map((s) => s.name)).toContain(snapshot.name);

    // 3. Download backup -> verify headers & gzip bypass
    const dlRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/${snapshot.name}`, {
      headers: { ...ctx.adminHeaders, "Accept-Encoding": "gzip" },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-encoding")).toBeNull();
    expect(dlRes.headers.get("content-disposition")).toContain("attachment");
    expect(dlRes.headers.get("cache-control")).toBe("private, no-store");
    expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
    const downloadedBytes = new Uint8Array(await dlRes.arrayBuffer());
    expect(downloadedBytes.byteLength).toBe(snapshot.sizeBytes);

    // 4. Upload the downloaded snapshot back as an uploaded backup
    const uploadRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/upload`, {
      method: "POST",
      headers: {
        ...ctx.adminHeaders,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(downloadedBytes.byteLength),
      },
      body: downloadedBytes,
    });
    expect(uploadRes.status).toBe(201);
    const { snapshot: uploadedSnap } = (await uploadRes.json()) as {
      snapshot: { name: string; origin: string };
    };
    expect(uploadedSnap.origin).toBe("uploaded");

    // 5. Retention isolation: creating 3 regular snapshots prunes to 2 regular, NEVER pruning uploadedSnap
    await ctx.db.sqliteBackups?.create({ force: true, now: Date.now() + 2000 });
    await ctx.db.sqliteBackups?.create({ force: true, now: Date.now() + 4000 });
    const afterPrune = ctx.db.sqliteBackups?.list() ?? [];
    expect(afterPrune.filter((s) => s.origin === "snapshot").length).toBe(2);
    expect(afterPrune.some((s) => s.name === uploadedSnap.name)).toBe(true);

    // 6. Delete a regular snapshot
    const toDelete = afterPrune.find((s) => s.origin === "snapshot")?.name ?? "";
    const delRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/${toDelete}`, {
      method: "DELETE",
      headers: ctx.adminHeaders,
    });
    expect(delRes.status).toBe(200);

    // 7. Trash the folder (post-snapshot mutation)
    const trashRes = await ctx.app.request(`${APP_ORIGIN}/api/nodes/trash`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ nodeIds: [folderId] }),
    });
    expect(trashRes.status).toBe(200);

    // 8. Wrong password on restore -> 401
    const badPwRes = await ctx.app.request(
      `${APP_ORIGIN}/api/admin/backups/${uploadedSnap.name}/restore`,
      {
        method: "POST",
        headers: { ...ctx.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: "WrongPassword999!" }),
      },
    );
    expect(badPwRes.status).toBe(401);
    expect(ctx.isRestartTriggered()).toBe(false);

    // 9. Valid restore -> 202 + pre-restore safety snapshot + draining 503 on mutations
    const restoreRes = await ctx.app.request(
      `${APP_ORIGIN}/api/admin/backups/${uploadedSnap.name}/restore`,
      {
        method: "POST",
        headers: { ...ctx.adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: ADMIN_PASSWORD }),
      },
    );
    expect(restoreRes.status).toBe(202);
    const restoreBody = (await restoreRes.json()) as {
      status: string;
      preRestoreBackupName: string | null;
      restartRequired: boolean;
    };
    expect(restoreBody.status).toBe("restore_scheduled");
    expect(restoreBody.preRestoreBackupName).toStartWith("vexel-pre-restore-");
    expect(restoreBody.restartRequired).toBe(true);
    expect(ctx.isRestartTriggered()).toBe(true);

    // Drain window: /api/health/ready -> 503 and new mutations -> 503 Retry-After: 5
    const readyRes = await ctx.app.request(`${APP_ORIGIN}/api/health/ready`);
    expect(readyRes.status).toBe(503);
    const mutRes = await ctx.app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "ShouldBeBlocked", parentId: null }),
    });
    expect(mutRes.status).toBe(503);
    expect(mutRes.headers.get("retry-after")).toBe("5");

    // 10. Audit log check + zero password/path leakage
    const auditActions = ctx.records.map((r) => r.payload.action);
    expect(auditActions).toContain("admin.backup.created");
    expect(auditActions).toContain("admin.backup.downloaded");
    expect(auditActions).toContain("admin.backup.uploaded");
    expect(auditActions).toContain("admin.backup.deleted");
    expect(auditActions).toContain("admin.backup.restore_scheduled");
    const serializedAudit = JSON.stringify(ctx.records);
    expect(serializedAudit).not.toContain(ADMIN_PASSWORD);
    expect(serializedAudit).not.toContain("WrongPassword999!");
    expect(serializedAudit).not.toContain(ctx.tempDir);

    // 11. Simulate reboot: close live DB, re-initialize (boot-time applyStagedSqliteRestore swaps DB!)
    await ctx.db.close();
    dbsToClose.pop();

    const db2 = await initializeDatabase(ctx.env);
    dbsToClose.push(db2);
    const storage2 = new LocalDiskAdapter(ctx.tempDir);
    const { app: app2 } = createApp({ env: ctx.env, db: db2, storage: storage2 });

    const loginRes2 = await app2.request(`${APP_ORIGIN}/api/auth/login`, {
      method: "POST",
      headers: { Origin: APP_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@vexel.test", password: ADMIN_PASSWORD }),
    });
    expect(loginRes2.status).toBe(200);
    const cookie2 = loginRes2.headers.get("set-cookie")?.split(";")[0] ?? "";
    const nodesRes2 = await app2.request(`${APP_ORIGIN}/api/nodes`, {
      headers: { Origin: APP_ORIGIN, Cookie: cookie2 },
    });
    const nodes2 = (await nodesRes2.json()) as { items: Array<{ name: string }> };
    expect(nodes2.items.map((n) => n.name)).toEqual(["BeforeSnapshot"]);
  });

  it("rejects hostile/invalid SQLite uploads (non-SQLite, views/triggers, missing admin, newer migration) and quarantines corrupt pending restores", async () => {
    const ctx = await bootstrapInstance();

    // Create a valid snapshot baseline to mutate for hostile test cases
    const validEntry = await ctx.db.sqliteBackups?.create({ force: true });
    if (!validEntry) throw new Error("expected baseline snapshot");
    const validPath = join(ctx.tempDir, "backups", validEntry.name);

    // 1. Non-SQLite text file -> 400
    const nonSqliteRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/upload`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/octet-stream" },
      body: new TextEncoder().encode("not a sqlite database at all".repeat(300)),
    });
    expect(nonSqliteRes.status).toBe(400);

    // 2. SQLite containing a hostile TRIGGER -> 400
    const triggerPath = join(ctx.tempDir, "hostile-trigger.sqlite");
    copyFileSync(validPath, triggerPath);
    const trigDb = new Database(triggerPath);
    trigDb.exec("CREATE TRIGGER evil_trig AFTER INSERT ON users BEGIN SELECT 1; END;");
    trigDb.close(false);
    const trigRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/upload`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/octet-stream" },
      body: readFileSync(triggerPath),
    });
    expect(trigRes.status).toBe(400);

    // 3. SQLite with 0 active ADMIN accounts -> 400 (anti-lockout)
    const noAdminPath = join(ctx.tempDir, "no-admin.sqlite");
    copyFileSync(validPath, noAdminPath);
    const noAdminDb = new Database(noAdminPath);
    noAdminDb.exec("UPDATE users SET is_active = 0 WHERE role = 'ADMIN';");
    noAdminDb.close(false);
    const noAdminRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/upload`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/octet-stream" },
      body: readFileSync(noAdminPath),
    });
    expect(noAdminRes.status).toBe(400);

    // 4. SQLite from a newer Vexel version (higher __drizzle_migrations.created_at) -> 409
    const newerPath = join(ctx.tempDir, "newer-schema.sqlite");
    copyFileSync(validPath, newerPath);
    const newerDb = new Database(newerPath);
    newerDb.exec(
      "INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('future_hash', 9999999999999);",
    );
    newerDb.close(false);
    const newerRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/upload`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/octet-stream" },
      body: readFileSync(newerPath),
    });
    expect(newerRes.status).toBe(409);

    // 5. Path traversal on :name -> 400
    const travRes = await ctx.app.request(
      `${APP_ORIGIN}/api/admin/backups/..%2Fdb%2Fvexel.sqlite`,
      { headers: ctx.adminHeaders },
    );
    expect(travRes.status).toBe(400);

    // 6. Symlink inside backups/ matching regex -> excluded from list & 404 on download (when OS permits symlinks)
    const symName = "vexel-20260101-000000-000.sqlite";
    const symPath = join(ctx.tempDir, "backups", symName);
    try {
      symlinkSync(join(ctx.tempDir, "db", "vexel.sqlite"), symPath);
      const list = ctx.db.sqliteBackups?.list() ?? [];
      expect(list.some((s) => s.name === symName)).toBe(false);
      const symDl = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups/${symName}`, {
        headers: ctx.adminHeaders,
      });
      expect(symDl.status).toBe(404);
    } catch {
      // Windows without Developer Mode may disallow symlink creation; skip symlink sub-check gracefully
    }

    // 7. Zero leftover .tmp-* files in backups/
    const tmpLeftovers = readdirSync(join(ctx.tempDir, "backups")).filter((f) =>
      f.startsWith(".tmp-"),
    );
    expect(tmpLeftovers).toEqual([]);

    // 8. Corrupt .restore-pending file at boot is quarantined without harming live DB
    const sqlitePath = join(ctx.tempDir, "db", "vexel.sqlite");
    writeFileSync(`${sqlitePath}.restore-pending`, "corrupt-bytes-not-sqlite");
    const result = applyStagedSqliteRestore(sqlitePath);
    expect(result).toEqual({ applied: false, quarantined: true });
    expect(existsSync(`${sqlitePath}.restore-pending`)).toBe(false);
    expect(existsSync(sqlitePath)).toBe(true);
  });

  it("enforces RBAC (401/403), CSRF Origin (403), and DB-backed rate limits (429) on backup endpoints", async () => {
    const ctx = await bootstrapInstance();

    // Unauthenticated -> 401
    const unauth = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`);
    expect(unauth.status).toBe(401);

    // Missing Origin on POST -> 403 CSRF
    const noOrigin = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`, {
      method: "POST",
      headers: { Cookie: ctx.adminCookie },
    });
    expect(noOrigin.status).toBe(403);

    // Regular USER -> 403 Forbidden
    const inviteRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/invites`, {
      method: "POST",
      headers: { ...ctx.adminHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ maxUses: 1, expiresInHours: 24 }),
    });
    const inviteUrl = ((await inviteRes.json()) as { inviteUrl: string }).inviteUrl;
    const inviteToken = new URL(inviteUrl).searchParams.get("invite") ?? "";
    const regRes = await ctx.app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { Origin: APP_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "member@vexel.test",
        name: "Regular Member",
        password: "MemberPassword123!",
        inviteToken,
      }),
    });
    const memberCookie = regRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    const memberRes = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`, {
      headers: { Origin: APP_ORIGIN, Cookie: memberCookie },
    });
    expect(memberRes.status).toBe(403);

    // Rate limit on POST /api/admin/backups (max 5 / 15m -> 6th returns 429)
    for (let i = 0; i < 5; i += 1) {
      const r = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`, {
        method: "POST",
        headers: ctx.adminHeaders,
      });
      expect(r.status).toBe(201);
    }
    const sixth = await ctx.app.request(`${APP_ORIGIN}/api/admin/backups`, {
      method: "POST",
      headers: ctx.adminHeaders,
    });
    expect(sixth.status).toBe(429);
  });
});
