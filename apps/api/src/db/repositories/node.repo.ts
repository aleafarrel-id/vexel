import type {
  BreadcrumbItem,
  NodeSortField,
  NodeType,
  SortDirection,
  ThumbnailStatus,
} from "@vexel/shared";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { z } from "zod";
import { nodesPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import { nodesSqlite, usersSqlite } from "../schema/sqlite";
import type { NewNodeInput, NodeRow } from "../schema/types";
import { mapPgNodeRow, toPgDate } from "./pg-mappers";

interface DeletionTargetSummaryRow {
  readonly id: string;
  readonly type: NodeType;
  readonly size: number;
  readonly storageKey: string | null;
  readonly thumbnailKey: string | null;
}

function summarizePermanentDeletion(
  targetRows: readonly DeletionTargetSummaryRow[],
): PermanentDeleteOutcome {
  let freedBytes = 0;
  const blobKeysToDelete: string[] = [];
  for (const row of targetRows) {
    if (row.type === "FILE") {
      freedBytes += row.size;
    }
    if (row.storageKey) blobKeysToDelete.push(row.storageKey);
    if (row.thumbnailKey) blobKeysToDelete.push(row.thumbnailKey);
  }
  return {
    deletedCount: targetRows.length,
    freedBytes,
    blobKeysToDelete,
  };
}

/**
 * Restricts a `nodes` query to trash roots: rows whose parent is absent or still active.
 * Columns are qualified explicitly so the correlated subquery never shadows the outer table.
 */
const TRASH_ROOT_ONLY_SQL = sql.raw(
  'NOT EXISTS (SELECT 1 FROM "nodes" AS "trash_parent" WHERE "trash_parent"."id" = "nodes"."parent_id" AND "trash_parent"."deleted_at" IS NOT NULL)',
);

const UUID_ANY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SAFE_DATE_MS = 8_640_000_000_000_000;

const CursorPayloadSchema = z.object({
  r: z.union([z.literal(0), z.literal(1)]),
  v: z.union([z.string(), z.number()]),
  i: z.string().regex(UUID_ANY_REGEX),
});
type CursorPayload = z.infer<typeof CursorPayloadSchema>;

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string | undefined, sortBy: NodeSortField): CursorPayload | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const validated = CursorPayloadSchema.safeParse(parsed);
    if (!validated.success) return null;
    const { v } = validated.data;
    if (sortBy === "name") {
      if (typeof v !== "string") return null;
    } else if (sortBy === "size") {
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return null;
    } else {
      if (typeof v !== "number" || !Number.isSafeInteger(v) || Math.abs(v) > MAX_SAFE_DATE_MS) {
        return null;
      }
    }
    return validated.data;
  } catch {
    return null;
  }
}

export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function deduplicateRootPaths(paths: readonly string[]): string[] {
  const sorted = [...new Set(paths)].sort((a, b) => a.length - b.length);
  const result: string[] = [];
  for (const candidate of sorted) {
    if (!result.some((prefix) => candidate.startsWith(prefix))) {
      result.push(candidate);
    }
  }
  return result;
}

export interface ListFolderParams {
  readonly ownerId: string;
  readonly parentId: string | null;
  readonly sortBy: NodeSortField;
  readonly sortDir: SortDirection;
  readonly starred?: boolean | undefined;
  readonly trashed?: boolean | undefined;
  readonly cursor?: string | undefined;
  readonly limit: number;
}

export interface ListFolderResult {
  readonly items: NodeRow[];
  readonly nextCursor: string | null;
}

export interface SubtreeMoveItem {
  readonly nodeId: string;
  readonly oldPath: string;
  readonly newPath: string;
  readonly newParentId: string | null;
}

export interface PermanentDeleteOutcome {
  readonly deletedCount: number;
  readonly freedBytes: number;
  readonly blobKeysToDelete: string[];
}

export type InsertFileNodeOutcome =
  | { readonly ok: true; readonly node: NodeRow }
  | {
      readonly ok: false;
      readonly reason: "NAME_CONFLICT" | "QUOTA_EXCEEDED" | "WORKSPACE_QUOTA_EXCEEDED";
    };

export type InsertFileNodeWithQuotaInput = NewNodeInput & {
  /** Optional global workspace capacity cap enforced atomically inside the insert transaction. */
  readonly workspacePlanBytes?: number | undefined;
};

export interface AdminNodeStats {
  readonly totalFiles: number;
  readonly totalFolders: number;
}

export interface DailyUploadActivityRow {
  readonly date: string;
  readonly filesAdded: number;
  readonly bytesAdded: number;
}

export interface ExpiredTrashedNodeRef {
  readonly ownerId: string;
  readonly path: string;
}

export interface ThumbnailClaimResult {
  readonly claimed: boolean;
  readonly exhausted: boolean;
  readonly attempts: number;
}

export interface ThumbnailRecoveryResult {
  readonly requeued: NodeRow[];
  readonly failedCount: number;
}

export interface NodeRepository {
  findByIdForOwner(ownerId: string, nodeId: string): Promise<NodeRow | null>;
  /** Find a node by ID without ownership filter - used for ShareScope verification. */
  findById(nodeId: string): Promise<NodeRow | null>;
  findManyByIdsForOwner(ownerId: string, nodeIds: readonly string[]): Promise<NodeRow[]>;
  getBreadcrumbs(ownerId: string, folderPath: string): Promise<BreadcrumbItem[]>;
  listNodes(params: ListFolderParams): Promise<ListFolderResult>;
  /** List active (non-trashed) direct children within a share scope. */
  listChildrenForShare(ownerId: string, parentId: string): Promise<NodeRow[]>;
  searchActive(params: {
    ownerId: string;
    query: string;
    type?: NodeType | undefined;
    limit: number;
  }): Promise<NodeRow[]>;
  hasActiveSiblingConflict(params: {
    ownerId: string;
    parentId: string | null;
    name: string;
    excludeNodeId?: string | undefined;
  }): Promise<boolean>;
  listActiveSiblingNames(ownerId: string, parentId: string | null): Promise<string[]>;
  createFolderNode(input: NewNodeInput): Promise<NodeRow>;
  insertFileNodeWithQuota(input: InsertFileNodeWithQuotaInput): Promise<InsertFileNodeOutcome>;
  renameNode(params: {
    ownerId: string;
    nodeId: string;
    newName: string;
    now?: number;
  }): Promise<NodeRow | null>;
  setStarred(params: {
    ownerId: string;
    nodeId: string;
    isStarred: boolean;
    now?: number;
  }): Promise<NodeRow | null>;
  moveSubtrees(params: {
    ownerId: string;
    moves: readonly SubtreeMoveItem[];
    now?: number;
  }): Promise<void>;
  trashSubtrees(params: {
    ownerId: string;
    rootPaths: readonly string[];
    now?: number;
  }): Promise<number>;
  restoreSubtrees(params: {
    ownerId: string;
    nodesToRestore: readonly NodeRow[];
    now?: number;
  }): Promise<number>;
  permanentlyDeleteSubtrees(params: {
    ownerId: string;
    rootPaths: readonly string[];
    now?: number;
  }): Promise<PermanentDeleteOutcome>;
  permanentlyDeleteAllTrashed(ownerId: string, now?: number): Promise<PermanentDeleteOutcome>;
  listActiveSubtreeNodes(params: {
    ownerId: string;
    rootPaths: readonly string[];
  }): Promise<NodeRow[]>;
  getAdminNodeStats(): Promise<AdminNodeStats>;
  getDailyUploadActivity(sinceMs: number): Promise<DailyUploadActivityRow[]>;
  updateThumbnailState(params: {
    ownerId: string;
    nodeId: string;
    thumbnailStatus: ThumbnailStatus;
    thumbnailKey?: string | null | undefined;
    now?: number | undefined;
  }): Promise<boolean>;
  claimThumbnailJob(params: {
    ownerId: string;
    nodeId: string;
    leaseMs: number;
    maxAttempts?: number | undefined;
    now?: number | undefined;
  }): Promise<ThumbnailClaimResult>;
  recoverStuckThumbnails(params: {
    pendingBeforeMs: number;
    now?: number | undefined;
    maxAttempts?: number | undefined;
    limit?: number | undefined;
  }): Promise<ThumbnailRecoveryResult>;
  listExpiredTrashedRoots(cutoffMs: number, limit?: number): Promise<ExpiredTrashedNodeRef[]>;
  listPendingThumbnails(limit?: number): Promise<NodeRow[]>;
}

