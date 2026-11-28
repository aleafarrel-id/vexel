import {
  type BreadcrumbItem,
  type CreateFolderRequest,
  type ListNodesQuery,
  type MoveNodesRequest,
  type NodeDto,
  type SearchNodesQuery,
  isWithinMaterializedPath,
  resolveContentDisposition,
  sanitizeNodeName,
} from "@vexel/shared";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { Repositories } from "../db";
import type { SubtreeMoveItem } from "../db/repositories/node.repo";
import type { NodeRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { ByteRange, StorageAdapter } from "../storage/adapter";

export function toNodeDto(row: NodeRow): NodeDto {
  return {
    id: row.id,
    parentId: row.parentId,
    type: row.type,
    name: row.name,
    size: row.size,
    mimeType: row.mimeType,
    thumbnailStatus: row.thumbnailStatus,
    isStarred: row.isStarred,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Parses an HTTP `Range: bytes=start-end` header per RFC 9110 §14.1.2.
 */
export function parseHttpByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
): ByteRange | null {
  if (!rangeHeader) return null;
  if (!rangeHeader.startsWith("bytes=")) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Unsupported range unit.", { totalSize });
  }
  if (totalSize <= 0) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Cannot slice an empty file.", { totalSize });
  }

  const spec = rangeHeader.slice("bytes=".length).trim();
  // Reject multi-part ranges to keep streaming deterministic and simple
  if (spec.includes(",")) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Multipart byte ranges are not supported.", {
      totalSize,
    });
  }

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Malformed Range header.", { totalSize });
  }

  const [, startStr = "", endStr = ""] = match;
  if (startStr === "" && endStr === "") {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Empty byte range.", { totalSize });
  }

  if (startStr === "") {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Invalid suffix byte range.", { totalSize });
    }
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  const end = endStr === "" ? totalSize - 1 : Math.min(Number.parseInt(endStr, 10), totalSize - 1);

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Requested byte range is out of bounds.", {
      totalSize,
    });
  }

  return { start, end };
}

function isCompressibleMime(mimeType: string | null): boolean {
  if (!mimeType) return false;
  return (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType === "image/svg+xml"
  );
}

/**
 * Streams an on-the-fly ZIP archive from a pre-validated list of root nodes and
 * their active subtree descendants without buffering full files in memory.
 */
export function buildArchiveZipStream(params: {
  readonly storage: StorageAdapter;
  readonly selectedRoots: readonly NodeRow[];
  readonly allSubtreeNodes: readonly NodeRow[];
}): { stream: ReadableStream<Uint8Array>; archiveFileName: string } {
  const { storage, selectedRoots, allSubtreeNodes } = params;
  const byId = new Map(allSubtreeNodes.map((n) => [n.id, n]));
  const selectedSet = new Set(selectedRoots.map((n) => n.id));

  // Resolve each node's relative archive path from the highest selected ancestor
  const resolveArchiveEntryPath = (node: NodeRow): string => {
    const segments = node.path.split("/").filter((s) => s.length > 0);
    let startIdx = 0;
    for (let i = 0; i < segments.length; i += 1) {
      const segId = segments[i];
      if (segId && selectedSet.has(segId)) {
        startIdx = i;
        break;
      }
    }
    const names = segments.slice(startIdx).map((id) => byId.get(id)?.name ?? id);
    return names.join("/");
  };

  const fileEntries = allSubtreeNodes.filter(
    (n): n is NodeRow & { storageKey: string } => n.type === "FILE" && n.storageKey !== null,
  );

  const archiveFileName =
    selectedRoots.length === 1 && selectedRoots[0]
      ? `${selectedRoots[0].name}.zip`
      : "vexel-archive.zip";

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let streamAborted = false;
      const zip = new Zip((err, chunk, final) => {
        if (err) {
          streamAborted = true;
          controller.error(err);
          return;
        }
        if (chunk.byteLength > 0) {
          controller.enqueue(chunk);
        }
        if (final) {
          controller.close();
        }
      });

      try {
        const usedEntryNames = new Set<string>();

        for (const fileNode of fileEntries) {
          if (streamAborted) break;

          let entryPath = resolveArchiveEntryPath(fileNode);
          if (usedEntryNames.has(entryPath)) {
            entryPath = `${fileNode.id.slice(-6)}_${entryPath}`;
          }
          usedEntryNames.add(entryPath);

          const zipEntry = isCompressibleMime(fileNode.mimeType)
            ? new ZipDeflate(entryPath, { level: 6 })
            : new ZipPassThrough(entryPath);

          zip.add(zipEntry);

          const { stream: fileStream } = await storage.getStream({
            key: fileNode.storageKey,
          });
          const reader = fileStream.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                zipEntry.push(new Uint8Array(0), true);
                break;
              }
              if (value && value.byteLength > 0) {
                zipEntry.push(value, false);
              }
            }
          } finally {
            reader.releaseLock();
          }
        }

        zip.end();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return { stream, archiveFileName };
}

