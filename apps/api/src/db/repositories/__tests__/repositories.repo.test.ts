import { Database } from "bun:sqlite";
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
  resolvePostgresSsl,
} from "../../index";
import { pathPrefixRange } from "../node.repo.types";

/** Retry `rmSync` up to `attempts` times with an async sleep between tries (Windows EBUSY on WAL files). */
async function removeWithRetry(path: string, attempts = 10, delayMs = 200): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      // On Windows, explicitly remove SQLite WAL/SHM sidecar files first to release OS locks sooner
      for (const ext of ["-wal", "-shm"]) {
        try {
          rmSync(`${path}/db/test.sqlite${ext}`, { force: true });
        } catch {
          // ignore - file may not exist
        }
      }
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === attempts - 1) return; // tolerate final cleanup failure - test logic already passed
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

  // Real in-process PostgreSQL engine (PGlite) running the exact production `migrations/pg/*.sql`
  // and exact production `createPgRepositories` code path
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
  "Database Repositories Contract Suite (%s dialect)",
  (dialect) => {
    let tempDir: string;
    let db: DatabaseContext;

    beforeEach(async () => {
      tempDir = mkdtempSync(join(tmpdir(), `vexel-repo-${dialect}-`));
      db = await createDialectTestDb(dialect, tempDir);
    });

    afterEach(async () => {
      // Force GC to release Bun.sqlite WAL file handles before rmSync on Windows
      if (dialect === "sqlite") Bun.gc(true);
      await db.close();
      await removeWithRetry(tempDir);
    });

    it("pings cleanly, seeds default settings, and enforces single-admin setup lock", async () => {
      expect(await db.ping()).toBe(true);

      const defaults = await db.repos.settings.getAll();
      expect(defaults.setup_completed).toBe(false);
      expect(defaults.instance_name).toBe("Vexel");
      expect(defaults.registration_mode).toBe("INVITE_ONLY");

      const first = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "Admin@Example.com",
          name: "Primary Admin",
          passwordHash: "hash-1",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: {
          tokenHash: "sess-hash-1",
          expiresAt: Date.now() + 60_000,
        },
      });
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.user.email).toBe("admin@example.com");
        expect(first.user.storageQuota).toBe(-1);
      }

      const second = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "attacker@example.com",
          name: "Attacker",
          passwordHash: "hash-2",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: {
          tokenHash: "sess-hash-2",
          expiresAt: Date.now() + 60_000,
        },
      });
      expect(second).toEqual({ ok: false, reason: "SETUP_ALREADY_COMPLETED" });
      expect(await db.repos.settings.get("setup_completed")).toBe(true);
    });

    it("enforces atomic single-use invite consumption and revokes sessions on password reset", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "admin@vexel.local",
          name: "Admin",
          passwordHash: "admin-hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: {
          tokenHash: "admin-sess",
          expiresAt: Date.now() + 60_000,
        },
      });
      if (!setup.ok) throw new Error("Setup failed");

      await db.repos.invites.create({
        tokenHash: "invite-single-use",
        type: "REGISTRATION_INVITE",
        createdBy: setup.user.id,
        maxUses: 1,
        expiresAt: Date.now() + 60_000,
      });

      const reg1 = await db.repos.users.registerUserWithSession({
        user: {
          email: "member1@vexel.local",
          name: "Member One",
          passwordHash: "pw-old",
          role: "USER",
          storageQuota: 1024 * 1024,
        },
        session: {
          tokenHash: "member1-sess-1",
          expiresAt: Date.now() + 60_000,
        },
        inviteTokenHash: "invite-single-use",
      });
      expect(reg1.ok).toBe(true);
      if (!reg1.ok) throw new Error("Registration failed");

      const reg2 = await db.repos.users.registerUserWithSession({
        user: {
          email: "member2@vexel.local",
          name: "Member Two",
          passwordHash: "pw-2",
          role: "USER",
          storageQuota: 1024 * 1024,
        },
        session: {
          tokenHash: "member2-sess-1",
          expiresAt: Date.now() + 60_000,
        },
        inviteTokenHash: "invite-single-use",
      });
      expect(reg2).toEqual({ ok: false, reason: "INVALID_INVITE_TOKEN" });

      await db.repos.invites.create({
        tokenHash: "reset-token-hash",
        type: "PASSWORD_RESET",
        targetUserId: reg1.user.id,
        createdBy: setup.user.id,
        maxUses: 1,
        expiresAt: Date.now() + 60_000,
      });

      const resetRes = await db.repos.invites.consumePasswordReset({
        tokenHash: "reset-token-hash",
        newPasswordHash: "pw-new",
      });
      expect(resetRes).toEqual({ ok: true, userId: reg1.user.id });

      const oldSession = await db.repos.sessions.findValidSessionWithUser("member1-sess-1");
      expect(oldSession).toBeNull();
    });

    it("prevents quota race exceedance and updates storageUsed accurately across permanent deletes", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "admin@vexel.local",
          name: "Admin",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-admin", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("Setup failed");

      const reg = await db.repos.users.registerUserWithSession({
        user: {
          email: "quota@vexel.local",
          name: "Quota User",
          passwordHash: "hash",
          role: "USER",
          storageQuota: 1000,
        },
        session: { tokenHash: "s-quota", expiresAt: Date.now() + 60_000 },
      });
      if (!reg.ok) throw new Error("Register failed");

      const fileId1 = Bun.randomUUIDv7();
      const fileId2 = Bun.randomUUIDv7();

      const [insert1, insert2] = await Promise.all([
        db.repos.nodes.insertFileNodeWithQuota({
          id: fileId1,
          ownerId: reg.user.id,
          parentId: null,
          type: "FILE",
          name: "part-a.bin",
          path: `/${fileId1}/`,
          size: 750,
          storageKey: `blobs/${fileId1}`,
        }),
        db.repos.nodes.insertFileNodeWithQuota({
          id: fileId2,
          ownerId: reg.user.id,
          parentId: null,
          type: "FILE",
          name: "part-b.bin",
          path: `/${fileId2}/`,
          size: 750,
          storageKey: `blobs/${fileId2}`,
        }),
      ]);

      const successes = [insert1, insert2].filter((r) => r.ok);
      const failures = [insert1, insert2].filter((r) => !r.ok);
      expect(successes.length).toBe(1);
      expect(failures).toEqual([{ ok: false, reason: "QUOTA_EXCEEDED" }]);

      const afterInsert = await db.repos.users.findById(reg.user.id);
      expect(afterInsert?.storageUsed).toBe(750);

      const winner = successes[0];
      if (!winner || !winner.ok) throw new Error("Missing winner");

      const delOutcome = await db.repos.nodes.permanentlyDeleteSubtrees({
        ownerId: reg.user.id,
        rootPaths: [winner.node.path],
      });
      expect(delOutcome.deletedCount).toBe(1);
      expect(delOutcome.freedBytes).toBe(750);
      expect(delOutcome.blobKeysToDelete).toEqual([`blobs/${winner.node.id}`]);

      const afterDelete = await db.repos.users.findById(reg.user.id);
      expect(afterDelete?.storageUsed).toBe(0);
    });

    it("rewrites subtree paths, paginates with cursors, escapes LIKE wildcards, and restores orphans to root", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "owner@vexel.local",
          name: "Owner",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-owner", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("Setup failed");
      const ownerId = setup.user.id;

      const folderAId = Bun.randomUUIDv7();
      const folderBId = Bun.randomUUIDv7();
      const subCId = Bun.randomUUIDv7();
      const fileDId = Bun.randomUUIDv7();
      const rootFileId = Bun.randomUUIDv7();

      await db.repos.nodes.createFolderNode({
        id: folderAId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "Projects",
        path: `/${folderAId}/`,
      });
      await db.repos.nodes.createFolderNode({
        id: folderBId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "Archive",
        path: `/${folderBId}/`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: rootFileId,
        ownerId,
        parentId: null,
        type: "FILE",
        name: "notes.md",
        path: `/${rootFileId}/`,
        size: 120,
        storageKey: `blobs/${rootFileId}`,
      });
      await db.repos.nodes.createFolderNode({
        id: subCId,
        ownerId,
        parentId: folderAId,
        type: "FOLDER",
        name: "2026_100%_Specs",
        path: `/${folderAId}/${subCId}/`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileDId,
        ownerId,
        parentId: subCId,
        type: "FILE",
        name: "readme.txt",
        path: `/${folderAId}/${subCId}/${fileDId}/`,
        size: 42,
        storageKey: `blobs/${fileDId}`,
      });

      // Keyset cursor pagination across folders-first then files
      const page1 = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        sortBy: "name",
        sortDir: "asc",
        limit: 2,
      });
      expect(page1.items.map((i) => i.name)).toEqual(["Archive", "Projects"]);
      expect(page1.nextCursor).toBeTruthy();

      const page2 = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        sortBy: "name",
        sortDir: "asc",
        cursor: page1.nextCursor ?? undefined,
        limit: 2,
      });
      expect(page2.items.map((i) => i.name)).toEqual(["notes.md"]);
      expect(page2.nextCursor).toBeNull();

      // Move Projects (/A/) into Archive (/B/) -> paths become /B/A/...
      await db.repos.nodes.moveSubtrees({
        ownerId,
        moves: [
          {
            nodeId: folderAId,
            oldPath: `/${folderAId}/`,
            newPath: `/${folderBId}/${folderAId}/`,
            newParentId: folderBId,
          },
        ],
      });

      const movedFile = await db.repos.nodes.findByIdForOwner(ownerId, fileDId);
      expect(movedFile?.path).toBe(`/${folderBId}/${folderAId}/${subCId}/${fileDId}/`);

      const searchHits = await db.repos.nodes.searchActive({
        ownerId,
        query: "100%_Specs",
        limit: 10,
      });
      expect(searchHits.map((n) => n.id)).toEqual([subCId]);

      await db.repos.nodes.trashSubtrees({ ownerId, rootPaths: [`/${folderBId}/${folderAId}/`] });
      const trashedSubC = await db.repos.nodes.findByIdForOwner(ownerId, subCId);
      if (!trashedSubC) throw new Error("Missing trashedSubC");

      await db.repos.nodes.restoreSubtrees({
        ownerId,
        nodesToRestore: [trashedSubC],
      });

      const restoredSubC = await db.repos.nodes.findByIdForOwner(ownerId, subCId);
      const restoredFileD = await db.repos.nodes.findByIdForOwner(ownerId, fileDId);
      expect(restoredSubC?.parentId).toBeNull();
      expect(restoredSubC?.deletedAt).toBeNull();
      expect(restoredSubC?.path).toBe(`/${subCId}/`);
      expect(restoredFileD?.deletedAt).toBeNull();
      expect(restoredFileD?.path).toBe(`/${subCId}/${fileDId}/`);

      // Keyset cursor pagination sorted by updatedAt DESC (exercises PG timestamptz + uuid cursor casts)
      const byDatePage1 = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        sortBy: "updatedAt",
        sortDir: "desc",
        limit: 2,
      });
      expect(byDatePage1.items.length).toBe(2);
      expect(byDatePage1.nextCursor).toBeTruthy();

      const byDatePage2 = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        sortBy: "updatedAt",
        sortDir: "desc",
        cursor: byDatePage1.nextCursor ?? undefined,
        limit: 2,
      });
      expect(byDatePage2.items.length).toBeGreaterThanOrEqual(1);
    });

    it("lists only trash roots and restores a trashed folder with its whole subtree in place", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "trash-roots@vexel.local",
          name: "Trash Owner",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-trash-roots", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("Setup failed");
      const ownerId = setup.user.id;

      const albumId = Bun.randomUUIDv7();
      const nestedId = Bun.randomUUIDv7();
      const trackId = Bun.randomUUIDv7();
      const nestedTrackId = Bun.randomUUIDv7();
      const looseFileId = Bun.randomUUIDv7();

      await db.repos.nodes.createFolderNode({
        id: albumId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "Album",
        path: `/${albumId}/`,
      });
      await db.repos.nodes.createFolderNode({
        id: nestedId,
        ownerId,
        parentId: albumId,
        type: "FOLDER",
        name: "Bonus",
        path: `/${albumId}/${nestedId}/`,
      });
      for (const [id, parentId, path] of [
        [trackId, albumId, `/${albumId}/${trackId}/`],
        [nestedTrackId, nestedId, `/${albumId}/${nestedId}/${nestedTrackId}/`],
        [looseFileId, null, `/${looseFileId}/`],
      ] as const) {
        await db.repos.nodes.insertFileNodeWithQuota({
          id,
          ownerId,
          parentId,
          type: "FILE",
          name: `file-${id.slice(-6)}.mp3`,
          path,
          size: 10,
          storageKey: `blobs/${id}`,
        });
      }

      await db.repos.nodes.trashSubtrees({ ownerId, rootPaths: [`/${albumId}/`] });

      // Trash exposes only the deleted folder; its 3 descendants stay nested inside it.
      const trash = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        trashed: true,
        sortBy: "name",
        sortDir: "asc",
        limit: 50,
      });
      expect(trash.items.map((n) => n.id)).toEqual([albumId]);

      // Selecting descendants together with their ancestor must not detach them to the root.
      const selection = await db.repos.nodes.findManyByIdsForOwner(ownerId, [
        trackId,
        nestedTrackId,
        nestedId,
        albumId,
      ]);
      const restored = await db.repos.nodes.restoreSubtrees({
        ownerId,
        nodesToRestore: selection,
      });
      expect(restored).toBe(4);

      const album = await db.repos.nodes.findByIdForOwner(ownerId, albumId);
      const track = await db.repos.nodes.findByIdForOwner(ownerId, trackId);
      const nestedTrack = await db.repos.nodes.findByIdForOwner(ownerId, nestedTrackId);
      expect(album?.deletedAt).toBeNull();
      expect(track?.parentId).toBe(albumId);
      expect(track?.path).toBe(`/${albumId}/${trackId}/`);
      expect(nestedTrack?.parentId).toBe(nestedId);
      expect(nestedTrack?.path).toBe(`/${albumId}/${nestedId}/${nestedTrackId}/`);

      const rootAfter = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        sortBy: "name",
        sortDir: "asc",
        limit: 50,
      });
      expect(rootAfter.items.map((n) => n.id).sort()).toEqual([albumId, looseFileId].sort());
    });

    it("permanently deletes only trashed items via permanentlyDeleteAllTrashed and refunds quota", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "trash-admin@vexel.local",
          name: "Trash Admin",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-trash-admin", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("Setup failed");
      const ownerId = setup.user.id;

      const activeId = Bun.randomUUIDv7();
      const trashId = Bun.randomUUIDv7();

      await db.repos.nodes.insertFileNodeWithQuota({
        id: activeId,
        ownerId,
        parentId: null,
        type: "FILE",
        name: "keep.txt",
        path: `/${activeId}/`,
        size: 300,
        storageKey: `blobs/${activeId}`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: trashId,
        ownerId,
        parentId: null,
        type: "FILE",
        name: "discard.txt",
        path: `/${trashId}/`,
        size: 500,
        storageKey: `blobs/${trashId}`,
        thumbnailKey: `thumbs/${trashId}`,
      });

      await db.repos.nodes.trashSubtrees({ ownerId, rootPaths: [`/${trashId}/`] });

      const outcome = await db.repos.nodes.permanentlyDeleteAllTrashed(ownerId);
      expect(outcome.deletedCount).toBe(1);
      expect(outcome.freedBytes).toBe(500);
      expect(outcome.blobKeysToDelete.sort()).toEqual([`blobs/${trashId}`, `thumbs/${trashId}`]);

      expect(await db.repos.nodes.findByIdForOwner(ownerId, activeId)).not.toBeNull();
      expect(await db.repos.nodes.findByIdForOwner(ownerId, trashId)).toBeNull();
      expect((await db.repos.users.findById(ownerId))?.storageUsed).toBe(300);

      // Second empty-trash call is idempotent and never double-credits storageUsed
      const emptyAgain = await db.repos.nodes.permanentlyDeleteAllTrashed(ownerId);
      expect(emptyAgain.deletedCount).toBe(0);
      expect(emptyAgain.freedBytes).toBe(0);
      expect((await db.repos.users.findById(ownerId))?.storageUsed).toBe(300);
    });

    it("validates inviteTokenHash before checking email existence to prevent INVITE_ONLY enumeration (Plan 004)", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "existing@vexel.local",
          name: "Existing",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-enum-1", expiresAt: Date.now() + 60_000 },
      });
      expect(setup.ok).toBe(true);

      // Registering with an existing email AND an invalid invite token must return INVALID_INVITE_TOKEN
      // on BOTH SQLite and PostgreSQL (never leaking EMAIL_ALREADY_EXISTS).
      const probe = await db.repos.users.registerUserWithSession({
        user: {
          email: "existing@vexel.local",
          name: "Probe",
          passwordHash: "hash",
          role: "USER",
          storageQuota: 1024,
        },
        session: { tokenHash: "s-enum-2", expiresAt: Date.now() + 60_000 },
        inviteTokenHash: "nonexistent-invite-hash",
      });
      expect(probe).toEqual({ ok: false, reason: "INVALID_INVITE_TOKEN" });
    });

    it("enforces atomic last-active-admin update, moveSubtrees cycle rejection, and restoreSubtrees deletedAt scoping (Plan 013)", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "solo-admin@vexel.local",
          name: "Solo Admin",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-p13-1", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("setup failed");
      const ownerId = setup.user.id;

      // 1. Atomic last-active-admin protection on demote & suspend
      expect(await db.repos.users.updateUserAdmin({ userId: ownerId, role: "USER" })).toEqual({
        ok: false,
        reason: "LAST_ACTIVE_ADMIN",
      });
      expect(await db.repos.users.updateUserAdmin({ userId: ownerId, isActive: false })).toEqual({
        ok: false,
        reason: "LAST_ACTIVE_ADMIN",
      });

      // 2. Atomic moveSubtrees rejects folder cycle even with stale precomputed paths
      const folderAId = Bun.randomUUIDv7();
      const folderBId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: folderAId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "FolderA",
        path: `/${folderAId}/`,
      });
      await db.repos.nodes.createFolderNode({
        id: folderBId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "FolderB",
        path: `/${folderBId}/`,
      });

      const move1 = await db.repos.nodes.moveSubtrees({
        ownerId,
        moves: [
          {
            nodeId: folderBId,
            oldPath: `/${folderBId}/`,
            newPath: `/${folderAId}/${folderBId}/`,
            newParentId: folderAId,
          },
        ],
      });
      expect(move1).toEqual({ ok: true, movedCount: 1 });

      // Stale concurrent attempt to move A into B (which is now inside A) must be rejected atomically
      const cycleAttempt = await db.repos.nodes.moveSubtrees({
        ownerId,
        moves: [
          {
            nodeId: folderAId,
            oldPath: `/${folderAId}/`,
            newPath: `/${folderBId}/${folderAId}/`,
            newParentId: folderBId,
          },
        ],
      });
      expect(cycleAttempt).toEqual({ ok: false, reason: "INVALID_NODE_MOVE" });

      // 3. restoreSubtrees must NOT resurrect a file deleted BEFORE its parent folder was deleted
      const parentId = Bun.randomUUIDv7();
      const oldFileId = Bun.randomUUIDv7();
      const newFileId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: parentId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "Docs",
        path: `/${parentId}/`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: oldFileId,
        ownerId,
        parentId,
        type: "FILE",
        name: "report.txt",
        path: `/${parentId}/${oldFileId}/`,
        size: 10,
        storageKey: `blobs/${oldFileId}`,
      });

      const tMonday = Date.now() - 10_000;
      const tTuesday = tMonday + 5_000;
      await db.repos.nodes.trashSubtrees({
        ownerId,
        rootPaths: [`/${parentId}/${oldFileId}/`],
        now: tMonday,
      });

      // Replace with a newer report.txt, then trash the whole folder on Tuesday
      await db.repos.nodes.insertFileNodeWithQuota({
        id: newFileId,
        ownerId,
        parentId,
        type: "FILE",
        name: "report.txt",
        path: `/${parentId}/${newFileId}/`,
        size: 20,
        storageKey: `blobs/${newFileId}`,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId,
        rootPaths: [`/${parentId}/`],
        now: tTuesday,
      });

      const trashedParent = await db.repos.nodes.findByIdForOwner(ownerId, parentId);
      if (!trashedParent) throw new Error("expected trashed parent");
      const restoredCount = await db.repos.nodes.restoreSubtrees({
        ownerId,
        nodesToRestore: [trashedParent],
      });
      // Only parent + newFileId (2 rows) restored; oldFileId stays trashed
      expect(restoredCount).toBe(2);
      expect((await db.repos.nodes.findByIdForOwner(ownerId, newFileId))?.deletedAt).toBeNull();
      expect((await db.repos.nodes.findByIdForOwner(ownerId, oldFileId))?.deletedAt).not.toBeNull();
    });

    it("keeps earlier-trashed children independently visible in Trash and preserves them when parent is permanently deleted", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "trash-indep@vexel.local",
          name: "Trash Enterprise Admin",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-trash-indep", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("setup failed");
      const ownerId = setup.user.id;

      const t0 = Date.now() - 40_000;
      const t1 = t0 + 10_000;
      const t2 = t1 + 10_000;
      const t3 = t2 + 10_000;

      // Tree 1: FolderA (trashed at T2) with early.txt (trashed at T1) and stay.txt (trashed at T2)
      const folderAId = Bun.randomUUIDv7();
      const earlyId = Bun.randomUUIDv7();
      const stayId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: folderAId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "FolderA",
        path: `/${folderAId}/`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: earlyId,
        ownerId,
        parentId: folderAId,
        type: "FILE",
        name: "early.txt",
        path: `/${folderAId}/${earlyId}/`,
        size: 100,
        storageKey: `blobs/${earlyId}`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: stayId,
        ownerId,
        parentId: folderAId,
        type: "FILE",
        name: "stay.txt",
        path: `/${folderAId}/${stayId}/`,
        size: 250,
        storageKey: `blobs/${stayId}`,
      });

      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [earlyId],
        rootPaths: [`/${folderAId}/${earlyId}/`],
        now: t1,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [folderAId],
        rootPaths: [`/${folderAId}/`],
        now: t2,
      });

      // 1. Both FolderA (T2) and early.txt (T1) must appear in Trash; stay.txt (T2) stays nested inside FolderA
      const trashList = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        trashed: true,
        sortBy: "name",
        sortDir: "asc",
        limit: 50,
      });
      expect(trashList.items.map((n) => n.name)).toEqual(["FolderA", "early.txt"]);

      // 2. Permanently deleting FolderA alone must preserve early.txt (detached to Trash root) and only free stay.txt's bytes
      const permA = await db.repos.nodes.permanentlyDeleteSubtrees({
        ownerId,
        nodeIds: [folderAId],
        rootPaths: [`/${folderAId}/`],
        requireTrashed: true,
      });
      expect(permA.deletedCount).toBe(2); // FolderA + stay.txt
      expect(permA.freedBytes).toBe(250);
      expect(permA.blobKeysToDelete).toEqual([`blobs/${stayId}`]);

      const survivingEarly = await db.repos.nodes.findByIdForOwner(ownerId, earlyId);
      expect(survivingEarly).not.toBeNull();
      expect(survivingEarly?.deletedAt).toBe(t1);
      expect(survivingEarly?.parentId).toBeNull();
      expect(survivingEarly?.path).toBe(`/${earlyId}/`);

      // Restoring surviving early.txt restores cleanly to Drive Root
      if (!survivingEarly) throw new Error("expected surviving early.txt");
      const restoredEarly = await db.repos.nodes.restoreSubtrees({
        ownerId,
        nodesToRestore: [survivingEarly],
      });
      expect(restoredEarly).toBe(1);
      const activeEarly = await db.repos.nodes.findByIdForOwner(ownerId, earlyId);
      expect(activeEarly?.deletedAt).toBeNull();
      expect(activeEarly?.parentId).toBeNull();
      expect(activeEarly?.path).toBe(`/${earlyId}/`);

      // 3. Multi-level nesting: GP (T3) -> Sub (T1) -> { subStay (T1), subEarlier (T0) }
      // Selecting BOTH GP and Sub for permanent delete must delete GP + Sub + subStay,
      // while detaching unselected subEarlier (T0 < T1) to Trash root.
      const gpId = Bun.randomUUIDv7();
      const subId = Bun.randomUUIDv7();
      const subStayId = Bun.randomUUIDv7();
      const subEarlierId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: gpId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "GrandParent",
        path: `/${gpId}/`,
      });
      await db.repos.nodes.createFolderNode({
        id: subId,
        ownerId,
        parentId: gpId,
        type: "FOLDER",
        name: "Sub",
        path: `/${gpId}/${subId}/`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: subStayId,
        ownerId,
        parentId: subId,
        type: "FILE",
        name: "sub-stay.txt",
        path: `/${gpId}/${subId}/${subStayId}/`,
        size: 40,
        storageKey: `blobs/${subStayId}`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: subEarlierId,
        ownerId,
        parentId: subId,
        type: "FILE",
        name: "sub-earlier.txt",
        path: `/${gpId}/${subId}/${subEarlierId}/`,
        size: 60,
        storageKey: `blobs/${subEarlierId}`,
      });

      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [subEarlierId],
        rootPaths: [`/${gpId}/${subId}/${subEarlierId}/`],
        now: t0,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [subId],
        rootPaths: [`/${gpId}/${subId}/`],
        now: t1,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [gpId],
        rootPaths: [`/${gpId}/`],
        now: t3,
      });

      const multiTrashList = await db.repos.nodes.listNodes({
        ownerId,
        parentId: null,
        trashed: true,
        sortBy: "name",
        sortDir: "asc",
        limit: 50,
      });
      expect(multiTrashList.items.map((n) => n.name)).toEqual([
        "GrandParent",
        "Sub",
        "sub-earlier.txt",
      ]);

      const permMulti = await db.repos.nodes.permanentlyDeleteSubtrees({
        ownerId,
        nodeIds: [gpId, subId],
        rootPaths: [`/${gpId}/`, `/${gpId}/${subId}/`],
        requireTrashed: true,
      });
      expect(permMulti.deletedCount).toBe(3); // GP + Sub + sub-stay.txt
      expect(permMulti.freedBytes).toBe(40);
      expect(permMulti.blobKeysToDelete).toEqual([`blobs/${subStayId}`]);

      const survivingSubEarlier = await db.repos.nodes.findByIdForOwner(ownerId, subEarlierId);
      expect(survivingSubEarlier).not.toBeNull();
      expect(survivingSubEarlier?.deletedAt).toBe(t0);
      expect(survivingSubEarlier?.parentId).toBeNull();
      expect(survivingSubEarlier?.path).toBe(`/${subEarlierId}/`);
    });

    it("paginates Unicode filenames without skips/duplicates and guards updateThumbnailState by onlyFromStatuses (Plan 014)", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "unicode-p14@vexel.local",
          name: "Unicode Admin",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-p14-1", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("setup failed");
      const ownerId = setup.user.id;

      const names = ["alpha.txt", "Éclair.txt", "Über.txt", "zeta.txt"];
      const createdIds: string[] = [];
      for (const name of names) {
        const id = Bun.randomUUIDv7();
        createdIds.push(id);
        await db.repos.nodes.insertFileNodeWithQuota({
          id,
          ownerId,
          parentId: null,
          type: "FILE",
          name,
          path: `/${id}/`,
          size: 10,
          storageKey: `blobs/${id}`,
          thumbnailStatus: "READY",
          thumbnailKey: `thumbs/${id}.webp`,
        });
      }

      // Paginate 1 item at a time across all 4 Unicode filenames -> must visit each exactly once
      const visited: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await db.repos.nodes.listNodes({
          ownerId,
          parentId: null,
          sortBy: "name",
          sortDir: "asc",
          cursor,
          limit: 1,
        });
        visited.push(...page.items.map((n) => n.name));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(visited.sort()).toEqual([...names].sort());

      // onlyFromStatuses: ["NONE"] must NOT clobber READY thumbnail
      const firstId = createdIds[0];
      if (!firstId) throw new Error("expected file id");
      const clobbered = await db.repos.nodes.updateThumbnailState({
        ownerId,
        nodeId: firstId,
        thumbnailStatus: "FAILED",
        onlyFromStatuses: ["NONE"],
      });
      expect(clobbered).toBe(false);
      expect((await db.repos.nodes.findByIdForOwner(ownerId, firstId))?.thumbnailStatus).toBe(
        "READY",
      );
    });

    it("sorts folder and file names naturally (Tugas 2 before Tugas 10) across cursor pagination, search, and shares", async () => {
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "natsort@vexel.local",
          name: "Natural Sort Admin",
          passwordHash: "hash",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "s-natsort", expiresAt: Date.now() + 60_000 },
      });
      if (!setup.ok) throw new Error("setup failed");
      const ownerId = setup.user.id;

      const parentId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: parentId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "Kuliah",
        path: `/${parentId}/`,
      });

      const folderNames = ["Tugas 10", "Tugas 2", "Tugas 1", "UTS", "Tugas 9", "Tugas 11"];
      for (const name of folderNames) {
        const id = Bun.randomUUIDv7();
        await db.repos.nodes.createFolderNode({
          id,
          ownerId,
          parentId,
          type: "FOLDER",
          name,
          path: `/${parentId}/${id}/`,
        });
      }

      const expectedAsc = ["Tugas 1", "Tugas 2", "Tugas 9", "Tugas 10", "Tugas 11", "UTS"];
      const paginatedAsc: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await db.repos.nodes.listNodes({
          ownerId,
          parentId,
          sortBy: "name",
          sortDir: "asc",
          cursor,
          limit: 2,
        });
        paginatedAsc.push(...page.items.map((n) => n.name));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(paginatedAsc).toEqual(expectedAsc);

      const descPage = await db.repos.nodes.listNodes({
        ownerId,
        parentId,
        sortBy: "name",
        sortDir: "desc",
        limit: 10,
      });
      expect(descPage.items.map((n) => n.name)).toEqual([...expectedAsc].reverse());

      const shareChildren = await db.repos.nodes.listChildrenForShare(ownerId, parentId);
      expect(shareChildren.map((n) => n.name)).toEqual(expectedAsc);

      const searched = await db.repos.nodes.searchActive({
        ownerId,
        query: "Tugas",
        limit: 10,
      });
      expect(searched.map((n) => n.name)).toEqual([
        "Tugas 1",
        "Tugas 2",
        "Tugas 9",
        "Tugas 10",
        "Tugas 11",
      ]);
    });

    it("enforces atomic createWithLimits, isolates guest pending bytes, and claims active uploads on share/subtree/trash abort (Plan 017)", async () => {
      const ownerId = Bun.randomUUIDv7();
      const setup = await db.repos.users.createFirstAdminWithSession({
        user: {
          id: ownerId,
          email: `p17-${dialect}@example.com`,
          name: "Owner",
          passwordHash: "h",
          role: "USER",
          storageQuota: 10_000,
        },
        session: {
          id: Bun.randomUUIDv7(),
          tokenHash: `tok-p17-${dialect}`,
          expiresAt: Date.now() + 60_000,
        },
      });
      expect(setup.ok).toBe(true);

      const rootId = Bun.randomUUIDv7();
      const rootFolder = await db.repos.nodes.createFolderNode({
        id: rootId,
        ownerId,
        parentId: null,
        type: "FOLDER",
        name: "SharedRoot",
        path: `/${rootId}/`,
      });
      const subId = Bun.randomUUIDv7();
      const subFolder = await db.repos.nodes.createFolderNode({
        id: subId,
        ownerId,
        parentId: rootFolder.id,
        type: "FOLDER",
        name: "Nested",
        path: `/${rootId}/${subId}/`,
      });
      const share = await db.repos.shares.create({
        nodeId: rootFolder.id,
        createdBy: ownerId,
        permission: "EDITOR",
        passwordHash: null,
        expiresAt: null,
        allowDownload: true,
        maxDownloads: null,
      });

      // Guest reserves 9_500 bytes across 2 sessions
      const g1 = await db.repos.uploadSessions.createWithLimits({
        ownerId,
        parentId: subFolder.id,
        shareId: share.id,
        fileName: "g1.bin",
        mimeType: "application/octet-stream",
        totalSize: 5_000,
        chunkSize: 5_000,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: "prov-g1",
        maxOwnerSessions: 32,
        maxGuestSessions: 2,
        workspacePlanBytes: 10_000,
      });
      expect(g1.ok).toBe(true);

      const g2 = await db.repos.uploadSessions.createWithLimits({
        ownerId,
        parentId: rootFolder.id,
        shareId: share.id,
        fileName: "g2.bin",
        mimeType: "application/octet-stream",
        totalSize: 4_500,
        chunkSize: 4_500,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: "prov-g2",
        maxOwnerSessions: 32,
        maxGuestSessions: 2,
        workspacePlanBytes: 10_000,
      });
      expect(g2.ok).toBe(true);

      // 3rd guest session rejected by maxGuestSessions = 2
      const g3 = await db.repos.uploadSessions.createWithLimits({
        ownerId,
        parentId: rootFolder.id,
        shareId: share.id,
        fileName: "g3.bin",
        mimeType: "application/octet-stream",
        totalSize: 100,
        chunkSize: 100,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: "prov-g3",
        maxOwnerSessions: 32,
        maxGuestSessions: 2,
        workspacePlanBytes: 10_000,
      });
      expect(g3).toEqual({ ok: false, reason: "TOO_MANY_GUEST_SESSIONS" });

      // Owner is NOT blocked by guest pending bytes (both owner quota & workspace plan)
      const o1 = await db.repos.uploadSessions.createWithLimits({
        ownerId,
        parentId: subFolder.id,
        shareId: null,
        fileName: "o1.bin",
        mimeType: "application/octet-stream",
        totalSize: 6_000,
        chunkSize: 6_000,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: "prov-o1",
        maxOwnerSessions: 32,
        maxGuestSessions: 2,
        workspacePlanBytes: 10_000,
      });
      expect(o1.ok).toBe(true);

      // Claim by shareId aborts only the 2 guest sessions
      const claimedShare = await db.repos.uploadSessions.claimActiveByShareId(share.id);
      expect(claimedShare.map((u) => u.providerUploadId).sort()).toEqual(["prov-g1", "prov-g2"]);

      // Claim by node subtree aborts the owner upload targeting nested subfolder
      const claimedSubtree = await db.repos.uploadSessions.claimActiveForNodeSubtrees(ownerId, [
        rootFolder.path,
      ]);
      expect(claimedSubtree.map((u) => u.providerUploadId)).toEqual(["prov-o1"]);

      // Trash rootFolder and create another upload pointing to it (simulating pre-trash active upload) -> claimActiveForAllTrashed finds it
      const o2 = await db.repos.uploadSessions.createWithLimits({
        ownerId,
        parentId: subFolder.id,
        shareId: null,
        fileName: "o2.bin",
        mimeType: "application/octet-stream",
        totalSize: 1_000,
        chunkSize: 1_000,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: "prov-o2",
        maxOwnerSessions: 32,
        maxGuestSessions: 2,
        workspacePlanBytes: 10_000,
      });
      expect(o2.ok).toBe(true);
      await db.repos.nodes.trashSubtrees({ ownerId, rootPaths: [rootFolder.path] });
      const claimedTrashed = await db.repos.uploadSessions.claimActiveForAllTrashed(ownerId);
      expect(claimedTrashed.map((u) => u.providerUploadId)).toEqual(["prov-o2"]);
    });

    it("enforces Unicode sibling uniqueness, atomic path derivation, ShareScope, depth, moved-parent restore & trash-only delete (Plan 018)", async () => {
      const ownerId = Bun.randomUUIDv7();
      await db.repos.users.createFirstAdminWithSession({
        user: {
          id: ownerId,
          email: `p18-${dialect}@example.com`,
          name: "Owner",
          passwordHash: "h",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: {
          id: Bun.randomUUIDv7(),
          tokenHash: `tok-p18-${dialect}`,
          expiresAt: Date.now() + 60_000,
        },
      });

      // 1. Unicode case-folding uniqueness across SQLite & PG: "Café" vs "CAFÉ" at root
      const cafeId = Bun.randomUUIDv7();
      const createdCafe = await db.repos.nodes.createFolderAtomic({
        id: cafeId,
        ownerId,
        parentId: null,
        name: "Café",
      });
      expect(createdCafe.ok).toBe(true);

      const dupCafe = await db.repos.nodes.createFolderAtomic({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: null,
        name: "CAFÉ",
      });
      expect(dupCafe).toEqual({ ok: false, reason: "NAME_CONFLICT" });

      // Case-only rename on the same node MUST still succeed
      const caseRename = await db.repos.nodes.renameNodeAtomic({
        ownerId,
        nodeId: cafeId,
        newName: "CAFÉ",
      });
      expect(caseRename.ok).toBe(true);
      if (caseRename.ok) {
        expect(caseRename.node.name).toBe("CAFÉ");
      }

      // 2. Stale input.path in insertFileNodeWithQuota is replaced by live parent path after move
      const folderA = await db.repos.nodes.createFolderAtomic({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: null,
        name: "FolderA",
      });
      const folderB = await db.repos.nodes.createFolderAtomic({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: null,
        name: "FolderB",
      });
      if (!folderA.ok || !folderB.ok) throw new Error("Expected folders");

      const staleParentPath = folderA.node.path;
      const moveRes = await db.repos.nodes.moveSubtrees({
        ownerId,
        moves: [
          {
            nodeId: folderA.node.id,
            oldPath: folderA.node.path,
            newPath: `${folderB.node.path}${folderA.node.id}/`,
            newParentId: folderB.node.id,
          },
        ],
      });
      expect(moveRes).toEqual({ ok: true, movedCount: 1 });

      const fileId = Bun.randomUUIDv7();
      const inserted = await db.repos.nodes.insertFileNodeWithQuota({
        id: fileId,
        ownerId,
        parentId: folderA.node.id,
        type: "FILE",
        name: "fresh.txt",
        path: `${staleParentPath}${fileId}/`, // intentionally stale!
        size: 100,
        mimeType: "text/plain",
        storageKey: `blobs/${fileId}`,
      });
      expect(inserted.ok).toBe(true);
      if (inserted.ok) {
        expect(inserted.node.path).toBe(`${folderB.node.path}${folderA.node.id}/${fileId}/`);
      }

      // 3. ShareScope violation when parent moved out of shareRoot
      const outOfScopeFile = await db.repos.nodes.insertFileNodeWithQuota({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: folderA.node.id,
        type: "FILE",
        name: "escaped.txt",
        path: `${staleParentPath}x/`,
        size: 50,
        mimeType: "text/plain",
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        scopeRootId: cafeId, // folderA is under folderB, not under cafeId
      });
      expect(outOfScopeFile).toEqual({ ok: false, reason: "OUT_OF_SHARE_SCOPE" });

      // Guest rename outside share scope rejected atomically
      const outOfScopeRename = await db.repos.nodes.renameNodeAtomic({
        ownerId,
        nodeId: fileId,
        newName: "hacked.txt",
        scopeRootId: cafeId,
      });
      expect(outOfScopeRename).toEqual({ ok: false, reason: "OUT_OF_SHARE_SCOPE" });

      // 4. Inserting into a trashed parent is rejected atomically (no active child under Trash!)
      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [fileId],
        rootPaths: [],
      });
      // Move folderA back to root while fileId is in Trash -> restore fileId must sync path to new folderA path!
      await db.repos.nodes.moveSubtrees({
        ownerId,
        moves: [
          {
            nodeId: folderA.node.id,
            oldPath: `${folderB.node.path}${folderA.node.id}/`,
            newPath: `/${folderA.node.id}/`,
            newParentId: null,
          },
        ],
      });
      const trashedFile = await db.repos.nodes.findByIdForOwner(ownerId, fileId);
      if (!trashedFile) throw new Error("Expected trashed file");
      const restoredCount = await db.repos.nodes.restoreSubtrees({
        ownerId,
        nodesToRestore: [trashedFile],
      });
      expect(restoredCount).toBe(1);
      const restoredFile = await db.repos.nodes.findByIdForOwner(ownerId, fileId);
      expect(restoredFile?.path).toBe(`/${folderA.node.id}/${fileId}/`);

      // Trash folderA -> creating folder or inserting file inside trashed folderA fails atomically
      await db.repos.nodes.trashSubtrees({
        ownerId,
        nodeIds: [folderA.node.id],
        rootPaths: [],
      });
      const childInTrashFolder = await db.repos.nodes.createFolderAtomic({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: folderA.node.id,
        name: "Ghost",
      });
      expect(childInTrashFolder).toEqual({ ok: false, reason: "PARENT_NOT_FOUND" });

      const fileInTrashFolder = await db.repos.nodes.insertFileNodeWithQuota({
        id: Bun.randomUUIDv7(),
        ownerId,
        parentId: folderA.node.id,
        type: "FILE",
        name: "ghost.txt",
        path: `/${folderA.node.id}/x/`,
        size: 10,
        mimeType: "text/plain",
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
      });
      expect(fileInTrashFolder).toEqual({ ok: false, reason: "PARENT_NOT_FOUND" });

      // 5. permanentlyDeleteSubtrees with requireTrashed: true rejects active folderB
      const rejectActive = await db.repos.nodes.permanentlyDeleteSubtrees({
        ownerId,
        nodeIds: [folderB.node.id],
        rootPaths: [],
        requireTrashed: true,
      });
      expect(rejectActive.rejectedNotTrashed).toBe(true);
      expect(rejectActive.deletedCount).toBe(0);

      // Plan 020: listExpiredTrashedRoots returns ONLY trashed roots (not child files inside trashed folderA)
      const expiredRoots = await db.repos.nodes.listExpiredTrashedRoots(Date.now() + 60_000, 100);
      expect(expiredRoots.map((r) => r.path)).toEqual([`/${folderA.node.id}/`]);
    });
  },
);

