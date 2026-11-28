import type { UploadSessionStatus } from "@vexel/shared";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { uploadSessionsPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { uploadSessionsSqlite } from "../schema/sqlite";
import type { UploadSessionRow } from "../schema/types";

export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

export interface CreateUploadSessionInput {
  readonly ownerId: string;
  readonly parentId: string | null;
  readonly shareId: string | null;
  readonly fileName: string;
  readonly mimeType: string;
  readonly totalSize: number;
  readonly chunkSize: number;
  readonly totalParts: number;
  readonly storageKey: string;
  readonly providerUploadId: string | null;
  /** Optional explicit expiry override (defaults to `now + 24h`). */
  readonly expiresAt?: number;
}

export interface FindUploadSessionScopedParams {
  readonly id: string;
  readonly ownerId: string;
  /**
   * - `string`: must match that exact `share_id` (guest share uploads).
   * - `null`: must have `share_id IS NULL` (private drive owner uploads).
   * - `undefined`: matches any `share_id` belonging to `ownerId`.
   */
  readonly shareId?: string | null | undefined;
}

export interface UploadSessionRepository {
  /** Find an ACTIVE non-expired session by its ID. */
  findActive(id: string): Promise<UploadSessionRow | null>;
  /** Find an ACTIVE non-expired session by ID, verifying ownerId (anti-IDOR). */
  findActiveForOwner(id: string, ownerId: string): Promise<UploadSessionRow | null>;
  /**
   * Find a session scoped to owner + optional shareId regardless of expiry/status,
   * allowing callers to distinguish `404 UPLOAD_SESSION_NOT_FOUND` vs `410 UPLOAD_SESSION_EXPIRED`.
   */
  findByIdScoped(params: FindUploadSessionScopedParams): Promise<UploadSessionRow | null>;
  /** Create a new ACTIVE upload session, expiring after 24 h by default. */
  create(input: CreateUploadSessionInput): Promise<UploadSessionRow>;
  /** Persist newly uploaded part metadata into `uploaded_parts_json`. */
  appendPart(id: string, partJson: string): Promise<void>;
  /** Atomically transition an ACTIVE session to COMPLETED. Returns false if not ACTIVE. */
  markCompleted(id: string): Promise<boolean>;
  /** Mark session ABORTED. */
  markAborted(id: string): Promise<void>;
  /** Garbage-collect ACTIVE sessions whose `expires_at` has passed. Returns deleted rows. */
  purgeExpired(now?: number): Promise<UploadSessionRow[]>;
}

// ---------------------------------------------------------------------------
// SQLite implementation
// ---------------------------------------------------------------------------

export function createSqliteUploadSessionRepository(
  db: BunSQLiteDatabase,
): UploadSessionRepository {
  const now = () => Date.now();

  return {
    async findActive(id) {
      const rows = await db
        .select()
        .from(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.id, id),
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            gt(uploadSessionsSqlite.expiresAt, now()),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async findActiveForOwner(id, ownerId) {
      const rows = await db
        .select()
        .from(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.id, id),
            eq(uploadSessionsSqlite.ownerId, ownerId),
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            gt(uploadSessionsSqlite.expiresAt, now()),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async findByIdScoped(params) {
      const conditions = [
        eq(uploadSessionsSqlite.id, params.id),
        eq(uploadSessionsSqlite.ownerId, params.ownerId),
      ];
      if (params.shareId !== undefined) {
        conditions.push(
          params.shareId === null
            ? isNull(uploadSessionsSqlite.shareId)
            : eq(uploadSessionsSqlite.shareId, params.shareId),
        );
      }
      const rows = await db
        .select()
        .from(uploadSessionsSqlite)
        .where(and(...conditions))
        .limit(1);
      return rows[0] ?? null;
    },

    async create(input) {
      const id = Bun.randomUUIDv7();
      const createdAt = now();
      const expiresAt = input.expiresAt ?? createdAt + UPLOAD_SESSION_TTL_MS;
      const rows = await db
        .insert(uploadSessionsSqlite)
        .values({
          id,
          ownerId: input.ownerId,
          parentId: input.parentId,
          shareId: input.shareId,
          fileName: input.fileName,
          mimeType: input.mimeType,
          totalSize: input.totalSize,
          chunkSize: input.chunkSize,
          totalParts: input.totalParts,
          uploadedPartsJson: "[]",
          storageKey: input.storageKey,
          providerUploadId: input.providerUploadId,
          status: "ACTIVE",
          expiresAt,
          createdAt,
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error("Failed to insert upload_session row.");
      return row;
    },

    async appendPart(id, partJson) {
      await db
        .update(uploadSessionsSqlite)
        .set({
          uploadedPartsJson: sql`json_insert(${uploadSessionsSqlite.uploadedPartsJson}, '$[#]', json(${partJson}))`,
        })
        .where(eq(uploadSessionsSqlite.id, id));
    },

    async markCompleted(id) {
      const status: UploadSessionStatus = "COMPLETED";
      const rows = await db
        .update(uploadSessionsSqlite)
        .set({ status })
        .where(and(eq(uploadSessionsSqlite.id, id), eq(uploadSessionsSqlite.status, "ACTIVE")))
        .returning({ id: uploadSessionsSqlite.id });
      return rows.length > 0;
    },

    async markAborted(id) {
      const status: UploadSessionStatus = "ABORTED";
      await db.update(uploadSessionsSqlite).set({ status }).where(eq(uploadSessionsSqlite.id, id));
    },

    async purgeExpired(nowMs) {
      const cutoff = nowMs ?? now();
      return db
        .delete(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            lt(uploadSessionsSqlite.expiresAt, cutoff),
          ),
        )
        .returning();
    },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL implementation
// ---------------------------------------------------------------------------

export function createPgUploadSessionRepository(db: AnyPgDatabase): UploadSessionRepository {
  const now = () => Date.now();

  return {
    async findActive(id) {
      const rows = await db
        .select()
        .from(uploadSessionsPg)
        .where(
          and(
            eq(uploadSessionsPg.id, id),
            eq(uploadSessionsPg.status, "ACTIVE"),
            gt(uploadSessionsPg.expiresAt, now()),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async findActiveForOwner(id, ownerId) {
      const rows = await db
        .select()
        .from(uploadSessionsPg)
        .where(
          and(
            eq(uploadSessionsPg.id, id),
            eq(uploadSessionsPg.ownerId, ownerId),
            eq(uploadSessionsPg.status, "ACTIVE"),
            gt(uploadSessionsPg.expiresAt, now()),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async findByIdScoped(params) {
      const conditions = [
        eq(uploadSessionsPg.id, params.id),
        eq(uploadSessionsPg.ownerId, params.ownerId),
      ];
      if (params.shareId !== undefined) {
        conditions.push(
          params.shareId === null
            ? isNull(uploadSessionsPg.shareId)
            : eq(uploadSessionsPg.shareId, params.shareId),
        );
      }
      const rows = await db
        .select()
        .from(uploadSessionsPg)
        .where(and(...conditions))
        .limit(1);
      return rows[0] ?? null;
    },

    async create(input) {
      const id = Bun.randomUUIDv7();
      const createdAt = now();
      const expiresAt = input.expiresAt ?? createdAt + UPLOAD_SESSION_TTL_MS;
      const rows = await db
        .insert(uploadSessionsPg)
        .values({
          id,
          ownerId: input.ownerId,
          parentId: input.parentId,
          shareId: input.shareId,
          fileName: input.fileName,
          mimeType: input.mimeType,
          totalSize: input.totalSize,
          chunkSize: input.chunkSize,
          totalParts: input.totalParts,
          uploadedPartsJson: "[]",
          storageKey: input.storageKey,
          providerUploadId: input.providerUploadId,
          status: "ACTIVE",
          expiresAt,
          createdAt,
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error("Failed to insert upload_session row.");
      return row;
    },

    async appendPart(id, partJson) {
      await db
        .update(uploadSessionsPg)
        .set({
          uploadedPartsJson: sql`(${uploadSessionsPg.uploadedPartsJson}::jsonb || ${partJson}::jsonb)::text`,
        })
        .where(eq(uploadSessionsPg.id, id));
    },

    async markCompleted(id) {
      const status: UploadSessionStatus = "COMPLETED";
      const rows = await db
        .update(uploadSessionsPg)
        .set({ status })
        .where(and(eq(uploadSessionsPg.id, id), eq(uploadSessionsPg.status, "ACTIVE")))
        .returning({ id: uploadSessionsPg.id });
      return rows.length > 0;
    },

    async markAborted(id) {
      const status: UploadSessionStatus = "ABORTED";
      await db.update(uploadSessionsPg).set({ status }).where(eq(uploadSessionsPg.id, id));
    },

    async purgeExpired(nowMs) {
      const cutoff = nowMs ?? now();
      return db
        .delete(uploadSessionsPg)
        .where(and(eq(uploadSessionsPg.status, "ACTIVE"), lt(uploadSessionsPg.expiresAt, cutoff)))
        .returning();
    },
  };
}