function buildNextCursor(
  lastRow: NodeRow | undefined,
  hasMore: boolean,
  sortBy: NodeSortField,
): string | null {
  if (!hasMore || !lastRow) return null;
  const r: 0 | 1 = lastRow.type === "FOLDER" ? 0 : 1;
  const v =
    sortBy === "name"
      ? lastRow.name.toLowerCase()
      : sortBy === "size"
        ? lastRow.size
        : lastRow.updatedAt;
  return encodeCursor({ r, v, i: lastRow.id });
}

export function createSqliteNodeRepository(db: BunSQLiteDatabase): NodeRepository {
  return {
    async findByIdForOwner(ownerId, nodeId) {
      const [row] = await db
        .select()
        .from(nodesSqlite)
        .where(and(eq(nodesSqlite.id, nodeId), eq(nodesSqlite.ownerId, ownerId)))
        .limit(1);
      return row ?? null;
    },

    async findById(nodeId) {
      const [row] = await db.select().from(nodesSqlite).where(eq(nodesSqlite.id, nodeId)).limit(1);
      return row ?? null;
    },

    async listChildrenForShare(ownerId, parentId) {
      const typeRankExpr = sql<number>`CASE WHEN ${nodesSqlite.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      return db
        .select()
        .from(nodesSqlite)
        .where(
          and(
            eq(nodesSqlite.ownerId, ownerId),
            eq(nodesSqlite.parentId, parentId),
            isNull(nodesSqlite.deletedAt),
          ),
        )
        .orderBy(
          sql`${typeRankExpr} ASC`,
          sql`LOWER(${nodesSqlite.name}) ASC`,
          asc(nodesSqlite.id),
        );
    },

    async findManyByIdsForOwner(ownerId, nodeIds) {
      if (nodeIds.length === 0) return [];
      return db
        .select()
        .from(nodesSqlite)
        .where(and(eq(nodesSqlite.ownerId, ownerId), inArray(nodesSqlite.id, [...nodeIds])));
    },

    async getBreadcrumbs(ownerId, folderPath) {
      const ancestorIds = folderPath.split("/").filter((seg) => seg.length > 0);
      if (ancestorIds.length === 0) return [];
      const rows = await db
        .select({ id: nodesSqlite.id, name: nodesSqlite.name })
        .from(nodesSqlite)
        .where(and(eq(nodesSqlite.ownerId, ownerId), inArray(nodesSqlite.id, ancestorIds)));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ancestorIds
        .map((id) => byId.get(id))
        .filter((item): item is BreadcrumbItem => item !== undefined);
    },

    async listNodes(params) {
      const conditions = [eq(nodesSqlite.ownerId, params.ownerId)];

      if (params.trashed === true) {
        conditions.push(isNotNull(nodesSqlite.deletedAt));
        // Show only trash roots: descendants of a trashed folder stay nested inside it.
        conditions.push(TRASH_ROOT_ONLY_SQL);
      } else {
        conditions.push(isNull(nodesSqlite.deletedAt));
        if (params.starred === true) {
          conditions.push(eq(nodesSqlite.isStarred, true));
        } else if (params.parentId === null) {
          conditions.push(isNull(nodesSqlite.parentId));
        } else {
          conditions.push(eq(nodesSqlite.parentId, params.parentId));
        }
      }

      const typeRankExpr = sql<number>`CASE WHEN ${nodesSqlite.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      const sortExpr =
        params.sortBy === "name"
          ? sql`LOWER(${nodesSqlite.name})`
          : params.sortBy === "size"
            ? sql`${nodesSqlite.size}`
            : sql`${nodesSqlite.updatedAt}`;

      const cursor = decodeCursor(params.cursor, params.sortBy);
      if (cursor) {
        const cmpOp = params.sortDir === "asc" ? sql`>` : sql`<`;
        conditions.push(
          sql`(
            (${typeRankExpr} > ${cursor.r})
            OR (${typeRankExpr} = ${cursor.r} AND ${sortExpr} ${cmpOp} ${cursor.v})
            OR (${typeRankExpr} = ${cursor.r} AND ${sortExpr} = ${cursor.v} AND ${nodesSqlite.id} > ${cursor.i})
          )`,
        );
      }

      const sortOrderSql = params.sortDir === "asc" ? sql`${sortExpr} ASC` : sql`${sortExpr} DESC`;

      const fetched = await db
        .select()
        .from(nodesSqlite)
        .where(and(...conditions))
        .orderBy(sql`${typeRankExpr} ASC`, sortOrderSql, asc(nodesSqlite.id))
        .limit(params.limit + 1);

      const hasMore = fetched.length > params.limit;
      const items = hasMore ? fetched.slice(0, params.limit) : fetched;
      return {
        items,
        nextCursor: buildNextCursor(items[items.length - 1], hasMore, params.sortBy),
      };
    },

    async searchActive(params) {
      const escaped = escapeLikePattern(params.query.trim().toLowerCase());
      const pattern = `%${escaped}%`;
      const conditions = [
        eq(nodesSqlite.ownerId, params.ownerId),
        isNull(nodesSqlite.deletedAt),
        sql`LOWER(${nodesSqlite.name}) LIKE ${pattern} ESCAPE '\\'`,
      ];
      if (params.type) {
        conditions.push(eq(nodesSqlite.type, params.type));
      }
      const typeRankExpr = sql<number>`CASE WHEN ${nodesSqlite.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      return db
        .select()
        .from(nodesSqlite)
        .where(and(...conditions))
        .orderBy(sql`${typeRankExpr} ASC`, sql`LOWER(${nodesSqlite.name}) ASC`, asc(nodesSqlite.id))
        .limit(params.limit);
    },

    async hasActiveSiblingConflict(params) {
      const conditions = [
        eq(nodesSqlite.ownerId, params.ownerId),
        isNull(nodesSqlite.deletedAt),
        params.parentId === null
          ? isNull(nodesSqlite.parentId)
          : eq(nodesSqlite.parentId, params.parentId),
        sql`LOWER(${nodesSqlite.name}) = LOWER(${params.name})`,
      ];
      if (params.excludeNodeId) {
        conditions.push(ne(nodesSqlite.id, params.excludeNodeId));
      }
      const [conflict] = await db
        .select({ id: nodesSqlite.id })
        .from(nodesSqlite)
        .where(and(...conditions))
        .limit(1);
      return Boolean(conflict);
    },

    async listActiveSiblingNames(ownerId, parentId) {
      const parentPredicate =
        parentId === null ? isNull(nodesSqlite.parentId) : eq(nodesSqlite.parentId, parentId);
      const rows = await db
        .select({ name: nodesSqlite.name })
        .from(nodesSqlite)
        .where(
          and(eq(nodesSqlite.ownerId, ownerId), isNull(nodesSqlite.deletedAt), parentPredicate),
        );
      return rows.map((r) => r.name);
    },

    async createFolderNode(input) {
      const now = input.createdAt ?? Date.now();
      const [created] = await db
        .insert(nodesSqlite)
        .values({
          id: input.id,
          ownerId: input.ownerId,
          parentId: input.parentId,
          type: "FOLDER",
          name: input.name,
          path: input.path,
          size: 0,
          mimeType: null,
          storageKey: null,
          thumbnailKey: null,
          thumbnailStatus: "NONE",
          checksumSha256: null,
          isStarred: input.isStarred ?? false,
          deletedAt: null,
          createdAt: now,
          updatedAt: input.updatedAt ?? now,
        })
        .returning();
      if (!created) {
        throw new Error("Failed to insert folder node.");
      }
      return created;
    },

    async insertFileNodeWithQuota(input) {
      const now = input.createdAt ?? Date.now();
      const fileSize = input.size ?? 0;

      return db.transaction((tx): InsertFileNodeOutcome => {
        const parentPredicate =
          input.parentId === null
            ? isNull(nodesSqlite.parentId)
            : eq(nodesSqlite.parentId, input.parentId);

        const [conflict] = tx
          .select({ id: nodesSqlite.id })
          .from(nodesSqlite)
          .where(
            and(
              eq(nodesSqlite.ownerId, input.ownerId),
              isNull(nodesSqlite.deletedAt),
              parentPredicate,
              sql`LOWER(${nodesSqlite.name}) = LOWER(${input.name})`,
            ),
          )
          .limit(1)
          .all();

        if (conflict) {
          return { ok: false, reason: "NAME_CONFLICT" };
        }

        if (fileSize > 0) {
          if (input.workspacePlanBytes !== undefined && input.workspacePlanBytes > 0) {
            const [totals] = tx
              .select({
                totalUsed: sql<number>`COALESCE(SUM(${usersSqlite.storageUsed}), 0)`,
              })
              .from(usersSqlite)
              .all();
            const currentTotalUsed = Number(totals?.totalUsed ?? 0);
            if (currentTotalUsed + fileSize > input.workspacePlanBytes) {
              return { ok: false, reason: "WORKSPACE_QUOTA_EXCEEDED" };
            }
          }

          const quotaUpdate = tx
            .update(usersSqlite)
            .set({
              storageUsed: sql`${usersSqlite.storageUsed} + ${fileSize}`,
              updatedAt: now,
            })
            .where(
              and(
                eq(usersSqlite.id, input.ownerId),
                sql`(${usersSqlite.storageQuota} = -1 OR ${usersSqlite.storageUsed} + ${fileSize} <= ${usersSqlite.storageQuota})`,
              ),
            )
            .returning({ id: usersSqlite.id })
            .all();

          if (quotaUpdate.length === 0) {
            return { ok: false, reason: "QUOTA_EXCEEDED" };
          }
        }

        const [created] = tx
          .insert(nodesSqlite)
          .values({
            id: input.id,
            ownerId: input.ownerId,
            parentId: input.parentId,
            type: "FILE",
            name: input.name,
            path: input.path,
            size: fileSize,
            mimeType: input.mimeType ?? "application/octet-stream",
            storageKey: input.storageKey ?? null,
            thumbnailKey: input.thumbnailKey ?? null,
            thumbnailStatus: input.thumbnailStatus ?? "NONE",
            checksumSha256: input.checksumSha256 ?? null,
            isStarred: input.isStarred ?? false,
            deletedAt: null,
            createdAt: now,
            updatedAt: input.updatedAt ?? now,
          })
          .returning()
          .all();

        if (!created) {
          throw new Error("Failed to insert file node.");
        }
        return { ok: true, node: created };
      });
    },

    async renameNode(params) {
      const now = params.now ?? Date.now();
      const [updated] = await db
        .update(nodesSqlite)
        .set({ name: params.newName, updatedAt: now })
        .where(
          and(
            eq(nodesSqlite.id, params.nodeId),
            eq(nodesSqlite.ownerId, params.ownerId),
            isNull(nodesSqlite.deletedAt),
          ),
        )
        .returning();
      return updated ?? null;
    },

    async setStarred(params) {
      const now = params.now ?? Date.now();
      const [updated] = await db
        .update(nodesSqlite)
        .set({ isStarred: params.isStarred, updatedAt: now })
        .where(
          and(
            eq(nodesSqlite.id, params.nodeId),
            eq(nodesSqlite.ownerId, params.ownerId),
            isNull(nodesSqlite.deletedAt),
          ),
        )
        .returning();
      return updated ?? null;
    },

    async moveSubtrees(params) {
      if (params.moves.length === 0) return;
      const now = params.now ?? Date.now();

      return db.transaction((tx) => {
        for (const move of params.moves) {
          tx.update(nodesSqlite)
            .set({ parentId: move.newParentId, updatedAt: now })
            .where(and(eq(nodesSqlite.id, move.nodeId), eq(nodesSqlite.ownerId, params.ownerId)))
            .run();

          const oldLenPlusOne = move.oldPath.length + 1;
          const likePrefix = `${escapeLikePattern(move.oldPath)}%`;
          tx.update(nodesSqlite)
            .set({
              path: sql`${move.newPath} || SUBSTR(${nodesSqlite.path}, ${oldLenPlusOne})`,
              updatedAt: now,
            })
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                sql`${nodesSqlite.path} LIKE ${likePrefix} ESCAPE '\\'`,
              ),
            )
            .run();
        }
      });
    },

    async trashSubtrees(params) {
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) return 0;
      const now = params.now ?? Date.now();
      const pathPredicates = roots.map(
        (p) => sql`${nodesSqlite.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
      );
      const updated = await db
        .update(nodesSqlite)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(nodesSqlite.ownerId, params.ownerId),
            isNull(nodesSqlite.deletedAt),
            or(...pathPredicates),
          ),
        )
        .returning({ id: nodesSqlite.id });
      return updated.length;
    },

    async restoreSubtrees(params) {
      if (params.nodesToRestore.length === 0) return 0;
      const now = params.now ?? Date.now();

      return db.transaction((tx): number => {
        let restoredTotal = 0;
        // Restore shallowest nodes first so descendants selected alongside an ancestor are
        // restored in place (skipped below) instead of being detached to the drive root.
        const ordered = [...params.nodesToRestore].sort((a, b) => a.path.length - b.path.length);
        for (const snapshot of ordered) {
          const [node] = tx
            .select()
            .from(nodesSqlite)
            .where(and(eq(nodesSqlite.id, snapshot.id), eq(nodesSqlite.ownerId, params.ownerId)))
            .limit(1)
            .all();
          if (!node || node.deletedAt === null) continue;

          let parentValid = false;
          if (node.parentId !== null) {
            const [parent] = tx
              .select({ id: nodesSqlite.id, deletedAt: nodesSqlite.deletedAt })
              .from(nodesSqlite)
              .where(
                and(eq(nodesSqlite.id, node.parentId), eq(nodesSqlite.ownerId, params.ownerId)),
              )
              .limit(1)
              .all();
            parentValid = Boolean(parent && parent.deletedAt === null);
          }

          const likePrefix = `${escapeLikePattern(node.path)}%`;

          if (node.parentId !== null && !parentValid) {
            const newRootPath = `/${node.id}/`;
            const oldLenPlusOne = node.path.length + 1;

            tx.update(nodesSqlite)
              .set({ parentId: null, updatedAt: now })
              .where(and(eq(nodesSqlite.id, node.id), eq(nodesSqlite.ownerId, params.ownerId)))
              .run();

            const updated = tx
              .update(nodesSqlite)
              .set({
                deletedAt: null,
                path: sql`${newRootPath} || SUBSTR(${nodesSqlite.path}, ${oldLenPlusOne})`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  sql`${nodesSqlite.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              )
              .returning({ id: nodesSqlite.id })
              .all();
            restoredTotal += updated.length;
          } else {
            const updated = tx
              .update(nodesSqlite)
              .set({ deletedAt: null, updatedAt: now })
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  sql`${nodesSqlite.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              )
              .returning({ id: nodesSqlite.id })
              .all();
            restoredTotal += updated.length;
          }
        }
        return restoredTotal;
      });
    },

    async permanentlyDeleteSubtrees(params) {
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) {
        return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
      }
      const now = params.now ?? Date.now();

      return db.transaction((tx): PermanentDeleteOutcome => {
        const pathPredicates = roots.map(
          (p) => sql`${nodesSqlite.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
        );

        const targetRows = tx
          .select({
            id: nodesSqlite.id,
            type: nodesSqlite.type,
            size: nodesSqlite.size,
            storageKey: nodesSqlite.storageKey,
            thumbnailKey: nodesSqlite.thumbnailKey,
          })
          .from(nodesSqlite)
          .where(and(eq(nodesSqlite.ownerId, params.ownerId), or(...pathPredicates)))
          .all();

        if (targetRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(targetRows);

        tx.delete(nodesSqlite)
          .where(and(eq(nodesSqlite.ownerId, params.ownerId), or(...pathPredicates)))
          .run();

        if (summary.freedBytes > 0) {
          tx.update(usersSqlite)
            .set({
              storageUsed: sql`CASE WHEN ${usersSqlite.storageUsed} > ${summary.freedBytes} THEN ${usersSqlite.storageUsed} - ${summary.freedBytes} ELSE 0 END`,
              updatedAt: now,
            })
            .where(eq(usersSqlite.id, params.ownerId))
            .run();
        }

        return summary;
      });
    },

    async permanentlyDeleteAllTrashed(ownerId, now = Date.now()) {
      return db.transaction((tx): PermanentDeleteOutcome => {
        const targetRows = tx
          .select({
            id: nodesSqlite.id,
            type: nodesSqlite.type,
            size: nodesSqlite.size,
            storageKey: nodesSqlite.storageKey,
            thumbnailKey: nodesSqlite.thumbnailKey,
          })
          .from(nodesSqlite)
          .where(and(eq(nodesSqlite.ownerId, ownerId), isNotNull(nodesSqlite.deletedAt)))
          .all();

        if (targetRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(targetRows);

        tx.delete(nodesSqlite)
          .where(and(eq(nodesSqlite.ownerId, ownerId), isNotNull(nodesSqlite.deletedAt)))
          .run();

        if (summary.freedBytes > 0) {
          tx.update(usersSqlite)
            .set({
              storageUsed: sql`CASE WHEN ${usersSqlite.storageUsed} > ${summary.freedBytes} THEN ${usersSqlite.storageUsed} - ${summary.freedBytes} ELSE 0 END`,
              updatedAt: now,
            })
            .where(eq(usersSqlite.id, ownerId))
            .run();
        }

        return summary;
      });
    },

    async listActiveSubtreeNodes(params) {
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) return [];
      const pathPredicates = roots.map(
        (p) => sql`${nodesSqlite.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
      );
      return db
        .select()
        .from(nodesSqlite)
        .where(
          and(
            eq(nodesSqlite.ownerId, params.ownerId),
            isNull(nodesSqlite.deletedAt),
            or(...pathPredicates),
          ),
        )
        .orderBy(asc(nodesSqlite.path));
    },

    async getAdminNodeStats() {
      const [row] = await db
        .select({
          totalFiles: sql<number>`COALESCE(SUM(CASE WHEN ${nodesSqlite.type} = 'FILE' THEN 1 ELSE 0 END), 0)`,
          totalFolders: sql<number>`COALESCE(SUM(CASE WHEN ${nodesSqlite.type} = 'FOLDER' AND ${nodesSqlite.deletedAt} IS NULL THEN 1 ELSE 0 END), 0)`,
        })
        .from(nodesSqlite);
      return {
        totalFiles: Number(row?.totalFiles ?? 0),
        totalFolders: Number(row?.totalFolders ?? 0),
      };
    },

    async getDailyUploadActivity(sinceMs) {
      const dateExpr = sql<string>`date(${nodesSqlite.createdAt} / 1000, 'unixepoch')`;
      const rows = await db
        .select({
          date: dateExpr,
          filesAdded: sql<number>`COUNT(*)`,
          bytesAdded: sql<number>`COALESCE(SUM(${nodesSqlite.size}), 0)`,
        })
        .from(nodesSqlite)
        .where(and(eq(nodesSqlite.type, "FILE"), gte(nodesSqlite.createdAt, sinceMs)))
        .groupBy(dateExpr)
        .orderBy(dateExpr);

      return rows
        .filter((row) => typeof row.date === "string" && row.date.length > 0)
        .map((row) => ({
          date: row.date,
          filesAdded: Number(row.filesAdded ?? 0),
          bytesAdded: Number(row.bytesAdded ?? 0),
        }));
    },

    async updateThumbnailState(params) {
      // Never mutate `updatedAt` for internal thumbnail worker state transitions.
      const setClause: Partial<typeof nodesSqlite.$inferInsert> = {
        thumbnailStatus: params.thumbnailStatus,
        ...(params.thumbnailStatus !== "PROCESSING" ? { thumbnailLockedUntil: null } : {}),
      };
      if (params.thumbnailKey !== undefined) {
        setClause.thumbnailKey = params.thumbnailKey;
      }
      const updated = await db
        .update(nodesSqlite)
        .set(setClause)
        .where(
          and(
            eq(nodesSqlite.id, params.nodeId),
            eq(nodesSqlite.ownerId, params.ownerId),
            isNull(nodesSqlite.deletedAt),
          ),
        )
        .returning({ id: nodesSqlite.id });
      return updated.length > 0;
    },

    async claimThumbnailJob(params) {
      const now = params.now ?? Date.now();
      const maxAttempts = params.maxAttempts ?? 3;
      const lockedUntil = now + Math.max(5_000, params.leaseMs);

      const claimed = await db
        .update(nodesSqlite)
        .set({
          thumbnailStatus: "PROCESSING",
          thumbnailLockedUntil: lockedUntil,
          thumbnailAttempts: sql`${nodesSqlite.thumbnailAttempts} + 1`,
        })
        .where(
          and(
            eq(nodesSqlite.id, params.nodeId),
            eq(nodesSqlite.ownerId, params.ownerId),
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            lt(nodesSqlite.thumbnailAttempts, maxAttempts),
            or(
              eq(nodesSqlite.thumbnailStatus, "PENDING"),
              and(
                eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
                or(
                  isNull(nodesSqlite.thumbnailLockedUntil),
                  lt(nodesSqlite.thumbnailLockedUntil, now),
                ),
              ),
            ),
          ),
        )
        .returning({ attempts: nodesSqlite.thumbnailAttempts });

      if (claimed[0]) {
        return { claimed: true, exhausted: false, attempts: claimed[0].attempts };
      }

      const exhausted = await db
        .update(nodesSqlite)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesSqlite.id, params.nodeId),
            eq(nodesSqlite.ownerId, params.ownerId),
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            gte(nodesSqlite.thumbnailAttempts, maxAttempts),
            or(
              eq(nodesSqlite.thumbnailStatus, "PENDING"),
              and(
                eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
                or(
                  isNull(nodesSqlite.thumbnailLockedUntil),
                  lt(nodesSqlite.thumbnailLockedUntil, now),
                ),
              ),
            ),
          ),
        )
        .returning({ attempts: nodesSqlite.thumbnailAttempts });

      if (exhausted[0]) {
        return { claimed: false, exhausted: true, attempts: exhausted[0].attempts };
      }
      return { claimed: false, exhausted: false, attempts: 0 };
    },

    async recoverStuckThumbnails(params) {
      const now = params.now ?? Date.now();
      const maxAttempts = params.maxAttempts ?? 3;
      const limit = params.limit ?? 200;

      const failedRows = await db
        .update(nodesSqlite)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            gte(nodesSqlite.thumbnailAttempts, maxAttempts),
            or(
              eq(nodesSqlite.thumbnailStatus, "PENDING"),
              and(
                eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
                or(
                  isNull(nodesSqlite.thumbnailLockedUntil),
                  lt(nodesSqlite.thumbnailLockedUntil, now),
                ),
              ),
            ),
          ),
        )
        .returning({ id: nodesSqlite.id });

      const stuckRows = await db
        .select()
        .from(nodesSqlite)
        .where(
          and(
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            lt(nodesSqlite.thumbnailAttempts, maxAttempts),
            or(
              and(
                eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
                or(
                  isNull(nodesSqlite.thumbnailLockedUntil),
                  lt(nodesSqlite.thumbnailLockedUntil, now),
                ),
              ),
              and(
                eq(nodesSqlite.thumbnailStatus, "PENDING"),
                lt(nodesSqlite.createdAt, params.pendingBeforeMs),
              ),
            ),
          ),
        )
        .orderBy(asc(nodesSqlite.createdAt), asc(nodesSqlite.id))
        .limit(limit);

      const processingIds = stuckRows
        .filter((row) => row.thumbnailStatus === "PROCESSING")
        .map((row) => row.id);

      if (processingIds.length > 0) {
        await db
          .update(nodesSqlite)
          .set({
            thumbnailStatus: "PENDING",
            thumbnailLockedUntil: null,
          })
          .where(
            and(
              inArray(nodesSqlite.id, processingIds),
              eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
              or(
                isNull(nodesSqlite.thumbnailLockedUntil),
                lt(nodesSqlite.thumbnailLockedUntil, now),
              ),
            ),
          );
      }

      const requeued = stuckRows.map((row) => ({
        ...row,
        thumbnailStatus: "PENDING" as const,
        thumbnailLockedUntil: null,
      }));

      return { requeued, failedCount: failedRows.length };
    },

    async listExpiredTrashedRoots(cutoffMs, limit = 500) {
      return db
        .select({
          ownerId: nodesSqlite.ownerId,
          path: nodesSqlite.path,
        })
        .from(nodesSqlite)
        .where(and(isNotNull(nodesSqlite.deletedAt), lte(nodesSqlite.deletedAt, cutoffMs)))
        .orderBy(asc(nodesSqlite.deletedAt), asc(nodesSqlite.id))
        .limit(limit);
    },

    async listPendingThumbnails(limit = 500) {
      return db
        .select()
        .from(nodesSqlite)
        .where(
          and(
            eq(nodesSqlite.type, "FILE"),
            eq(nodesSqlite.thumbnailStatus, "PENDING"),
            isNull(nodesSqlite.deletedAt),
          ),
        )
        .orderBy(asc(nodesSqlite.updatedAt), asc(nodesSqlite.id))
        .limit(limit);
    },
  };
}

