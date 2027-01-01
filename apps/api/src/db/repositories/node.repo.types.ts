import {
  type BreadcrumbItem,
  type NodeSortField,
  type NodeType,
  type SortDirection,
  type ThumbnailStatus,
  sliceUtf16Safe,
} from "@vexel/shared";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { NewNodeInput, NodeRow } from "../schema/types";

export interface DeletionTargetSummaryRow {
  readonly id: string;
  readonly type: NodeType;
  readonly size: number;
  readonly storageKey: string | null;
  readonly thumbnailKey: string | null;
}

export function summarizePermanentDeletion(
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
 * Restricts a `nodes` query to trash roots: rows whose parent is absent, still active, or
 * was trashed strictly AFTER this node (so items explicitly trashed before their parent
 * remain independently visible and restorable in Trash, matching Google Drive / Box semantics).
 * Columns are qualified explicitly so the correlated subquery never shadows the outer table.
 */
export const TRASH_ROOT_ONLY_SQL = sql.raw(
  'NOT EXISTS (SELECT 1 FROM "nodes" AS "trash_parent" WHERE "trash_parent"."id" = "nodes"."parent_id" AND "trash_parent"."deleted_at" IS NOT NULL AND "trash_parent"."deleted_at" <= "nodes"."deleted_at")',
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

export function decodeCursor(raw: string | undefined, sortBy: NodeSortField): CursorPayload | null {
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

const NATURAL_TOKEN_REGEX = /[0-9]+|[^0-9]+/g;
const NATURAL_PAD_WIDTH = 20;

/**
 * Produces a deterministic case-insensitive natural sort key by zero-padding
 * numeric runs to 20 digits so `Tugas 2` precedes `Tugas 10` in both SQL and cursors.
 */
export function computeNaturalSortKey(name: string): string {
  const lower = name.toLowerCase();
  const tokens = lower.match(NATURAL_TOKEN_REGEX);
  if (!tokens) return "";
  let result = "";
  for (const token of tokens) {
    const first = token.charCodeAt(0);
    if (first >= 48 && first <= 57) {
      result += token.length < NATURAL_PAD_WIDTH ? token.padStart(NATURAL_PAD_WIDTH, "0") : token;
    } else {
      result += token;
    }
  }
  return result;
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

/**
 * Picks a unique case-insensitive sibling name when restoring a trashed node into a
 * destination folder that already contains an active item with the same name.
 * Preserves trailing file extensions while staying within `MAX_NODE_NAME_LENGTH`.
 */
export function normalizeSiblingNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function collectErrorCodesAndMessages(err: unknown): { codes: string[]; messages: string[] } {
  const codes: string[] = [];
  const messages: string[] = [];
  let current: unknown = err;
  let depth = 0;
  while (current && typeof current === "object" && depth < 5) {
    const rec = current as Record<string, unknown>;
    if (typeof rec.code === "string") codes.push(rec.code);
    if (typeof rec.message === "string") messages.push(rec.message);
    current = rec.cause;
    depth += 1;
  }
  return { codes, messages };
}

export function isUniqueConstraintError(err: unknown): boolean {
  const { codes, messages } = collectErrorCodesAndMessages(err);
  if (codes.some((c) => c === "23505" || c.startsWith("SQLITE_CONSTRAINT_UNIQUE"))) {
    return true;
  }
  return messages.some(
    (m) =>
      m.includes("UNIQUE constraint failed") || m.includes("duplicate key value violates unique"),
  );
}

export function isForeignKeyConstraintError(err: unknown): boolean {
  const { codes, messages } = collectErrorCodesAndMessages(err);
  if (codes.some((c) => c === "23503" || c.startsWith("SQLITE_CONSTRAINT_FOREIGNKEY"))) {
    return true;
  }
  return messages.some(
    (m) =>
      m.includes("FOREIGN KEY constraint failed") || m.includes("violates foreign key constraint"),
  );
}

export function resolveRestoredName(
  existingLowerNames: ReadonlySet<string>,
  originalName: string,
  isFolder: boolean,
  maxLength = 255,
): string {
  if (!existingLowerNames.has(normalizeSiblingNameKey(originalName))) {
    return originalName;
  }

  const lastDot = isFolder ? -1 : originalName.lastIndexOf(".");
  const hasExtension = lastDot > 0 && lastDot < originalName.length - 1;
  const rawStem = hasExtension ? originalName.slice(0, lastDot) : originalName;
  const ext = hasExtension ? originalName.slice(lastDot) : "";

  for (let attempt = 1; attempt <= 1000; attempt += 1) {
    const suffix = attempt === 1 ? " (restored)" : ` (restored ${attempt})`;
    const maxExtLength = Math.max(0, maxLength - suffix.length - 1);
    const safeExt = ext.length > maxExtLength ? sliceUtf16Safe(ext, maxExtLength) : ext;
    const maxStemLength = Math.max(1, maxLength - suffix.length - safeExt.length);
    const candidate = `${sliceUtf16Safe(rawStem, maxStemLength)}${suffix}${safeExt}`;
    if (!existingLowerNames.has(normalizeSiblingNameKey(candidate))) {
      return candidate;
    }
  }

  const fallbackSuffix = ` (${Bun.randomUUIDv7().slice(-6)})`;
  const maxExtLength = Math.max(0, maxLength - fallbackSuffix.length - 1);
  const safeExt = ext.length > maxExtLength ? sliceUtf16Safe(ext, maxExtLength) : ext;
  const maxStemLength = Math.max(1, maxLength - fallbackSuffix.length - safeExt.length);
  return `${sliceUtf16Safe(rawStem, maxStemLength)}${fallbackSuffix}${safeExt}`;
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
  readonly rejectedNotTrashed?: boolean;
}

export type InsertFileNodeOutcome =
  | { readonly ok: true; readonly node: NodeRow }
  | {
      readonly ok: false;
      readonly reason:
        | "NAME_CONFLICT"
        | "QUOTA_EXCEEDED"
        | "WORKSPACE_QUOTA_EXCEEDED"
        | "PARENT_NOT_FOUND"
        | "OUT_OF_SHARE_SCOPE"
        | "MAX_DEPTH_EXCEEDED";
    };

export type InsertFileNodeWithQuotaInput = NewNodeInput & {
  /** Optional global workspace capacity cap enforced atomically inside the insert transaction. */
  readonly workspacePlanBytes?: number | undefined;
  /** Optional shared root folder ID enforced atomically inside the insert transaction. */
  readonly scopeRootId?: string | undefined;
};

export interface CreateFolderAtomicInput {
  readonly id: string;
  readonly ownerId: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly isStarred?: boolean;
  readonly scopeRootId?: string | undefined;
  readonly now?: number;
}

export type CreateFolderAtomicOutcome =
  | { readonly ok: true; readonly node: NodeRow }
  | {
      readonly ok: false;
      readonly reason:
        | "PARENT_NOT_FOUND"
        | "OUT_OF_SHARE_SCOPE"
        | "MAX_DEPTH_EXCEEDED"
        | "NAME_CONFLICT";
    };

export interface RenameNodeAtomicParams {
  readonly ownerId: string;
  readonly nodeId: string;
  readonly newName: string;
  readonly scopeRootId?: string | undefined;
  readonly now?: number;
}

export type RenameNodeAtomicOutcome =
  | { readonly ok: true; readonly node: NodeRow }
  | {
      readonly ok: false;
      readonly reason:
        | "NODE_NOT_FOUND"
        | "SHARE_ROOT_IMMUTABLE"
        | "OUT_OF_SHARE_SCOPE"
        | "NAME_CONFLICT";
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
  readonly id: string;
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

export type MoveSubtreesOutcome =
  | { readonly ok: true; readonly movedCount: number }
  | {
      readonly ok: false;
      readonly reason:
        | "NODE_NOT_FOUND"
        | "TARGET_NOT_FOUND"
        | "INVALID_NODE_MOVE"
        | "MAX_DEPTH_EXCEEDED"
        | "NAME_CONFLICT";
      readonly conflictingName?: string;
    };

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
  createFolderAtomic(input: CreateFolderAtomicInput): Promise<CreateFolderAtomicOutcome>;
  insertFileNodeWithQuota(input: InsertFileNodeWithQuotaInput): Promise<InsertFileNodeOutcome>;
  renameNode(params: {
    ownerId: string;
    nodeId: string;
    newName: string;
    now?: number;
  }): Promise<NodeRow | null>;
  renameNodeAtomic(params: RenameNodeAtomicParams): Promise<RenameNodeAtomicOutcome>;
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
  }): Promise<MoveSubtreesOutcome>;
  trashSubtrees(params: {
    ownerId: string;
    rootPaths: readonly string[];
    nodeIds?: readonly string[] | undefined;
    scopeRootId?: string | undefined;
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
    nodeIds?: readonly string[] | undefined;
    requireTrashed?: boolean | undefined;
    deletedBeforeMs?: number | undefined;
    now?: number;
  }): Promise<PermanentDeleteOutcome>;
  permanentlyDeleteAllTrashed(ownerId: string, now?: number): Promise<PermanentDeleteOutcome>;
  listActiveSubtreeNodes(params: {
    ownerId: string;
    rootPaths: readonly string[];
    limit?: number | undefined;
  }): Promise<NodeRow[]>;
  getAdminNodeStats(): Promise<AdminNodeStats>;
  getDailyUploadActivity(sinceMs: number): Promise<DailyUploadActivityRow[]>;
  updateThumbnailState(params: {
    ownerId: string;
    nodeId: string;
    thumbnailStatus: ThumbnailStatus;
    thumbnailKey?: string | null | undefined;
    onlyFromStatuses?: readonly ThumbnailStatus[] | undefined;
    expectedAttempts?: number | undefined;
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

/**
 * Computes an exact half-open `[start, end)` B-tree range for a Materialized Path
 * ending with `/` (ASCII 47 -> `0` is ASCII 48). Enables `idx_nodes_owner_path`
 * range seeks in SQLite even when `case_sensitive_like` is disabled.
 */
export function pathPrefixRange(rootPath: string): readonly [start: string, end: string] {
  if (!rootPath.endsWith("/")) {
    throw new Error(`Materialized path must end with '/': ${rootPath}`);
  }
  return [rootPath, `${rootPath.slice(0, -1)}0`];
}

export function buildNextCursor(
  lastRow: NodeRow | undefined,
  hasMore: boolean,
  sortBy: NodeSortField,
): string | null {
  if (!hasMore || !lastRow) return null;
  const r: 0 | 1 = lastRow.type === "FOLDER" ? 0 : 1;
  const v = sortBy === "name" ? lastRow.name : sortBy === "size" ? lastRow.size : lastRow.updatedAt;
  return encodeCursor({ r, v, i: lastRow.id });
}
