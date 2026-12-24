import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { parseEnv } from "../../../config/env";
import {
  type DatabaseContext,
  PG_MIGRATIONS_FOLDER,
  createPgRepositories,
  initializeDatabase,
} from "../../index";

async function removeWithRetry(path: string, attempts = 10, delayMs = 200): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      for (const ext of ["-wal", "-shm"]) {
        try {
          rmSync(`${path}/db/test.sqlite${ext}`, { force: true });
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

type TestDialect = "sqlite" | "postgres";

async function createDialectTestDb(
  dialect: TestDialect,
  tempDir: string,
): Promise<DatabaseContext> {
  if (dialect === "sqlite") {
    const env = parseEnv({
      NODE_ENV: "test",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "test.sqlite"),
      DATA_DIR: tempDir,
    });
    return initializeDatabase(env);
  }

  const pglite = new PGlite();
  const pgDb = drizzlePglite(pglite);
  await migratePglite(pgDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });
  const repos = createPgRepositories(pgDb);
  await repos.settings.seedDefaults();

  return {
    driver: "postgres",
    repos,
    async ping() {
      const res = await pglite.query("SELECT 1 AS ok");
      return res.rows.length > 0;
    },
    async close() {
      await pglite.close();
    },
  };
}

describe.each<TestDialect>(["sqlite", "postgres"])(
  "Admin, Thumbnail & Housekeeping Repository Contract Suite (%s dialect)",
  (dialect) => {
    let tempDir: string;
    let db: DatabaseContext;
    let adminId: string;
    let userId: string;

    beforeEach(async () => {
      tempDir = mkdtempSync(join(tmpdir(), `vexel-admin-repo-${dialect}-`));
      db = await createDialectTestDb(dialect, tempDir);

      const adminRes = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "admin@vexel.local",
          name: "Root Admin",
          passwordHash: "hash-admin",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "sess-admin", expiresAt: Date.now() + 60_000 },
      });
      if (!adminRes.ok) throw new Error("Failed to seed admin");
      adminId = adminRes.user.id;

      const userRes = await db.repos.users.registerUserWithSession({
        user: {
          email: "member_100%@vexel.local",
          name: "Member One",
          passwordHash: "hash-member",
          role: "USER",
          storageQuota: 10_000,
        },
        session: { tokenHash: "sess-member", expiresAt: Date.now() + 60_000 },
      });
      if (!userRes.ok) throw new Error("Failed to seed member");
      userId = userRes.user.id;
    });

    afterEach(async () => {
      if (dialect === "sqlite") Bun.gc(true);
      await db.close();
      await removeWithRetry(tempDir);
    });

    it("computes SQL admin user/node stats, filters users with escaped LIKE, and revokes sessions atomically on suspend", async () => {
      const folderId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: folderId,
        ownerId: userId,
        parentId: null,
        type: "FOLDER",
        name: "Photos",
        path: `/${folderId}/`,
      });
      const fileId = Bun.randomUUIDv7();
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileId,
        ownerId: userId,
        parentId: folderId,
        type: "FILE",
        name: "pic.png",
        path: `/${folderId}/${fileId}/`,
        size: 1234,
        mimeType: "image/png",
        storageKey: `blobs/${fileId}`,
        thumbnailStatus: "PENDING",
      });

      expect(await db.repos.users.countActiveAdmins()).toBe(1);
      expect(await db.repos.users.getAdminStats()).toEqual({
        totalUsers: 2,
        activeUsers: 2,
        totalStorageUsed: 1234,
      });
      expect(await db.repos.nodes.getAdminNodeStats()).toEqual({
        totalFiles: 1,
        totalFolders: 1,
      });

      const todayUtc = new Date().toISOString().slice(0, 10);
      const dailyActivity = await db.repos.nodes.getDailyUploadActivity(Date.now() - 86_400_000);
      expect(dailyActivity).toEqual([
        {
          date: todayUtc,
          filesAdded: 1,
          bytesAdded: 1234,
        },
      ]);

      expect(await db.repos.settings.get("storage_plan_bytes")).toBe(-1);
      await db.repos.settings.set("storage_plan_bytes", 10_737_418_240);
      expect(await db.repos.settings.get("storage_plan_bytes")).toBe(10_737_418_240);

      // Escaped LIKE search matches literal `_100%` without wildcard leakage
      const filtered = await db.repos.users.listUsers({
        search: "100%",
        limit: 20,
        offset: 0,
      });
      expect(filtered.total).toBe(1);
      expect(filtered.users[0]?.id).toBe(userId);

      // Update thumbnail state on active node
      const thumbUpdated = await db.repos.nodes.updateThumbnailState({
        ownerId: userId,
        nodeId: fileId,
        thumbnailStatus: "READY",
        thumbnailKey: `thumbs/${fileId}.webp`,
      });
      expect(thumbUpdated).toBe(true);
      const refreshedNode = await db.repos.nodes.findById(fileId);
      expect(refreshedNode?.thumbnailStatus).toBe("READY");
      expect(refreshedNode?.thumbnailKey).toBe(`thumbs/${fileId}.webp`);

      // Suspend user -> atomically deletes all their active sessions
      const suspendedOutcome = await db.repos.users.updateUserAdmin({
        userId,
        isActive: false,
        storageQuota: 20_000,
      });
      expect(suspendedOutcome.ok).toBe(true);
      if (suspendedOutcome.ok) {
        expect(suspendedOutcome.user.isActive).toBe(false);
        expect(suspendedOutcome.user.storageQuota).toBe(20_000);
      }
      expect(await db.repos.sessions.findValidSessionWithUser("sess-member")).toBeNull();
      expect(await db.repos.sessions.findValidSessionWithUser("sess-admin")).not.toBeNull();

      expect((await db.repos.users.getAdminStats()).activeUsers).toBe(1);
    });

    it("lists/deletes registration invites separately from password resets and selects only expired trashed roots", async () => {
      const regInvite = await db.repos.invites.create({
        tokenHash: "reg-hash-1",
        type: "REGISTRATION_INVITE",
        createdBy: adminId,
        maxUses: 5,
        expiresAt: Date.now() + 3600_000,
      });
      await db.repos.invites.create({
        tokenHash: "reset-hash-1",
        type: "PASSWORD_RESET",
        targetUserId: userId,
        createdBy: adminId,
        maxUses: 1,
        expiresAt: Date.now() + 3600_000,
      });

      const listed = await db.repos.invites.listByType("REGISTRATION_INVITE");
      expect(listed.map((i) => i.id)).toEqual([regInvite.id]);
      expect(await db.repos.invites.deleteById(regInvite.id)).toBe(true);
      expect(await db.repos.invites.deleteById(regInvite.id)).toBe(false);

      // Seed 1 old trashed node (40 days ago) and 1 recent trashed node (2 days ago)
      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      const oldId = Bun.randomUUIDv7();
      const recentId = Bun.randomUUIDv7();

      await db.repos.nodes.createFolderNode({
        id: oldId,
        ownerId: userId,
        parentId: null,
        type: "FOLDER",
        name: "OldTrash",
        path: `/${oldId}/`,
      });
      await db.repos.nodes.createFolderNode({
        id: recentId,
        ownerId: userId,
        parentId: null,
        type: "FOLDER",
        name: "RecentTrash",
        path: `/${recentId}/`,
      });

      await db.repos.nodes.trashSubtrees({
        ownerId: userId,
        rootPaths: [`/${oldId}/`],
        now: now - 40 * dayMs,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId: userId,
        rootPaths: [`/${recentId}/`],
        now: now - 2 * dayMs,
      });

      const expired = await db.repos.nodes.listExpiredTrashedRoots(now - 30 * dayMs);
      expect(expired).toEqual([{ id: oldId, ownerId: userId, path: `/${oldId}/` }]);
    });

    it("enforces atomic last-active-admin protection and collects storage/upload keys on deleteUserAccount", async () => {
      // Sole active admin cannot be deleted
      const blocked = await db.repos.users.deleteUserAccount(adminId);
      expect(blocked).toEqual({ ok: false, reason: "LAST_ACTIVE_ADMIN" });
      expect(await db.repos.users.findById(adminId)).not.toBeNull();

      // Seed a file node + active upload session for the member
      const fileId = Bun.randomUUIDv7();
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileId,
        ownerId: userId,
        parentId: null,
        type: "FILE",
        name: "archive.bin",
        path: `/${fileId}/`,
        size: 512,
        mimeType: "application/octet-stream",
        storageKey: "blobs/archive.bin",
        thumbnailKey: "thumbs/archive.webp",
        thumbnailStatus: "READY",
      });

      const createdUpload = await db.repos.uploadSessions.create({
        ownerId: userId,
        parentId: null,
        shareId: null,
        fileName: "pending.bin",
        mimeType: "application/octet-stream",
        totalSize: 1024,
        chunkSize: 1024,
        totalParts: 1,
        storageKey: "blobs/pending.bin",
        providerUploadId: "mpu-123",
        expiresAt: Date.now() + 60_000,
      });

      const deleted = await db.repos.users.deleteUserAccount(userId);
      expect(deleted.ok).toBe(true);
      if (deleted.ok) {
        expect(deleted.storageKeys).toEqual(["blobs/archive.bin"]);
        expect(deleted.thumbnailKeys).toEqual(["thumbs/archive.webp"]);
        expect(deleted.activeUploads).toEqual([
          { id: createdUpload.id, storageKey: "blobs/pending.bin", providerUploadId: "mpu-123" },
        ]);
      }

      // User, nodes, sessions, and upload sessions are cascaded away
      expect(await db.repos.users.findById(userId)).toBeNull();
      expect(await db.repos.nodes.findById(fileId)).toBeNull();
      expect(await db.repos.uploadSessions.findActive(createdUpload.id)).toBeNull();
    });
  },
);