describe("PostgreSQL / Supabase Production Hardening", () => {
  it("uses native uuid/timestamptz/jsonb columns, enforces CHECK constraints, enables RLS on 9 tables, and auto-enables TLS", async () => {
    const pglite = new PGlite();
    try {
      const pgDb = drizzlePglite(pglite);
      await migratePglite(pgDb, { migrationsFolder: PG_MIGRATIONS_FOLDER });

      const rlsRes = await pglite.query<{ relname: string; relrowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relkind = 'r'
           AND c.relname IN ('users','sessions','nodes','shares','upload_sessions','system_settings','invites','job_locks','rate_limit_buckets')
         ORDER BY c.relname`,
      );
      expect(rlsRes.rows).toHaveLength(9);
      for (const row of rlsRes.rows) {
        expect(row.relrowsecurity).toBe(true);
      }

      const colsRes = await pglite.query<{
        table_name: string;
        column_name: string;
        data_type: string;
      }>(
        `SELECT table_name, column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'users' AND column_name IN ('id', 'created_at', 'updated_at'))
             OR (table_name = 'nodes' AND column_name IN ('id', 'owner_id', 'parent_id', 'deleted_at'))
             OR (table_name = 'upload_sessions' AND column_name IN ('id', 'uploaded_parts', 'expires_at'))
             OR (table_name = 'system_settings' AND column_name IN ('value', 'updated_at'))
           )
         ORDER BY table_name, column_name`,
      );
      const colTypeMap = new Map(
        colsRes.rows.map((r) => [`${r.table_name}.${r.column_name}`, r.data_type]),
      );
      expect(colTypeMap.get("users.id")).toBe("uuid");
      expect(colTypeMap.get("users.created_at")).toBe("timestamp with time zone");
      expect(colTypeMap.get("users.updated_at")).toBe("timestamp with time zone");
      expect(colTypeMap.get("nodes.id")).toBe("uuid");
      expect(colTypeMap.get("nodes.owner_id")).toBe("uuid");
      expect(colTypeMap.get("nodes.parent_id")).toBe("uuid");
      expect(colTypeMap.get("nodes.deleted_at")).toBe("timestamp with time zone");
      expect(colTypeMap.get("upload_sessions.id")).toBe("uuid");
      expect(colTypeMap.get("upload_sessions.uploaded_parts")).toBe("jsonb");
      expect(colTypeMap.get("upload_sessions.expires_at")).toBe("timestamp with time zone");
      expect(colTypeMap.get("system_settings.value")).toBe("jsonb");
      expect(colTypeMap.get("system_settings.updated_at")).toBe("timestamp with time zone");

      // CHECK constraint rejects invalid role or negative quota/size
      await expect(
        pglite.query(
          `INSERT INTO users (id, email, name, password_hash, role, storage_quota, created_at, updated_at)
           VALUES ($1, 'bad@example.com', 'Bad', 'h', 'SUPERADMIN', -1, now(), now())`,
          [Bun.randomUUIDv7()],
        ),
      ).rejects.toThrow();
    } finally {
      await pglite.close();
    }

    // Custom-CA cloud poolers (Supabase/Aiven) use encrypted TLS ("require") by default so
    // live deployments do not crash with SELF_SIGNED_CERT_IN_CHAIN, and upgrade to strict
    // verified TLS automatically when a CA bundle or verify-full is supplied.
    expect(
      resolvePostgresSsl(
        "auto",
        "postgresql://postgres.myref:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
      ),
    ).toBe("require");
    expect(
      resolvePostgresSsl(
        "auto",
        "postgresql://postgres:secret@db.myref.supabase.co:5432/postgres",
        "-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----",
      ),
    ).toEqual({
      rejectUnauthorized: true,
      ca: "-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----",
    });
    // Public-CA cloud hosts (Neon/Railway/Render) enforce rejectUnauthorized: true automatically
    // even when dashboard URLs include `?sslmode=require` (Plan 009)
    expect(
      resolvePostgresSsl("auto", "postgresql://user:secret@ep-cool.us-east-2.aws.neon.tech/vexel"),
    ).toEqual({ rejectUnauthorized: true });
    expect(
      resolvePostgresSsl(
        "auto",
        "postgresql://user:secret@ep-cool.us-east-2.aws.neon.tech/vexel?sslmode=require",
      ),
    ).toEqual({ rejectUnauthorized: true });
    expect(
      resolvePostgresSsl(
        "auto",
        "postgresql://postgres:secret@db.myref.supabase.co:5432/postgres?sslmode=require",
      ),
    ).toBe("require");
    expect(
      resolvePostgresSsl(
        "auto",
        "postgresql://postgres:secret@custom.pg.internal:5432/vexel?sslmode=verify-full",
      ),
    ).toEqual({ rejectUnauthorized: true });
    expect(
      resolvePostgresSsl("verify-full", "postgresql://postgres:secret@localhost:5432/vexel"),
    ).toEqual({ rejectUnauthorized: true });
    expect(
      resolvePostgresSsl("require", "postgresql://postgres:secret@selfsigned.internal:5432/vexel"),
    ).toBe("require");
    expect(resolvePostgresSsl("auto", "postgresql://postgres:secret@localhost:5432/vexel")).toBe(
      undefined,
    );
    expect(
      resolvePostgresSsl(
        "disable",
        "postgresql://postgres.myref:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
      ),
    ).toBe(false);
  });

  it("computes exact pathPrefixRange bounds and uses SQLite B-tree/partial indexes via EXPLAIN QUERY PLAN (Plan 008)", async () => {
    const [start, end] = pathPrefixRange("/abc/");
    expect(start).toBe("/abc/");
    expect(end).toBe("/abc0");
    expect("/abc/" >= start && "/abc/" < end).toBe(true);
    expect("/abc/def/" >= start && "/abc/def/" < end).toBe(true);
    expect("/abcd/" >= start && "/abcd/" < end).toBe(false);
    expect("/ab/" >= start && "/ab/" < end).toBe(false);
    expect(() => pathPrefixRange("/abc")).toThrow();

    const tempDir = mkdtempSync(join(tmpdir(), "vexel-explain-"));
    const sqlitePath = join(tempDir, "db", "test.sqlite");
    const env = parseEnv({
      NODE_ENV: "test",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: sqlitePath,
      DATA_DIR: tempDir,
    });
    const ctx = await initializeDatabase(env);
    try {
      const rawDb = new Database(sqlitePath, { readonly: true });
      try {
        const pathPlan = rawDb
          .query(
            "EXPLAIN QUERY PLAN SELECT id FROM nodes WHERE owner_id = ? AND path >= ? AND path < ?",
          )
          .all("owner-1", start, end) as Array<{ detail: string }>;
        expect(pathPlan.some((r) => r.detail.includes("idx_nodes_owner_path"))).toBe(true);

        const trashPlan = rawDb
          .query(
            "EXPLAIN QUERY PLAN SELECT id FROM nodes WHERE owner_id = ? AND deleted_at IS NOT NULL",
          )
          .all("owner-1") as Array<{ detail: string }>;
        expect(trashPlan.some((r) => r.detail.includes("idx_nodes_owner_deleted"))).toBe(true);

        const activityPlan = rawDb
          .query("EXPLAIN QUERY PLAN SELECT id FROM nodes WHERE type = 'FILE' AND created_at >= ?")
          .all(1_700_000_000_000) as Array<{ detail: string }>;
        expect(activityPlan.some((r) => r.detail.includes("idx_nodes_file_created_at"))).toBe(true);

        // Plan 010: Thumbnail recovery & queue queries MUST pick the aligned thumbnail partial
        // indexes (never hijacked by idx_nodes_file_created_at)
        const pendingThumbPlan = rawDb
          .query(
            "EXPLAIN QUERY PLAN SELECT id FROM nodes WHERE type = 'FILE' AND deleted_at IS NULL AND thumbnail_status = 'PENDING' AND created_at < ? ORDER BY created_at, id",
          )
          .all(1_700_000_000_000) as Array<{ detail: string }>;
        expect(
          pendingThumbPlan.some((r) => r.detail.includes("idx_nodes_pending_thumbnails")),
        ).toBe(true);
        expect(pendingThumbPlan.some((r) => r.detail.includes("idx_nodes_file_created_at"))).toBe(
          false,
        );

        const processingThumbPlan = rawDb
          .query(
            "EXPLAIN QUERY PLAN SELECT id FROM nodes WHERE type = 'FILE' AND deleted_at IS NULL AND thumbnail_status = 'PROCESSING' AND thumbnail_locked_until < ?",
          )
          .all(1_700_000_000_000) as Array<{ detail: string }>;
        expect(
          processingThumbPlan.some((r) => r.detail.includes("idx_nodes_processing_thumbnails")),
        ).toBe(true);
        expect(
          processingThumbPlan.some((r) => r.detail.includes("idx_nodes_file_created_at")),
        ).toBe(false);
      } finally {
        rawDb.close();
      }
    } finally {
      await ctx.close();
      Bun.gc(true);
      await removeWithRetry(tempDir);
    }
  });

  it("safely deduplicates pre-existing active duplicate siblings during 0007 upgrade migration on both SQLite and PostgreSQL (Plan 018)", async () => {
    const { readFileSync } = await import("node:fs");
    const splitSql = (sqlText: string) =>
      sqlText
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

    // 1. SQLite upgrade from 0000..0006 -> insert duplicates -> apply 0007
    const sqliteMigrDir = join(import.meta.dir, "../../migrations/sqlite");
    const sqlitePreFiles = [
      "0000_flashy_slyde.sql",
      "0001_sour_doomsday.sql",
      "0002_performance_indexes.sql",
      "0003_multi_container_leases.sql",
      "0004_hot_path_partial_indexes.sql",
      "0005_align_thumbnail_partial_indexes.sql",
      "0006_rate_limit_buckets.sql",
    ];
    const rawSqlite = new Database(":memory:");
    try {
      for (const f of sqlitePreFiles) {
        for (const stmt of splitSql(readFileSync(join(sqliteMigrDir, f), "utf8"))) {
          rawSqlite.exec(stmt);
        }
      }
      const ownerId = Bun.randomUUIDv7();
      const dup1 = Bun.randomUUIDv7();
      const dup2 = Bun.randomUUIDv7();
      rawSqlite.exec(
        `INSERT INTO users (id, email, name, password_hash, role, storage_quota, created_at, updated_at)
         VALUES ('${ownerId}', 'dup@example.com', 'Dup', 'h', 'USER', -1, 1000, 1000)`,
      );
      rawSqlite.exec(
        `INSERT INTO nodes (id, owner_id, parent_id, type, name, path, size, created_at, updated_at)
         VALUES
           ('${dup1}', '${ownerId}', NULL, 'FOLDER', 'Docs', '/${dup1}/', 0, 1000, 1000),
           ('${dup2}', '${ownerId}', NULL, 'FOLDER', 'docs', '/${dup2}/', 0, 2000, 2000)`,
      );

      for (const stmt of splitSql(
        readFileSync(join(sqliteMigrDir, "0007_active_sibling_uniqueness.sql"), "utf8"),
      )) {
        rawSqlite.exec(stmt);
      }

      const rows = rawSqlite
        .query("SELECT id, name, name_lower FROM nodes ORDER BY created_at ASC")
        .all() as Array<{ id: string; name: string; name_lower: string }>;
      expect(rows).toHaveLength(2);
      expect(rows[0]?.name).toBe("Docs");
      expect(rows[1]?.name).toStartWith("docs (2-");
      expect(rows[0]?.name_lower).not.toBe(rows[1]?.name_lower);

      // Unique index now blocks raw duplicate insert
      expect(() =>
        rawSqlite.exec(
          `INSERT INTO nodes (id, owner_id, parent_id, type, name, name_lower, path, size, created_at, updated_at)
           VALUES ('${Bun.randomUUIDv7()}', '${ownerId}', NULL, 'FOLDER', 'DOCS', 'docs', '/x/', 0, 3000, 3000)`,
        ),
      ).toThrow();
    } finally {
      rawSqlite.close();
    }

    // 2. PostgreSQL upgrade from 0000..0006 -> insert duplicates -> apply 0007
    const pgPreFiles = [
      "0000_friendly_kabuki.sql",
      "0001_performance_indexes.sql",
      "0002_multi_container_leases.sql",
      "0003_hot_path_partial_indexes.sql",
      "0004_align_thumbnail_partial_indexes.sql",
      "0005_drop_upload_sessions_parent_fk.sql",
      "0006_rate_limit_buckets.sql",
    ];
    const pglite = new PGlite();
    try {
      for (const f of pgPreFiles) {
        for (const stmt of splitSql(readFileSync(join(PG_MIGRATIONS_FOLDER, f), "utf8"))) {
          await pglite.exec(stmt);
        }
      }
      const ownerId = Bun.randomUUIDv7();
      const dup1 = Bun.randomUUIDv7();
      const dup2 = Bun.randomUUIDv7();
      await pglite.query(
        `INSERT INTO users (id, email, name, password_hash, role, storage_quota, created_at, updated_at)
         VALUES ($1, 'dup-pg@example.com', 'Dup', 'h', 'USER', -1, now(), now())`,
        [ownerId],
      );
      await pglite.query(
        `INSERT INTO nodes (id, owner_id, parent_id, type, name, path, size, created_at, updated_at)
         VALUES
           ($1, $2, NULL, 'FOLDER', 'Docs', $3, 0, to_timestamp(1000), to_timestamp(1000)),
           ($4, $2, NULL, 'FOLDER', 'docs', $5, 0, to_timestamp(2000), to_timestamp(2000))`,
        [dup1, ownerId, `/${dup1}/`, dup2, `/${dup2}/`],
      );

      for (const stmt of splitSql(
        readFileSync(join(PG_MIGRATIONS_FOLDER, "0007_active_sibling_uniqueness.sql"), "utf8"),
      )) {
        await pglite.exec(stmt);
      }

      const pgRows = await pglite.query<{ id: string; name: string; name_lower: string }>(
        "SELECT id, name, name_lower FROM nodes ORDER BY created_at ASC",
      );
      expect(pgRows.rows).toHaveLength(2);
      expect(pgRows.rows[0]?.name).toBe("Docs");
      expect(pgRows.rows[1]?.name).toStartWith("docs (2-");
      expect(pgRows.rows[0]?.name_lower).not.toBe(pgRows.rows[1]?.name_lower);

      // Unique index now blocks raw duplicate insert
      await expect(
        pglite.query(
          `INSERT INTO nodes (id, owner_id, parent_id, type, name, name_lower, path, size, created_at, updated_at)
           VALUES ($1, $2, NULL, 'FOLDER', 'DOCS', 'docs', '/x/', 0, now(), now())`,
          [Bun.randomUUIDv7(), ownerId],
        ),
      ).rejects.toThrow();
    } finally {
      await pglite.close();
    }
  });
});
