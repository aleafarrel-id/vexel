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
  for (let i = 0; i < attempts; i++) {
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
  "Share & UploadSession Repositories Contract Suite (%s dialect)",
  (dialect) => {
    let tempDir: string;
    let db: DatabaseContext;
    let aliceId: string;
    let bobId: string;
    let folderId: string;

    beforeEach(async () => {
      tempDir = mkdtempSync(join(tmpdir(), `vexel-share-upload-${dialect}-`));
      db = await createDialectTestDb(dialect, tempDir);

      const adminRes = await db.repos.users.createFirstAdminWithSession({
        user: {
          email: "alice@vexel.local",
          name: "Alice",
          passwordHash: "hash-a",
          role: "ADMIN",
          storageQuota: -1,
        },
        session: { tokenHash: "sess-a", expiresAt: Date.now() + 60_000 },
      });
      if (!adminRes.ok) throw new Error("Failed to seed Alice");
      aliceId = adminRes.user.id;

      const bobRes = await db.repos.users.registerUserWithSession({
        user: {
          email: "bob@vexel.local",
          name: "Bob",
          passwordHash: "hash-b",
          role: "USER",
          storageQuota: 1024 * 1024,
        },
        session: { tokenHash: "sess-b", expiresAt: Date.now() + 60_000 },
      });
      if (!bobRes.ok) throw new Error("Failed to seed Bob");
      bobId = bobRes.user.id;

      folderId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: folderId,
        ownerId: aliceId,
        parentId: null,
        type: "FOLDER",
        name: "SharedDocs",
        path: `/${folderId}/`,
      });
    });

    afterEach(async () => {
      if (dialect === "sqlite") Bun.gc(true);
      await db.close();
      await removeWithRetry(tempDir);
    });

    it("supports ShareRepository CRUD, cross-user ownership guards, and atomic maxDownloads enforcement", async () => {
      const share = await db.repos.shares.create({
        nodeId: folderId,
        createdBy: aliceId,
        permission: "VIEWER",
        passwordHash: "argon2-initial",
        expiresAt: Date.now() + 60_000,
        allowDownload: true,
        maxDownloads: 2,
      });

      expect(share.token.length).toBeGreaterThanOrEqual(21);
      expect(share.downloadCount).toBe(0);

      const byToken = await db.repos.shares.findByToken(share.token);
      expect(byToken?.id).toBe(share.id);

      const byId = await db.repos.shares.findById(share.id);
      expect(byId?.token).toBe(share.token);

      const aliceList = await db.repos.shares.listByCreatedBy(aliceId);
      expect(aliceList).toHaveLength(1);
      expect(await db.repos.shares.listByCreatedBy(bobId)).toHaveLength(0);
      expect(await db.repos.shares.listByNodeId(folderId, aliceId)).toHaveLength(1);
      expect(await db.repos.shares.listByNodeId(folderId, bobId)).toHaveLength(0);

      // Active shared node lookup respects expiry and download limits
      const activeSet = await db.repos.shares.findActiveSharedNodeIds(
        aliceId,
        [folderId],
        Date.now(),
      );
      expect(activeSet.has(folderId)).toBe(true);
      const expiredCheck = await db.repos.shares.findActiveSharedNodeIds(
        aliceId,
        [folderId],
        Date.now() + 120_000,
      );
      expect(expiredCheck.has(folderId)).toBe(false);

      // Cross-user anti-IDOR: Bob cannot update or delete Alice's share
      const bobUpdate = await db.repos.shares.update(share.id, bobId, { permission: "EDITOR" });
      expect(bobUpdate).toBeNull();
      expect(await db.repos.shares.deleteById(share.id, bobId)).toBe(false);

      // Empty update guard does not throw SQL error
      const noopUpdate = await db.repos.shares.update(share.id, aliceId, {});
      expect(noopUpdate?.permission).toBe("VIEWER");

      // Owner updates permission & clears password
      const updated = await db.repos.shares.update(share.id, aliceId, {
        permission: "EDITOR",
        passwordHash: null,
        expiresAt: null,
      });
      expect(updated?.permission).toBe("EDITOR");
      expect(updated?.passwordHash).toBeNull();
      expect(updated?.expiresAt).toBeNull();

      // Atomic maxDownloads enforcement (limit = 2; 3 concurrent attempts -> exactly 2 succeed)
      const attempts = await Promise.all([
        db.repos.shares.atomicIncrementDownload(share.id),
        db.repos.shares.atomicIncrementDownload(share.id),
        db.repos.shares.atomicIncrementDownload(share.id),
      ]);
      expect(attempts.filter(Boolean)).toHaveLength(2);
      expect(attempts.filter((ok) => !ok)).toHaveLength(1);

      const afterCap = await db.repos.shares.findById(share.id);
      expect(afterCap?.downloadCount).toBe(2);

      // Removing maxDownloads allows unlimited increments
      await db.repos.shares.update(share.id, aliceId, { maxDownloads: null });
      expect(await db.repos.shares.atomicIncrementDownload(share.id)).toBe(true);
      expect((await db.repos.shares.findById(share.id))?.downloadCount).toBe(3);

      // Owner revokes share
      expect(await db.repos.shares.deleteById(share.id, aliceId)).toBe(true);
      expect(await db.repos.shares.findByToken(share.token)).toBeNull();
    });

    it("supports UploadSessionRepository lifecycle, JSON part append, scoped anti-IDOR, and expiry purging", async () => {
      const share = await db.repos.shares.create({
        nodeId: folderId,
        createdBy: aliceId,
        permission: "EDITOR",
        passwordHash: null,
        expiresAt: null,
        allowDownload: true,
        maxDownloads: null,
      });

      // Private owner session (shareId = null)
      const privateSession = await db.repos.uploadSessions.create({
        ownerId: aliceId,
        parentId: null,
        shareId: null,
        fileName: "archive.tar.gz",
        mimeType: "application/gzip",
        totalSize: 10_485_760,
        chunkSize: 5_242_880,
        totalParts: 2,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: Bun.randomUUIDv7(),
      });

      // Guest share session (shareId = share.id)
      const guestSession = await db.repos.uploadSessions.create({
        ownerId: aliceId,
        parentId: folderId,
        shareId: share.id,
        fileName: "guest-photo.png",
        mimeType: "image/png",
        totalSize: 4096,
        chunkSize: 5_242_880,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: Bun.randomUUIDv7(),
      });

      // Cross-user anti-IDOR
      expect(await db.repos.uploadSessions.findActiveForOwner(privateSession.id, bobId)).toBeNull();
      expect(
        await db.repos.uploadSessions.findByIdScoped({
          id: privateSession.id,
          ownerId: bobId,
          shareId: null,
        }),
      ).toBeNull();

      // Share-scope anti-IDOR: guest cannot access owner's private session; owner private route cannot touch guest session
      expect(
        await db.repos.uploadSessions.findByIdScoped({
          id: privateSession.id,
          ownerId: aliceId,
          shareId: share.id,
        }),
      ).toBeNull();
      expect(
        await db.repos.uploadSessions.findByIdScoped({
          id: guestSession.id,
          ownerId: aliceId,
          shareId: null,
        }),
      ).toBeNull();
      expect(
        (
          await db.repos.uploadSessions.findByIdScoped({
            id: guestSession.id,
            ownerId: aliceId,
            shareId: share.id,
          })
        )?.id,
      ).toBe(guestSession.id);

      // Append parts into JSON array (tests SQLite json_insert and PostgreSQL jsonb || parity)
      await db.repos.uploadSessions.appendPart(
        privateSession.id,
        JSON.stringify({ partNumber: 1, etag: '"etag-1"', size: 5_242_880 }),
      );
      await db.repos.uploadSessions.appendPart(
        privateSession.id,
        JSON.stringify({ partNumber: 2, etag: '"etag-2"', size: 5_242_880 }),
      );

      const reloaded = await db.repos.uploadSessions.findActive(privateSession.id);
      expect(reloaded).not.toBeNull();
      const parsedParts = JSON.parse(reloaded?.uploadedPartsJson ?? "[]") as Array<{
        partNumber: number;
        etag: string;
        size: number;
      }>;
      expect(parsedParts).toEqual([
        { partNumber: 1, etag: '"etag-1"', size: 5_242_880 },
        { partNumber: 2, etag: '"etag-2"', size: 5_242_880 },
      ]);

      // markCompleted transitions ACTIVE -> COMPLETED once (idempotent false on 2nd call)
      expect(await db.repos.uploadSessions.markCompleted(privateSession.id)).toBe(true);
      expect(await db.repos.uploadSessions.markCompleted(privateSession.id)).toBe(false);
      expect(await db.repos.uploadSessions.findActive(privateSession.id)).toBeNull();

      // Expired ACTIVE session is excluded from findActive, visible to findByIdScoped, and purged by purgeExpired
      const expiredSession = await db.repos.uploadSessions.create({
        ownerId: aliceId,
        parentId: null,
        shareId: null,
        fileName: "stale.bin",
        mimeType: "application/octet-stream",
        totalSize: 1024,
        chunkSize: 5_242_880,
        totalParts: 1,
        storageKey: `blobs/${Bun.randomUUIDv7()}`,
        providerUploadId: Bun.randomUUIDv7(),
        expiresAt: Date.now() - 10_000,
      });

      expect(await db.repos.uploadSessions.findActive(expiredSession.id)).toBeNull();
      expect(
        (
          await db.repos.uploadSessions.findByIdScoped({
            id: expiredSession.id,
            ownerId: aliceId,
            shareId: null,
          })
        )?.status,
      ).toBe("ACTIVE");

      const purged = await db.repos.uploadSessions.purgeExpired();
      expect(purged.map((row) => row.id)).toEqual([expiredSession.id]);
      // Active non-expired guestSession remains untouched
      expect(await db.repos.uploadSessions.findActive(guestSession.id)).not.toBeNull();

      await db.repos.uploadSessions.markAborted(guestSession.id);
      expect(await db.repos.uploadSessions.findActive(guestSession.id)).toBeNull();
    });

    it("orders NodeRepository.listChildrenForShare deterministically (folders first, case-insensitive name, excludes trash)", async () => {
      const subZ = Bun.randomUUIDv7();
      const subA = Bun.randomUUIDv7();
      const fileB = Bun.randomUUIDv7();
      const fileA = Bun.randomUUIDv7();
      const trashedFile = Bun.randomUUIDv7();

      await db.repos.nodes.createFolderNode({
        id: subZ,
        ownerId: aliceId,
        parentId: folderId,
        type: "FOLDER",
        name: "zeta",
        path: `/${folderId}/${subZ}/`,
      });
      await db.repos.nodes.createFolderNode({
        id: subA,
        ownerId: aliceId,
        parentId: folderId,
        type: "FOLDER",
        name: "Alpha",
        path: `/${folderId}/${subA}/`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileB,
        ownerId: aliceId,
        parentId: folderId,
        type: "FILE",
        name: "beta.txt",
        path: `/${folderId}/${fileB}/`,
        size: 10,
        storageKey: `blobs/${fileB}`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileA,
        ownerId: aliceId,
        parentId: folderId,
        type: "FILE",
        name: "Aardvark.txt",
        path: `/${folderId}/${fileA}/`,
        size: 10,
        storageKey: `blobs/${fileA}`,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: trashedFile,
        ownerId: aliceId,
        parentId: folderId,
        type: "FILE",
        name: "deleted.txt",
        path: `/${folderId}/${trashedFile}/`,
        size: 10,
        storageKey: `blobs/${trashedFile}`,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId: aliceId,
        rootPaths: [`/${folderId}/${trashedFile}/`],
      });

      const children = await db.repos.nodes.listChildrenForShare(aliceId, folderId);
      expect(children.map((n) => n.name)).toEqual(["Alpha", "zeta", "Aardvark.txt", "beta.txt"]);
    });
  },
);
