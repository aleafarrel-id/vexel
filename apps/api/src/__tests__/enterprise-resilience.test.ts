import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import pino from "pino";
import sharp from "sharp";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../db";
import { HousekeepingJob } from "../jobs/housekeeping.job";
import { shouldBypassCompression } from "../middleware/compress.middleware";
import { LocalDiskAdapter } from "../storage/local.adapter";

const APP_ORIGIN = "http://localhost:8080";

async function removeWithRetry(path: string, attempts = 10, delayMs = 150): Promise<void> {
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

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  const pair = setCookieHeader.split(";")[0];
  if (!pair) throw new Error("Malformed Set-Cookie header");
  return pair;
}

describe("Enterprise Resilience, Online Backups, Crash Recovery & Compression", () => {
  const cleanupPaths: string[] = [];
  const dbsToClose: DatabaseContext[] = [];

  afterEach(async () => {
    while (dbsToClose.length > 0) {
      const db = dbsToClose.pop();
      if (db) await db.close();
    }
    while (cleanupPaths.length > 0) {
      const dir = cleanupPaths.pop();
      if (dir) await removeWithRetry(dir);
    }
  });

  it("creates consistent SQLite VACUUM INTO backups via housekeeping, deduplicates within interval, and enforces retention", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-backup-test-"));
    cleanupPaths.push(tempDir);

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      SQLITE_BACKUP_ENABLED: "true",
      SQLITE_BACKUP_RETENTION_COUNT: "2",
      SQLITE_BACKUP_INTERVAL_HOURS: "24",
    });

    const db = await initializeDatabase(env);
    dbsToClose.push(db);
    const storage = new LocalDiskAdapter(tempDir);
    const { app, housekeepingJob } = createApp({ env, db, storage });

    // Seed a real user through setup so the snapshot contains live application state
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: {
        Origin: APP_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "admin@example.com",
        name: "Backup Admin",
        password: "StrongPassword123!",
      }),
    });
    expect(setupRes.status).toBe(201);

    // 1. First housekeeping tick creates an online VACUUM INTO backup
    const baseTime = Date.now();
    const firstRun = await housekeepingJob.runOnce(baseTime);
    expect(firstRun.skipped).toBe(false);
    expect(firstRun.backupCreatedPath).not.toBeNull();
    const firstBackupPath = firstRun.backupCreatedPath ?? "";
    expect(existsSync(firstBackupPath)).toBe(true);

    // Verify the backup file is a standalone, intact SQLite DB containing our user row
    const snapshotDb = new Database(firstBackupPath, { readonly: true });
    try {
      const integrity = snapshotDb.query("PRAGMA integrity_check;").get() as {
        integrity_check: string;
      } | null;
      expect(integrity?.integrity_check).toBe("ok");

      const userRow = snapshotDb
        .query("SELECT email, name FROM users WHERE email = ?")
        .get("admin@example.com") as { email: string; name: string } | null;
      expect(userRow).toEqual({ email: "admin@example.com", name: "Backup Admin" });
    } finally {
      snapshotDb.close(false);
    }

    // 2. Second tick inside the 24h interval skips creating a duplicate snapshot
    const secondRun = await housekeepingJob.runOnce(baseTime + 60_000);
    expect(secondRun.backupCreatedPath).toBeNull();

    // 3. Forced backups beyond retention count (2) prune oldest snapshots cleanly
    const forced1 = await db.backup?.({ force: true, now: baseTime + 2_000 });
    const forced2 = await db.backup?.({ force: true, now: baseTime + 4_000 });
    expect(forced1).not.toBeNull();
    expect(forced2).not.toBeNull();

    const backupDir = join(tempDir, "backups");
    const files = readdirSync(backupDir).filter((f) => f.endsWith(".sqlite"));
    expect(files.length).toBe(2);
    expect(existsSync(firstBackupPath)).toBe(false);

    // 4. Verify read-only backup status (healthy + overdue threshold), Admin Overview DTO, and Prometheus metrics
    const healthyStatus = db.getBackupStatus?.(baseTime + 10_000);
    expect(healthyStatus?.mode).toBe("sqlite");
    if (healthyStatus?.mode === "sqlite") {
      expect(healthyStatus.enabled).toBe(true);
      expect(healthyStatus.snapshotCount).toBe(2);
      expect(healthyStatus.latestSnapshotAt).toBeGreaterThan(0);
      expect(healthyStatus.latestSnapshotBytes).toBeGreaterThan(0);
      expect(healthyStatus.overdue).toBe(false);
      expect(healthyStatus.lastRunOk).toBe(true);
    }

    const overdueStatus = db.getBackupStatus?.(Date.now() + 72 * 60 * 60 * 1000);
    expect(overdueStatus?.mode).toBe("sqlite");
    if (overdueStatus?.mode === "sqlite") {
      expect(overdueStatus.overdue).toBe(true);
    }

    const adminCookie = setupRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    const overviewRes = await app.request(`${APP_ORIGIN}/api/admin/overview`, {
      headers: { Cookie: adminCookie },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      backup: { mode: string; snapshotCount?: number; lastRunOk?: boolean };
    };
    expect(overview.backup.mode).toBe("sqlite");
    expect(overview.backup.snapshotCount).toBe(2);
    expect(overview.backup.lastRunOk).toBe(true);

    const metricsRes = await app.request(`${APP_ORIGIN}/api/metrics`, {
      headers: { Cookie: adminCookie },
    });
    expect(metricsRes.status).toBe(200);
    const metricsBody = await metricsRes.text();
    expect(metricsBody).toMatch(/vexel_sqlite_backup_last_timestamp_seconds [1-9]\d*/);
    expect(metricsBody).toContain("vexel_sqlite_backup_last_ok 1");
  });

  it("recovers crash-interrupted PENDING thumbnails on startup and marks invalid ones FAILED", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-thumb-recover-"));
    cleanupPaths.push(tempDir);

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      SQLITE_BACKUP_ENABLED: "false",
    });

    const db = await initializeDatabase(env);
    dbsToClose.push(db);
    const storage = new LocalDiskAdapter(tempDir);
    const { thumbnailService } = createApp({ env, db, storage });

    const adminRes = await db.repos.users.createFirstAdminWithSession({
      user: {
        email: "recover@example.com",
        name: "Recover User",
        passwordHash: "hash",
        role: "ADMIN",
        storageQuota: -1,
      },
      session: {
        tokenHash: "recover-session-hash",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    if (!adminRes.ok) throw new Error("Failed to seed admin user");
    const user = adminRes.user;

    const pngBuffer = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 30, g: 140, b: 220 } },
    })
      .png()
      .toBuffer();
    const pngBytes = new Uint8Array(pngBuffer.buffer, pngBuffer.byteOffset, pngBuffer.byteLength);

    const imgNodeId = Bun.randomUUIDv7();
    const imgKey = `blobs/${imgNodeId}`;
    await storage.putStream({
      key: imgKey,
      contentLength: pngBytes.byteLength,
      mimeType: "image/png",
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(pngBytes);
          controller.close();
        },
      }),
    });

    await db.repos.nodes.insertFileNodeWithQuota({
      id: imgNodeId,
      ownerId: user.id,
      parentId: null,
      type: "FILE",
      name: "crashed-photo.png",
      path: `/${imgNodeId}/`,
      size: pngBytes.byteLength,
      mimeType: "image/png",
      storageKey: imgKey,
      thumbnailStatus: "PENDING",
    });

    const textNodeId = Bun.randomUUIDv7();
    await db.repos.nodes.insertFileNodeWithQuota({
      id: textNodeId,
      ownerId: user.id,
      parentId: null,
      type: "FILE",
      name: "not-an-image.txt",
      path: `/${textNodeId}/`,
      size: 16,
      mimeType: "text/plain",
      storageKey: `blobs/${textNodeId}`,
      thumbnailStatus: "PENDING",
    });

    const recoveredCount = await thumbnailService.recoverPendingJobs();
    expect(recoveredCount).toBe(1);
    await thumbnailService.waitForIdle();

    const recoveredImg = await db.repos.nodes.findByIdForOwner(user.id, imgNodeId);
    expect(recoveredImg?.thumbnailStatus).toBe("READY");
    expect(recoveredImg?.thumbnailKey).toBe(`thumbs/${imgNodeId}.webp`);
    expect(await storage.stat(`thumbs/${imgNodeId}.webp`)).not.toBeNull();

    const invalidNode = await db.repos.nodes.findByIdForOwner(user.id, textNodeId);
    expect(invalidNode?.thumbnailStatus).toBe("FAILED");
  });

  it("compresses large JSON API responses with gzip while bypassing /content and Range streams", async () => {
    expect(shouldBypassCompression("/api/nodes", false)).toBe(false);
    expect(shouldBypassCompression("/assets/vendor.js", false)).toBe(false);
    expect(shouldBypassCompression("/api/nodes/123/content", false)).toBe(true);
    expect(shouldBypassCompression("/api/nodes/123/thumbnail", false)).toBe(true);
    expect(shouldBypassCompression("/api/nodes/archive", false)).toBe(true);
    expect(shouldBypassCompression("/api/s/tok/content", false)).toBe(true);
    expect(shouldBypassCompression("/api/s/tok/archive", false)).toBe(true);
    expect(shouldBypassCompression("/api/nodes", true)).toBe(true);

    const tempDir = mkdtempSync(join(tmpdir(), "vexel-compress-test-"));
    cleanupPaths.push(tempDir);

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "vexel.sqlite"),
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      SQLITE_BACKUP_ENABLED: "false",
    });

    const db = await initializeDatabase(env);
    dbsToClose.push(db);
    const storage = new LocalDiskAdapter(tempDir);
    const { app } = createApp({ env, db, storage });

    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: {
        Origin: APP_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "perf@example.com",
        name: "Perf User",
        password: "StrongPassword123!",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookiePair(setupRes.headers.get("Set-Cookie"));
    const setupJson = (await setupRes.json()) as { user: { id: string } };

    // Create 15 folders so GET /api/nodes JSON response exceeds the 1 KiB threshold
    for (let i = 0; i < 15; i += 1) {
      const folderId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: folderId,
        ownerId: setupJson.user.id,
        parentId: null,
        type: "FOLDER",
        name: `Enterprise Folder ${String(i).padStart(2, "0")}`,
        path: `/${folderId}/`,
        size: 0,
      });
    }

    // 1. JSON listing compresses cleanly when Accept-Encoding: gzip is sent
    const jsonRes = await app.request(`${APP_ORIGIN}/api/nodes`, {
      method: "GET",
      headers: {
        Cookie: cookie,
        "Accept-Encoding": "gzip",
      },
    });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("Content-Encoding")).toBe("gzip");
    expect(jsonRes.headers.get("Vary")?.toLowerCase()).toContain("accept-encoding");

    const compressedBytes = new Uint8Array(await jsonRes.arrayBuffer());
    const decompressedText = new TextDecoder().decode(Bun.gunzipSync(compressedBytes));
    const parsed = JSON.parse(decompressedText) as { items: unknown[] };
    expect(parsed.items.length).toBe(15);
    expect(compressedBytes.byteLength).toBeLessThan(decompressedText.length);

    // 2. Compressible text/plain file downloaded via /content must NOT be compressed
    const textPayload = new TextEncoder().encode("Vexel zero-copy streaming line.\n".repeat(128));
    const fileId = Bun.randomUUIDv7();
    const fileKey = `blobs/${fileId}`;
    await storage.putStream({
      key: fileKey,
      contentLength: textPayload.byteLength,
      mimeType: "text/plain",
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(textPayload);
          controller.close();
        },
      }),
    });
    await db.repos.nodes.insertFileNodeWithQuota({
      id: fileId,
      ownerId: setupJson.user.id,
      parentId: null,
      type: "FILE",
      name: "notes.txt",
      path: `/${fileId}/`,
      size: textPayload.byteLength,
      mimeType: "text/plain",
      storageKey: fileKey,
    });

    const contentRes = await app.request(`${APP_ORIGIN}/api/nodes/${fileId}/content`, {
      method: "GET",
      headers: {
        Cookie: cookie,
        "Accept-Encoding": "gzip",
      },
    });
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get("Content-Encoding")).toBeNull();
    expect(contentRes.headers.get("Content-Length")).toBe(String(textPayload.byteLength));
    expect((await contentRes.arrayBuffer()).byteLength).toBe(textPayload.byteLength);

    // 3. Range request on /content returns exact 206 byte range without compression
    const rangeRes = await app.request(`${APP_ORIGIN}/api/nodes/${fileId}/content`, {
      method: "GET",
      headers: {
        Cookie: cookie,
        "Accept-Encoding": "gzip",
        Range: "bytes=0-99",
      },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Encoding")).toBeNull();
    expect(rangeRes.headers.get("Content-Range")).toBe(`bytes 0-99/${textPayload.byteLength}`);
    expect((await rangeRes.arrayBuffer()).byteLength).toBe(100);
  });

  it("applies performance index migrations cleanly on both SQLite and PostgreSQL (PGlite)", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-idx-plan-"));
    cleanupPaths.push(tempDir);
    const sqlitePath = join(tempDir, "db", "vexel.sqlite");

    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: sqlitePath,
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      SQLITE_BACKUP_ENABLED: "false",
    });
    const db = await initializeDatabase(env);
    dbsToClose.push(db);

    const rawSqlite = new Database(sqlitePath, { readonly: true });
    try {
      const planPending = rawSqlite
        .query(
          "EXPLAIN QUERY PLAN SELECT * FROM nodes WHERE type = 'FILE' AND thumbnail_status = 'PENDING' AND deleted_at IS NULL ORDER BY created_at ASC, id ASC LIMIT 500",
        )
        .all() as Array<{ detail: string }>;
      expect(planPending.some((r) => r.detail.includes("idx_nodes_pending_thumbnails"))).toBe(true);

      const planShares = rawSqlite
        .query(
          "EXPLAIN QUERY PLAN SELECT node_id FROM shares WHERE created_by = 'u1' AND node_id IN ('n1', 'n2')",
        )
        .all() as Array<{ detail: string }>;
      expect(planShares.some((r) => r.detail.includes("idx_shares_created_by_node_id"))).toBe(true);

      const planUploads = rawSqlite
        .query("EXPLAIN QUERY PLAN DELETE FROM upload_sessions WHERE expires_at < 1000")
        .all() as Array<{ detail: string }>;
      expect(planUploads.some((r) => r.detail.includes("idx_upload_sessions_expires_at"))).toBe(
        true,
      );

      const planInvites = rawSqlite
        .query("EXPLAIN QUERY PLAN DELETE FROM invites WHERE expires_at < 1000")
        .all() as Array<{ detail: string }>;
      expect(planInvites.some((r) => r.detail.includes("idx_invites_expires_at"))).toBe(true);
    } finally {
      rawSqlite.close(false);
    }

    // Verify PostgreSQL migration 0001_performance_indexes.sql + listPendingThumbnails() on PGlite
    const pglite = new PGlite();
    try {
      const pgDb = drizzlePglite(pglite);
      await migratePglite(pgDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });
      const pgRepos = createPgRepositories(pgDb);

      const pgAdminRes = await pgRepos.users.createFirstAdminWithSession({
        user: {
          email: "pg-recover@example.com",
          name: "PG User",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: {
          tokenHash: "pg-recover-session-hash",
          expiresAt: Date.now() + 3_600_000,
        },
      });
      if (!pgAdminRes.ok) throw new Error("Failed to seed PG admin user");
      const pgUser = pgAdminRes.user;
      const pgFileId = Bun.randomUUIDv7();
      await pgRepos.nodes.insertFileNodeWithQuota({
        id: pgFileId,
        ownerId: pgUser.id,
        parentId: null,
        type: "FILE",
        name: "pg-photo.png",
        path: `/${pgFileId}/`,
        size: 128,
        mimeType: "image/png",
        storageKey: `blobs/${pgFileId}`,
        thumbnailStatus: "PENDING",
      });

      const pending = await pgRepos.nodes.listPendingThumbnails();
      expect(pending.length).toBe(1);
      expect(pending[0]?.id).toBe(pgFileId);

      const pgIndexes = await pglite.query<{ indexname: string }>(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'",
      );
      const indexNames = new Set(pgIndexes.rows.map((r) => r.indexname));
      expect(indexNames.has("idx_nodes_pending_thumbnails")).toBe(true);
      expect(indexNames.has("idx_shares_created_by_node_id")).toBe(true);
      expect(indexNames.has("idx_upload_sessions_expires_at")).toBe(true);
      expect(indexNames.has("idx_invites_expires_at")).toBe(true);
    } finally {
      await pglite.close();
    }
  });

  it("sweeps orphaned S3/provider multipart uploads during housekeeping even without a DB row", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-orphan-mpu-"));
    cleanupPaths.push(tempDir);
    const db = await initializeDatabase(
      parseEnv({
        NODE_ENV: "test",
        DB_DRIVER: "sqlite",
        SQLITE_PATH: join(tempDir, "vexel.sqlite"),
        STORAGE_DRIVER: "local",
        DATA_DIR: tempDir,
      }),
    );
    dbsToClose.push(db);

    const backingStorage = new LocalDiskAdapter(tempDir);
    const abortedCalls: Array<{ key: string; providerUploadId: string }> = [];
    const mockStorage = Object.create(backingStorage) as LocalDiskAdapter & {
      listStaleMultipartUploads: (
        cutoffMs: number,
      ) => Promise<Array<{ key: string; providerUploadId: string }>>;
      abortMultipartUpload: (params: { key: string; providerUploadId: string }) => Promise<void>;
    };
    mockStorage.listStaleMultipartUploads = async () => [
      { key: "blobs/01930000-0000-7000-8000-000000000001", providerUploadId: "orphan-mpu-1" },
      { key: "blobs/01930000-0000-7000-8000-000000000002", providerUploadId: "orphan-mpu-2" },
    ];
    mockStorage.abortMultipartUpload = async (params) => {
      abortedCalls.push(params);
    };

    const job = new HousekeepingJob({
      repos: db.repos,
      storage: mockStorage,
      logger: pino({ level: "silent" }),
      trashRetentionDays: 30,
    });

    const summary = await job.runOnce(Date.now());
    expect(summary.skipped).toBe(false);
    expect(summary.staleUploadsPurged).toBe(2);
    expect(abortedCalls).toEqual([
      { key: "blobs/01930000-0000-7000-8000-000000000001", providerUploadId: "orphan-mpu-1" },
      { key: "blobs/01930000-0000-7000-8000-000000000002", providerUploadId: "orphan-mpu-2" },
    ]);
  });

  it("blocks cross-user share revoke upload-abort IDOR, suspended password reset, stale thumbnail overwrite, and backward-clock backup stall", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "vexel-audit-regressions-"));
    cleanupPaths.push(tempDir);
    const sqlitePath = join(tempDir, "db", "vexel.sqlite");
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: APP_ORIGIN,
      DB_DRIVER: "sqlite",
      SQLITE_PATH: sqlitePath,
      STORAGE_DRIVER: "local",
      DATA_DIR: tempDir,
      SQLITE_BACKUP_ENABLED: "true",
      SQLITE_BACKUP_INTERVAL_HOURS: "24",
    });
    const db = await initializeDatabase(env);
    dbsToClose.push(db);
    const storage = new LocalDiskAdapter(tempDir);
    const { app } = createApp({ env, db, storage });

    // 1. Setup Admin (User A) + Register User B
    const setupRes = await app.request(`${APP_ORIGIN}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Owner Admin",
        email: "owner@example.com",
        password: "OwnerPassword123!",
      }),
    });
    expect(setupRes.status).toBe(201);
    const ownerCookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    const ownerJson = (await setupRes.json()) as { user: { id: string } };

    // Enable open registration briefly to create User B
    const settingsRes = await app.request(`${APP_ORIGIN}/api/admin/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: ownerCookie },
      body: JSON.stringify({ registrationMode: "OPEN" }),
    });
    expect(settingsRes.status).toBe(200);

    const regBRes = await app.request(`${APP_ORIGIN}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        name: "Other Member",
        email: "other@example.com",
        password: "OtherPassword123!",
      }),
    });
    expect(regBRes.status).toBe(201);
    const otherCookie = extractCookiePair(regBRes.headers.get("set-cookie"));
    const otherJson = (await regBRes.json()) as { user: { id: string } };

    // 2. Anti-IDOR on revokeShare: User A creates EDITOR folder share + active guest upload session
    const folderRes = await app.request(`${APP_ORIGIN}/api/nodes/folder`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: ownerCookie },
      body: JSON.stringify({ name: "SharedUploads", parentId: null }),
    });
    expect(folderRes.status).toBe(201);
    const folderJson = (await folderRes.json()) as { node: { id: string } };

    const shareRes = await app.request(`${APP_ORIGIN}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: ownerCookie },
      body: JSON.stringify({
        nodeId: folderJson.node.id,
        permission: "EDITOR",
        allowDownload: true,
      }),
    });
    expect(shareRes.status).toBe(201);
    const shareJson = (await shareRes.json()) as { share: { id: string; token: string } };

    const guestInitRes = await app.request(`${APP_ORIGIN}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        fileName: "guest-file.txt",
        mimeType: "text/plain",
        totalSize: 1024,
        parentId: null,
        shareToken: shareJson.share.token,
      }),
    });
    expect(guestInitRes.status).toBe(201);
    const guestUploadJson = (await guestInitRes.json()) as { uploadId: string };

    // User B tries to revoke User A's shareId -> must fail 404 AND keep User A's guest upload ACTIVE
    const crossRevokeRes = await app.request(`${APP_ORIGIN}/api/shares/${shareJson.share.id}`, {
      method: "DELETE",
      headers: { Origin: APP_ORIGIN, Cookie: otherCookie },
    });
    expect(crossRevokeRes.status).toBe(404);
    const stillActive = await db.repos.uploadSessions.findActive(guestUploadJson.uploadId);
    expect(stillActive).not.toBeNull();
    expect(stillActive?.status).toBe("ACTIVE");

    // 3. Suspended user cannot consume password reset link (and token is not wasted)
    const resetIssueRes = await app.request(
      `${APP_ORIGIN}/api/admin/users/${otherJson.user.id}/reset-link`,
      {
        method: "POST",
        headers: { Origin: APP_ORIGIN, Cookie: ownerCookie },
      },
    );
    expect(resetIssueRes.status).toBe(201);
    const resetIssueJson = (await resetIssueRes.json()) as { token: string };

    // Suspend User B
    const suspendRes = await app.request(`${APP_ORIGIN}/api/admin/users/${otherJson.user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN, Cookie: ownerCookie },
      body: JSON.stringify({ isActive: false }),
    });
    expect(suspendRes.status).toBe(200);

    const resetAttemptRes = await app.request(`${APP_ORIGIN}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: APP_ORIGIN },
      body: JSON.stringify({
        token: resetIssueJson.token,
        newPassword: "NewHijackPassword123!",
      }),
    });
    expect(resetAttemptRes.status).toBe(400);

    // 4. Thumbnail expectedAttempts fencing prevents stale replica from overwriting newer claim
    const fileId = Bun.randomUUIDv7();
    await db.repos.nodes.insertFileNodeWithQuota({
      id: fileId,
      ownerId: ownerJson.user.id,
      parentId: null,
      type: "FILE",
      name: "photo.png",
      path: `/${fileId}/`,
      size: 512,
      mimeType: "image/png",
      storageKey: `blobs/${fileId}`,
      thumbnailStatus: "PENDING",
    });
    const claim1 = await db.repos.nodes.claimThumbnailJob({
      ownerId: ownerJson.user.id,
      nodeId: fileId,
      leaseMs: 10_000,
      now: 1_000_000,
    });
    expect(claim1.claimed).toBe(true);
    expect(claim1.attempts).toBe(1);

    // Replica B reclaims after lease expiry (attempts -> 2)
    const claim2 = await db.repos.nodes.claimThumbnailJob({
      ownerId: ownerJson.user.id,
      nodeId: fileId,
      leaseMs: 10_000,
      now: 1_020_000,
    });
    expect(claim2.claimed).toBe(true);
    expect(claim2.attempts).toBe(2);

    // Stale Replica A (attempts=1) must be rejected by expectedAttempts
    const staleUpdate = await db.repos.nodes.updateThumbnailState({
      ownerId: ownerJson.user.id,
      nodeId: fileId,
      thumbnailStatus: "FAILED",
      onlyFromStatuses: ["PROCESSING"],
      expectedAttempts: 1,
    });
    expect(staleUpdate).toBe(false);

    // Replica B (attempts=2) succeeds
    const validUpdate = await db.repos.nodes.updateThumbnailState({
      ownerId: ownerJson.user.id,
      nodeId: fileId,
      thumbnailStatus: "READY",
      thumbnailKey: `thumbs/${fileId}.webp`,
      onlyFromStatuses: ["PROCESSING"],
      expectedAttempts: 2,
    });
    expect(validUpdate).toBe(true);

    // 5. Backward clock jump in SqliteBackupManager does not pause auto-backups
    expect(db.backup).toBeDefined();
    expect(db.getBackupStatus).toBeDefined();
    const futureNow = Date.now() + 2 * 60 * 60 * 1000;
    const futureSnap = await db.backup?.({ force: true, now: futureNow });
    expect(futureSnap).not.toBeNull();
    const statusBefore = db.getBackupStatus?.(Date.now());
    expect(statusBefore?.mode).toBe("sqlite");
    if (statusBefore?.mode === "sqlite") {
      expect(statusBefore.overdue).toBe(true);
    }
    // Auto-backup at real `now` (behind future snapshot) must NOT be skipped
    const recoverySnap = await db.backup?.({ force: false, now: Date.now() });
    expect(recoverySnap).not.toBeNull();
  });
});
