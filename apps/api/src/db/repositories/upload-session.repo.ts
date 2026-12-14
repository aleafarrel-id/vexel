import type { UploadSessionStatus } from "@vexel/shared";
import { and, count, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { uploadSessionsPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { uploadSessionsSqlite } from "../schema/sqlite";
import type { UploadSessionRow } from "../schema/types";
import { mapPgUploadSessionRow, toPgDate } from "./pg-mappers";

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
  readonly shareId?: string | null | undefined;
}

export interface ActiveUploadUsage {
  readonly ownerCount: number;
  readonly guestCount: number;
  readonly totalPendingBytes: number;
}

export interface ActiveShareUploadRef {
  readonly id: string;
  readonly storageKey: string;
  readonly providerUploadId: string | null;
}

export interface UploadSessionRepository {
  findActive(id: string): Promise<UploadSessionRow | null>;
  findActiveForOwner(id: string, ownerId: string): Promise<UploadSessionRow | null>;
  countActiveForOwner(ownerId: string, now?: number): Promise<number>;
  getActiveUsageForOwner(ownerId: string, now?: number): Promise<ActiveUploadUsage>;
  getTotalPendingBytes(now?: number): Promise<number>;
  listActiveByShareId(shareId: string): Promise<ActiveShareUploadRef[]>;
  findByIdScoped(params: FindUploadSessionScopedParams): Promise<UploadSessionRow | null>;
  create(input: CreateUploadSessionInput): Promise<UploadSessionRow>;
  appendPart(id: string, partJson: string): Promise<void>;
  markCompleted(id: string): Promise<boolean>;
  /** Atomically transitions ACTIVE -> ABORTED; returns false if already completed/aborted. */
  claimForAbort(id: string): Promise<boolean>;
  /** Reverts a claimed session back to ACTIVE if assembly failed before consuming parts. */
  reopenClaimed(id: string): Promise<void>;
  markAborted(id: string): Promise<void>;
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

    async countActiveForOwner(ownerId, nowMs) {
      const cutoff = nowMs ?? now();
      const [row] = await db
        .select({ total: count() })
        .from(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.ownerId, ownerId),
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            gt(uploadSessionsSqlite.expiresAt, cutoff),
          ),
        );
      return Number(row?.total ?? 0);
    },

    async getActiveUsageForOwner(ownerId, nowMs) {
      const cutoff = nowMs ?? now();
      const [row] = await db
        .select({
          ownerCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NULL THEN 1 ELSE 0 END), 0)`,
          guestCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
          totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsSqlite.totalSize}), 0)`,
        })
        .from(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.ownerId, ownerId),
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            gt(uploadSessionsSqlite.expiresAt, cutoff),
          ),
        );
      return {
        ownerCount: Number(row?.ownerCount ?? 0),
        guestCount: Number(row?.guestCount ?? 0),
        totalPendingBytes: Number(row?.totalPendingBytes ?? 0),
      };
    },

    async getTotalPendingBytes(nowMs) {
      const cutoff = nowMs ?? now();
      const [row] = await db
        .select({
          totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsSqlite.totalSize}), 0)`,
        })
        .from(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            gt(uploadSessionsSqlite.expiresAt, cutoff),
          ),
        );
      return Number(row?.totalPendingBytes ?? 0);
    },

    async listActiveByShareId(shareId) {
      return db
        .select({
          id: uploadSessionsSqlite.id,
          storageKey: uploadSessionsSqlite.storageKey,
          providerUploadId: uploadSessionsSqlite.providerUploadId,
        })
        .from(uploadSessionsSqlite)
        .where(
          and(eq(uploadSessionsSqlite.shareId, shareId), eq(uploadSessionsSqlite.status, "ACTIVE")),
        );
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
        .select({
          id: uploadSessionsSqlite.id,
          ownerId: uploadSessionsSqlite.ownerId,
          parentId: uploadSessionsSqlite.parentId,
          shareId: uploadSessionsSqlite.shareId,
          fileName: uploadSessionsSqlite.fileName,
          mimeType: uploadSessionsSqlite.mimeType,
          totalSize: uploadSessionsSqlite.totalSize,
          chunkSize: uploadSessionsSqlite.chunkSize,
          totalParts: uploadSessionsSqlite.totalParts,
          storageKey: uploadSessionsSqlite.storageKey,
          providerUploadId: uploadSessionsSqlite.providerUploadId,
          status: uploadSessionsSqlite.status,
          expiresAt: uploadSessionsSqlite.expiresAt,
          createdAt: uploadSessionsSqlite.createdAt,
        })
        .from(uploadSessionsSqlite)
        .where(and(...conditions))
        .limit(1);
      const row = rows[0];
      return row ? { ...row, uploadedPartsJson: "[]" } : null;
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

    async claimForAbort(id) {
      const status: UploadSessionStatus = "ABORTED";
      const rows = await db
        .update(uploadSessionsSqlite)
        .set({ status })
        .where(and(eq(uploadSessionsSqlite.id, id), eq(uploadSessionsSqlite.status, "ACTIVE")))
        .returning({ id: uploadSessionsSqlite.id });
      return rows.length > 0;
    },

    async reopenClaimed(id) {
      const status: UploadSessionStatus = "ACTIVE";
      await db
        .update(uploadSessionsSqlite)
        .set({ status })
        .where(and(eq(uploadSessionsSqlite.id, id), eq(uploadSessionsSqlite.status, "COMPLETED")));
    },

    async markAborted(id) {
      const status: UploadSessionStatus = "ABORTED";
      await db.update(uploadSessionsSqlite).set({ status }).where(eq(uploadSessionsSqlite.id, id));
    },

    async purgeExpired(nowMs) {
      const cutoff = nowMs ?? now();
      const deleted = await db
        .delete(uploadSessionsSqlite)
        .where(lt(uploadSessionsSqlite.expiresAt, cutoff))
        .returning();
      // Only return previously ACTIVE sessions so callers abort only live multipart uploads.
      return deleted.filter((row) => row.status === "ACTIVE");
    },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL implementation (native uuid, timestamptz, jsonb)
// ---------------------------------------------------------------------------

export function createPgUploadSessionRepository(db: AnyPgDatabase): UploadSessionRepository {
  return {
    async findActive(id) {
      const rows = await db
        .select()
        .from(uploadSessionsPg)
        .where(
          and(
            eq(uploadSessionsPg.id, id),
            eq(uploadSessionsPg.status, "ACTIVE"),
            gt(uploadSessionsPg.expiresAt, new Date()),
          ),
        )
        .limit(1);
      return rows[0] ? mapPgUploadSessionRow(rows[0]) : null;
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
            gt(uploadSessionsPg.expiresAt, new Date()),
          ),
        )
        .limit(1);
      return rows[0] ? mapPgUploadSessionRow(rows[0]) : null;
    },

    async countActiveForOwner(ownerId, nowMs) {
      const cutoff = toPgDate(nowMs ?? Date.now());
      const [row] = await db
        .select({ total: count() })
        .from(uploadSessionsPg)
        .where(
          and(
            eq(uploadSessionsPg.ownerId, ownerId),
            eq(uploadSessionsPg.status, "ACTIVE"),
            gt(uploadSessionsPg.expiresAt, cutoff),
          ),
        );
      return Number(row?.total ?? 0);
    },

    async getActiveUsageForOwner(ownerId, nowMs) {
      const cutoff = toPgDate(nowMs ?? Date.now());
      const [row] = await db
        .select({
          ownerCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NULL THEN 1 ELSE 0 END), 0)`,
          guestCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
          totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsPg.totalSize}), 0)`,
        })
        .from(uploadSessionsPg)
        .where(
          and(
            eq(uploadSessionsPg.ownerId, ownerId),
            eq(uploadSessionsPg.status, "ACTIVE"),
            gt(uploadSessionsPg.expiresAt, cutoff),
          ),
        );
      return {
        ownerCount: Number(row?.ownerCount ?? 0),
        guestCount: Number(row?.guestCount ?? 0),
        totalPendingBytes: Number(row?.totalPendingBytes ?? 0),
      };
    },

    async getTotalPendingBytes(nowMs) {
      const cutoff = toPgDate(nowMs ?? Date.now());
      const [row] = await db
        .select({
          totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsPg.totalSize}), 0)`,
        })
        .from(uploadSessionsPg)
        .where(and(eq(uploadSessionsPg.status, "ACTIVE"), gt(uploadSessionsPg.expiresAt, cutoff)));
      return Number(row?.totalPendingBytes ?? 0);
    },

    async listActiveByShareId(shareId) {
      return db
        .select({
          id: uploadSessionsPg.id,
          storageKey: uploadSessionsPg.storageKey,
          providerUploadId: uploadSessionsPg.providerUploadId,
        })
        .from(uploadSessionsPg)
        .where(and(eq(uploadSessionsPg.shareId, shareId), eq(uploadSessionsPg.status, "ACTIVE")));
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
        .select({
          id: uploadSessionsPg.id,
          ownerId: uploadSessionsPg.ownerId,
          parentId: uploadSessionsPg.parentId,
          shareId: uploadSessionsPg.shareId,
          fileName: uploadSessionsPg.fileName,
          mimeType: uploadSessionsPg.mimeType,
          totalSize: uploadSessionsPg.totalSize,
          chunkSize: uploadSessionsPg.chunkSize,
          totalParts: uploadSessionsPg.totalParts,
          storageKey: uploadSessionsPg.storageKey,
          providerUploadId: uploadSessionsPg.providerUploadId,
          status: uploadSessionsPg.status,
          expiresAt: uploadSessionsPg.expiresAt,
          createdAt: uploadSessionsPg.createdAt,
        })
        .from(uploadSessionsPg)
        .where(and(...conditions))
        .limit(1);
      const row = rows[0];
      return row ? mapPgUploadSessionRow({ ...row, uploadedParts: [] }) : null;
    },

    async create(input) {
      const id = Bun.randomUUIDv7();
      const createdAtMs = Date.now();
      const expiresAtMs = input.expiresAt ?? createdAtMs + UPLOAD_SESSION_TTL_MS;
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
          uploadedParts: [],
          storageKey: input.storageKey,
          providerUploadId: input.providerUploadId,
          status: "ACTIVE",
          expiresAt: toPgDate(expiresAtMs),
          createdAt: toPgDate(createdAtMs),
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error("Failed to insert upload_session row.");
      return mapPgUploadSessionRow(row);
    },

    async appendPart(id, partJson) {
      // Native JSONB array append - zero text casting overhead
      await db
        .update(uploadSessionsPg)
        .set({
          uploadedParts: sql`${uploadSessionsPg.uploadedParts} || ${partJson}::jsonb`,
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

    async claimForAbort(id) {
      const status: UploadSessionStatus = "ABORTED";
      const rows = await db
        .update(uploadSessionsPg)
        .set({ status })
        .where(and(eq(uploadSessionsPg.id, id), eq(uploadSessionsPg.status, "ACTIVE")))
        .returning({ id: uploadSessionsPg.id });
      return rows.length > 0;
    },

    async reopenClaimed(id) {
      const status: UploadSessionStatus = "ACTIVE";
      await db
        .update(uploadSessionsPg)
        .set({ status })
        .where(and(eq(uploadSessionsPg.id, id), eq(uploadSessionsPg.status, "COMPLETED")));
    },

    async markAborted(id) {
      const status: UploadSessionStatus = "ABORTED";
      await db.update(uploadSessionsPg).set({ status }).where(eq(uploadSessionsPg.id, id));
    },

    async purgeExpired(nowMs) {
      const cutoff = toPgDate(nowMs ?? Date.now());
      const rows = await db
        .delete(uploadSessionsPg)
        .where(lt(uploadSessionsPg.expiresAt, cutoff))
        .returning();
      return rows.filter((row) => row.status === "ACTIVE").map(mapPgUploadSessionRow);
    },
  };
}