export function createPgNodeRepository(db: AnyPgDatabase): NodeRepository {
  return {
    async findByIdForOwner(ownerId, nodeId) {
      const [row] = await db
        .select()
        .from(nodesPg)
        .where(and(eq(nodesPg.id, nodeId), eq(nodesPg.ownerId, ownerId)))
        .limit(1);
      return row ? mapPgNodeRow(row) : null;
    },

    async findById(nodeId) {
      const [row] = await db.select().from(nodesPg).where(eq(nodesPg.id, nodeId)).limit(1);
      return row ? mapPgNodeRow(row) : null;
    },

    async listChildrenForShare(ownerId, parentId) {
      const typeRankExpr = sql<number>`CASE WHEN ${nodesPg.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      const rows = await db
        .select()
        .from(nodesPg)
        .where(
          and(
            eq(nodesPg.ownerId, ownerId),
            eq(nodesPg.parentId, parentId),
            isNull(nodesPg.deletedAt),
          ),
        )
        .orderBy(sql`${typeRankExpr} ASC`, sql`LOWER(${nodesPg.name}) ASC`, asc(nodesPg.id));
      return rows.map(mapPgNodeRow);
    },

    async findManyByIdsForOwner(ownerId, nodeIds) {
      if (nodeIds.length === 0) return [];
      const rows = await db
        .select()
        .from(nodesPg)
        .where(and(eq(nodesPg.ownerId, ownerId), inArray(nodesPg.id, [...nodeIds])));
      return rows.map(mapPgNodeRow);
    },

    async getBreadcrumbs(ownerId, folderPath) {
      const ancestorIds = folderPath.split("/").filter((seg) => seg.length > 0);
      if (ancestorIds.length === 0) return [];
      const rows = await db
        .select({ id: nodesPg.id, name: nodesPg.name })
        .from(nodesPg)
        .where(and(eq(nodesPg.ownerId, ownerId), inArray(nodesPg.id, ancestorIds)));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ancestorIds
        .map((id) => byId.get(id))
        .filter((item): item is BreadcrumbItem => item !== undefined);
    },

    async listNodes(params) {
      const conditions = [eq(nodesPg.ownerId, params.ownerId)];

      if (params.trashed === true) {
        conditions.push(isNotNull(nodesPg.deletedAt));
        // Show only trash roots: descendants of a trashed folder stay nested inside it.
        conditions.push(TRASH_ROOT_ONLY_SQL);
      } else {
        conditions.push(isNull(nodesPg.deletedAt));
        if (params.starred === true) {
          conditions.push(eq(nodesPg.isStarred, true));
        } else if (params.parentId === null) {
          conditions.push(isNull(nodesPg.parentId));
        } else {
          conditions.push(eq(nodesPg.parentId, params.parentId));
        }
      }

      const typeRankExpr = sql<number>`CASE WHEN ${nodesPg.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      const sortExpr =
        params.sortBy === "name"
          ? sql`LOWER(${nodesPg.name})`
          : params.sortBy === "size"
            ? sql`${nodesPg.size}`
            : sql`${nodesPg.updatedAt}`;

      const cursor = decodeCursor(params.cursor, params.sortBy);
      if (cursor) {
        const cmpOp = params.sortDir === "asc" ? sql`>` : sql`<`;
        const numericVal = Number(cursor.v);
        const safeEpochMs = Number.isFinite(numericVal) ? numericVal : 0;
        const cursorValSql =
          params.sortBy === "name"
            ? sql`CAST(${String(cursor.v)} AS TEXT)`
            : params.sortBy === "size"
              ? sql`CAST(${safeEpochMs} AS BIGINT)`
              : sql`CAST(${new Date(safeEpochMs).toISOString()} AS TIMESTAMPTZ)`;
        conditions.push(
          sql`(
            (${typeRankExpr} > CAST(${cursor.r} AS INTEGER))
            OR (${typeRankExpr} = CAST(${cursor.r} AS INTEGER) AND ${sortExpr} ${cmpOp} ${cursorValSql})
            OR (${typeRankExpr} = CAST(${cursor.r} AS INTEGER) AND ${sortExpr} = ${cursorValSql} AND ${nodesPg.id} > CAST(${cursor.i} AS UUID))
          )`,
        );
      }

      const sortOrderSql = params.sortDir === "asc" ? sql`${sortExpr} ASC` : sql`${sortExpr} DESC`;

      const fetched = await db
        .select()
        .from(nodesPg)
        .where(and(...conditions))
        .orderBy(sql`${typeRankExpr} ASC`, sortOrderSql, asc(nodesPg.id))
        .limit(params.limit + 1);

      const hasMore = fetched.length > params.limit;
      const sliced = hasMore ? fetched.slice(0, params.limit) : fetched;
      const items = sliced.map(mapPgNodeRow);
      return {
        items,
        nextCursor: buildNextCursor(items[items.length - 1], hasMore, params.sortBy),
      };
    },

    async searchActive(params) {
      const escaped = escapeLikePattern(params.query.trim().toLowerCase());
      const pattern = `%${escaped}%`;
      const conditions = [
        eq(nodesPg.ownerId, params.ownerId),
        isNull(nodesPg.deletedAt),
        sql`LOWER(${nodesPg.name}) LIKE ${pattern} ESCAPE '\\'`,
      ];
      if (params.type) {
        conditions.push(eq(nodesPg.type, params.type));
      }
      const typeRankExpr = sql<number>`CASE WHEN ${nodesPg.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      const rows = await db
        .select()
        .from(nodesPg)
        .where(and(...conditions))
        .orderBy(sql`${typeRankExpr} ASC`, sql`LOWER(${nodesPg.name}) ASC`, asc(nodesPg.id))
        .limit(params.limit);
      return rows.map(mapPgNodeRow);
    },

    async hasActiveSiblingConflict(params) {
      const conditions = [
        eq(nodesPg.ownerId, params.ownerId),
        isNull(nodesPg.deletedAt),
        params.parentId === null ? isNull(nodesPg.parentId) : eq(nodesPg.parentId, params.parentId),
        sql`LOWER(${nodesPg.name}) = LOWER(${params.name})`,
      ];
      if (params.excludeNodeId) {
        conditions.push(ne(nodesPg.id, params.excludeNodeId));
      }
      const [conflict] = await db
        .select({ id: nodesPg.id })
        .from(nodesPg)
        .where(and(...conditions))
        .limit(1);
      return Boolean(conflict);
    },

    async listActiveSiblingNames(ownerId, parentId) {
      const parentPredicate =
        parentId === null ? isNull(nodesPg.parentId) : eq(nodesPg.parentId, parentId);
      const rows = await db
        .select({ name: nodesPg.name })
        .from(nodesPg)
        .where(and(eq(nodesPg.ownerId, ownerId), isNull(nodesPg.deletedAt), parentPredicate));
      return rows.map((r) => r.name);
    },

    async createFolderNode(input) {
      const now = input.createdAt ?? Date.now();
      const [created] = await db
        .insert(nodesPg)
        .values({
          id: input.id,
          ownerId: input.ownerId,
          parentId: input.parentId,
          type: "FOLDER",
          name: input.name,
          path: input.path,
          size: 0,
          mimeType: null,
          storageKey: null,
          thumbnailKey: null,
          thumbnailStatus: "NONE",
          checksumSha256: null,
          isStarred: input.isStarred ?? false,
          deletedAt: null,
          createdAt: toPgDate(now),
          updatedAt: toPgDate(input.updatedAt ?? now),
        })
        .returning();
      if (!created) {
        throw new Error("Failed to insert folder node.");
      }
      return mapPgNodeRow(created);
    },

    async insertFileNodeWithQuota(input) {
      const now = input.createdAt ?? Date.now();
      const nowDate = toPgDate(now);
      const fileSize = input.size ?? 0;

      return db.transaction(async (tx): Promise<InsertFileNodeOutcome> => {
        const parentPredicate =
          input.parentId === null ? isNull(nodesPg.parentId) : eq(nodesPg.parentId, input.parentId);

        const [conflict] = await tx
          .select({ id: nodesPg.id })
          .from(nodesPg)
          .where(
            and(
              eq(nodesPg.ownerId, input.ownerId),
              isNull(nodesPg.deletedAt),
              parentPredicate,
              sql`LOWER(${nodesPg.name}) = LOWER(${input.name})`,
            ),
          )
          .limit(1);

        if (conflict) {
          return { ok: false, reason: "NAME_CONFLICT" };
        }

        if (fileSize > 0) {
          if (input.workspacePlanBytes !== undefined && input.workspacePlanBytes > 0) {
            // Serialize concurrent workspace-cap updates across replicas via transaction-scoped advisory lock
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('vexel_workspace_quota'))`);
            const [totals] = await tx
              .select({
                totalUsed: sql<string>`COALESCE(SUM(${usersPg.storageUsed}), 0)::text`,
              })
              .from(usersPg);
            const currentTotalUsed = Number(totals?.totalUsed ?? 0);
            if (currentTotalUsed + fileSize > input.workspacePlanBytes) {
              return { ok: false, reason: "WORKSPACE_QUOTA_EXCEEDED" };
            }
          }

          const quotaUpdate = await tx
            .update(usersPg)
            .set({
              storageUsed: sql`${usersPg.storageUsed} + CAST(${fileSize} AS BIGINT)`,
              updatedAt: nowDate,
            })
            .where(
              and(
                eq(usersPg.id, input.ownerId),
                sql`(${usersPg.storageQuota} = -1 OR ${usersPg.storageUsed} + CAST(${fileSize} AS BIGINT) <= ${usersPg.storageQuota})`,
              ),
            )
            .returning({ id: usersPg.id });

          if (quotaUpdate.length === 0) {
            return { ok: false, reason: "QUOTA_EXCEEDED" };
          }
        }

        const [created] = await tx
          .insert(nodesPg)
          .values({
            id: input.id,
            ownerId: input.ownerId,
            parentId: input.parentId,
            type: "FILE",
            name: input.name,
            path: input.path,
            size: fileSize,
            mimeType: input.mimeType ?? "application/octet-stream",
            storageKey: input.storageKey ?? null,
            thumbnailKey: input.thumbnailKey ?? null,
            thumbnailStatus: input.thumbnailStatus ?? "NONE",
            checksumSha256: input.checksumSha256 ?? null,
            isStarred: input.isStarred ?? false,
            deletedAt: null,
            createdAt: nowDate,
            updatedAt: toPgDate(input.updatedAt ?? now),
          })
          .returning();

        if (!created) {
          throw new Error("Failed to insert file node.");
        }
        return { ok: true, node: mapPgNodeRow(created) };
      });
    },

    async renameNode(params) {
      const now = params.now ?? Date.now();
      const [updated] = await db
        .update(nodesPg)
        .set({ name: params.newName, updatedAt: toPgDate(now) })
        .where(
          and(
            eq(nodesPg.id, params.nodeId),
            eq(nodesPg.ownerId, params.ownerId),
            isNull(nodesPg.deletedAt),
          ),
        )
        .returning();
      return updated ? mapPgNodeRow(updated) : null;
    },

    async setStarred(params) {
      const now = params.now ?? Date.now();
      const [updated] = await db
        .update(nodesPg)
        .set({ isStarred: params.isStarred, updatedAt: toPgDate(now) })
        .where(
          and(
            eq(nodesPg.id, params.nodeId),
            eq(nodesPg.ownerId, params.ownerId),
            isNull(nodesPg.deletedAt),
          ),
        )
        .returning();
      return updated ? mapPgNodeRow(updated) : null;
    },

    async moveSubtrees(params) {
      if (params.moves.length === 0) return;
      const nowDate = toPgDate(params.now ?? Date.now());

      await db.transaction(async (tx) => {
        for (const move of params.moves) {
          await tx
            .update(nodesPg)
            .set({ parentId: move.newParentId, updatedAt: nowDate })
            .where(and(eq(nodesPg.id, move.nodeId), eq(nodesPg.ownerId, params.ownerId)));

          const oldLenPlusOne = move.oldPath.length + 1;
          const likePrefix = `${escapeLikePattern(move.oldPath)}%`;
          await tx
            .update(nodesPg)
            .set({
              path: sql`CAST(${move.newPath} AS TEXT) || SUBSTR(${nodesPg.path}, CAST(${oldLenPlusOne} AS INTEGER))`,
              updatedAt: nowDate,
            })
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
              ),
            );
        }
      });
    },

    async trashSubtrees(params) {
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) return 0;
      const nowDate = toPgDate(params.now ?? Date.now());
      const pathPredicates = roots.map(
        (p) => sql`${nodesPg.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
      );
      const updated = await db
        .update(nodesPg)
        .set({ deletedAt: nowDate, updatedAt: nowDate })
        .where(
          and(
            eq(nodesPg.ownerId, params.ownerId),
            isNull(nodesPg.deletedAt),
            or(...pathPredicates),
          ),
        )
        .returning({ id: nodesPg.id });
      return updated.length;
    },

    async restoreSubtrees(params) {
      if (params.nodesToRestore.length === 0) return 0;
      const nowDate = toPgDate(params.now ?? Date.now());

      return db.transaction(async (tx): Promise<number> => {
        let restoredTotal = 0;
        // Restore shallowest nodes first so descendants selected alongside an ancestor are
        // restored in place (skipped below) instead of being detached to the drive root.
        const ordered = [...params.nodesToRestore].sort((a, b) => a.path.length - b.path.length);
        for (const snapshot of ordered) {
          const [currentRow] = await tx
            .select()
            .from(nodesPg)
            .where(and(eq(nodesPg.id, snapshot.id), eq(nodesPg.ownerId, params.ownerId)))
            .limit(1);
          if (!currentRow || currentRow.deletedAt === null) continue;
          const node = mapPgNodeRow(currentRow);

          let parentValid = false;
          if (node.parentId !== null) {
            const [parent] = await tx
              .select({ id: nodesPg.id, deletedAt: nodesPg.deletedAt })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, node.parentId), eq(nodesPg.ownerId, params.ownerId)))
              .limit(1);
            parentValid = Boolean(parent && parent.deletedAt === null);
          }

          const likePrefix = `${escapeLikePattern(node.path)}%`;

          if (node.parentId !== null && !parentValid) {
            const newRootPath = `/${node.id}/`;
            const oldLenPlusOne = node.path.length + 1;

            await tx
              .update(nodesPg)
              .set({ parentId: null, updatedAt: nowDate })
              .where(and(eq(nodesPg.id, node.id), eq(nodesPg.ownerId, params.ownerId)));

            const updated = await tx
              .update(nodesPg)
              .set({
                deletedAt: null,
                path: sql`CAST(${newRootPath} AS TEXT) || SUBSTR(${nodesPg.path}, CAST(${oldLenPlusOne} AS INTEGER))`,
                updatedAt: nowDate,
              })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              )
              .returning({ id: nodesPg.id });
            restoredTotal += updated.length;
          } else {
            const updated = await tx
              .update(nodesPg)
              .set({ deletedAt: null, updatedAt: nowDate })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              )
              .returning({ id: nodesPg.id });
            restoredTotal += updated.length;
          }
        }
        return restoredTotal;
      });
    },

    async permanentlyDeleteSubtrees(params) {
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) {
        return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
      }
      const nowDate = toPgDate(params.now ?? Date.now());

      return db.transaction(async (tx): Promise<PermanentDeleteOutcome> => {
        const pathPredicates = roots.map(
          (p) => sql`${nodesPg.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
        );

        const targetRows = await tx
          .select({
            id: nodesPg.id,
            type: nodesPg.type,
            size: nodesPg.size,
            storageKey: nodesPg.storageKey,
            thumbnailKey: nodesPg.thumbnailKey,
          })
          .from(nodesPg)
          .where(and(eq(nodesPg.ownerId, params.ownerId), or(...pathPredicates)));

        if (targetRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(targetRows);

        await tx
          .delete(nodesPg)
          .where(and(eq(nodesPg.ownerId, params.ownerId), or(...pathPredicates)));

        if (summary.freedBytes > 0) {
          await tx
            .update(usersPg)
            .set({
              storageUsed: sql`CASE WHEN ${usersPg.storageUsed} > CAST(${summary.freedBytes} AS BIGINT) THEN ${usersPg.storageUsed} - CAST(${summary.freedBytes} AS BIGINT) ELSE 0 END`,
              updatedAt: nowDate,
            })
            .where(eq(usersPg.id, params.ownerId));
        }

        return summary;
      });
    },

    async permanentlyDeleteAllTrashed(ownerId, now = Date.now()) {
      const nowDate = toPgDate(now);
      return db.transaction(async (tx): Promise<PermanentDeleteOutcome> => {
        const targetRows = await tx
          .select({
            id: nodesPg.id,
            type: nodesPg.type,
            size: nodesPg.size,
            storageKey: nodesPg.storageKey,
            thumbnailKey: nodesPg.thumbnailKey,
          })
          .from(nodesPg)
          .where(and(eq(nodesPg.ownerId, ownerId), isNotNull(nodesPg.deletedAt)));

        if (targetRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(targetRows);

        await tx
          .delete(nodesPg)
          .where(and(eq(nodesPg.ownerId, ownerId), isNotNull(nodesPg.deletedAt)));

        if (summary.freedBytes > 0) {
          await tx
            .update(usersPg)
            .set({
              storageUsed: sql`CASE WHEN ${usersPg.storageUsed} > CAST(${summary.freedBytes} AS BIGINT) THEN ${usersPg.storageUsed} - CAST(${summary.freedBytes} AS BIGINT) ELSE 0 END`,
              updatedAt: nowDate,
            })
            .where(eq(usersPg.id, ownerId));
        }

        return summary;
      });
    },

    async listActiveSubtreeNodes(params) {
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) return [];
      const pathPredicates = roots.map(
        (p) => sql`${nodesPg.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
      );
      const rows = await db
        .select()
        .from(nodesPg)
        .where(
          and(
            eq(nodesPg.ownerId, params.ownerId),
            isNull(nodesPg.deletedAt),
            or(...pathPredicates),
          ),
        )
        .orderBy(asc(nodesPg.path));
      return rows.map(mapPgNodeRow);
    },

    async getAdminNodeStats() {
      const [row] = await db
        .select({
          totalFiles: sql<number>`COALESCE(SUM(CASE WHEN ${nodesPg.type} = 'FILE' THEN 1 ELSE 0 END), 0)`,
          totalFolders: sql<number>`COALESCE(SUM(CASE WHEN ${nodesPg.type} = 'FOLDER' AND ${nodesPg.deletedAt} IS NULL THEN 1 ELSE 0 END), 0)`,
        })
        .from(nodesPg);
      return {
        totalFiles: Number(row?.totalFiles ?? 0),
        totalFolders: Number(row?.totalFolders ?? 0),
      };
    },

    async getDailyUploadActivity(sinceMs) {
      const dateExpr = sql<string>`to_char(${nodesPg.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
      const rows = await db
        .select({
          date: dateExpr,
          filesAdded: sql<number>`COUNT(*)`,
          bytesAdded: sql<number>`COALESCE(SUM(${nodesPg.size}), 0)`,
        })
        .from(nodesPg)
        .where(and(eq(nodesPg.type, "FILE"), gte(nodesPg.createdAt, toPgDate(sinceMs))))
        .groupBy(dateExpr)
        .orderBy(dateExpr);

      return rows
        .filter((row) => typeof row.date === "string" && row.date.length > 0)
        .map((row) => ({
          date: row.date,
          filesAdded: Number(row.filesAdded ?? 0),
          bytesAdded: Number(row.bytesAdded ?? 0),
        }));
    },

    async updateThumbnailState(params) {
      // Never mutate `updatedAt` for internal thumbnail worker state transitions.
      const setClause: Partial<typeof nodesPg.$inferInsert> = {
        thumbnailStatus: params.thumbnailStatus,
        ...(params.thumbnailStatus !== "PROCESSING" ? { thumbnailLockedUntil: null } : {}),
      };
      if (params.thumbnailKey !== undefined) {
        setClause.thumbnailKey = params.thumbnailKey;
      }
      const updated = await db
        .update(nodesPg)
        .set(setClause)
        .where(
          and(
            eq(nodesPg.id, params.nodeId),
            eq(nodesPg.ownerId, params.ownerId),
            isNull(nodesPg.deletedAt),
          ),
        )
        .returning({ id: nodesPg.id });
      return updated.length > 0;
    },

    async claimThumbnailJob(params) {
      const now = params.now ?? Date.now();
      const maxAttempts = params.maxAttempts ?? 3;
      const lockedUntil = now + Math.max(5_000, params.leaseMs);

      const claimed = await db
        .update(nodesPg)
        .set({
          thumbnailStatus: "PROCESSING",
          thumbnailLockedUntil: lockedUntil,
          thumbnailAttempts: sql`${nodesPg.thumbnailAttempts} + 1`,
        })
        .where(
          and(
            eq(nodesPg.id, params.nodeId),
            eq(nodesPg.ownerId, params.ownerId),
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            lt(nodesPg.thumbnailAttempts, maxAttempts),
            or(
              eq(nodesPg.thumbnailStatus, "PENDING"),
              and(
                eq(nodesPg.thumbnailStatus, "PROCESSING"),
                or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
              ),
            ),
          ),
        )
        .returning({ attempts: nodesPg.thumbnailAttempts });

      if (claimed[0]) {
        return { claimed: true, exhausted: false, attempts: claimed[0].attempts };
      }

      const exhausted = await db
        .update(nodesPg)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesPg.id, params.nodeId),
            eq(nodesPg.ownerId, params.ownerId),
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            gte(nodesPg.thumbnailAttempts, maxAttempts),
            or(
              eq(nodesPg.thumbnailStatus, "PENDING"),
              and(
                eq(nodesPg.thumbnailStatus, "PROCESSING"),
                or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
              ),
            ),
          ),
        )
        .returning({ attempts: nodesPg.thumbnailAttempts });

      if (exhausted[0]) {
        return { claimed: false, exhausted: true, attempts: exhausted[0].attempts };
      }
      return { claimed: false, exhausted: false, attempts: 0 };
    },

    async recoverStuckThumbnails(params) {
      const now = params.now ?? Date.now();
      const maxAttempts = params.maxAttempts ?? 3;
      const limit = params.limit ?? 200;
      const pendingBeforeDate = toPgDate(params.pendingBeforeMs);

      const failedRows = await db
        .update(nodesPg)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            gte(nodesPg.thumbnailAttempts, maxAttempts),
            or(
              eq(nodesPg.thumbnailStatus, "PENDING"),
              and(
                eq(nodesPg.thumbnailStatus, "PROCESSING"),
                or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
              ),
            ),
          ),
        )
        .returning({ id: nodesPg.id });

      const stuckRows = await db
        .select()
        .from(nodesPg)
        .where(
          and(
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            lt(nodesPg.thumbnailAttempts, maxAttempts),
            or(
              and(
                eq(nodesPg.thumbnailStatus, "PROCESSING"),
                or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
              ),
              and(eq(nodesPg.thumbnailStatus, "PENDING"), lt(nodesPg.createdAt, pendingBeforeDate)),
            ),
          ),
        )
        .orderBy(asc(nodesPg.createdAt), asc(nodesPg.id))
        .limit(limit);

      const processingIds = stuckRows
        .filter((row) => row.thumbnailStatus === "PROCESSING")
        .map((row) => row.id);

      if (processingIds.length > 0) {
        await db
          .update(nodesPg)
          .set({
            thumbnailStatus: "PENDING",
            thumbnailLockedUntil: null,
          })
          .where(
            and(
              inArray(nodesPg.id, processingIds),
              eq(nodesPg.thumbnailStatus, "PROCESSING"),
              or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
            ),
          );
      }

      const requeued = stuckRows.map((row) => ({
        ...mapPgNodeRow(row),
        thumbnailStatus: "PENDING" as const,
        thumbnailLockedUntil: null,
      }));

      return { requeued, failedCount: failedRows.length };
    },

    async listExpiredTrashedRoots(cutoffMs, limit = 500) {
      return db
        .select({
          ownerId: nodesPg.ownerId,
          path: nodesPg.path,
        })
        .from(nodesPg)
        .where(and(isNotNull(nodesPg.deletedAt), lte(nodesPg.deletedAt, toPgDate(cutoffMs))))
        .orderBy(asc(nodesPg.deletedAt), asc(nodesPg.id))
        .limit(limit);
    },

    async listPendingThumbnails(limit = 500) {
      const rows = await db
        .select()
        .from(nodesPg)
        .where(
          and(
            eq(nodesPg.type, "FILE"),
            eq(nodesPg.thumbnailStatus, "PENDING"),
            isNull(nodesPg.deletedAt),
          ),
        )
        .orderBy(asc(nodesPg.updatedAt), asc(nodesPg.id))
        .limit(limit);
      return rows.map(mapPgNodeRow);
    },
  };
}
