import {
  type ArchivePreviewResponse,
  type BreadcrumbItem,
  type CopyNodesRequest,
  type CreateFolderRequest,
  type ListNodesQuery,
  MAX_CLIENT_THUMBNAIL_BYTES,
  MAX_FOLDER_DEPTH,
  type MoveNodesRequest,
  type NodeDto,
  type SearchNodesQuery,
  getPathDepth,
  isClientThumbnailable,
  isWithinMaterializedPath,
  preserveFileExtension,
  resolveContentDisposition,
  sanitizeNodeName,
} from "@vexel/shared";
import pino, { type Logger } from "pino";
import type { Repositories } from "../db";
import type { SubtreeMoveItem } from "../db/repositories/node.repo";
import type { NodeRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { HttpStreamOutcome } from "../routes/stream-response";
import type { StorageAdapter } from "../storage/adapter";
import {
  type ThumbnailCache,
  computeStrongEtag,
  computeThumbnailVersion,
  matchesIfNoneMatch,
  resolveThumbnailOutcome,
} from "../storage/thumbnail-cache";
import type {
  ArchiveExtractStreamResult,
  ArchiveInspectorService,
} from "./archive-inspector.service";
import {
  type ArchiveZipStreamResult,
  MAX_ARCHIVE_FILES,
  MAX_ARCHIVE_NODES,
  buildArchiveZipStream,
  parseHttpByteRange,
  validateArchiveSubtreeLimits,
} from "./archive-zip";
import { MAX_COPY_NODES, copyNodesSubtree } from "./node-copy";
import type { ThumbnailService } from "./thumbnail.service";

export {
  type ArchiveZipStreamResult,
  MAX_ARCHIVE_FILES,
  MAX_ARCHIVE_NODES,
  MAX_COPY_NODES,
  buildArchiveZipStream,
  parseHttpByteRange,
  validateArchiveSubtreeLimits,
};

export function toNodeDto(row: NodeRow, options?: { readonly isShared?: boolean }): NodeDto {
  return {
    id: row.id,
    parentId: row.parentId,
    type: row.type,
    name: row.name,
    size: row.size,
    mimeType: row.mimeType,
    thumbnailStatus: row.thumbnailStatus,
    thumbnailVersion: computeThumbnailVersion(row.thumbnailKey),
    isStarred: row.isStarred,
    isShared: Boolean(options?.isShared),
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function extractPathIds(path: string): string[] {
  return path.split("/").filter(Boolean);
}

export type StreamContentOutcome = HttpStreamOutcome;

export class NodeService {
  private readonly repos: Repositories;
  private readonly storage: StorageAdapter;
  private readonly thumbnailService?: ThumbnailService | undefined;
  private readonly logger: Logger;

  constructor(
    repos: Repositories,
    storage: StorageAdapter,
    thumbnailService?: ThumbnailService | undefined,
    private readonly thumbnailCache?: ThumbnailCache | undefined,
    private readonly archiveInspector?: ArchiveInspectorService | undefined,
    logger?: Logger | undefined,
  ) {
    this.repos = repos;
    this.storage = storage;
    this.thumbnailService = thumbnailService;
    this.logger =
      logger ??
      pino({
        name: "vexel-node-service",
        level: process.env.NODE_ENV === "test" ? "silent" : "info",
      });
  }

  private async mapActiveNodesWithShareState(
    ownerId: string,
    rows: readonly NodeRow[],
  ): Promise<NodeDto[]> {
    if (rows.length === 0) return [];
    const candidateIds: string[] = [];
    for (const row of rows) {
      if (row.deletedAt !== null) continue;
      for (const seg of extractPathIds(row.path)) {
        candidateIds.push(seg);
      }
    }
    const activeSharedIds =
      candidateIds.length > 0
        ? await this.repos.shares.findActiveSharedNodeIds(ownerId, candidateIds, Date.now())
        : new Set<string>();

    return rows.map((row) => {
      const isShared =
        row.deletedAt === null && extractPathIds(row.path).some((seg) => activeSharedIds.has(seg));
      return toNodeDto(row, { isShared });
    });
  }

  public async listFolder(
    ownerId: string,
    query: ListNodesQuery,
  ): Promise<{
    items: NodeDto[];
    breadcrumbs: BreadcrumbItem[];
    nextCursor: string | null;
  }> {
    const parentId = query.parentId ?? null;
    let folderPathForBreadcrumbs: string | null = null;

    if (parentId !== null && !query.trashed && !query.starred) {
      const folder = await this.repos.nodes.findByIdForOwner(ownerId, parentId);
      if (!folder || folder.deletedAt !== null || folder.type !== "FOLDER") {
        throw new AppError("NODE_NOT_FOUND", 404, "Folder not found.");
      }
      folderPathForBreadcrumbs = folder.path;
    }

    const [breadcrumbs, result] = await Promise.all([
      folderPathForBreadcrumbs
        ? this.repos.nodes.getBreadcrumbs(ownerId, folderPathForBreadcrumbs)
        : Promise.resolve<BreadcrumbItem[]>([]),
      this.repos.nodes.listNodes({
        ownerId,
        parentId,
        sortBy: query.sortBy,
        sortDir: query.sortDir,
        starred: query.starred,
        trashed: query.trashed,
        cursor: query.cursor,
        limit: query.limit,
      }),
    ]);

    const items = query.trashed
      ? result.items.map((row) => toNodeDto(row, { isShared: false }))
      : await this.mapActiveNodesWithShareState(ownerId, result.items);

    return {
      items,
      breadcrumbs,
      nextCursor: result.nextCursor,
    };
  }

  public async search(ownerId: string, query: SearchNodesQuery): Promise<{ items: NodeDto[] }> {
    const rows = await this.repos.nodes.searchActive({
      ownerId,
      query: query.q,
      type: query.type,
      limit: query.limit,
    });
    return { items: await this.mapActiveNodesWithShareState(ownerId, rows) };
  }

  public async createFolder(ownerId: string, input: CreateFolderRequest): Promise<NodeDto> {
    const sanitized = sanitizeNodeName(input.name);
    if (!sanitized.ok) {
      throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);
    }

    const folderId = Bun.randomUUIDv7();
    const outcome = await this.repos.nodes.createFolderAtomic({
      id: folderId,
      ownerId,
      parentId: input.parentId,
      name: sanitized.name,
    });
    if (!outcome.ok) {
      if (outcome.reason === "PARENT_NOT_FOUND") {
        throw new AppError("NODE_NOT_FOUND", 404, "Destination folder was not found.");
      }
      if (outcome.reason === "MAX_DEPTH_EXCEEDED") {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
        );
      }
      if (outcome.reason === "OUT_OF_SHARE_SCOPE") {
        throw new AppError("NODE_OUT_OF_SHARE_SCOPE", 403, "Destination folder is out of scope.");
      }
      throw new AppError(
        "NAME_CONFLICT",
        409,
        `An item named "${sanitized.name}" already exists in this folder.`,
      );
    }

    const [dto] = await this.mapActiveNodesWithShareState(ownerId, [outcome.node]);
    return dto ?? toNodeDto(outcome.node);
  }

  public async renameNode(ownerId: string, nodeId: string, rawName: string): Promise<NodeDto> {
    const existing = await this.repos.nodes.findByIdForOwner(ownerId, nodeId);
    if (!existing || existing.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }

    const effectiveName =
      existing.type === "FILE" ? preserveFileExtension(existing.name, rawName) : rawName;
    const sanitized = sanitizeNodeName(effectiveName);
    if (!sanitized.ok) {
      throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);
    }

    const outcome = await this.repos.nodes.renameNodeAtomic({
      ownerId,
      nodeId,
      newName: sanitized.name,
    });
    if (!outcome.ok) {
      if (outcome.reason === "NAME_CONFLICT") {
        throw new AppError(
          "NAME_CONFLICT",
          409,
          `An item named "${sanitized.name}" already exists in this folder.`,
        );
      }
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }

    const [dto] = await this.mapActiveNodesWithShareState(ownerId, [outcome.node]);
    return dto ?? toNodeDto(outcome.node);
  }

  public async setStarred(ownerId: string, nodeId: string, isStarred: boolean): Promise<NodeDto> {
    const updated = await this.repos.nodes.setStarred({
      ownerId,
      nodeId,
      isStarred,
    });
    if (!updated) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }
    const [dto] = await this.mapActiveNodesWithShareState(ownerId, [updated]);
    return dto ?? toNodeDto(updated);
  }

  public async moveNodes(
    ownerId: string,
    input: MoveNodesRequest,
  ): Promise<{ movedCount: number }> {
    const uniqueNodeIds = [...new Set(input.nodeIds)];
    const sourceNodes = await this.repos.nodes.findManyByIdsForOwner(ownerId, uniqueNodeIds);
    if (sourceNodes.length !== uniqueNodeIds.length) {
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }

    for (const node of sourceNodes) {
      if (node.deletedAt !== null) {
        throw new AppError("INVALID_NODE_MOVE", 400, "Cannot move items that are in Trash.");
      }
    }

    let targetParentPath = "/";
    if (input.targetParentId !== null) {
      const targetFolder = await this.repos.nodes.findByIdForOwner(ownerId, input.targetParentId);
      if (!targetFolder || targetFolder.deletedAt !== null || targetFolder.type !== "FOLDER") {
        throw new AppError("NODE_NOT_FOUND", 404, "Destination folder was not found.");
      }

      for (const source of sourceNodes) {
        if (
          source.type === "FOLDER" &&
          isWithinMaterializedPath({
            rootId: source.id,
            rootPath: source.path,
            targetId: targetFolder.id,
            targetPath: targetFolder.path,
          })
        ) {
          throw new AppError(
            "INVALID_NODE_MOVE",
            400,
            "Cannot move a folder into itself or one of its subfolders.",
          );
        }
      }
      targetParentPath = targetFolder.path;
    }

    const targetDepth = getPathDepth(targetParentPath);
    if (targetDepth + 1 > MAX_FOLDER_DEPTH) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
      );
    }

    // Deduplicate nested selections so descendants of a selected folder move along with
    // their ancestor's subtree rewrite instead of corrupting materialized paths.
    const sortedSources = [...sourceNodes].sort((a, b) => a.path.length - b.path.length);
    const rootSources: NodeRow[] = [];
    for (const candidate of sortedSources) {
      const coveredBySelectedFolder = rootSources.some(
        (existing) => existing.type === "FOLDER" && candidate.path.startsWith(existing.path),
      );
      if (!coveredBySelectedFolder) {
        rootSources.push(candidate);
      }
    }

    // Check duplicate names within batch itself, then verify destination conflicts in parallel
    const seenLowerNames = new Set<string>();
    const pendingSources: NodeRow[] = [];

    for (const source of rootSources) {
      if (source.parentId === input.targetParentId) {
        continue; // Already in target folder; no-op
      }

      const lower = source.name.toLowerCase();
      if (seenLowerNames.has(lower)) {
        throw new AppError(
          "NAME_CONFLICT",
          409,
          `Multiple moved items share the name "${source.name}".`,
        );
      }
      seenLowerNames.add(lower);
      pendingSources.push(source);
    }

    const conflicts = await Promise.all(
      pendingSources.map((source) =>
        this.repos.nodes.hasActiveSiblingConflict({
          ownerId,
          parentId: input.targetParentId,
          name: source.name,
          excludeNodeId: source.id,
        }),
      ),
    );

    const moves: SubtreeMoveItem[] = [];
    for (let i = 0; i < pendingSources.length; i += 1) {
      const source = pendingSources[i];
      if (!source) continue;
      if (conflicts[i]) {
        throw new AppError(
          "NAME_CONFLICT",
          409,
          `An item named "${source.name}" already exists in the destination folder.`,
        );
      }

      moves.push({
        nodeId: source.id,
        oldPath: source.path,
        newPath: `${targetParentPath}${source.id}/`,
        newParentId: input.targetParentId,
      });
    }

    const moveOutcome = await this.repos.nodes.moveSubtrees({ ownerId, moves });
    if (!moveOutcome.ok) {
      if (moveOutcome.reason === "MAX_DEPTH_EXCEEDED") {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          `Folder nesting cannot exceed ${MAX_FOLDER_DEPTH} levels.`,
        );
      }
      if (moveOutcome.reason === "INVALID_NODE_MOVE") {
        throw new AppError(
          "INVALID_NODE_MOVE",
          400,
          "Cannot move a folder into itself or one of its subfolders.",
        );
      }
      if (moveOutcome.reason === "NAME_CONFLICT") {
        throw new AppError(
          "NAME_CONFLICT",
          409,
          `An item named "${moveOutcome.conflictingName ?? "item"}" already exists in the destination folder.`,
        );
      }
      if (moveOutcome.reason === "TARGET_NOT_FOUND") {
        throw new AppError("NODE_NOT_FOUND", 404, "Destination folder was not found.");
      }
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }
    return { movedCount: moveOutcome.movedCount };
  }

  public async copyNodes(
    ownerId: string,
    input: CopyNodesRequest,
  ): Promise<{ copiedCount: number; nodes: NodeDto[] }> {
    return copyNodesSubtree({
      repos: this.repos,
      storage: this.storage,
      thumbnailCache: this.thumbnailCache,
      ownerId,
      input,
      toDto: (row) => toNodeDto(row),
    });
  }

  private async abortStorageUploads(
    uploads: ReadonlyArray<{
      readonly storageKey: string;
      readonly providerUploadId: string | null;
    }>,
  ): Promise<void> {
    for (const upload of uploads) {
      if (!upload.providerUploadId) continue;
      await this.storage
        .abortMultipartUpload({
          key: upload.storageKey,
          providerUploadId: upload.providerUploadId,
        })
        .catch(() => undefined);
    }
  }

  private async cleanupDeletedBlobs(blobKeys: readonly string[]): Promise<void> {
    if (blobKeys.length === 0) return;

    const BATCH_SIZE = 500;
    for (let i = 0; i < blobKeys.length; i += BATCH_SIZE) {
      const batch = blobKeys.slice(i, i + BATCH_SIZE);
      try {
        await this.storage.deleteMany(batch);
      } catch (err) {
        this.logger.error(
          {
            err,
            failedKeyCount: batch.length,
            sampleKeys: batch.slice(0, 5),
          },
          "Post-commit storage blob deletion failed; continuing remaining cleanup",
        );
      }
    }

    if (this.thumbnailCache) {
      await Promise.all(
        blobKeys
          .filter((key) => key.startsWith("thumbs/"))
          .map((key) => this.thumbnailCache?.delete(key).catch(() => undefined)),
      );
    }
  }

  public async trashNodes(
    ownerId: string,
    nodeIds: readonly string[],
  ): Promise<{ trashedCount: number }> {
    const uniqueIds = [...new Set(nodeIds)];
    const nodes = await this.repos.nodes.findManyByIdsForOwner(ownerId, uniqueIds);
    if (nodes.length !== uniqueIds.length) {
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }
    const rootPaths = nodes.map((n) => n.path);
    const trashedCount = await this.repos.nodes.trashSubtrees({
      ownerId,
      nodeIds: uniqueIds,
      rootPaths,
    });
    // Re-read fresh post-trash paths so folders moved concurrently right before trash still abort active uploads.
    const trashedRows = await this.repos.nodes.findManyByIdsForOwner(ownerId, uniqueIds);
    const freshTrashedPaths = trashedRows.filter((r) => r.deletedAt !== null).map((r) => r.path);
    const abortedUploads = await this.repos.uploadSessions.claimActiveForNodeSubtrees(
      ownerId,
      freshTrashedPaths,
      { onlyTrashed: true },
    );
    await this.abortStorageUploads(abortedUploads);
    return { trashedCount };
  }

  public async restoreNodes(
    ownerId: string,
    nodeIds: readonly string[],
  ): Promise<{ restoredCount: number }> {
    const uniqueIds = [...new Set(nodeIds)];
    const nodes = await this.repos.nodes.findManyByIdsForOwner(ownerId, uniqueIds);
    if (nodes.length !== uniqueIds.length) {
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }
    const trashedNodes = nodes.filter((n) => n.deletedAt !== null);
    const restoredCount = await this.repos.nodes.restoreSubtrees({
      ownerId,
      nodesToRestore: trashedNodes,
    });
    return { restoredCount };
  }

  public async permanentlyDeleteNodes(
    ownerId: string,
    nodeIds: readonly string[],
  ): Promise<{ deletedCount: number; freedBytes: number }> {
    const uniqueIds = [...new Set(nodeIds)];
    const nodes = await this.repos.nodes.findManyByIdsForOwner(ownerId, uniqueIds);
    if (nodes.length !== uniqueIds.length) {
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }
    if (nodes.some((n) => n.deletedAt === null)) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Only items in Trash can be permanently deleted.",
      );
    }

    const rootPaths = nodes.map((n) => n.path);
    // Claim active upload sessions ONLY for still-trashed subtrees BEFORE permanentlyDeleteSubtrees
    // cascades shares -> upload_sessions (never aborting uploads in a concurrently restored folder).
    const abortedUploads = await this.repos.uploadSessions.claimActiveForNodeSubtrees(
      ownerId,
      rootPaths,
      { onlyTrashed: true },
    );

    const outcome = await this.repos.nodes.permanentlyDeleteSubtrees({
      ownerId,
      nodeIds: uniqueIds,
      rootPaths,
      requireTrashed: true,
    });
    if (outcome.rejectedNotTrashed) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Only items in Trash can be permanently deleted.",
      );
    }

    await this.abortStorageUploads(abortedUploads);
    await this.cleanupDeletedBlobs(outcome.blobKeysToDelete);

    return {
      deletedCount: outcome.deletedCount,
      freedBytes: outcome.freedBytes,
    };
  }

  public async emptyTrash(ownerId: string): Promise<{ deletedCount: number; freedBytes: number }> {
    // Claim active upload sessions BEFORE permanentlyDeleteAllTrashed cascades shares -> upload_sessions
    const abortedUploads = await this.repos.uploadSessions.claimActiveForAllTrashed(ownerId);
    const outcome = await this.repos.nodes.permanentlyDeleteAllTrashed(ownerId);
    await this.abortStorageUploads(abortedUploads);
    await this.cleanupDeletedBlobs(outcome.blobKeysToDelete);

    return {
      deletedCount: outcome.deletedCount,
      freedBytes: outcome.freedBytes,
    };
  }

  public async streamFileContent(params: {
    ownerId: string;
    nodeId: string;
    forceDownload: boolean;
    forceProxy?: boolean | undefined;
    rangeHeader?: string | undefined;
    ifNoneMatch?: string | undefined;
    headOnly?: boolean | undefined;
  }): Promise<StreamContentOutcome> {
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    // Cloud direct-transfer mode (R2 / AWS S3 / Supabase Storage): offload bandwidth via short-lived Presigned GET.
    // Never redirect HEAD requests to a GET-signed URL (S3 rejects HEAD on GET signatures with 403).
    if (
      !params.forceProxy &&
      !params.headOnly &&
      this.storage.supportsPresignedUrls &&
      this.storage.getPresignedDownloadUrl
    ) {
      const url = await this.storage.getPresignedDownloadUrl({
        key: node.storageKey,
        fileName: node.name,
        mimeType: node.mimeType ?? "application/octet-stream",
        inline: !params.forceDownload,
        expiresInSec: 300,
      });

      return {
        kind: "redirect",
        url,
        headers: {
          "Cache-Control": "private, no-store",
        },
      };
    }

    // Use database size when available to avoid an extra HeadObject call on R2/S3.
    let fileSize = node.size >= 0 ? node.size : -1;
    let statEtag: string | undefined;
    if (fileSize < 0) {
      const stat = await this.storage.stat(node.storageKey);
      if (!stat) {
        throw new AppError("NODE_NOT_FOUND", 404, "File content is unavailable.");
      }
      fileSize = stat.size;
      statEtag = stat.etag;
    }

    const etag = statEtag ?? computeStrongEtag(["file", node.storageKey, fileSize]);
    if (!params.rangeHeader && matchesIfNoneMatch(params.ifNoneMatch, etag)) {
      return {
        kind: "not-modified",
        headers: {
          ETag: etag,
          "Cache-Control": "private, no-cache",
        },
      };
    }

    const parsedRange = parseHttpByteRange(params.rangeHeader, fileSize);
    const disposition = resolveContentDisposition({
      mimeType: node.mimeType,
      fileName: node.name,
      forceDownload: params.forceDownload,
    });

    if (params.headOnly) {
      const contentLength = parsedRange ? parsedRange.end - parsedRange.start + 1 : fileSize;
      const headers: Record<string, string> = {
        "Content-Type": disposition.safeContentType,
        "Content-Disposition": disposition.contentDispositionHeader,
        "Accept-Ranges": "bytes",
        "Content-Length": contentLength.toString(),
        "Cache-Control": "private, no-cache",
        ETag: etag,
        ...disposition.securityHeaders,
      };
      if (parsedRange) {
        headers["Content-Range"] = `bytes ${parsedRange.start}-${parsedRange.end}/${fileSize}`;
      }
      return {
        kind: "head",
        status: parsedRange ? 206 : 200,
        headers,
      };
    }

    const streamResult = await this.storage.getStream({
      key: node.storageKey,
      range: parsedRange ?? undefined,
      knownSize: fileSize,
    });

    const headers: Record<string, string> = {
      "Content-Type": disposition.safeContentType,
      "Content-Disposition": disposition.contentDispositionHeader,
      "Accept-Ranges": "bytes",
      "Content-Length": streamResult.contentLength.toString(),
      "Cache-Control": "private, no-cache",
      ETag: etag,
      ...disposition.securityHeaders,
    };

    if (parsedRange) {
      headers["Content-Range"] =
        `bytes ${parsedRange.start}-${parsedRange.end}/${streamResult.size}`;
      return {
        kind: "stream",
        status: 206,
        stream: streamResult.stream,
        headers,
      };
    }

    return {
      kind: "stream",
      status: 200,
      stream: streamResult.stream,
      headers,
    };
  }

  /**
   * Accepts a bounded client-extracted raster thumbnail (video poster frame or the first
   * page of a PDF/Office document) for an active file node, sanitizes it through
   * `ThumbnailService` (`sharp` -> WebP), and marks the node's thumbnail `READY`.
   */
  public async saveClientThumbnail(params: {
    readonly ownerId: string;
    readonly nodeId: string;
    readonly stream: ReadableStream<Uint8Array>;
    readonly contentLength?: number | undefined;
  }): Promise<{ readonly thumbnailStatus: "READY"; readonly thumbnailVersion: string | null }> {
    if (!this.thumbnailService) {
      throw new AppError("INTERNAL_ERROR", 500, "Thumbnail service is unavailable.");
    }

    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE") {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    if (!isClientThumbnailable(node.name, node.mimeType)) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Client thumbnails are only supported for video and document files.",
      );
    }

    if (
      params.contentLength !== undefined &&
      Number.isFinite(params.contentLength) &&
      params.contentLength > MAX_CLIENT_THUMBNAIL_BYTES
    ) {
      throw new AppError(
        "FILE_TOO_LARGE",
        413,
        `Thumbnail payload exceeds maximum allowed ${MAX_CLIENT_THUMBNAIL_BYTES} bytes.`,
      );
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = params.stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > MAX_CLIENT_THUMBNAIL_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new AppError(
            "FILE_TOO_LARGE",
            413,
            `Thumbnail payload exceeds maximum allowed ${MAX_CLIENT_THUMBNAIL_BYTES} bytes.`,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    if (total === 0) {
      throw new AppError("VALIDATION_ERROR", 400, "Thumbnail body cannot be empty.");
    }

    const sourceBytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      sourceBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const saved = await this.thumbnailService.saveClientThumbnail({
      ownerId: params.ownerId,
      nodeId: params.nodeId,
      sourceBytes,
    });
    return {
      thumbnailStatus: saved.thumbnailStatus,
      thumbnailVersion: computeThumbnailVersion(saved.thumbnailKey),
    };
  }

  /**
   * Records that the browser deterministically cannot render a thumbnail for this file
   * (corrupt, encrypted, or unsupported content). Persisting `FAILED` stops every device and
   * future session from repeating the same expensive extraction. Only a `NONE` thumbnail is
   * transitioned: `READY`, `FAILED`, and in-flight server states are returned unchanged.
   */
  public async markClientThumbnailUnavailable(params: {
    readonly ownerId: string;
    readonly nodeId: string;
  }): Promise<{ readonly thumbnailStatus: NodeRow["thumbnailStatus"] }> {
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE") {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    if (!isClientThumbnailable(node.name, node.mimeType)) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Client thumbnails are only supported for video and document files.",
      );
    }

    if (node.thumbnailStatus !== "NONE") {
      return { thumbnailStatus: node.thumbnailStatus };
    }

    const updated = await this.repos.nodes.updateThumbnailState({
      ownerId: params.ownerId,
      nodeId: params.nodeId,
      thumbnailStatus: "FAILED",
      onlyFromStatuses: ["NONE"],
    });
    if (!updated) {
      const latest = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
      if (latest) {
        return { thumbnailStatus: latest.thumbnailStatus };
      }
    }
    return { thumbnailStatus: "FAILED" };
  }

  public async streamFileThumbnail(
    ownerId: string,
    nodeId: string,
    ifNoneMatch?: string | undefined,
    requestedVersion?: string | undefined,
    headOnly?: boolean | undefined,
  ): Promise<StreamContentOutcome> {
    const node = await this.repos.nodes.findByIdForOwner(ownerId, nodeId);
    if (
      !node ||
      node.deletedAt !== null ||
      node.type !== "FILE" ||
      !node.thumbnailKey ||
      node.thumbnailStatus !== "READY"
    ) {
      throw new AppError("NODE_NOT_FOUND", 404, "Thumbnail not available.");
    }

    const outcome = await resolveThumbnailOutcome({
      storage: this.storage,
      cache: this.thumbnailCache,
      thumbnailKey: node.thumbnailKey,
      thumbnailVersion: computeThumbnailVersion(node.thumbnailKey),
      requestedVersion,
      ifNoneMatch,
      headOnly,
    });
    if (!outcome) {
      throw new AppError("NODE_NOT_FOUND", 404, "Thumbnail not available.");
    }
    return outcome;
  }

  /**
   * Streams an on-the-fly ZIP archive of selected files and folders without buffering
   * full files in memory.
   */
  public async createArchiveZipStream(params: {
    ownerId: string;
    nodeIds: readonly string[];
    signal?: AbortSignal | undefined;
  }): Promise<ArchiveZipStreamResult> {
    const uniqueIds = [...new Set(params.nodeIds)];
    const selectedRoots = await this.repos.nodes.findManyByIdsForOwner(params.ownerId, uniqueIds);
    if (selectedRoots.length !== uniqueIds.length) {
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }
    for (const root of selectedRoots) {
      if (root.deletedAt !== null) {
        throw new AppError("NODE_NOT_FOUND", 404, "Cannot archive trashed items.");
      }
    }

    const allSubtreeNodes = await this.repos.nodes.listActiveSubtreeNodes({
      ownerId: params.ownerId,
      rootPaths: selectedRoots.map((n) => n.path),
      limit: MAX_ARCHIVE_NODES + 1,
    });

    return buildArchiveZipStream({
      storage: this.storage,
      selectedRoots,
      allSubtreeNodes,
      signal: params.signal,
    });
  }

  public async inspectArchiveForOwner(params: {
    readonly ownerId: string;
    readonly nodeId: string;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ArchivePreviewResponse> {
    if (!this.archiveInspector) {
      throw new AppError("ARCHIVE_FORMAT_DISABLED", 501, "Archive preview is not enabled.");
    }
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    const settings = await this.repos.settings.getAll();
    return this.archiveInspector.inspectArchive({
      nodeId: node.id,
      fileName: node.name,
      storageKey: node.storageKey,
      fileSize: node.size,
      maxExtractBytes: settings.archive_max_extract_bytes,
      rarEnabled: settings.archive_rar_enabled,
      maxRarBytes: settings.archive_rar_max_bytes,
      signal: params.signal,
    });
  }

  public async headArchiveEntryForOwner(params: {
    readonly ownerId: string;
    readonly nodeId: string;
    readonly entryPath: string;
    readonly signal?: AbortSignal | undefined;
  }): Promise<{ readonly fileName: string; readonly declaredSize: number }> {
    if (!this.archiveInspector) {
      throw new AppError("ARCHIVE_FORMAT_DISABLED", 501, "Archive preview is not enabled.");
    }
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    const settings = await this.repos.settings.getAll();
    return this.archiveInspector.headArchiveEntry({
      storageKey: node.storageKey,
      fileSize: node.size,
      entryPath: params.entryPath,
      maxExtractBytes: settings.archive_max_extract_bytes,
      rarEnabled: settings.archive_rar_enabled,
      maxRarBytes: settings.archive_rar_max_bytes,
      signal: params.signal,
    });
  }

  public async extractArchiveEntryForOwner(params: {
    readonly ownerId: string;
    readonly nodeId: string;
    readonly entryPath: string;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ArchiveExtractStreamResult> {
    if (!this.archiveInspector) {
      throw new AppError("ARCHIVE_FORMAT_DISABLED", 501, "Archive preview is not enabled.");
    }
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    const settings = await this.repos.settings.getAll();
    return this.archiveInspector.extractArchiveEntry({
      storageKey: node.storageKey,
      fileSize: node.size,
      entryPath: params.entryPath,
      maxExtractBytes: settings.archive_max_extract_bytes,
      rarEnabled: settings.archive_rar_enabled,
      maxRarBytes: settings.archive_rar_max_bytes,
      signal: params.signal,
    });
  }
}
