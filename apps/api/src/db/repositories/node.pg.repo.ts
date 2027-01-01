import {
  type BreadcrumbItem,
  MAX_FOLDER_DEPTH,
  getPathDepth,
  isWithinMaterializedPath,
} from "@vexel/shared";
import {
  type SQL,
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
import { nodesPg, usersPg } from "../schema/pg";
import type { AnyPgDatabase } from "../schema/pg-client";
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
  decodeCursor,
  deduplicateRootPaths,
  escapeLikePattern,
  isForeignKeyConstraintError,
  isUniqueConstraintError,
  normalizeSiblingNameKey,
  resolveRestoredName,
  summarizePermanentDeletion,
} from "./node.repo.types";
import { mapPgNodeRow, toPgDate } from "./pg-mappers";

type PgTransaction = Parameters<Parameters<AnyPgDatabase["transaction"]>[0]>[0];

async function acquireOwnerTreeLock(tx: PgTransaction, ownerId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('vexel_tree_' || ${ownerId}))`);
}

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
      const escaped = escapeLikePattern(normalizeSiblingNameKey(params.query.trim()));
      const pattern = `%${escaped}%`;
      const conditions = [
        eq(nodesPg.ownerId, params.ownerId),
        isNull(nodesPg.deletedAt),
        sql`${nodesPg.nameLower} LIKE ${pattern} ESCAPE '\\'`,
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
      const nameLower = normalizeSiblingNameKey(params.name);
      const conditions = [
        eq(nodesPg.ownerId, params.ownerId),
        isNull(nodesPg.deletedAt),
        params.parentId === null ? isNull(nodesPg.parentId) : eq(nodesPg.parentId, params.parentId),
        eq(nodesPg.nameLower, nameLower),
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
          createdAt: toPgDate(now),
          updatedAt: toPgDate(input.updatedAt ?? now),
        })
        .returning();
      if (!created) {
        throw new Error("Failed to insert folder node.");
      }
      return mapPgNodeRow(created);
    },

    async createFolderAtomic(input) {
      const nowDate = toPgDate(input.now ?? Date.now());
      const nameLower = normalizeSiblingNameKey(input.name);
      try {
        return await db.transaction(async (tx): Promise<CreateFolderAtomicOutcome> => {
          await acquireOwnerTreeLock(tx, input.ownerId);

          let scopeRootPath: string | null = null;
          if (input.scopeRootId) {
            const [scopeRoot] = await tx
              .select({
                id: nodesPg.id,
                type: nodesPg.type,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, input.scopeRootId), eq(nodesPg.ownerId, input.ownerId)))
              .limit(1);
            if (!scopeRoot || scopeRoot.deletedAt !== null || scopeRoot.type !== "FOLDER") {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            scopeRootPath = scopeRoot.path;
          }

          let parentPath = "/";
          if (input.parentId !== null) {
            const [parent] = await tx
              .select({
                id: nodesPg.id,
                type: nodesPg.type,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, input.parentId), eq(nodesPg.ownerId, input.ownerId)))
              .limit(1);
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
              ? isNull(nodesPg.parentId)
              : eq(nodesPg.parentId, input.parentId);
          const [conflict] = await tx
            .select({ id: nodesPg.id })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, input.ownerId),
                isNull(nodesPg.deletedAt),
                parentPredicate,
                eq(nodesPg.nameLower, nameLower),
              ),
            )
            .limit(1);
          if (conflict) {
            return { ok: false, reason: "NAME_CONFLICT" };
          }

          const freshPath = `${parentPath}${input.id}/`;
          const [created] = await tx
            .insert(nodesPg)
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
              createdAt: nowDate,
              updatedAt: nowDate,
            })
            .returning();
          if (!created) {
            throw new Error("Failed to insert folder node.");
          }
          return { ok: true, node: mapPgNodeRow(created) };
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) return { ok: false, reason: "NAME_CONFLICT" };
        if (isForeignKeyConstraintError(err)) return { ok: false, reason: "PARENT_NOT_FOUND" };
        throw err;
      }
    },

    async insertFileNodeWithQuota(input) {
      const now = input.createdAt ?? Date.now();
      const nowDate = toPgDate(now);
      const fileSize = input.size ?? 0;
      const nameLower = normalizeSiblingNameKey(input.name);

      try {
        return await db.transaction(async (tx): Promise<InsertFileNodeOutcome> => {
          // Strict lock ordering: global workspace quota lock (when needed) before per-owner tree lock.
          if (
            fileSize > 0 &&
            input.workspacePlanBytes !== undefined &&
            input.workspacePlanBytes > 0
          ) {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('vexel_workspace_quota'))`);
          }
          await acquireOwnerTreeLock(tx, input.ownerId);

          let scopeRootPath: string | null = null;
          if (input.scopeRootId) {
            const [scopeRoot] = await tx
              .select({
                id: nodesPg.id,
                type: nodesPg.type,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, input.scopeRootId), eq(nodesPg.ownerId, input.ownerId)))
              .limit(1);
            if (!scopeRoot || scopeRoot.deletedAt !== null || scopeRoot.type !== "FOLDER") {
              return { ok: false, reason: "OUT_OF_SHARE_SCOPE" };
            }
            scopeRootPath = scopeRoot.path;
          }

          let parentPath = "/";
          if (input.parentId !== null) {
            const [parent] = await tx
              .select({
                id: nodesPg.id,
                type: nodesPg.type,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, input.parentId), eq(nodesPg.ownerId, input.ownerId)))
              .limit(1);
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
              ? isNull(nodesPg.parentId)
              : eq(nodesPg.parentId, input.parentId);

          const [conflict] = await tx
            .select({ id: nodesPg.id })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, input.ownerId),
                isNull(nodesPg.deletedAt),
                parentPredicate,
                eq(nodesPg.nameLower, nameLower),
              ),
            )
            .limit(1);

          if (conflict) {
            return { ok: false, reason: "NAME_CONFLICT" };
          }

          if (fileSize > 0) {
            if (input.workspacePlanBytes !== undefined && input.workspacePlanBytes > 0) {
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

          // Always derive path from the live parent row inside the transaction (anti-TOCTOU)
          const freshPath = `${parentPath}${input.id}/`;
          const [created] = await tx
            .insert(nodesPg)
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
              createdAt: nowDate,
              updatedAt: toPgDate(input.updatedAt ?? now),
            })
            .returning();

          if (!created) {
            throw new Error("Failed to insert file node.");
          }
          return { ok: true, node: mapPgNodeRow(created) };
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
        .update(nodesPg)
        .set({
          name: params.newName,
          nameLower: normalizeSiblingNameKey(params.newName),
          updatedAt: toPgDate(now),
        })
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

    async renameNodeAtomic(params) {
      const nowDate = toPgDate(params.now ?? Date.now());
      const nameLower = normalizeSiblingNameKey(params.newName);
      try {
        return await db.transaction(async (tx): Promise<RenameNodeAtomicOutcome> => {
          await acquireOwnerTreeLock(tx, params.ownerId);

          const [existing] = await tx
            .select()
            .from(nodesPg)
            .where(and(eq(nodesPg.id, params.nodeId), eq(nodesPg.ownerId, params.ownerId)))
            .limit(1);
          if (!existing || existing.deletedAt !== null) {
            return { ok: false, reason: "NODE_NOT_FOUND" };
          }

          if (params.scopeRootId) {
            const [scopeRoot] = await tx
              .select({
                id: nodesPg.id,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, params.scopeRootId), eq(nodesPg.ownerId, params.ownerId)))
              .limit(1);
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
              ? isNull(nodesPg.parentId)
              : eq(nodesPg.parentId, existing.parentId);
          const [conflict] = await tx
            .select({ id: nodesPg.id })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                isNull(nodesPg.deletedAt),
                parentPredicate,
                eq(nodesPg.nameLower, nameLower),
                ne(nodesPg.id, existing.id),
              ),
            )
            .limit(1);
          if (conflict) {
            return { ok: false, reason: "NAME_CONFLICT" };
          }

          const [updated] = await tx
            .update(nodesPg)
            .set({ name: params.newName, nameLower, updatedAt: nowDate })
            .where(
              and(
                eq(nodesPg.id, existing.id),
                eq(nodesPg.ownerId, params.ownerId),
                isNull(nodesPg.deletedAt),
              ),
            )
            .returning();
          if (!updated) {
            return { ok: false, reason: "NODE_NOT_FOUND" };
          }
          return { ok: true, node: mapPgNodeRow(updated) };
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) return { ok: false, reason: "NAME_CONFLICT" };
        throw err;
      }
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
          // Serialize per-owner tree mutations across concurrent transactions/replicas.
          await acquireOwnerTreeLock(tx, params.ownerId);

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
                throw new MoveAbortError({ ok: false, reason: "MAX_DEPTH_EXCEEDED" });
              }
            } else if (getPathDepth(freshNewPath) > MAX_FOLDER_DEPTH) {
              throw new MoveAbortError({ ok: false, reason: "MAX_DEPTH_EXCEEDED" });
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
                  eq(nodesPg.nameLower, normalizeSiblingNameKey(source.name)),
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

            try {
              await tx
                .update(nodesPg)
                .set({
                  parentId: move.newParentId,
                  nameLower: normalizeSiblingNameKey(source.name),
                  updatedAt: nowDate,
                })
                .where(and(eq(nodesPg.id, source.id), eq(nodesPg.ownerId, params.ownerId)));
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
      const nowDate = toPgDate(params.now ?? Date.now());
      return db.transaction(async (tx): Promise<number> => {
        await acquireOwnerTreeLock(tx, params.ownerId);

        let roots: string[];
        if (params.nodeIds && params.nodeIds.length > 0) {
          let scopeRootPath: string | null = null;
          if (params.scopeRootId) {
            const [scopeRoot] = await tx
              .select({
                id: nodesPg.id,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, params.scopeRootId), eq(nodesPg.ownerId, params.ownerId)))
              .limit(1);
            if (!scopeRoot || scopeRoot.deletedAt !== null) return 0;
            scopeRootPath = scopeRoot.path;
          }
          const freshRows = await tx
            .select({ id: nodesPg.id, path: nodesPg.path })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                isNull(nodesPg.deletedAt),
                inArray(nodesPg.id, [...params.nodeIds]),
              ),
            );
          const scopedRows = freshRows.filter((row) => {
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
          roots = deduplicateRootPaths(scopedRows.map((r) => r.path));
        } else {
          roots = deduplicateRootPaths(params.rootPaths);
        }
        if (roots.length === 0) return 0;

        const pathPredicates = roots.map(
          (p) => sql`${nodesPg.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
        );
        const updated = await tx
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
      });
    },

    async restoreSubtrees(params) {
      if (params.nodesToRestore.length === 0) return 0;
      const nowDate = toPgDate(params.now ?? Date.now());

      return db.transaction(async (tx): Promise<number> => {
        await acquireOwnerTreeLock(tx, params.ownerId);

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

          let activeParentPath: string | null = null;
          if (node.parentId !== null) {
            const [parent] = await tx
              .select({
                id: nodesPg.id,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(eq(nodesPg.id, node.parentId), eq(nodesPg.ownerId, params.ownerId)))
              .limit(1);
            if (parent && parent.deletedAt === null) {
              activeParentPath = parent.path;
            }
          }

          let detachToRoot = node.parentId !== null && activeParentPath === null;
          const likePrefix = `${escapeLikePattern(node.path)}%`;

          if (!detachToRoot && activeParentPath !== null) {
            let maxRelativeDepth = 0;
            if (node.type === "FOLDER") {
              const [depthRow] = await tx
                .select({
                  maxDepth: sql<number>`COALESCE(MAX(LENGTH(${nodesPg.path}) - LENGTH(REPLACE(${nodesPg.path}, '/', '')) - 1), 0)`,
                })
                .from(nodesPg)
                .where(
                  and(
                    eq(nodesPg.ownerId, params.ownerId),
                    sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                  ),
                );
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
              ? isNull(nodesPg.parentId)
              : eq(nodesPg.parentId, targetParentId);

          const siblingRows = await tx
            .select({ nameLower: nodesPg.nameLower })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                isNull(nodesPg.deletedAt),
                parentPredicate,
                ne(nodesPg.id, node.id),
              ),
            );
          const existingLowerNames = new Set(siblingRows.map((r) => r.nameLower));
          const resolvedName = resolveRestoredName(
            existingLowerNames,
            node.name,
            node.type === "FOLDER",
          );
          const resolvedNameLower = normalizeSiblingNameKey(resolvedName);

          const restoreRootPath = needsPathRewrite ? expectedRootPath : node.path;
          const restoreLikePrefix = `${escapeLikePattern(restoreRootPath)}%`;

          if (needsPathRewrite) {
            const oldLenPlusOne = node.path.length + 1;

            await tx
              .update(nodesPg)
              .set({
                parentId: targetParentId,
                name: resolvedName,
                nameLower: resolvedNameLower,
                updatedAt: nowDate,
              })
              .where(and(eq(nodesPg.id, node.id), eq(nodesPg.ownerId, params.ownerId)));

            // Rewrite paths for all descendants first so earlier-trashed items stay consistent.
            await tx
              .update(nodesPg)
              .set({
                path: sql`CAST(${expectedRootPath} AS TEXT) || SUBSTR(${nodesPg.path}, CAST(${oldLenPlusOne} AS INTEGER))`,
                updatedAt: nowDate,
              })
              .where(
                and(
                  eq(nodesPg.ownerId, params.ownerId),
                  sql`${nodesPg.path} LIKE ${likePrefix} ESCAPE '\\'`,
                ),
              );
          } else if (resolvedName !== node.name) {
            await tx
              .update(nodesPg)
              .set({ name: resolvedName, nameLower: resolvedNameLower, updatedAt: nowDate })
              .where(and(eq(nodesPg.id, node.id), eq(nodesPg.ownerId, params.ownerId)));
          }

          // Guard against same-millisecond trashed duplicate descendants colliding on
          // `uq_nodes_active_sibling` when clearing `deleted_at` across the subtree.
          const subtreeToRestore = await tx
            .select({
              id: nodesPg.id,
              parentId: nodesPg.parentId,
              type: nodesPg.type,
              name: nodesPg.name,
              nameLower: nodesPg.nameLower,
              deletedAt: nodesPg.deletedAt,
            })
            .from(nodesPg)
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                sql`${nodesPg.path} LIKE ${restoreLikePrefix} ESCAPE '\\'`,
                isNotNull(nodesPg.deletedAt),
                gte(nodesPg.deletedAt, currentRow.deletedAt),
              ),
            )
            .orderBy(desc(nodesPg.deletedAt), asc(nodesPg.id));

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
              await tx
                .update(nodesPg)
                .set({ name: disambiguated, nameLower: disambiguatedLower, updatedAt: nowDate })
                .where(and(eq(nodesPg.id, candidate.id), eq(nodesPg.ownerId, params.ownerId)));
              seen.add(disambiguatedLower);
            } else {
              if (candidate.nameLower !== normalizedKey) {
                await tx
                  .update(nodesPg)
                  .set({ nameLower: normalizedKey, updatedAt: nowDate })
                  .where(and(eq(nodesPg.id, candidate.id), eq(nodesPg.ownerId, params.ownerId)));
              }
              seen.add(normalizedKey);
            }
          }

          // Only clear deletedAt for nodes deleted at or after this folder's deletion timestamp.
          const updated = await tx
            .update(nodesPg)
            .set({ deletedAt: null, updatedAt: nowDate })
            .where(
              and(
                eq(nodesPg.ownerId, params.ownerId),
                sql`${nodesPg.path} LIKE ${restoreLikePrefix} ESCAPE '\\'`,
                isNotNull(nodesPg.deletedAt),
                gte(nodesPg.deletedAt, currentRow.deletedAt),
              ),
            )
            .returning({ id: nodesPg.id });
          restoredTotal += updated.length;
        }
        return restoredTotal;
      });
    },

    async permanentlyDeleteSubtrees(params) {
      const nowDate = toPgDate(params.now ?? Date.now());

      return db.transaction(async (tx): Promise<PermanentDeleteOutcome> => {
        await acquireOwnerTreeLock(tx, params.ownerId);

        let roots: string[];
        let verifiedRootRows: Array<{ id: string; path: string; deletedAt: Date }> = [];
        if (params.nodeIds && params.nodeIds.length > 0) {
          const freshRows = await tx
            .select({
              id: nodesPg.id,
              path: nodesPg.path,
              deletedAt: nodesPg.deletedAt,
            })
            .from(nodesPg)
            .where(
              and(eq(nodesPg.ownerId, params.ownerId), inArray(nodesPg.id, [...params.nodeIds])),
            );
          if (params.deletedBeforeMs !== undefined) {
            const cutoffMs = params.deletedBeforeMs;
            const eligible = freshRows.filter(
              (r) => r.deletedAt !== null && r.deletedAt.getTime() <= cutoffMs,
            );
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
              (r): r is { id: string; path: string; deletedAt: Date } => r.deletedAt !== null,
            );
            roots = deduplicateRootPaths(freshRows.map((r) => r.path));
          }
        } else if (params.requireTrashed || params.deletedBeforeMs !== undefined) {
          const candidatePaths = deduplicateRootPaths(params.rootPaths);
          if (candidatePaths.length === 0) {
            roots = [];
          } else {
            const rootConditions = [
              eq(nodesPg.ownerId, params.ownerId),
              inArray(nodesPg.path, candidatePaths),
              isNotNull(nodesPg.deletedAt),
            ];
            if (params.deletedBeforeMs !== undefined) {
              rootConditions.push(lte(nodesPg.deletedAt, toPgDate(params.deletedBeforeMs)));
            }
            const verifiedRoots = await tx
              .select({
                id: nodesPg.id,
                path: nodesPg.path,
                deletedAt: nodesPg.deletedAt,
              })
              .from(nodesPg)
              .where(and(...rootConditions));
            verifiedRootRows = verifiedRoots.filter(
              (r): r is { id: string; path: string; deletedAt: Date } => r.deletedAt !== null,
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

            const rootLikePrefix = `${escapeLikePattern(rootRow.path)}%`;
            const earlierDescendants = (
              await tx
                .select({ id: nodesPg.id, path: nodesPg.path })
                .from(nodesPg)
                .where(
                  and(
                    eq(nodesPg.ownerId, params.ownerId),
                    sql`${nodesPg.path} LIKE ${rootLikePrefix} ESCAPE '\\'`,
                    ne(nodesPg.id, rootRow.id),
                    isNotNull(nodesPg.deletedAt),
                    lt(nodesPg.deletedAt, rootRow.deletedAt),
                  ),
                )
                .orderBy(asc(nodesPg.path))
            ).filter(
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
              const subRootLikePrefix = `${escapeLikePattern(subRoot.path)}%`;

              await tx
                .update(nodesPg)
                .set({ parentId: null, updatedAt: nowDate })
                .where(and(eq(nodesPg.id, subRoot.id), eq(nodesPg.ownerId, params.ownerId)));

              await tx
                .update(nodesPg)
                .set({
                  path: sql`CAST(${newRootPath} AS TEXT) || SUBSTR(${nodesPg.path}, CAST(${oldLenPlusOne} AS INTEGER))`,
                  updatedAt: nowDate,
                })
                .where(
                  and(
                    eq(nodesPg.ownerId, params.ownerId),
                    sql`${nodesPg.path} LIKE ${subRootLikePrefix} ESCAPE '\\'`,
                  ),
                );
            }
          }
        }

        const pathPredicates = roots.map(
          (p) => sql`${nodesPg.path} LIKE ${`${escapeLikePattern(p)}%`} ESCAPE '\\'`,
        );
        const deleteScopePredicate =
          params.requireTrashed || params.deletedBeforeMs !== undefined
            ? and(
                eq(nodesPg.ownerId, params.ownerId),
                isNotNull(nodesPg.deletedAt),
                or(...pathPredicates),
              )
            : and(eq(nodesPg.ownerId, params.ownerId), or(...pathPredicates));

        const deletedRows = await tx.delete(nodesPg).where(deleteScopePredicate).returning({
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
        await acquireOwnerTreeLock(tx, ownerId);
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
      const baseQuery = db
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
      const rows =
        params.limit !== undefined && params.limit > 0
          ? await baseQuery.limit(params.limit)
          : await baseQuery;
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
      if (params.expectedAttempts !== undefined) {
        whereConditions.push(eq(nodesPg.thumbnailAttempts, params.expectedAttempts));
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
          id: nodesPg.id,
          ownerId: nodesPg.ownerId,
          path: nodesPg.path,
        })
        .from(nodesPg)
        .where(
          and(
            isNotNull(nodesPg.deletedAt),
            lte(nodesPg.deletedAt, toPgDate(cutoffMs)),
            TRASH_ROOT_ONLY_SQL,
          ),
        )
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
