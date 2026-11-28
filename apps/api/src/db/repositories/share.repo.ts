import { randomBytes } from "node:crypto";
import type { SharePermission } from "@vexel/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { sharesPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { sharesSqlite } from "../schema/sqlite";
import type { ShareRow } from "../schema/types";

// ---------------------------------------------------------------------------
// Token generation — 24-byte (32-char) CSPRNG base64url capability token
// ---------------------------------------------------------------------------

export function generateShareToken(): string {
  return randomBytes(24).toString("base64url");
}

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

export interface CreateShareInput {
  readonly nodeId: string;
  readonly createdBy: string;
  readonly permission: SharePermission;
  readonly passwordHash: string | null;
  readonly expiresAt: number | null;
  readonly allowDownload: boolean;
  readonly maxDownloads: number | null;
}

export interface UpdateShareInput {
  readonly permission?: SharePermission;
  /** `null` explicitly clears the password. */
  readonly passwordHash?: string | null;
  /** `null` explicitly clears the expiry. */
  readonly expiresAt?: number | null;
  readonly allowDownload?: boolean;
  /** `null` explicitly removes the download cap. */
  readonly maxDownloads?: number | null;
}

export interface ShareRepository {
  /** Find a share by its public capability token. */
  findByToken(token: string): Promise<ShareRow | null>;
  /** Find a share by its database primary key (owner operations). */
  findById(id: string): Promise<ShareRow | null>;
  /** List all shares created by a given user. */
  listByCreatedBy(createdBy: string): Promise<ShareRow[]>;
  /** Create a new share link. Returns the generated row. */
  create(input: CreateShareInput): Promise<ShareRow>;
  /** Update share settings. Returns `null` if the share was not found. */
  update(id: string, createdBy: string, input: UpdateShareInput): Promise<ShareRow | null>;
  /** Delete a share (revoke). Returns true if deleted, false if not found. */
  deleteById(id: string, createdBy: string): Promise<boolean>;
  /**
   * Atomically increment `download_count` and return true when the new count
   * does not exceed `max_downloads` (or `max_downloads` is null).
   * Returns false if the limit is already hit (should respond 410).
   */
  atomicIncrementDownload(id: string): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// SQLite implementation
// ---------------------------------------------------------------------------

export function createSqliteShareRepository(db: BunSQLiteDatabase): ShareRepository {
  return {
    async findByToken(token) {
      const rows = await db
        .select()
        .from(sharesSqlite)
        .where(eq(sharesSqlite.token, token))
        .limit(1);
      return rows[0] ?? null;
    },

    async findById(id) {
      const rows = await db.select().from(sharesSqlite).where(eq(sharesSqlite.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByCreatedBy(createdBy) {
      return db
        .select()
        .from(sharesSqlite)
        .where(eq(sharesSqlite.createdBy, createdBy))
        .orderBy(desc(sharesSqlite.createdAt));
    },

    async create(input) {
      const id = Bun.randomUUIDv7();
      const token = generateShareToken();
      const now = Date.now();
      const rows = await db
        .insert(sharesSqlite)
        .values({
          id,
          token,
          nodeId: input.nodeId,
          createdBy: input.createdBy,
          permission: input.permission,
          passwordHash: input.passwordHash,
          expiresAt: input.expiresAt,
          allowDownload: input.allowDownload,
          downloadCount: 0,
          maxDownloads: input.maxDownloads,
          createdAt: now,
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error("Failed to insert share row.");
      return row;
    },

    async update(id, createdBy, input) {
      const setClause: Partial<typeof sharesSqlite.$inferInsert> = {};
      if (input.permission !== undefined) setClause.permission = input.permission;
      if ("passwordHash" in input) setClause.passwordHash = input.passwordHash;
      if ("expiresAt" in input) setClause.expiresAt = input.expiresAt;
      if (input.allowDownload !== undefined) setClause.allowDownload = input.allowDownload;
      if ("maxDownloads" in input) setClause.maxDownloads = input.maxDownloads;

      if (Object.keys(setClause).length === 0) {
        const existing = await db
          .select()
          .from(sharesSqlite)
          .where(and(eq(sharesSqlite.id, id), eq(sharesSqlite.createdBy, createdBy)))
          .limit(1);
        return existing[0] ?? null;
      }

      const rows = await db
        .update(sharesSqlite)
        .set(setClause)
        .where(and(eq(sharesSqlite.id, id), eq(sharesSqlite.createdBy, createdBy)))
        .returning();
      return rows[0] ?? null;
    },

    async deleteById(id, createdBy) {
      const rows = await db
        .delete(sharesSqlite)
        .where(and(eq(sharesSqlite.id, id), eq(sharesSqlite.createdBy, createdBy)))
        .returning({ id: sharesSqlite.id });
      return rows.length > 0;
    },

    async atomicIncrementDownload(id) {
      // Atomic conditional increment: only increment if max_downloads is not yet reached.
      // Returns the new count or null if limit hit.
      const rows = await db
        .update(sharesSqlite)
        .set({
          downloadCount: sql<number>`${sharesSqlite.downloadCount} + 1`,
        })
        .where(
          and(
            eq(sharesSqlite.id, id),
            sql`(${sharesSqlite.maxDownloads} IS NULL OR ${sharesSqlite.downloadCount} < ${sharesSqlite.maxDownloads})`,
          ),
        )
        .returning({ newCount: sharesSqlite.downloadCount });
      return rows.length > 0;
    },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL implementation
// ---------------------------------------------------------------------------

export function createPgShareRepository(db: AnyPgDatabase): ShareRepository {
  return {
    async findByToken(token) {
      const rows = await db.select().from(sharesPg).where(eq(sharesPg.token, token)).limit(1);
      return rows[0] ?? null;
    },

    async findById(id) {
      const rows = await db.select().from(sharesPg).where(eq(sharesPg.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByCreatedBy(createdBy) {
      return db
        .select()
        .from(sharesPg)
        .where(eq(sharesPg.createdBy, createdBy))
        .orderBy(desc(sharesPg.createdAt));
    },

    async create(input) {
      const id = Bun.randomUUIDv7();
      const token = generateShareToken();
      const now = Date.now();
      const rows = await db
        .insert(sharesPg)
        .values({
          id,
          token,
          nodeId: input.nodeId,
          createdBy: input.createdBy,
          permission: input.permission,
          passwordHash: input.passwordHash,
          expiresAt: input.expiresAt,
          allowDownload: input.allowDownload,
          downloadCount: 0,
          maxDownloads: input.maxDownloads,
          createdAt: now,
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error("Failed to insert share row.");
      return row;
    },

    async update(id, createdBy, input) {
      const setClause: Partial<typeof sharesPg.$inferInsert> = {};
      if (input.permission !== undefined) setClause.permission = input.permission;
      if ("passwordHash" in input) setClause.passwordHash = input.passwordHash;
      if ("expiresAt" in input) setClause.expiresAt = input.expiresAt;
      if (input.allowDownload !== undefined) setClause.allowDownload = input.allowDownload;
      if ("maxDownloads" in input) setClause.maxDownloads = input.maxDownloads;

      if (Object.keys(setClause).length === 0) {
        const existing = await db
          .select()
          .from(sharesPg)
          .where(and(eq(sharesPg.id, id), eq(sharesPg.createdBy, createdBy)))
          .limit(1);
        return existing[0] ?? null;
      }

      const rows = await db
        .update(sharesPg)
        .set(setClause)
        .where(and(eq(sharesPg.id, id), eq(sharesPg.createdBy, createdBy)))
        .returning();
      return rows[0] ?? null;
    },

    async deleteById(id, createdBy) {
      const rows = await db
        .delete(sharesPg)
        .where(and(eq(sharesPg.id, id), eq(sharesPg.createdBy, createdBy)))
        .returning({ id: sharesPg.id });
      return rows.length > 0;
    },

    async atomicIncrementDownload(id) {
      const rows = await db
        .update(sharesPg)
        .set({
          downloadCount: sql<number>`${sharesPg.downloadCount} + 1`,
        })
        .where(
          and(
            eq(sharesPg.id, id),
            sql`(${sharesPg.maxDownloads} IS NULL OR ${sharesPg.downloadCount} < ${sharesPg.maxDownloads})`,
          ),
        )
        .returning({ newCount: sharesPg.downloadCount });
      return rows.length > 0;
    },
  };
}
