import {
  type BreadcrumbItem,
  MAX_FOLDER_DEPTH,
  getPathDepth,
  isWithinMaterializedPath,
} from "@vexel/shared";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { nodesSqlite, usersSqlite } from "../schema/sqlite";
import type { NodeRow } from "../schema/types";
import {
  type CreateFolderAtomicOutcome,
  type InsertFileNodeOutcome,
  type MoveSubtreesOutcome,
  type NodeRepository,
  type PermanentDeleteOutcome,
  type RenameNodeAtomicOutcome,
  TRASH_ROOT_ONLY_SQL,
  buildNextCursor,
  computeNaturalSortKey,
  decodeCursor,
  deduplicateRootPaths,
  escapeLikePattern,
  isForeignKeyConstraintError,
  isUniqueConstraintError,
  normalizeSiblingNameKey,
  pathPrefixRange,
  resolveRestoredName,
  summarizePermanentDeletion,
} from "./node.repo.types";

function sqlitePathPrefixCondition(rootPath: string) {
  const [start, end] = pathPrefixRange(rootPath);
  return and(gte(nodesSqlite.path, start), lt(nodesSqlite.path, end));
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
          sql`natural_sort_key(${nodesSqlite.name}) ASC`,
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
          ? sql`natural_sort_key(${nodesSqlite.name})`
          : params.sortBy === "size"
            ? sql`${nodesSqlite.size}`
            : sql`${nodesSqlite.updatedAt}`;

      const cursor = decodeCursor(params.cursor, params.sortBy);
      if (cursor) {
        const cmpOp = params.sortDir === "asc" ? sql`>` : sql`<`;
        const cursorValSql =
          params.sortBy === "name"
            ? sql`${computeNaturalSortKey(String(cursor.v))}`
            : sql`${cursor.v}`;
        conditions.push(
          sql`(
            (${typeRankExpr} > ${cursor.r})
            OR (${typeRankExpr} = ${cursor.r} AND ${sortExpr} ${cmpOp} ${cursorValSql})
            OR (${typeRankExpr} = ${cursor.r} AND ${sortExpr} = ${cursorValSql} AND ${nodesSqlite.id} > ${cursor.i})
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
      const escaped = escapeLikePattern(normalizeSiblingNameKey(params.query.trim()));
      const pattern = `%${escaped}%`;
      const conditions = [
        eq(nodesSqlite.ownerId, params.ownerId),
        isNull(nodesSqlite.deletedAt),
        sql`${nodesSqlite.nameLower} LIKE ${pattern} ESCAPE '\\'`,
      ];
      if (params.type) {
        conditions.push(eq(nodesSqlite.type, params.type));
      }
      const typeRankExpr = sql<number>`CASE WHEN ${nodesSqlite.type} = 'FOLDER' THEN 0 ELSE 1 END`;
      return db
        .select()
        .from(nodesSqlite)
        .where(and(...conditions))
        .orderBy(
          sql`${typeRankExpr} ASC`,
          sql`natural_sort_key(${nodesSqlite.name}) ASC`,
          asc(nodesSqlite.id),
        )
        .limit(params.limit);
    },

    async hasActiveSiblingConflict(params) {
      const nameLower = normalizeSiblingNameKey(params.name);
      const conditions = [
        eq(nodesSqlite.ownerId, params.ownerId),
        isNull(nodesSqlite.deletedAt),
        params.parentId === null
          ? isNull(nodesSqlite.parentId)
          : eq(nodesSqlite.parentId, params.parentId),
        eq(nodesSqlite.nameLower, nameLower),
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
          nameLower: normalizeSiblingNameKey(input.name),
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

    async createFolderAtomic(input) {
      const now = input.now ?? Date.now();
      const nameLower = normalizeSiblingNameKey(input.name);
      try {
        return db.transaction((tx): CreateFolderAtomicOutcome => {
          let scopeRootPath: string | null = null;
          if (input.scopeRootId) {
            const [scopeRoot] = tx
              .select({
                id: nodesSqlite.id,
                type: nodesSqlite.type,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(eq(nodesSqlite.id, input.scopeRootId), eq(nodesSqlite.ownerId, input.ownerId)),
              )
              .limit(1)
              .all();
            if (!scopeRoot || scopeRoot.deletedAt !== null || scopeRoot.type !== "FOLDER") {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            scopeRootPath = scopeRoot.path;
          }

          let parentPath = "/";
          if (input.parentId !== null) {
            const [parent] = tx
              .select({
                id: nodesSqlite.id,
                type: nodesSqlite.type,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(eq(nodesSqlite.id, input.parentId), eq(nodesSqlite.ownerId, input.ownerId)),
              )
              .limit(1)
              .all();
            if (!parent || parent.deletedAt !== null || parent.type !== "FOLDER") {
              return { ok: false, reason: "PARENT_NOT_FOUND" };
            }
            if (
              scopeRootPath !== null &&
              input.scopeRootId &&
              !isWithinMaterializedPath({
                rootId: input.scopeRootId,
                rootPath: scopeRootPath,
                targetId: parent.id,
                targetPath: parent.path,
              })
            ) {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            parentPath = parent.path;
          } else if (scopeRootPath !== null) {
            return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
          }

          if (getPathDepth(parentPath) + 1 > MAX_FOLDER_DEPTH) {
            return { ok: false, reason: "MAX_DEPTH_EXCEEDED" };
          }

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
                eq(nodesSqlite.nameLower, nameLower),
              ),
            )
            .limit(1)
            .all();
          if (conflict) {
            return { ok: false, reason: "NAME_CONFLICT" };
          }

          const freshPath = `${parentPath}${input.id}/`;
          const [created] = tx
            .insert(nodesSqlite)
            .values({
              id: input.id,
              ownerId: input.ownerId,
              parentId: input.parentId,
              type: "FOLDER",
              name: input.name,
              nameLower,
              path: freshPath,
              size: 0,
              mimeType: null,
              storageKey: null,
              thumbnailKey: null,
              thumbnailStatus: "NONE",
              checksumSha256: null,
              isStarred: input.isStarred ?? false,
              deletedAt: null,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .all();
          if (!created) {
            throw new Error("Failed to insert folder node.");
          }
          return { ok: true, node: created };
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) return { ok: false, reason: "NAME_CONFLICT" };
        if (isForeignKeyConstraintError(err)) return { ok: false, reason: "PARENT_NOT_FOUND" };
        throw err;
      }
    },

    async insertFileNodeWithQuota(input) {
      const now = input.createdAt ?? Date.now();
      const fileSize = input.size ?? 0;
      const nameLower = normalizeSiblingNameKey(input.name);

      try {
        return db.transaction((tx): InsertFileNodeOutcome => {
          let scopeRootPath: string | null = null;
          if (input.scopeRootId) {
            const [scopeRoot] = tx
              .select({
                id: nodesSqlite.id,
                type: nodesSqlite.type,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(eq(nodesSqlite.id, input.scopeRootId), eq(nodesSqlite.ownerId, input.ownerId)),
              )
              .limit(1)
              .all();
            if (!scopeRoot || scopeRoot.deletedAt !== null || scopeRoot.type !== "FOLDER") {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            scopeRootPath = scopeRoot.path;
          }

          let parentPath = "/";
          if (input.parentId !== null) {
            const [parent] = tx
              .select({
                id: nodesSqlite.id,
                type: nodesSqlite.type,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(eq(nodesSqlite.id, input.parentId), eq(nodesSqlite.ownerId, input.ownerId)),
              )
              .limit(1)
              .all();
            if (!parent || parent.deletedAt !== null || parent.type !== "FOLDER") {
              return { ok: false, reason: "PARENT_NOT_FOUND" };
            }
            if (
              scopeRootPath !== null &&
              input.scopeRootId &&
              !isWithinMaterializedPath({
                rootId: input.scopeRootId,
                rootPath: scopeRootPath,
                targetId: parent.id,
                targetPath: parent.path,
              })
            ) {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            parentPath = parent.path;
          } else if (scopeRootPath !== null) {
            return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
          }

          if (getPathDepth(parentPath) + 1 > MAX_FOLDER_DEPTH) {
            return { ok: false, reason: "MAX_DEPTH_EXCEEDED" };
          }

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
                eq(nodesSqlite.nameLower, nameLower),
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

          // Always derive path from the live parent row inside the transaction (anti-TOCTOU)
          const freshPath = `${parentPath}${input.id}/`;
          const [created] = tx
            .insert(nodesSqlite)
            .values({
              id: input.id,
              ownerId: input.ownerId,
              parentId: input.parentId,
              type: "FILE",
              name: input.name,
              nameLower,
              path: freshPath,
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
      } catch (err) {
        if (isUniqueConstraintError(err)) return { ok: false, reason: "NAME_CONFLICT" };
        if (isForeignKeyConstraintError(err)) return { ok: false, reason: "PARENT_NOT_FOUND" };
        throw err;
      }
    },

    async renameNode(params) {
      const now = params.now ?? Date.now();
      const [updated] = await db
        .update(nodesSqlite)
        .set({
          name: params.newName,
          nameLower: normalizeSiblingNameKey(params.newName),
          updatedAt: now,
        })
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

    async renameNodeAtomic(params) {
      const now = params.now ?? Date.now();
      const nameLower = normalizeSiblingNameKey(params.newName);
      try {
        return db.transaction((tx): RenameNodeAtomicOutcome => {
          const [existing] = tx
            .select()
            .from(nodesSqlite)
            .where(and(eq(nodesSqlite.id, params.nodeId), eq(nodesSqlite.ownerId, params.ownerId)))
            .limit(1)
            .all();
          if (!existing || existing.deletedAt !== null) {
            return { ok: false, reason: "NODE_NOT_FOUND" };
          }

          if (params.scopeRootId) {
            const [scopeRoot] = tx
              .select({
                id: nodesSqlite.id,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(
                  eq(nodesSqlite.id, params.scopeRootId),
                  eq(nodesSqlite.ownerId, params.ownerId),
                ),
              )
              .limit(1)
              .all();
            if (!scopeRoot || scopeRoot.deletedAt !== null) {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            if (existing.id === scopeRoot.id) {
              return { ok: false, reason: "SHARE_ROOT_IMMUTABLE" };
            }
            if (
              !isWithinMaterializedPath({
                rootId: scopeRoot.id,
                rootPath: scopeRoot.path,
                targetId: existing.id,
                targetPath: existing.path,
              })
            ) {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
          }

          const parentPredicate =
            existing.parentId === null
              ? isNull(nodesSqlite.parentId)
              : eq(nodesSqlite.parentId, existing.parentId);
          const [conflict] = tx
            .select({ id: nodesSqlite.id })
            .from(nodesSqlite)
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                isNull(nodesSqlite.deletedAt),
                parentPredicate,
                eq(nodesSqlite.nameLower, nameLower),
                ne(nodesSqlite.id, existing.id),
              ),
            )
            .limit(1)
            .all();
          if (conflict) {
            return { ok: false, reason: "NAME_CONFLICT" };
          }

          const [updated] = tx
            .update(nodesSqlite)
            .set({ name: params.newName, nameLower, updatedAt: now })
            .where(
              and(
                eq(nodesSqlite.id, existing.id),
                eq(nodesSqlite.ownerId, params.ownerId),
                isNull(nodesSqlite.deletedAt),
              ),
            )
            .returning()
            .all();
          if (!updated) {
            return { ok: false, reason: "NODE_NOT_FOUND" };
          }
          return { ok: true, node: updated };
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) return { ok: false, reason: "NAME_CONFLICT" };
        throw err;
      }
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
      if (params.moves.length === 0) return { ok: true, movedCount: 0 };
      const now = params.now ?? Date.now();
      class MoveAbortError extends Error {
        constructor(public readonly outcome: Extract<MoveSubtreesOutcome, { ok: false }>) {
          super(outcome.reason);
        }
      }

      try {
        const movedCount = db.transaction((tx): number => {
          let countMoved = 0;
          for (const move of params.moves) {
            const [source] = tx
              .select()
              .from(nodesSqlite)
              .where(and(eq(nodesSqlite.id, move.nodeId), eq(nodesSqlite.ownerId, params.ownerId)))
              .limit(1)
              .all();
            if (!source || source.deletedAt !== null) {
              throw new MoveAbortError({ ok: false, reason: "NODE_NOT_FOUND" });
            }

            let targetParentPath = "/";
            if (move.newParentId !== null) {
              const [targetFolder] = tx
                .select()
                .from(nodesSqlite)
                .where(
                  and(
                    eq(nodesSqlite.id, move.newParentId),
                    eq(nodesSqlite.ownerId, params.ownerId),
                  ),
                )
                .limit(1)
                .all();
              if (
                !targetFolder ||
                targetFolder.deletedAt !== null ||
                targetFolder.type !== "FOLDER"
              ) {
                throw new MoveAbortError({ ok: false, reason: "TARGET_NOT_FOUND" });
              }
              if (
                source.type === "FOLDER" &&
                (targetFolder.id === source.id || targetFolder.path.startsWith(source.path))
              ) {
                throw new MoveAbortError({ ok: false, reason: "INVALID_NODE_MOVE" });
              }
              targetParentPath = targetFolder.path;
            }

            const freshOldPath = source.path;
            const freshNewPath = `${targetParentPath}${source.id}/`;
            if (source.parentId === move.newParentId && freshOldPath === freshNewPath) {
              continue;
            }

            if (source.type === "FOLDER") {
              const [depthRow] = tx
                .select({
                  maxDepth: sql<number>`COALESCE(MAX(LENGTH(${nodesSqlite.path}) - LENGTH(REPLACE(${nodesSqlite.path}, '/', '')) - 1), 0)`,
                })
                .from(nodesSqlite)
                .where(
                  and(
                    eq(nodesSqlite.ownerId, params.ownerId),
                    sqlitePathPrefixCondition(freshOldPath),
                  ),
                )
                .all();
              const maxDescendantDepth = Number(depthRow?.maxDepth ?? getPathDepth(freshOldPath));
              const maxRelativeDepth = Math.max(0, maxDescendantDepth - getPathDepth(freshOldPath));
              if (getPathDepth(freshNewPath) + maxRelativeDepth > MAX_FOLDER_DEPTH) {
                throw new MoveAbortError({ ok: false, reason: "MAX_DEPTH_EXCEEDED" });
              }
            } else if (getPathDepth(freshNewPath) > MAX_FOLDER_DEPTH) {
              throw new MoveAbortError({ ok: false, reason: "MAX_DEPTH_EXCEEDED" });
            }

            const parentPredicate =
              move.newParentId === null
                ? isNull(nodesSqlite.parentId)
                : eq(nodesSqlite.parentId, move.newParentId);
            const [conflict] = tx
              .select({ id: nodesSqlite.id })
              .from(nodesSqlite)
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  parentPredicate,
                  isNull(nodesSqlite.deletedAt),
                  eq(nodesSqlite.nameLower, normalizeSiblingNameKey(source.name)),
                  ne(nodesSqlite.id, source.id),
                ),
              )
              .limit(1)
              .all();
            if (conflict) {
              throw new MoveAbortError({
                ok: false,
                reason: "NAME_CONFLICT",
                conflictingName: source.name,
              });
            }

            try {
              tx.update(nodesSqlite)
                .set({
                  parentId: move.newParentId,
                  nameLower: normalizeSiblingNameKey(source.name),
                  updatedAt: now,
                })
                .where(and(eq(nodesSqlite.id, source.id), eq(nodesSqlite.ownerId, params.ownerId)))
                .run();
            } catch (updateErr) {
              if (isUniqueConstraintError(updateErr)) {
                throw new MoveAbortError({
                  ok: false,
                  reason: "NAME_CONFLICT",
                  conflictingName: source.name,
                });
              }
              throw updateErr;
            }

            const oldLenPlusOne = freshOldPath.length + 1;
            tx.update(nodesSqlite)
              .set({
                path: sql`${freshNewPath} || SUBSTR(${nodesSqlite.path}, ${oldLenPlusOne})`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  sqlitePathPrefixCondition(freshOldPath),
                ),
              )
              .run();
            countMoved += 1;
          }
          return countMoved;
        });
        return { ok: true, movedCount };
      } catch (err) {
        if (err instanceof MoveAbortError) {
          return err.outcome;
        }
        throw err;
      }
    },

    async trashSubtrees(params) {
      const now = params.now ?? Date.now();
      return db.transaction((tx): number => {
        let roots: string[];
        if (params.nodeIds && params.nodeIds.length > 0) {
          let scopeRootPath: string | null = null;
          if (params.scopeRootId) {
            const [scopeRoot] = tx
              .select({
                id: nodesSqlite.id,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(
                  eq(nodesSqlite.id, params.scopeRootId),
                  eq(nodesSqlite.ownerId, params.ownerId),
                ),
              )
              .limit(1)
              .all();
            if (!scopeRoot || scopeRoot.deletedAt !== null) return 0;
            scopeRootPath = scopeRoot.path;
          }
          const freshRows = tx
            .select({ id: nodesSqlite.id, path: nodesSqlite.path })
            .from(nodesSqlite)
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                isNull(nodesSqlite.deletedAt),
                inArray(nodesSqlite.id, [...params.nodeIds]),
              ),
            )
            .all()
            .filter((row) => {
              if (!scopeRootPath || !params.scopeRootId) return true;
              return (
                row.id !== params.scopeRootId &&
                isWithinMaterializedPath({
                  rootId: params.scopeRootId,
                  rootPath: scopeRootPath,
                  targetId: row.id,
                  targetPath: row.path,
                })
              );
            });
          roots = deduplicateRootPaths(freshRows.map((r) => r.path));
        } else {
          roots = deduplicateRootPaths(params.rootPaths);
        }
        if (roots.length === 0) return 0;
        const pathPredicates = roots.map((p) => sqlitePathPrefixCondition(p));
        const updated = tx
          .update(nodesSqlite)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(
              eq(nodesSqlite.ownerId, params.ownerId),
              isNull(nodesSqlite.deletedAt),
              or(...pathPredicates),
            ),
          )
          .returning({ id: nodesSqlite.id })
          .all();
        return updated.length;
      });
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

          let activeParentPath: string | null = null;
          if (node.parentId !== null) {
            const [parent] = tx
              .select({
                id: nodesSqlite.id,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(
                and(eq(nodesSqlite.id, node.parentId), eq(nodesSqlite.ownerId, params.ownerId)),
              )
              .limit(1)
              .all();
            if (parent && parent.deletedAt === null) {
              activeParentPath = parent.path;
            }
          }

          let detachToRoot = node.parentId !== null && activeParentPath === null;
          // If the active parent moved deeper while this subtree was in Trash and restoring
          // here would exceed MAX_FOLDER_DEPTH, safely detach to drive root.
          if (!detachToRoot && activeParentPath !== null) {
            let maxRelativeDepth = 0;
            if (node.type === "FOLDER") {
              const [depthRow] = tx
                .select({
                  maxDepth: sql<number>`COALESCE(MAX(LENGTH(${nodesSqlite.path}) - LENGTH(REPLACE(${nodesSqlite.path}, '/', '')) - 1), 0)`,
                })
                .from(nodesSqlite)
                .where(
                  and(
                    eq(nodesSqlite.ownerId, params.ownerId),
                    sqlitePathPrefixCondition(node.path),
                  ),
                )
                .all();
              const maxDescendantDepth = Number(depthRow?.maxDepth ?? getPathDepth(node.path));
              maxRelativeDepth = Math.max(0, maxDescendantDepth - getPathDepth(node.path));
            }
            if (getPathDepth(activeParentPath) + 1 + maxRelativeDepth > MAX_FOLDER_DEPTH) {
              detachToRoot = true;
            }
          }

          const targetParentId = detachToRoot ? null : node.parentId;
          const targetParentPath = detachToRoot ? "/" : (activeParentPath ?? "/");
          const expectedRootPath = `${targetParentPath}${node.id}/`;
          const needsPathRewrite = detachToRoot || node.path !== expectedRootPath;

          const parentPredicate =
            targetParentId === null
              ? isNull(nodesSqlite.parentId)
              : eq(nodesSqlite.parentId, targetParentId);

          const siblingRows = tx
            .select({ nameLower: nodesSqlite.nameLower })
            .from(nodesSqlite)
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                isNull(nodesSqlite.deletedAt),
                parentPredicate,
                ne(nodesSqlite.id, node.id),
              ),
            )
            .all();
          const existingLowerNames = new Set(siblingRows.map((r) => r.nameLower));
          const resolvedName = resolveRestoredName(
            existingLowerNames,
            node.name,
            node.type === "FOLDER",
          );
          const resolvedNameLower = normalizeSiblingNameKey(resolvedName);

          const restoreRootPath = needsPathRewrite ? expectedRootPath : node.path;

          if (needsPathRewrite) {
            const oldLenPlusOne = node.path.length + 1;

            tx.update(nodesSqlite)
              .set({
                parentId: targetParentId,
                name: resolvedName,
                nameLower: resolvedNameLower,
                updatedAt: now,
              })
              .where(and(eq(nodesSqlite.id, node.id), eq(nodesSqlite.ownerId, params.ownerId)))
              .run();

            // Rewrite materialized paths for all descendants first so earlier-trashed items
            // stay structurally consistent while remaining in Trash.
            tx.update(nodesSqlite)
              .set({
                path: sql`${expectedRootPath} || SUBSTR(${nodesSqlite.path}, ${oldLenPlusOne})`,
                updatedAt: now,
              })
              .where(
                and(eq(nodesSqlite.ownerId, params.ownerId), sqlitePathPrefixCondition(node.path)),
              )
              .run();
          } else if (resolvedName !== node.name) {
            tx.update(nodesSqlite)
              .set({ name: resolvedName, nameLower: resolvedNameLower, updatedAt: now })
              .where(and(eq(nodesSqlite.id, node.id), eq(nodesSqlite.ownerId, params.ownerId)))
              .run();
          }

          // Guard against same-millisecond trashed duplicate descendants colliding on
          // `uq_nodes_active_sibling` when clearing `deleted_at` across the subtree.
          const subtreeToRestore = tx
            .select({
              id: nodesSqlite.id,
              parentId: nodesSqlite.parentId,
              type: nodesSqlite.type,
              name: nodesSqlite.name,
              nameLower: nodesSqlite.nameLower,
              deletedAt: nodesSqlite.deletedAt,
            })
            .from(nodesSqlite)
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                sqlitePathPrefixCondition(restoreRootPath),
                isNotNull(nodesSqlite.deletedAt),
                gte(nodesSqlite.deletedAt, node.deletedAt),
              ),
            )
            .orderBy(desc(nodesSqlite.deletedAt), asc(nodesSqlite.id))
            .all();

          const seenDescendantNamesByParent = new Map<string, Set<string>>();
          for (const candidate of subtreeToRestore) {
            if (candidate.id === node.id) continue;
            const parentKey = candidate.parentId ?? "__root__";
            let seen = seenDescendantNamesByParent.get(parentKey);
            if (!seen) {
              seen = new Set<string>();
              seenDescendantNamesByParent.set(parentKey, seen);
            }
            const normalizedKey = normalizeSiblingNameKey(candidate.name);
            if (seen.has(normalizedKey)) {
              const disambiguated = resolveRestoredName(
                seen,
                candidate.name,
                candidate.type === "FOLDER",
              );
              const disambiguatedLower = normalizeSiblingNameKey(disambiguated);
              tx.update(nodesSqlite)
                .set({ name: disambiguated, nameLower: disambiguatedLower, updatedAt: now })
                .where(
                  and(eq(nodesSqlite.id, candidate.id), eq(nodesSqlite.ownerId, params.ownerId)),
                )
                .run();
              seen.add(disambiguatedLower);
            } else {
              if (candidate.nameLower !== normalizedKey) {
                tx.update(nodesSqlite)
                  .set({ nameLower: normalizedKey, updatedAt: now })
                  .where(
                    and(eq(nodesSqlite.id, candidate.id), eq(nodesSqlite.ownerId, params.ownerId)),
                  )
                  .run();
              }
              seen.add(normalizedKey);
            }
          }

          // Only clear deletedAt for nodes deleted at or after this folder's deletion timestamp.
          const updated = tx
            .update(nodesSqlite)
            .set({ deletedAt: null, updatedAt: now })
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                sqlitePathPrefixCondition(restoreRootPath),
                isNotNull(nodesSqlite.deletedAt),
                gte(nodesSqlite.deletedAt, node.deletedAt),
              ),
            )
            .returning({ id: nodesSqlite.id })
            .all();
          restoredTotal += updated.length;
        }
        return restoredTotal;
      });
    },

    async permanentlyDeleteSubtrees(params) {
      const now = params.now ?? Date.now();

      return db.transaction((tx): PermanentDeleteOutcome => {
        let roots: string[];
        let verifiedRootRows: Array<{ id: string; path: string; deletedAt: number }> = [];
        if (params.nodeIds && params.nodeIds.length > 0) {
          const freshRows = tx
            .select({
              id: nodesSqlite.id,
              path: nodesSqlite.path,
              deletedAt: nodesSqlite.deletedAt,
            })
            .from(nodesSqlite)
            .where(
              and(
                eq(nodesSqlite.ownerId, params.ownerId),
                inArray(nodesSqlite.id, [...params.nodeIds]),
              ),
            )
            .all();
          if (params.deletedBeforeMs !== undefined) {
            const cutoff = params.deletedBeforeMs;
            const eligible = freshRows.filter((r) => r.deletedAt !== null && r.deletedAt <= cutoff);
            roots = deduplicateRootPaths(eligible.map((r) => r.path));
          } else {
            if (params.requireTrashed && freshRows.some((r) => r.deletedAt === null)) {
              return {
                deletedCount: 0,
                freedBytes: 0,
                blobKeysToDelete: [],
                rejectedNotTrashed: true,
              };
            }
            verifiedRootRows = freshRows.filter(
              (r): r is { id: string; path: string; deletedAt: number } => r.deletedAt !== null,
            );
            roots = deduplicateRootPaths(freshRows.map((r) => r.path));
          }
        } else if (params.requireTrashed || params.deletedBeforeMs !== undefined) {
          const candidatePaths = deduplicateRootPaths(params.rootPaths);
          if (candidatePaths.length === 0) {
            roots = [];
          } else {
            const rootConditions = [
              eq(nodesSqlite.ownerId, params.ownerId),
              inArray(nodesSqlite.path, candidatePaths),
              isNotNull(nodesSqlite.deletedAt),
            ];
            if (params.deletedBeforeMs !== undefined) {
              rootConditions.push(lte(nodesSqlite.deletedAt, params.deletedBeforeMs));
            }
            const verifiedRoots = tx
              .select({
                id: nodesSqlite.id,
                path: nodesSqlite.path,
                deletedAt: nodesSqlite.deletedAt,
              })
              .from(nodesSqlite)
              .where(and(...rootConditions))
              .all();
            verifiedRootRows = verifiedRoots.filter(
              (r): r is { id: string; path: string; deletedAt: number } => r.deletedAt !== null,
            );
            roots = deduplicateRootPaths(verifiedRoots.map((r) => r.path));
          }
        } else {
          roots = deduplicateRootPaths(params.rootPaths);
        }

        if (roots.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        // Preserve independently trashed descendants (deleted strictly BEFORE an explicitly
        // deleted ancestor) by detaching them to Trash root unless they were also selected.
        if (
          params.requireTrashed &&
          params.deletedBeforeMs === undefined &&
          verifiedRootRows.length > 0
        ) {
          const explicitIds = new Set(verifiedRootRows.map((r) => r.id));
          const deepestFirst = [...verifiedRootRows].sort((a, b) => b.path.length - a.path.length);
          for (const rootRow of deepestFirst) {
            const deeperExplicitPaths = verifiedRootRows
              .filter(
                (other) =>
                  other.id !== rootRow.id &&
                  other.path.length > rootRow.path.length &&
                  other.path.startsWith(rootRow.path),
              )
              .map((other) => other.path);

            const earlierDescendants = tx
              .select({ id: nodesSqlite.id, path: nodesSqlite.path })
              .from(nodesSqlite)
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  sqlitePathPrefixCondition(rootRow.path),
                  ne(nodesSqlite.id, rootRow.id),
                  isNotNull(nodesSqlite.deletedAt),
                  lt(nodesSqlite.deletedAt, rootRow.deletedAt),
                ),
              )
              .orderBy(asc(nodesSqlite.path))
              .all()
              .filter(
                (row) =>
                  !explicitIds.has(row.id) &&
                  !deeperExplicitPaths.some((p) => row.path.startsWith(p)),
              );

            if (earlierDescendants.length === 0) continue;

            const earlierRootPaths = new Set(
              deduplicateRootPaths(earlierDescendants.map((row) => row.path)),
            );
            for (const subRoot of earlierDescendants) {
              if (!earlierRootPaths.has(subRoot.path)) continue;
              const newRootPath = `/${subRoot.id}/`;
              const oldLenPlusOne = subRoot.path.length + 1;

              tx.update(nodesSqlite)
                .set({ parentId: null, updatedAt: now })
                .where(and(eq(nodesSqlite.id, subRoot.id), eq(nodesSqlite.ownerId, params.ownerId)))
                .run();

              tx.update(nodesSqlite)
                .set({
                  path: sql`${newRootPath} || SUBSTR(${nodesSqlite.path}, ${oldLenPlusOne})`,
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(nodesSqlite.ownerId, params.ownerId),
                    sqlitePathPrefixCondition(subRoot.path),
                  ),
                )
                .run();
            }
          }
        }

        const pathPredicates = roots.map((p) => sqlitePathPrefixCondition(p));
        const deleteScopePredicate =
          params.requireTrashed || params.deletedBeforeMs !== undefined
            ? and(
                eq(nodesSqlite.ownerId, params.ownerId),
                isNotNull(nodesSqlite.deletedAt),
                or(...pathPredicates),
              )
            : and(eq(nodesSqlite.ownerId, params.ownerId), or(...pathPredicates));

        const targetRows = tx
          .select({
            id: nodesSqlite.id,
            type: nodesSqlite.type,
            size: nodesSqlite.size,
            storageKey: nodesSqlite.storageKey,
            thumbnailKey: nodesSqlite.thumbnailKey,
          })
          .from(nodesSqlite)
          .where(deleteScopePredicate)
          .all();

        if (targetRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(targetRows);

        tx.delete(nodesSqlite).where(deleteScopePredicate).run();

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
      const pathPredicates = roots.map((p) => sqlitePathPrefixCondition(p));
      const baseQuery = db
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
      if (params.limit !== undefined && params.limit > 0) {
        return baseQuery.limit(params.limit);
      }
      return baseQuery;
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
      const whereConditions = [
        eq(nodesSqlite.id, params.nodeId),
        eq(nodesSqlite.ownerId, params.ownerId),
        isNull(nodesSqlite.deletedAt),
      ];
      if (params.onlyFromStatuses && params.onlyFromStatuses.length > 0) {
        whereConditions.push(inArray(nodesSqlite.thumbnailStatus, [...params.onlyFromStatuses]));
      }
      if (params.expectedAttempts !== undefined) {
        whereConditions.push(eq(nodesSqlite.thumbnailAttempts, params.expectedAttempts));
      }
      const updated = await db
        .update(nodesSqlite)
        .set(setClause)
        .where(and(...whereConditions))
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

      // Split into two targeted partial-index updates so SQLite uses
      // idx_nodes_pending_thumbnails and idx_nodes_processing_thumbnails instead of an unindexed OR.
      const failedPendingRows = await db
        .update(nodesSqlite)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            eq(nodesSqlite.thumbnailStatus, "PENDING"),
            gte(nodesSqlite.thumbnailAttempts, maxAttempts),
          ),
        )
        .returning({ id: nodesSqlite.id });

      const failedProcessingRows = await db
        .update(nodesSqlite)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
            gte(nodesSqlite.thumbnailAttempts, maxAttempts),
            or(isNull(nodesSqlite.thumbnailLockedUntil), lt(nodesSqlite.thumbnailLockedUntil, now)),
          ),
        )
        .returning({ id: nodesSqlite.id });

      // Split into two targeted partial-index queries so SQLite uses
      // idx_nodes_processing_thumbnails and idx_nodes_pending_thumbnails instead of SCAN nodes.
      const stuckProcessingRows = await db
        .select()
        .from(nodesSqlite)
        .where(
          and(
            eq(nodesSqlite.type, "FILE"),
            isNull(nodesSqlite.deletedAt),
            eq(nodesSqlite.thumbnailStatus, "PROCESSING"),
            lt(nodesSqlite.thumbnailAttempts, maxAttempts),
            or(isNull(nodesSqlite.thumbnailLockedUntil), lt(nodesSqlite.thumbnailLockedUntil, now)),
          ),
        )
        .orderBy(asc(nodesSqlite.createdAt), asc(nodesSqlite.id))
        .limit(limit);

      const remainingLimit = Math.max(0, limit - stuckProcessingRows.length);
      const stuckPendingRows =
        remainingLimit > 0
          ? await db
              .select()
              .from(nodesSqlite)
              .where(
                and(
                  eq(nodesSqlite.type, "FILE"),
                  isNull(nodesSqlite.deletedAt),
                  eq(nodesSqlite.thumbnailStatus, "PENDING"),
                  lt(nodesSqlite.thumbnailAttempts, maxAttempts),
                  lt(nodesSqlite.createdAt, params.pendingBeforeMs),
                ),
              )
              .orderBy(asc(nodesSqlite.createdAt), asc(nodesSqlite.id))
              .limit(remainingLimit)
          : [];

      const stuckRows = [...stuckProcessingRows, ...stuckPendingRows];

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

      return { requeued, failedCount: failedPendingRows.length + failedProcessingRows.length };
    },

    async listExpiredTrashedRoots(cutoffMs, limit = 500) {
      return db
        .select({
          id: nodesSqlite.id,
          ownerId: nodesSqlite.ownerId,
          path: nodesSqlite.path,
        })
        .from(nodesSqlite)
        .where(
          and(
            isNotNull(nodesSqlite.deletedAt),
            lte(nodesSqlite.deletedAt, cutoffMs),
            TRASH_ROOT_ONLY_SQL,
          ),
        )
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
        .orderBy(asc(nodesSqlite.createdAt), asc(nodesSqlite.id))
        .limit(limit);
    },
  };
}