export type StreamContentOutcome =
  | {
      readonly kind: "stream";
      readonly status: 200 | 206;
      readonly stream: ReadableStream<Uint8Array>;
      readonly headers: Record<string, string>;
    }
  | {
      readonly kind: "redirect";
      readonly url: string;
      readonly headers: Record<string, string>;
    };

export class NodeService {
  private readonly repos: Repositories;
  private readonly storage: StorageAdapter;

  constructor(repos: Repositories, storage: StorageAdapter) {
    this.repos = repos;
    this.storage = storage;
  }

  public async listFolder(
    ownerId: string,
    query: ListNodesQuery,
  ): Promise<{
    items: NodeDto[];
    breadcrumbs: BreadcrumbItem[];
    nextCursor: string | null;
  }> {
    let breadcrumbs: BreadcrumbItem[] = [];
    const parentId = query.parentId ?? null;

    if (parentId !== null && !query.trashed && !query.starred) {
      const folder = await this.repos.nodes.findByIdForOwner(ownerId, parentId);
      if (!folder || folder.deletedAt !== null || folder.type !== "FOLDER") {
        throw new AppError("NODE_NOT_FOUND", 404, "Folder not found.");
      }
      breadcrumbs = await this.repos.nodes.getBreadcrumbs(ownerId, folder.path);
    }

    const result = await this.repos.nodes.listNodes({
      ownerId,
      parentId,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
      starred: query.starred,
      trashed: query.trashed,
      cursor: query.cursor,
      limit: query.limit,
    });

    return {
      items: result.items.map(toNodeDto),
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
    return { items: rows.map(toNodeDto) };
  }

  public async createFolder(ownerId: string, input: CreateFolderRequest): Promise<NodeDto> {
    const sanitized = sanitizeNodeName(input.name);
    if (!sanitized.ok) {
      throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);
    }

    let parentPath = "/";
    if (input.parentId !== null) {
      const parent = await this.repos.nodes.findByIdForOwner(ownerId, input.parentId);
      if (!parent || parent.deletedAt !== null || parent.type !== "FOLDER") {
        throw new AppError("NODE_NOT_FOUND", 404, "Destination folder was not found.");
      }
      parentPath = parent.path;
    }

    const conflict = await this.repos.nodes.hasActiveSiblingConflict({
      ownerId,
      parentId: input.parentId,
      name: sanitized.name,
    });
    if (conflict) {
      throw new AppError(
        "NAME_CONFLICT",
        409,
        `An item named "${sanitized.name}" already exists in this folder.`,
      );
    }

    const folderId = Bun.randomUUIDv7();
    const created = await this.repos.nodes.createFolderNode({
      id: folderId,
      ownerId,
      parentId: input.parentId,
      type: "FOLDER",
      name: sanitized.name,
      path: `${parentPath}${folderId}/`,
    });

    return toNodeDto(created);
  }

  public async renameNode(ownerId: string, nodeId: string, rawName: string): Promise<NodeDto> {
    const sanitized = sanitizeNodeName(rawName);
    if (!sanitized.ok) {
      throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);
    }

    const existing = await this.repos.nodes.findByIdForOwner(ownerId, nodeId);
    if (!existing || existing.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }

    const conflict = await this.repos.nodes.hasActiveSiblingConflict({
      ownerId,
      parentId: existing.parentId,
      name: sanitized.name,
      excludeNodeId: nodeId,
    });
    if (conflict) {
      throw new AppError(
        "NAME_CONFLICT",
        409,
        `An item named "${sanitized.name}" already exists in this folder.`,
      );
    }

