import type { UploadSessionStatus } from "@vexel/shared";
import { and, count, eq, gt, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { nodesPg, sharesPg, uploadSessionsPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { nodesSqlite, sharesSqlite, uploadSessionsSqlite, usersSqlite } from "../schema/sqlite";
import type { UploadSessionRow } from "../schema/types";
import { deduplicateRootPaths, escapeLikePattern, pathPrefixRange } from "./node.repo.types";
import { mapPgUploadSessionRow, toPgDate } from "./pg-mappers";

export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
/** Shorter TTL for unauthenticated guest EDITOR uploads so abandoned sessions release quickly. */
export const GUEST_UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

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
  readonly ownerPendingBytes: number;
  readonly guestPendingBytes: number;
  readonly totalPendingBytes: number;
}

export interface GlobalPendingBytes {
  readonly ownerPendingBytes: number;
  readonly guestPendingBytes: number;
  readonly totalPendingBytes: number;
}

export interface CreateUploadSessionWithLimitsInput extends CreateUploadSessionInput {
  readonly maxOwnerSessions: number;
  readonly maxGuestSessions: number;
  readonly workspacePlanBytes: number;
}

export type CreateUploadSessionWithLimitsOutcome =
  | { readonly ok: true; readonly session: UploadSessionRow }
  | {
      readonly ok: false;
      readonly reason:
        | "OWNER_NOT_FOUND"
        | "ACCOUNT_SUSPENDED"
        | "QUOTA_EXCEEDED"
        | "WORKSPACE_QUOTA_EXCEEDED"
        | "TOO_MANY_OWNER_SESSIONS"
        | "TOO_MANY_GUEST_SESSIONS";
    };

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
  getGlobalPendingBytes(now?: number): Promise<GlobalPendingBytes>;
  listActiveByShareId(shareId: string): Promise<ActiveShareUploadRef[]>;
  /** Atomically transitions ACTIVE sessions for a share to ABORTED and returns their storage refs. */
  claimActiveByShareId(shareId: string, ownerId?: string): Promise<ActiveShareUploadRef[]>;
  /** Atomically transitions ACTIVE sessions targeting folders or shares inside `rootPaths` to ABORTED. */
  claimActiveForNodeSubtrees(
    ownerId: string,
    rootPaths: readonly string[],
    options?: { readonly onlyTrashed?: boolean | undefined },
  ): Promise<ActiveShareUploadRef[]>;
  /** Atomically transitions ACTIVE sessions targeting any trashed folder or trashed share for `ownerId` to ABORTED. */
  claimActiveForAllTrashed(ownerId: string): Promise<ActiveShareUploadRef[]>;
  findByIdScoped(params: FindUploadSessionScopedParams): Promise<UploadSessionRow | null>;
  create(input: CreateUploadSessionInput): Promise<UploadSessionRow>;
  /** Atomically validates owner/guest session caps & quota before inserting an ACTIVE upload session. */
  createWithLimits(
    input: CreateUploadSessionWithLimitsInput,
  ): Promise<CreateUploadSessionWithLimitsOutcome>;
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
          ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
          guestPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NOT NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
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
        ownerPendingBytes: Number(row?.ownerPendingBytes ?? 0),
        guestPendingBytes: Number(row?.guestPendingBytes ?? 0),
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

    async getGlobalPendingBytes(nowMs) {
      const cutoff = nowMs ?? now();
      const [row] = await db
        .select({
          ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
          guestPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NOT NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
          totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsSqlite.totalSize}), 0)`,
        })
        .from(uploadSessionsSqlite)
        .where(
          and(
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            gt(uploadSessionsSqlite.expiresAt, cutoff),
          ),
        );
      return {
        ownerPendingBytes: Number(row?.ownerPendingBytes ?? 0),
        guestPendingBytes: Number(row?.guestPendingBytes ?? 0),
        totalPendingBytes: Number(row?.totalPendingBytes ?? 0),
      };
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

    async claimActiveByShareId(shareId, ownerId) {
      const status: UploadSessionStatus = "ABORTED";
      const conditions = [
        eq(uploadSessionsSqlite.shareId, shareId),
        eq(uploadSessionsSqlite.status, "ACTIVE"),
      ];
      if (ownerId !== undefined) {
        conditions.push(eq(uploadSessionsSqlite.ownerId, ownerId));
      }
      return db
        .update(uploadSessionsSqlite)
        .set({ status })
        .where(and(...conditions))
        .returning({
          id: uploadSessionsSqlite.id,
          storageKey: uploadSessionsSqlite.storageKey,
          providerUploadId: uploadSessionsSqlite.providerUploadId,
        });
    },

    async claimActiveForNodeSubtrees(ownerId, rootPaths, options) {
      const uniquePaths = deduplicateRootPaths(rootPaths);
      if (uniquePaths.length === 0) return [];
      const pathPredicates = uniquePaths.map((rootPath) => {
        const [start, end] = pathPrefixRange(rootPath);
        return and(gte(nodesSqlite.path, start), lt(nodesSqlite.path, end));
      });
      const nodeWhere = options?.onlyTrashed
        ? and(
            eq(nodesSqlite.ownerId, ownerId),
            isNotNull(nodesSqlite.deletedAt),
            or(...pathPredicates),
          )
        : and(eq(nodesSqlite.ownerId, ownerId), or(...pathPredicates));
      const subtreeNodeIds = db.select({ id: nodesSqlite.id }).from(nodesSqlite).where(nodeWhere);
      const subtreeShareIds = db
        .select({ id: sharesSqlite.id })
        .from(sharesSqlite)
        .where(inArray(sharesSqlite.nodeId, subtreeNodeIds));
      const status: UploadSessionStatus = "ABORTED";
      return db
        .update(uploadSessionsSqlite)
        .set({ status })
        .where(
          and(
            eq(uploadSessionsSqlite.ownerId, ownerId),
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            or(
              inArray(uploadSessionsSqlite.parentId, subtreeNodeIds),
              inArray(uploadSessionsSqlite.shareId, subtreeShareIds),
            ),
          ),
        )
        .returning({
          id: uploadSessionsSqlite.id,
          storageKey: uploadSessionsSqlite.storageKey,
          providerUploadId: uploadSessionsSqlite.providerUploadId,
        });
    },

    async claimActiveForAllTrashed(ownerId) {
      const trashedNodeIds = db
        .select({ id: nodesSqlite.id })
        .from(nodesSqlite)
        .where(and(eq(nodesSqlite.ownerId, ownerId), isNotNull(nodesSqlite.deletedAt)));
      const trashedShareIds = db
        .select({ id: sharesSqlite.id })
        .from(sharesSqlite)
        .where(inArray(sharesSqlite.nodeId, trashedNodeIds));
      const status: UploadSessionStatus = "ABORTED";
      return db
        .update(uploadSessionsSqlite)
        .set({ status })
        .where(
          and(
            eq(uploadSessionsSqlite.ownerId, ownerId),
            eq(uploadSessionsSqlite.status, "ACTIVE"),
            or(
              inArray(uploadSessionsSqlite.parentId, trashedNodeIds),
              inArray(uploadSessionsSqlite.shareId, trashedShareIds),
            ),
          ),
        )
        .returning({
          id: uploadSessionsSqlite.id,
          storageKey: uploadSessionsSqlite.storageKey,
          providerUploadId: uploadSessionsSqlite.providerUploadId,
        });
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
      const defaultTtl =
        input.shareId !== null ? GUEST_UPLOAD_SESSION_TTL_MS : UPLOAD_SESSION_TTL_MS;
      const expiresAt = input.expiresAt ?? createdAt + defaultTtl;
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

    async createWithLimits(input) {
      const id = Bun.randomUUIDv7();
      const createdAt = now();
      const isGuest = input.shareId !== null;
      const defaultTtl = isGuest ? GUEST_UPLOAD_SESSION_TTL_MS : UPLOAD_SESSION_TTL_MS;
      const expiresAt = input.expiresAt ?? createdAt + defaultTtl;

      return db.transaction((tx): CreateUploadSessionWithLimitsOutcome => {
        const [owner] = tx
          .select({
            storageUsed: usersSqlite.storageUsed,
            storageQuota: usersSqlite.storageQuota,
            isActive: usersSqlite.isActive,
          })
          .from(usersSqlite)
          .where(eq(usersSqlite.id, input.ownerId))
          .limit(1)
          .all();

        if (!owner) return { ok: false, reason: "OWNER_NOT_FOUND" };
        if (!owner.isActive) return { ok: false, reason: "ACCOUNT_SUSPENDED" };

        const [usage] = tx
          .select({
            ownerCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NULL THEN 1 ELSE 0 END), 0)`,
            guestCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
            ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
            guestPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NOT NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
          })
          .from(uploadSessionsSqlite)
          .where(
            and(
              eq(uploadSessionsSqlite.ownerId, input.ownerId),
              eq(uploadSessionsSqlite.status, "ACTIVE"),
              gt(uploadSessionsSqlite.expiresAt, createdAt),
            ),
          )
          .all();

        const ownerCount = Number(usage?.ownerCount ?? 0);
        const guestCount = Number(usage?.guestCount ?? 0);
        const ownerPendingBytes = Number(usage?.ownerPendingBytes ?? 0);
        const guestPendingBytes = Number(usage?.guestPendingBytes ?? 0);

        if (isGuest) {
          if (guestCount >= input.maxGuestSessions) {
            return { ok: false, reason: "TOO_MANY_GUEST_SESSIONS" };
          }
          if (
            owner.storageQuota !== -1 &&
            owner.storageUsed + ownerPendingBytes + guestPendingBytes + input.totalSize >
              owner.storageQuota
          ) {
            return { ok: false, reason: "QUOTA_EXCEEDED" };
          }
        } else {
          if (ownerCount >= input.maxOwnerSessions) {
            return { ok: false, reason: "TOO_MANY_OWNER_SESSIONS" };
          }
          // Guest pending reservations are isolated from the owner so unauthenticated guests
          // cannot lock out the owner's own uploads.
          if (
            owner.storageQuota !== -1 &&
            owner.storageUsed + ownerPendingBytes + input.totalSize > owner.storageQuota
          ) {
            return { ok: false, reason: "QUOTA_EXCEEDED" };
          }
        }

        if (input.workspacePlanBytes > 0) {
          const [totals] = tx
            .select({
              totalStorageUsed: sql<number>`COALESCE(SUM(${usersSqlite.storageUsed}), 0)`,
            })
            .from(usersSqlite)
            .all();
          const [globalPending] = tx
            .select({
              ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsSqlite.shareId} IS NULL THEN ${uploadSessionsSqlite.totalSize} ELSE 0 END), 0)`,
              totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsSqlite.totalSize}), 0)`,
            })
            .from(uploadSessionsSqlite)
            .where(
              and(
                eq(uploadSessionsSqlite.status, "ACTIVE"),
                gt(uploadSessionsSqlite.expiresAt, createdAt),
              ),
            )
            .all();
          const committedUsed = Number(totals?.totalStorageUsed ?? 0);
          const relevantPending = isGuest
            ? Number(globalPending?.totalPendingBytes ?? 0)
            : Number(globalPending?.ownerPendingBytes ?? 0);
          if (committedUsed + relevantPending + input.totalSize > input.workspacePlanBytes) {
            return { ok: false, reason: "WORKSPACE_QUOTA_EXCEEDED" };
          }
        }

        const [row] = tx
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
          .returning()
          .all();

        if (!row) throw new Error("Failed to insert upload_session row.");
        return { ok: true, session: row };
      });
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
          ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
          guestPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NOT NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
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
        ownerPendingBytes: Number(row?.ownerPendingBytes ?? 0),
        guestPendingBytes: Number(row?.guestPendingBytes ?? 0),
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

    async getGlobalPendingBytes(nowMs) {
      const cutoff = toPgDate(nowMs ?? Date.now());
      const [row] = await db
        .select({
          ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
          guestPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NOT NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
          totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsPg.totalSize}), 0)`,
        })
        .from(uploadSessionsPg)
        .where(and(eq(uploadSessionsPg.status, "ACTIVE"), gt(uploadSessionsPg.expiresAt, cutoff)));
      return {
        ownerPendingBytes: Number(row?.ownerPendingBytes ?? 0),
        guestPendingBytes: Number(row?.guestPendingBytes ?? 0),
        totalPendingBytes: Number(row?.totalPendingBytes ?? 0),
      };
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

    async claimActiveByShareId(shareId, ownerId) {
      const status: UploadSessionStatus = "ABORTED";
      const conditions = [
        eq(uploadSessionsPg.shareId, shareId),
        eq(uploadSessionsPg.status, "ACTIVE"),
      ];
      if (ownerId !== undefined) {
        conditions.push(eq(uploadSessionsPg.ownerId, ownerId));
      }
      return db
        .update(uploadSessionsPg)
        .set({ status })
        .where(and(...conditions))
        .returning({
          id: uploadSessionsPg.id,
          storageKey: uploadSessionsPg.storageKey,
          providerUploadId: uploadSessionsPg.providerUploadId,
        });
    },

    async claimActiveForNodeSubtrees(ownerId, rootPaths, options) {
      const uniquePaths = deduplicateRootPaths(rootPaths);
      if (uniquePaths.length === 0) return [];
      const pathPredicates = uniquePaths.map(
        (rootPath) => sql`${nodesPg.path} LIKE ${`${escapeLikePattern(rootPath)}%`} ESCAPE '\\'`,
      );
      const nodeWhere = options?.onlyTrashed
        ? and(eq(nodesPg.ownerId, ownerId), isNotNull(nodesPg.deletedAt), or(...pathPredicates))
        : and(eq(nodesPg.ownerId, ownerId), or(...pathPredicates));
      const subtreeNodeIds = db.select({ id: nodesPg.id }).from(nodesPg).where(nodeWhere);
      const subtreeShareIds = db
        .select({ id: sharesPg.id })
        .from(sharesPg)
        .where(inArray(sharesPg.nodeId, subtreeNodeIds));
      const status: UploadSessionStatus = "ABORTED";
      return db
        .update(uploadSessionsPg)
        .set({ status })
        .where(
          and(
            eq(uploadSessionsPg.ownerId, ownerId),
            eq(uploadSessionsPg.status, "ACTIVE"),
            or(
              inArray(uploadSessionsPg.parentId, subtreeNodeIds),
              inArray(uploadSessionsPg.shareId, subtreeShareIds),
            ),
          ),
        )
        .returning({
          id: uploadSessionsPg.id,
          storageKey: uploadSessionsPg.storageKey,
          providerUploadId: uploadSessionsPg.providerUploadId,
        });
    },

    async claimActiveForAllTrashed(ownerId) {
      const trashedNodeIds = db
        .select({ id: nodesPg.id })
        .from(nodesPg)
        .where(and(eq(nodesPg.ownerId, ownerId), isNotNull(nodesPg.deletedAt)));
      const trashedShareIds = db
        .select({ id: sharesPg.id })
        .from(sharesPg)
        .where(inArray(sharesPg.nodeId, trashedNodeIds));
      const status: UploadSessionStatus = "ABORTED";
      return db
        .update(uploadSessionsPg)
        .set({ status })
        .where(
          and(
            eq(uploadSessionsPg.ownerId, ownerId),
            eq(uploadSessionsPg.status, "ACTIVE"),
            or(
              inArray(uploadSessionsPg.parentId, trashedNodeIds),
              inArray(uploadSessionsPg.shareId, trashedShareIds),
            ),
          ),
        )
        .returning({
          id: uploadSessionsPg.id,
          storageKey: uploadSessionsPg.storageKey,
          providerUploadId: uploadSessionsPg.providerUploadId,
        });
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
      const defaultTtl =
        input.shareId !== null ? GUEST_UPLOAD_SESSION_TTL_MS : UPLOAD_SESSION_TTL_MS;
      const expiresAtMs = input.expiresAt ?? createdAtMs + defaultTtl;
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

    async createWithLimits(input) {
      const id = Bun.randomUUIDv7();
      const createdAtMs = Date.now();
      const isGuest = input.shareId !== null;
      const defaultTtl = isGuest ? GUEST_UPLOAD_SESSION_TTL_MS : UPLOAD_SESSION_TTL_MS;
      const expiresAtMs = input.expiresAt ?? createdAtMs + defaultTtl;
      const cutoff = toPgDate(createdAtMs);

      return db.transaction(async (tx): Promise<CreateUploadSessionWithLimitsOutcome> => {
        // Consistent lock ordering: workspace lock (when plan active) before per-owner lock.
        if (input.workspacePlanBytes > 0) {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext('vexel_workspace_upload_init'))`,
          );
        }
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`vexel_upload_init_${input.ownerId}`}))`,
        );

        const [owner] = await tx
          .select({
            storageUsed: usersPg.storageUsed,
            storageQuota: usersPg.storageQuota,
            isActive: usersPg.isActive,
          })
          .from(usersPg)
          .where(eq(usersPg.id, input.ownerId))
          .limit(1);

        if (!owner) return { ok: false, reason: "OWNER_NOT_FOUND" };
        if (!owner.isActive) return { ok: false, reason: "ACCOUNT_SUSPENDED" };

        const [usage] = await tx
          .select({
            ownerCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NULL THEN 1 ELSE 0 END), 0)`,
            guestCount: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
            ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
            guestPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NOT NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
          })
          .from(uploadSessionsPg)
          .where(
            and(
              eq(uploadSessionsPg.ownerId, input.ownerId),
              eq(uploadSessionsPg.status, "ACTIVE"),
              gt(uploadSessionsPg.expiresAt, cutoff),
            ),
          );

        const ownerCount = Number(usage?.ownerCount ?? 0);
        const guestCount = Number(usage?.guestCount ?? 0);
        const ownerPendingBytes = Number(usage?.ownerPendingBytes ?? 0);
        const guestPendingBytes = Number(usage?.guestPendingBytes ?? 0);

        if (isGuest) {
          if (guestCount >= input.maxGuestSessions) {
            return { ok: false, reason: "TOO_MANY_GUEST_SESSIONS" };
          }
          if (
            owner.storageQuota !== -1 &&
            owner.storageUsed + ownerPendingBytes + guestPendingBytes + input.totalSize >
              owner.storageQuota
          ) {
            return { ok: false, reason: "QUOTA_EXCEEDED" };
          }
        } else {
          if (ownerCount >= input.maxOwnerSessions) {
            return { ok: false, reason: "TOO_MANY_OWNER_SESSIONS" };
          }
          if (
            owner.storageQuota !== -1 &&
            owner.storageUsed + ownerPendingBytes + input.totalSize > owner.storageQuota
          ) {
            return { ok: false, reason: "QUOTA_EXCEEDED" };
          }
        }

        if (input.workspacePlanBytes > 0) {
          const [totals] = await tx
            .select({
              totalStorageUsed: sql<number>`COALESCE(SUM(${usersPg.storageUsed}), 0)`,
            })
            .from(usersPg);
          const [globalPending] = await tx
            .select({
              ownerPendingBytes: sql<number>`COALESCE(SUM(CASE WHEN ${uploadSessionsPg.shareId} IS NULL THEN ${uploadSessionsPg.totalSize} ELSE 0 END), 0)`,
              totalPendingBytes: sql<number>`COALESCE(SUM(${uploadSessionsPg.totalSize}), 0)`,
            })
            .from(uploadSessionsPg)
            .where(
              and(eq(uploadSessionsPg.status, "ACTIVE"), gt(uploadSessionsPg.expiresAt, cutoff)),
            );
          const committedUsed = Number(totals?.totalStorageUsed ?? 0);
          const relevantPending = isGuest
            ? Number(globalPending?.totalPendingBytes ?? 0)
            : Number(globalPending?.ownerPendingBytes ?? 0);
          if (committedUsed + relevantPending + input.totalSize > input.workspacePlanBytes) {
            return { ok: false, reason: "WORKSPACE_QUOTA_EXCEEDED" };
          }
        }

        const [row] = await tx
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

        if (!row) throw new Error("Failed to insert upload_session row.");
        return { ok: true, session: mapPgUploadSessionRow(row) };
      });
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
