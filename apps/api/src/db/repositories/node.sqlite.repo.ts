import { type BreadcrumbItem, MAX_FOLDER_DEPTH, getPathDepth } from "@vexel/shared";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { nodesSqlite, usersSqlite } from "../schema/sqlite";
import type { NodeRow } from "../schema/types";
import {
  type InsertFileNodeOutcome,
  type MoveSubtreesOutcome,
  type NodeRepository,
  type PermanentDeleteOutcome,
  TRASH_ROOT_ONLY_SQL,
  buildNextCursor,
  computeNaturalSortKey,
  decodeCursor,
  deduplicateRootPaths,
  escapeLikePattern,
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
        .orderBy(
          sql`${typeRankExpr} ASC`,
          sql`natural_sort_key(${nodesSqlite.name}) ASC`,
          asc(nodesSqlite.id),
        )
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
                throw new MoveAbortError({ ok: false, reason: "INVALID_NODE_MOVE" });
              }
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
                  sql`LOWER(${nodesSqlite.name}) = LOWER(${source.name})`,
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

            tx.update(nodesSqlite)
              .set({ parentId: move.newParentId, updatedAt: now })
              .where(and(eq(nodesSqlite.id, source.id), eq(nodesSqlite.ownerId, params.ownerId)))
              .run();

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
      const roots = deduplicateRootPaths(params.rootPaths);
      if (roots.length === 0) return 0;
      const now = params.now ?? Date.now();
      const pathPredicates = roots.map((p) => sqlitePathPrefixCondition(p));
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

          const detachToRoot = node.parentId !== null && !parentValid;
          const targetParentId = detachToRoot ? null : node.parentId;
          const parentPredicate =
            targetParentId === null
              ? isNull(nodesSqlite.parentId)
              : eq(nodesSqlite.parentId, targetParentId);

          const siblingRows = tx
            .select({ name: nodesSqlite.name })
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
          const existingLowerNames = new Set(siblingRows.map((r) => r.name.toLowerCase()));
          const resolvedName = resolveRestoredName(
            existingLowerNames,
            node.name,
            node.type === "FOLDER",
          );

          if (detachToRoot) {
            const newRootPath = `/${node.id}/`;
            const oldLenPlusOne = node.path.length + 1;

            tx.update(nodesSqlite)
              .set({ parentId: null, name: resolvedName, updatedAt: now })
              .where(and(eq(nodesSqlite.id, node.id), eq(nodesSqlite.ownerId, params.ownerId)))
              .run();

            // Rewrite materialized paths for all descendants first so earlier-trashed items
            // stay structurally consistent while remaining in Trash.
            tx.update(nodesSqlite)
              .set({
                path: sql`${newRootPath} || SUBSTR(${nodesSqlite.path}, ${oldLenPlusOne})`,
                updatedAt: now,
              })
              .where(
                and(eq(nodesSqlite.ownerId, params.ownerId), sqlitePathPrefixCondition(node.path)),
              )
              .run();

            // Only clear deletedAt for nodes deleted at or after this folder's deletion timestamp.
            const updated = tx
              .update(nodesSqlite)
              .set({ deletedAt: null, updatedAt: now })
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  sqlitePathPrefixCondition(newRootPath),
                  isNotNull(nodesSqlite.deletedAt),
                  gte(nodesSqlite.deletedAt, node.deletedAt),
                ),
              )
              .returning({ id: nodesSqlite.id })
              .all();
            restoredTotal += updated.length;
          } else {
            if (resolvedName !== node.name) {
              tx.update(nodesSqlite)
                .set({ name: resolvedName, updatedAt: now })
                .where(and(eq(nodesSqlite.id, node.id), eq(nodesSqlite.ownerId, params.ownerId)))
                .run();
            }

            const updated = tx
              .update(nodesSqlite)
              .set({ deletedAt: null, updatedAt: now })
              .where(
                and(
                  eq(nodesSqlite.ownerId, params.ownerId),
                  sqlitePathPrefixCondition(node.path),
                  isNotNull(nodesSqlite.deletedAt),
                  gte(nodesSqlite.deletedAt, node.deletedAt),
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
        const pathPredicates = roots.map((p) => sqlitePathPrefixCondition(p));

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
      const pathPredicates = roots.map((p) => sqlitePathPrefixCondition(p));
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
      const whereConditions = [
        eq(nodesSqlite.id, params.nodeId),
        eq(nodesSqlite.ownerId, params.ownerId),
        isNull(nodesSqlite.deletedAt),
      ];
      if (params.onlyFromStatuses && params.onlyFromStatuses.length > 0) {
        whereConditions.push(inArray(nodesSqlite.thumbnailStatus, [...params.onlyFromStatuses]));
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
        .orderBy(asc(nodesSqlite.createdAt), asc(nodesSqlite.id))
        .limit(limit);
    },
  };
}
