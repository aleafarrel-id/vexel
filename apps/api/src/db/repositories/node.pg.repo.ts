import { type BreadcrumbItem, MAX_FOLDER_DEPTH, getPathDepth } from "@vexel/shared";
import {
  type SQL,
  and,
  asc,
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
import { nodesPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
import type { NodeRow } from "../schema/types";
import {
  type InsertFileNodeOutcome,
  type MoveSubtreesOutcome,
  type NodeRepository,
  type PermanentDeleteOutcome,
  TRASH_ROOT_ONLY_SQL,
  buildNextCursor,
  decodeCursor,
  deduplicateRootPaths,
  escapeLikePattern,
  resolveRestoredName,
  summarizePermanentDeletion,
} from "./node.repo.types";
import { mapPgNodeRow, toPgDate } from "./pg-mappers";

function pgNaturalSortSql(expr: SQL | typeof nodesPg.name): SQL<string> {
  return sql<string>`COALESCE((SELECT string_agg(CASE WHEN m.match[1] ~ '^[0-9]+$' THEN CASE WHEN length(m.match[1]) < 20 THEN lpad(m.match[1], 20, '0') ELSE m.match[1] END ELSE LOWER(m.match[1]) END, '' ORDER BY m.ord) FROM regexp_matches(${expr}, '([0-9]+|[^0-9]+)', 'g') WITH ORDINALITY AS m(match, ord)), '')`;
}

const pgNaturalSortExpr = pgNaturalSortSql(nodesPg.name);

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
        .orderBy(sql`${typeRankExpr} ASC`, sql`${pgNaturalSortExpr} ASC`, asc(nodesPg.id));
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
          ? pgNaturalSortExpr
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
            ? pgNaturalSortSql(sql`CAST(${String(cursor.v)} AS TEXT)`)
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
        .orderBy(sql`${typeRankExpr} ASC`, sql`${pgNaturalSortExpr} ASC`, asc(nodesPg.id))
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
      if (params.moves.length === 0) return { ok: true, movedCount: 0 };
      const nowDate = toPgDate(params.now ?? Date.now());
      class MoveAbortError extends Error {
        constructor(public readonly outcome: Extract<MoveSubtreesOutcome, { ok: false }>) {
          super(outcome.reason);
        }
      }

      try {
        const movedCount = await db.transaction(async (tx): Promise<number> => {
          // Serialize per-owner moves across concurrent transactions/replicas to prevent folder cycles.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext('vexel_move_' || ${params.ownerId}))`,
          );

          let countMoved = 0;
          for (const move of params.moves) {
            const [source] = await tx
              .select()
              .from(nodesPg)
              .where(and(eq(nodesPg.id, move.nodeId), eq(nodesPg.ownerId, params.ownerId)))
              .limit(1);
            if (!source || source.deletedAt !== null) {
              throw new MoveAbortError({ ok: false, reason: "NODE_NOT_FOUND" });
            }

            let targetParentPath = "/";
            if (move.newParentId !== null) {
              const [targetFolder] = await tx
                .select()
                .from(nodesPg)
                .where(and(eq(nodesPg.id, move.newParentId), eq(nodesPg.ownerId, params.ownerId)))
                .limit(1);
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
              const oldLikePrefix = `${escapeLikePattern(freshOldPath)}%`;
              const [depthRow] = await tx
                .select({
                  maxDepth: sql<number>`COALESCE(MAX(LENGTH(${nodesPg.path}) - LENGTH(REPLACE(${nodesPg.path}, '/', '')) - 1), 0)`,
                })
                .from(nodesPg)
                .where(
                  and(
                    eq(nodesPg.ownerId, params.ownerId),
                    sql`${nodesPg.path} LIKE ${oldLikePrefix} ESCAPE '\\'`,
                  ),
                );
              const maxDescendantDepth = Number(depthRow?.maxDepth ?? getPathDepth(freshOldPath));
              const maxRelativeDepth = Math.max(0, maxDescendantDepth - getPathDepth(freshOldPath));
              if (getPathDepth(freshNewPath) + maxRelativeDepth > MAX_FOLDER_DEPTH) {
                throw new MoveAbortError({ ok: false, reason: "INVALID_NODE_MOVE" });
              }
            }

            const parentPredicate =
              move.newParentId === null
                ? isNull(nodesPg.parentId)
                : eq(nodesPg.parentId, move.newParentId);
            const [conflict] = await tx
              .select({ id: nodesPg.id })
              .from(nodesPg)
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  parentPredicate,
                  isNull(nodesPg.deletedAt),
                  sql`LOWER(${nodesPg.name}) = LOWER(${source.name})`,
                  ne(nodesPg.id, source.id),
                ),
              )
              .limit(1);
            if (conflict) {
              throw new MoveAbortError({
                ok: false,
                reason: "NAME_CONFLICT",
                conflictingName: source.name,
              });
            }

            await tx
              .update(nodesPg)
              .set({ parentId: move.newParentId, updatedAt: nowDate })
              .where(and(eq(nodesPg.id, source.id), eq(nodesPg.ownerId, params.ownerId)));

            const oldLenPlusOne = freshOldPath.length + 1;
            const likePrefix = `${escapeLikePattern(freshOldPath)}%`;
            await tx
              .update(nodesPg)
              .set({
                path: sql`CAST(${freshNewPath} AS TEXT) || SUBSTR(${nodesPg.path}, CAST(${oldLenPlusOne} AS INTEGER))`,
                updatedAt: nowDate,
              })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              );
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

          const detachToRoot = node.parentId !== null && !parentValid;
          const targetParentId = detachToRoot ? null : node.parentId;
          const parentPredicate =
            targetParentId === null
              ? isNull(nodesPg.parentId)
              : eq(nodesPg.parentId, targetParentId);

          const siblingRows = await tx
            .select({ name: nodesPg.name })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                isNull(nodesPg.deletedAt),
                parentPredicate,
                ne(nodesPg.id, node.id),
              ),
            );
          const existingLowerNames = new Set(siblingRows.map((r) => r.name.toLowerCase()));
          const resolvedName = resolveRestoredName(
            existingLowerNames,
            node.name,
            node.type === "FOLDER",
          );

          const likePrefix = `${escapeLikePattern(node.path)}%`;

          if (detachToRoot) {
            const newRootPath = `/${node.id}/`;
            const oldLenPlusOne = node.path.length + 1;
            const newRootLikePrefix = `${escapeLikePattern(newRootPath)}%`;

            await tx
              .update(nodesPg)
              .set({ parentId: null, name: resolvedName, updatedAt: nowDate })
              .where(and(eq(nodesPg.id, node.id), eq(nodesPg.ownerId, params.ownerId)));

            // Rewrite paths for all descendants first so earlier-trashed items stay consistent.
            await tx
              .update(nodesPg)
              .set({
                path: sql`CAST(${newRootPath} AS TEXT) || SUBSTR(${nodesPg.path}, CAST(${oldLenPlusOne} AS INTEGER))`,
                updatedAt: nowDate,
              })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              );

            // Only clear deletedAt for nodes deleted at or after this folder's deletion timestamp.
            const updated = await tx
              .update(nodesPg)
              .set({ deletedAt: null, updatedAt: nowDate })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${newRootLikePrefix} ESCAPE '\\'`,
                  isNotNull(nodesPg.deletedAt),
                  gte(nodesPg.deletedAt, currentRow.deletedAt),
                ),
              )
              .returning({ id: nodesPg.id });
            restoredTotal += updated.length;
          } else {
            if (resolvedName !== node.name) {
              await tx
                .update(nodesPg)
                .set({ name: resolvedName, updatedAt: nowDate })
                .where(and(eq(nodesPg.id, node.id), eq(nodesPg.ownerId, params.ownerId)));
            }

            const updated = await tx
              .update(nodesPg)
              .set({ deletedAt: null, updatedAt: nowDate })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                  isNotNull(nodesPg.deletedAt),
                  gte(nodesPg.deletedAt, currentRow.deletedAt),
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

        const deletedRows = await tx
          .delete(nodesPg)
          .where(and(eq(nodesPg.ownerId, params.ownerId), or(...pathPredicates)))
          .returning({
            id: nodesPg.id,
            type: nodesPg.type,
            size: nodesPg.size,
            storageKey: nodesPg.storageKey,
            thumbnailKey: nodesPg.thumbnailKey,
          });

        if (deletedRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(deletedRows);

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
        const deletedRows = await tx
          .delete(nodesPg)
          .where(and(eq(nodesPg.ownerId, ownerId), isNotNull(nodesPg.deletedAt)))
          .returning({
            id: nodesPg.id,
            type: nodesPg.type,
            size: nodesPg.size,
            storageKey: nodesPg.storageKey,
            thumbnailKey: nodesPg.thumbnailKey,
          });

        if (deletedRows.length === 0) {
          return { deletedCount: 0, freedBytes: 0, blobKeysToDelete: [] };
        }

        const summary = summarizePermanentDeletion(deletedRows);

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
      const whereConditions = [
        eq(nodesPg.id, params.nodeId),
        eq(nodesPg.ownerId, params.ownerId),
        isNull(nodesPg.deletedAt),
      ];
      if (params.onlyFromStatuses && params.onlyFromStatuses.length > 0) {
        whereConditions.push(inArray(nodesPg.thumbnailStatus, [...params.onlyFromStatuses]));
      }
      const updated = await db
        .update(nodesPg)
        .set(setClause)
        .where(and(...whereConditions))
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

      // Split into two targeted partial-index updates matching SQLite parity.
      const failedPendingRows = await db
        .update(nodesPg)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            eq(nodesPg.thumbnailStatus, "PENDING"),
            gte(nodesPg.thumbnailAttempts, maxAttempts),
          ),
        )
        .returning({ id: nodesPg.id });

      const failedProcessingRows = await db
        .update(nodesPg)
        .set({
          thumbnailStatus: "FAILED",
          thumbnailLockedUntil: null,
        })
        .where(
          and(
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            eq(nodesPg.thumbnailStatus, "PROCESSING"),
            gte(nodesPg.thumbnailAttempts, maxAttempts),
            or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
          ),
        )
        .returning({ id: nodesPg.id });

      // Split into two targeted partial-index queries matching SQLite parity.
      const stuckProcessingRows = await db
        .select()
        .from(nodesPg)
        .where(
          and(
            eq(nodesPg.type, "FILE"),
            isNull(nodesPg.deletedAt),
            eq(nodesPg.thumbnailStatus, "PROCESSING"),
            lt(nodesPg.thumbnailAttempts, maxAttempts),
            or(isNull(nodesPg.thumbnailLockedUntil), lt(nodesPg.thumbnailLockedUntil, now)),
          ),
        )
        .orderBy(asc(nodesPg.createdAt), asc(nodesPg.id))
        .limit(limit);

      const remainingLimit = Math.max(0, limit - stuckProcessingRows.length);
      const stuckPendingRows =
        remainingLimit > 0
          ? await db
              .select()
              .from(nodesPg)
              .where(
                and(
                  eq(nodesPg.type, "FILE"),
                  isNull(nodesPg.deletedAt),
                  eq(nodesPg.thumbnailStatus, "PENDING"),
                  lt(nodesPg.thumbnailAttempts, maxAttempts),
                  lt(nodesPg.createdAt, pendingBeforeDate),
                ),
              )
              .orderBy(asc(nodesPg.createdAt), asc(nodesPg.id))
              .limit(remainingLimit)
          : [];

      const stuckRows = [...stuckProcessingRows, ...stuckPendingRows];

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

      return { requeued, failedCount: failedPendingRows.length + failedProcessingRows.length };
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
        .orderBy(asc(nodesPg.createdAt), asc(nodesPg.id))
        .limit(limit);
      return rows.map(mapPgNodeRow);
    },
  };
}