    const updated = await this.repos.nodes.renameNode({
      ownerId,
      nodeId,
      newName: sanitized.name,
    });
    if (!updated) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }

    return toNodeDto(updated);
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
    return toNodeDto(updated);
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

    // Check duplicate names within batch itself + against active items in destination
    const seenLowerNames = new Set<string>();
    const moves: SubtreeMoveItem[] = [];

    for (const source of sourceNodes) {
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

      const conflict = await this.repos.nodes.hasActiveSiblingConflict({
        ownerId,
        parentId: input.targetParentId,
        name: source.name,
        excludeNodeId: source.id,
      });
      if (conflict) {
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

    await this.repos.nodes.moveSubtrees({ ownerId, moves });
    return { movedCount: moves.length };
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
    const trashedCount = await this.repos.nodes.trashSubtrees({
      ownerId,
      rootPaths: nodes.map((n) => n.path),
    });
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

    const outcome = await this.repos.nodes.permanentlyDeleteSubtrees({
      ownerId,
      rootPaths: nodes.map((n) => n.path),
    });

    if (outcome.blobKeysToDelete.length > 0) {
      await this.storage.deleteMany(outcome.blobKeysToDelete);
    }

    return {
      deletedCount: outcome.deletedCount,
      freedBytes: outcome.freedBytes,
    };
  }

  public async emptyTrash(ownerId: string): Promise<{ deletedCount: number; freedBytes: number }> {
    const outcome = await this.repos.nodes.permanentlyDeleteAllTrashed(ownerId);

    if (outcome.blobKeysToDelete.length > 0) {
      await this.storage.deleteMany(outcome.blobKeysToDelete);
    }

    return {
      deletedCount: outcome.deletedCount,
      freedBytes: outcome.freedBytes,
    };
  }

  public async streamFileContent(params: {
    ownerId: string;
    nodeId: string;
    forceDownload: boolean;
    rangeHeader?: string | undefined;
  }): Promise<StreamContentOutcome> {
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    // Cloud direct-transfer mode (R2 / AWS S3 / Supabase Storage): offload bandwidth via short-lived Presigned GET
    if (this.storage.supportsPresignedUrls && this.storage.getPresignedDownloadUrl) {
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

    const stat = await this.storage.stat(node.storageKey);
    if (!stat) {
      throw new AppError("NODE_NOT_FOUND", 404, "File content is unavailable.");
    }

    const parsedRange = parseHttpByteRange(params.rangeHeader, stat.size);
    const streamResult = await this.storage.getStream({
      key: node.storageKey,
      range: parsedRange ?? undefined,
    });

    const disposition = resolveContentDisposition({
      mimeType: node.mimeType,
      fileName: node.name,
      forceDownload: params.forceDownload,
    });

    const headers: Record<string, string> = {
      "Content-Type": disposition.safeContentType,
      "Content-Disposition": disposition.contentDispositionHeader,
      "Accept-Ranges": "bytes",
      "Content-Length": streamResult.contentLength.toString(),
      "Cache-Control": "private, no-cache",
      ...disposition.securityHeaders,
    };

    if (stat.etag) {
      headers.ETag = stat.etag;
    }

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

  public async streamFileThumbnail(ownerId: string, nodeId: string): Promise<StreamContentOutcome> {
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

    if (this.storage.supportsPresignedUrls && this.storage.getPresignedDownloadUrl) {
      const url = await this.storage.getPresignedDownloadUrl({
        key: node.thumbnailKey,
        fileName: `${node.id}.webp`,
        mimeType: "image/webp",
        inline: true,
        expiresInSec: 300,
      });
      return {
        kind: "redirect",
        url,
        headers: { "Cache-Control": "private, no-store" },
      };
    }

    const stat = await this.storage.stat(node.thumbnailKey);
    if (!stat) {
      throw new AppError("NODE_NOT_FOUND", 404, "Thumbnail not available.");
    }

    const streamResult = await this.storage.getStream({ key: node.thumbnailKey });
    return {
      kind: "stream",
      status: 200,
      stream: streamResult.stream,
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": streamResult.contentLength.toString(),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    };
  }

  /**
   * Streams an on-the-fly ZIP archive of selected files and folders without buffering
   * full files in memory.
   */
  public async createArchiveZipStream(params: {
    ownerId: string;
    nodeIds: readonly string[];
  }): Promise<{ stream: ReadableStream<Uint8Array>; archiveFileName: string }> {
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
    });

    return buildArchiveZipStream({
      storage: this.storage,
      selectedRoots,
      allSubtreeNodes,
    });
  }
}
