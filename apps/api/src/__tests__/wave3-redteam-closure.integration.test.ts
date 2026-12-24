import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../app";
import { parseEnv } from "../config/env";
import { SQLITE_MIGRATIONS_FOLDER, initializeDatabase } from "../db";
import type { StorageAdapter } from "../storage/adapter";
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

async function setupUserAndCookie(
  app: ReturnType<typeof createApp>["app"],
  email = "owner@test.dev",
) {
  const res = await app.request("/api/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost:8080" },
    body: JSON.stringify({
      email,
      password: "Password123!",
      name: "Owner",
      instanceName: "Vexel Test",
    }),
  });
  expect(res.status).toBe(201);
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const body = (await res.json()) as { user: { id: string } };
  return { cookie, userId: body.user.id };
}

describe("Wave 3 Red-Team Closure Proofs (Backend P0/P1/P2)", () => {
  it("P0 #1: HEAD /content on S3 direct-transfer never leaks presigned GET URL or bypasses maxDownloads", async () => {
    const dataDir = makeTempDir("vexel-rt-p0-head-");
    const env = parseEnv({
      NODE_ENV: "test",
      APP_URL: "http://localhost:8080",
      APP_SECRET: "a".repeat(64),
      DB_DRIVER: "sqlite",
      SQLITE_PATH: ":memory:",
      DATA_DIR: dataDir,
    });
    const db = await initializeDatabase(env);
    const localStorage = new LocalDiskAdapter(dataDir);

    let presignedCalls = 0;
    let getStreamCalls = 0;
    const fakeS3Storage: StorageAdapter = {
      driverName: "s3",
      supportsPresignedUrls: true,
      ping: () => localStorage.ping(),
      getDiskSpace: () => localStorage.getDiskSpace(),
      readRange: (p) => localStorage.readRange(p),
      putStream: (p) => localStorage.putStream(p),
      getStream: (p) => {
        getStreamCalls += 1;
        return localStorage.getStream(p);
      },
      stat: (key) => localStorage.stat(key),
      delete: (key) => localStorage.delete(key),
      deleteMany: (keys) => localStorage.deleteMany(keys),
      initMultipartUpload: (p) => localStorage.initMultipartUpload(p),
      uploadPart: (p) => localStorage.uploadPart(p),
      completeMultipartUpload: (p) => localStorage.completeMultipartUpload(p),
      abortMultipartUpload: (p) => localStorage.abortMultipartUpload(p),
      getPresignedDownloadUrl: async (p) => {
        presignedCalls += 1;
        return `https://s3.example.test/signed/${encodeURIComponent(p.key)}?sig=secret`;
      },
    };

    try {
      const { app } = createApp({ env, db, storage: fakeS3Storage });
      const { cookie, userId } = await setupUserAndCookie(app);

      const nodeId = Bun.randomUUIDv7();
      const content = new TextEncoder().encode("secret-file-payload");
      const storageKey = `blobs/${nodeId}`;
      await fakeS3Storage.putStream({
        key: storageKey,
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(content);
            controller.close();
          },
        }),
        contentLength: content.byteLength,
        mimeType: "text/plain",
      });

      const inserted = await db.repos.nodes.insertFileNodeWithQuota({
        id: nodeId,
        ownerId: userId,
        parentId: null,
        type: "FILE",
        name: "secret.txt",
        path: `/${nodeId}/`,
        size: content.byteLength,
        mimeType: "text/plain",
        storageKey,
      });
      expect(inserted.ok).toBe(true);

      // Owner HEAD must return 200 metadata, NEVER 302 presigned GET URL
      const ownerHead = await app.request(`/api/nodes/${nodeId}/content`, {
        method: "HEAD",
        headers: { Cookie: cookie },
      });
      expect(ownerHead.status).toBe(200);
      expect(ownerHead.headers.get("location")).toBeNull();
      expect(ownerHead.headers.get("content-length")).toBe(String(content.byteLength));
      expect(presignedCalls).toBe(0);
      expect(getStreamCalls).toBe(0);

      // Create share with maxDownloads: 1
      const shareRes = await app.request("/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({
          nodeId,
          permission: "VIEWER",
          allowDownload: true,
          maxDownloads: 1,
        }),
      });
      expect(shareRes.status).toBe(201);
      const { share } = (await shareRes.json()) as { share: { id: string; token: string } };

      // Repeated HEAD requests on public share must return 200 (never 302 Location) and keep downloadCount=0
      for (let i = 0; i < 3; i += 1) {
        const shareHead = await app.request(
          `/api/s/${share.token}/nodes/${nodeId}/content?download=1`,
          { method: "HEAD" },
        );
        expect(shareHead.status).toBe(200);
        expect(shareHead.headers.get("location")).toBeNull();
        expect(shareHead.headers.get("content-length")).toBe(String(content.byteLength));
      }
      expect(presignedCalls).toBe(0);
      expect(getStreamCalls).toBe(0);

      // First GET redirects to presigned URL and burns the single download
      const firstGet = await app.request(
        `/api/s/${share.token}/nodes/${nodeId}/content?download=1`,
        { method: "GET" },
      );
      expect(firstGet.status).toBe(302);
      expect(firstGet.headers.get("location")).toContain("https://s3.example.test/signed/");
      expect(presignedCalls).toBe(1);

      // Second GET is blocked with 410 SHARE_DOWNLOAD_LIMIT_REACHED
      const secondGet = await app.request(
        `/api/s/${share.token}/nodes/${nodeId}/content?download=1`,
        { method: "GET" },
      );
      expect(secondGet.status).toBe(410);
    } finally {
      await db.close();
    }
  });

  it("P0 #2: permanentlyDeleteSubtrees with requireTrashed + deletedBeforeMs never deletes concurrently restored active folders", async () => {
    const dataDir = makeTempDir("vexel-rt-p0-housekeeping-");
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

    try {
      const { app } = createApp({ env, db, storage });
      const { userId } = await setupUserAndCookie(app);

      const folderId = Bun.randomUUIDv7();
      const folderPath = `/${folderId}/`;
      await db.repos.nodes.createFolderNode({
        id: folderId,
        ownerId: userId,
        parentId: null,
        type: "FOLDER",
        name: "Important",
        path: folderPath,
        size: 0,
      });

      const oldDeletedAt = Date.now() - 40 * 24 * 60 * 60 * 1000;
      await db.repos.nodes.trashSubtrees({
        ownerId: userId,
        nodeIds: [folderId],
        rootPaths: [folderPath],
        now: oldDeletedAt,
      });

      const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
      const expired = await db.repos.nodes.listExpiredTrashedRoots(cutoffMs, 100);
      expect(expired).toHaveLength(1);
      expect(expired[0]?.id).toBe(folderId);

      // Simulate concurrent restore BEFORE HousekeepingJob calls permanentlyDeleteSubtrees
      const trashedNode = await db.repos.nodes.findByIdForOwner(userId, folderId);
      expect(trashedNode).not.toBeNull();
      if (trashedNode) {
        await db.repos.nodes.restoreSubtrees({ ownerId: userId, nodesToRestore: [trashedNode] });
      }

      // Sweep using stale snapshot from listExpiredTrashedRoots must delete 0 rows!
      const purgeById = await db.repos.nodes.permanentlyDeleteSubtrees({
        ownerId: userId,
        nodeIds: [folderId],
        rootPaths: [folderPath],
        requireTrashed: true,
        deletedBeforeMs: cutoffMs,
      });
      expect(purgeById.deletedCount).toBe(0);

      const purgeByPathOnly = await db.repos.nodes.permanentlyDeleteSubtrees({
        ownerId: userId,
        rootPaths: [folderPath],
        requireTrashed: true,
        deletedBeforeMs: cutoffMs,
      });
      expect(purgeByPathOnly.deletedCount).toBe(0);

      // Folder is still alive and active!
      const surviving = await db.repos.nodes.findByIdForOwner(userId, folderId);
      expect(surviving).not.toBeNull();
      expect(surviving?.deletedAt).toBeNull();
    } finally {
      await db.close();
    }
  });

  it("P1 #3: SQLite startup sync folds non-ASCII name_lower for upgraded DBs so search, uniqueness & moves work", async () => {
    const dataDir = makeTempDir("vexel-rt-p1-unicode-");
    const dbPath = join(dataDir, "upgrade.sqlite");

    // 1. Seed a pre-0007 database with non-ASCII uppercase filenames ("Été.png" in root & folderB)
    const journal = (await Bun.file(
      join(SQLITE_MIGRATIONS_FOLDER, "meta/_journal.json"),
    ).json()) as {
      entries: Array<{ tag: string; when: number }>;
    };
    const raw = new Database(dbPath, { create: true });
    try {
      raw.exec(
        "CREATE TABLE IF NOT EXISTS __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric);",
      );
      for (const entry of journal.entries) {
        if (entry.tag.startsWith("0007_")) continue;
        const sqlText = await Bun.file(join(SQLITE_MIGRATIONS_FOLDER, `${entry.tag}.sql`)).text();
        for (const stmt of sqlText.split("--> statement-breakpoint")) {
          const trimmed = stmt.trim();
          if (trimmed) raw.exec(trimmed);
        }
        raw
          .query("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
          .run(entry.tag, entry.when);
      }

      const userId = Bun.randomUUIDv7();
      const folderBId = Bun.randomUUIDv7();
      const fileRootId = Bun.randomUUIDv7();
      const fileBId = Bun.randomUUIDv7();
      const now = Date.now();
      raw
        .query(
          "INSERT INTO users (id, email, password_hash, name, role, storage_quota, storage_used, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'ADMIN', -1, 0, 1, ?, ?)",
        )
        .run(userId, "u@test.dev", "hash", "U", now, now);
      raw
        .query(
          "INSERT INTO nodes (id, owner_id, parent_id, type, name, path, size, is_starred, thumbnail_status, thumbnail_attempts, created_at, updated_at) VALUES (?, ?, NULL, 'FOLDER', 'FolderB', ?, 0, 0, 'NONE', 0, ?, ?)",
        )
        .run(folderBId, userId, `/${folderBId}/`, now, now);
      raw
        .query(
          "INSERT INTO nodes (id, owner_id, parent_id, type, name, path, size, is_starred, thumbnail_status, thumbnail_attempts, created_at, updated_at) VALUES (?, ?, NULL, 'FILE', 'Été.png', ?, 10, 0, 'NONE', 0, ?, ?)",
        )
        .run(fileRootId, userId, `/${fileRootId}/`, now, now);
      raw
        .query(
          "INSERT INTO nodes (id, owner_id, parent_id, type, name, path, size, is_starred, thumbnail_status, thumbnail_attempts, created_at, updated_at) VALUES (?, ?, ?, 'FILE', 'Été.png', ?, 10, 0, 'NONE', 0, ?, ?)",
        )
        .run(fileBId, userId, folderBId, `/${folderBId}/${fileBId}/`, now, now);
      raw.close();

      // 2. Boot initializeDatabase -> runs 0007 + syncUnicodeNameLowerSqlite
      const env = parseEnv({
        NODE_ENV: "test",
        APP_URL: "http://localhost:8080",
        APP_SECRET: "a".repeat(64),
        DB_DRIVER: "sqlite",
        SQLITE_PATH: dbPath,
        DATA_DIR: dataDir,
      });
      const db = await initializeDatabase(env);
      try {
        // Search for lowercase "été" finds both upgraded "Été.png" files!
        const hits = await db.repos.nodes.searchActive({
          ownerId: userId,
          query: "été",
          limit: 20,
        });
        expect(hits).toHaveLength(2);

        // Creating lowercase "été.png" in root must fail with NAME_CONFLICT (not create duplicate!)
        const createRes = await db.repos.nodes.createFolderAtomic({
          id: Bun.randomUUIDv7(),
          ownerId: userId,
          parentId: null,
          name: "été.png",
        });
        expect(createRes.ok).toBe(false);
        if (!createRes.ok) expect(createRes.reason).toBe("NAME_CONFLICT");

        // Moving root "Été.png" into FolderB (which already has "Été.png") returns NAME_CONFLICT, never 500!
        const moveRes = await db.repos.nodes.moveSubtrees({
          ownerId: userId,
          moves: [
            {
              nodeId: fileRootId,
              oldPath: `/${fileRootId}/`,
              newPath: `/${folderBId}/${fileRootId}/`,
              newParentId: folderBId,
            },
          ],
        });
        expect(moveRes.ok).toBe(false);
        if (!moveRes.ok) expect(moveRes.reason).toBe("NAME_CONFLICT");
      } finally {
        await db.close();
      }
    } finally {
      try {
        raw.close();
      } catch {
        // already closed
      }
    }
  });

  it("P1 #4: restoreSubtrees disambiguates same-millisecond trashed duplicate descendants without 500", async () => {
    const dataDir = makeTempDir("vexel-rt-p1-restore-");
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

    try {
      const { app } = createApp({ env, db, storage });
      const { userId } = await setupUserAndCookie(app);

      const folderId = Bun.randomUUIDv7();
      const fileAId = Bun.randomUUIDv7();
      const fileBId = Bun.randomUUIDv7();
      await db.repos.nodes.createFolderNode({
        id: folderId,
        ownerId: userId,
        parentId: null,
        type: "FOLDER",
        name: "Docs",
        path: `/${folderId}/`,
        size: 0,
      });
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileAId,
        ownerId: userId,
        parentId: folderId,
        type: "FILE",
        name: "doc.txt",
        path: `/${folderId}/${fileAId}/`,
        size: 10,
      });

      // Trash fileA at timestamp T
      const sameMs = Date.now();
      await db.repos.nodes.trashSubtrees({
        ownerId: userId,
        nodeIds: [fileAId],
        rootPaths: [`/${folderId}/${fileAId}/`],
        now: sameMs,
      });

      // Create new fileB with identical name in same folder, then trash folder at exact same ms T
      await db.repos.nodes.insertFileNodeWithQuota({
        id: fileBId,
        ownerId: userId,
        parentId: folderId,
        type: "FILE",
        name: "doc.txt",
        path: `/${folderId}/${fileBId}/`,
        size: 12,
      });
      await db.repos.nodes.trashSubtrees({
        ownerId: userId,
        nodeIds: [folderId],
        rootPaths: [`/${folderId}/`],
        now: sameMs,
      });

      const trashedFolder = await db.repos.nodes.findByIdForOwner(userId, folderId);
      expect(trashedFolder).not.toBeNull();
      const restoredCount = await db.repos.nodes.restoreSubtrees({
        ownerId: userId,
        nodesToRestore: trashedFolder ? [trashedFolder] : [],
      });
      expect(restoredCount).toBe(3);

      const children = await db.repos.nodes.listNodes({
        ownerId: userId,
        parentId: folderId,
        sortBy: "name",
        sortDir: "asc",
        limit: 10,
      });
      expect(children.items).toHaveLength(2);
      const names = children.items.map((n) => n.name).sort();
      expect(names).toEqual(["doc (restored).txt", "doc.txt"]);
    } finally {
      await db.close();
    }
  });

  it("P1 #6: LocalDiskAdapter.completeMultipartUpload maps missing temp upload dir ENOENT to 404 nonReopenable", async () => {
    const dataDir = makeTempDir("vexel-rt-p1-local-enoent-");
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

    try {
      const { app } = createApp({ env, db, storage });
      const { cookie } = await setupUserAndCookie(app);

      const initRes = await app.request("/api/uploads/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({
          parentId: null,
          fileName: "lost-temp.bin",
          mimeType: "application/octet-stream",
          totalSize: 100,
        }),
      });
      expect(initRes.status).toBe(201);
      const { uploadId } = (await initRes.json()) as { uploadId: string };

      // Wipe the entire temp upload directory before /complete
      rmSync(join(dataDir, "tmp", "uploads"), { recursive: true, force: true });

      const completeRes = await app.request(`/api/uploads/${uploadId}/complete`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost:8080",
          Cookie: cookie,
        },
        body: JSON.stringify({ parts: [{ partNumber: 1, etag: '"deadbeef"' }] }),
      });
      expect(completeRes.status).toBe(404);
      const errBody = (await completeRes.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe("UPLOAD_SESSION_NOT_FOUND");

      // Session must be ABORTED (not reopened to ACTIVE)
      const active = await db.repos.uploadSessions.findActive(uploadId);
      expect(active).toBeNull();
    } finally {
      await db.close();
    }
  });
});
