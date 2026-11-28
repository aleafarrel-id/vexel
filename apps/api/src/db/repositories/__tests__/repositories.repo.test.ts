import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "../../../config/env";
import { type DatabaseContext, initializeDatabase } from "../../index";

describe("Database Repositories Seam (SQLite WAL + Drizzle Builder)", () => {
  let tempDir: string;
  let db: DatabaseContext;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vexel-repo-test-"));
    const env = parseEnv({
      NODE_ENV: "test",
      DB_DRIVER: "sqlite",
      SQLITE_PATH: join(tempDir, "db", "test.sqlite"),
      DATA_DIR: tempDir,
    });
    db = await initializeDatabase(env);
  });

  afterEach(async () => {
    await db.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("seeds default system settings and enforces single-admin setup lock", async () => {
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

    // Issue password reset token for Member One and verify session revocation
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

    // Prior session must be revoked immediately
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
        storageQuota: 1000, // 1000 bytes strict limit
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

  it("rewrites subtree Materialized Paths on move, escapes LIKE wildcards, and falls back orphaned restores to root", async () => {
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

    // Search with literal `%` and `_` wildcards should match only `2026_100%_Specs`, not `Archive`
    const searchHits = await db.repos.nodes.searchActive({
      ownerId,
      query: "100%_Specs",
      limit: 10,
    });
    expect(searchHits.map((n) => n.id)).toEqual([subCId]);

    // Trash subC, then trash folderA so subC's parent is trashed when subC is restored individually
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
  });
});
