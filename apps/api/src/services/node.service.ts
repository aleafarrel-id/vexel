import {
  type BreadcrumbItem,
  type CopyNodesRequest,
  type CreateFolderRequest,
  type ListNodesQuery,
  MAX_CLIENT_THUMBNAIL_BYTES,
  MAX_NODE_NAME_LENGTH,
  type MoveNodesRequest,
  type NodeDto,
  type SearchNodesQuery,
  isVideoThumbnailable,
  isWithinMaterializedPath,
  preserveFileExtension,
  resolveContentDisposition,
  sanitizeNodeName,
} from "@vexel/shared";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { Repositories } from "../db";
import type { SubtreeMoveItem } from "../db/repositories/node.repo";
import type { NodeRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { HttpStreamOutcome } from "../routes/stream-response";
import type { ByteRange, StorageAdapter } from "../storage/adapter";
import {
  type ThumbnailCache,
  computeStrongEtag,
  computeThumbnailVersion,
  matchesIfNoneMatch,
  resolveThumbnailOutcome,
} from "../storage/thumbnail-cache";
import type { ThumbnailService } from "./thumbnail.service";

/** Maximum total nodes (files + folders) allowed in a single recursive `POST /api/nodes/copy` request. */
export const MAX_COPY_NODES = 2_000;
/** Maximum total file entries allowed in a single streaming ZIP archive request. */
export const MAX_ARCHIVE_FILES = 5_000;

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

export interface ArchiveZipStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly archiveFileName: string;
  readonly estimatedBytes: number;
  readonly fileCount: number;
}

/**
 * Streams an on-the-fly ZIP archive from a pre-validated list of root nodes and
 * their active subtree descendants without buffering full files in memory.
 */
export function buildArchiveZipStream(params: {
  readonly storage: StorageAdapter;
  readonly selectedRoots: readonly NodeRow[];
  readonly allSubtreeNodes: readonly NodeRow[];
}): ArchiveZipStreamResult {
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
  if (fileEntries.length > MAX_ARCHIVE_FILES) {
    throw new AppError(
      "VALIDATION_ERROR",
      400,
      `Archive exceeds the maximum limit of ${MAX_ARCHIVE_FILES} files.`,
    );
  }

  const archiveFileName =
    selectedRoots.length === 1 && selectedRoots[0]
      ? `${selectedRoots[0].name}.zip`
      : "vexel-archive.zip";
  const estimatedBytes = fileEntries.reduce((sum, entry) => sum + Math.max(0, entry.size), 0);
  const fileCount = fileEntries.length;

  let streamAborted = false;
  let activeReader: { cancel(reason?: unknown): Promise<void> } | null = null;
  let resumePull: (() => void) | null = null;

  const waitForBackpressure = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (streamAborted || (controller.desiredSize !== null && controller.desiredSize > 0)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      resumePull = resolve;
    });
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Run producer asynchronously so `start()` returns immediately and Web Streams
      // invokes `pull()` whenever the consumer drains queued chunks (prevents deadlock).
      const zip = new Zip((err, chunk, final) => {
        if (streamAborted) return;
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

      void (async () => {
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
              knownSize: fileNode.size,
            });
            if (streamAborted) {
              await fileStream.cancel().catch(() => undefined);
              break;
            }

            const reader = fileStream.getReader();
            activeReader = reader;
            try {
              while (!streamAborted) {
                await waitForBackpressure(controller);
                if (streamAborted) break;
                const { done, value } = await reader.read();
                if (streamAborted) break;
                if (done) {
                  zipEntry.push(new Uint8Array(0), true);
                  break;
                }
                if (value && value.byteLength > 0) {
                  zipEntry.push(value, false);
                }
              }
            } finally {
              activeReader = null;
              reader.releaseLock();
            }
          }

          if (!streamAborted) {
            zip.end();
          }
        } catch (err) {
          if (!streamAborted) {
            streamAborted = true;
            controller.error(err);
          }
        }
      })();
    },
    pull() {
      if (resumePull) {
        const wake = resumePull;
        resumePull = null;
        wake();
      }
    },
    async cancel() {
      streamAborted = true;
      if (resumePull) {
        const wake = resumePull;
        resumePull = null;
        wake();
      }
      if (activeReader) {
        await activeReader.cancel().catch(() => undefined);
      }
    },
  });

  return { stream, archiveFileName, estimatedBytes, fileCount };
}

export type StreamContentOutcome = HttpStreamOutcome;

export class NodeService {
  private readonly repos: Repositories;
  private readonly storage: StorageAdapter;
  private readonly thumbnailService?: ThumbnailService | undefined;

  constructor(
    repos: Repositories,
    storage: StorageAdapter,
    thumbnailService?: ThumbnailService | undefined,
    private readonly thumbnailCache?: ThumbnailCache | undefined,
  ) {
    this.repos = repos;
    this.storage = storage;
    this.thumbnailService = thumbnailService;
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

    const [dto] = await this.mapActiveNodesWithShareState(ownerId, [created]);
    return dto ?? toNodeDto(created);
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

    const [dto] = await this.mapActiveNodesWithShareState(ownerId, [updated]);
    return dto ?? toNodeDto(updated);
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

    // Check duplicate names within batch itself, then verify destination conflicts in parallel
    const seenLowerNames = new Set<string>();
    const pendingSources: NodeRow[] = [];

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

    await this.repos.nodes.moveSubtrees({ ownerId, moves });
    return { movedCount: moves.length };
  }

  private resolveCopyNameFromSet(
    existingLowerNames: Set<string>,
    originalName: string,
    isFolder: boolean,
  ): string {
    if (!existingLowerNames.has(originalName.toLowerCase())) {
      existingLowerNames.add(originalName.toLowerCase());
      return originalName;
    }

    const lastDot = isFolder ? -1 : originalName.lastIndexOf(".");
    const hasExtension = lastDot > 0 && lastDot < originalName.length - 1;
    const rawStem = hasExtension ? originalName.slice(0, lastDot) : originalName;
    const ext = hasExtension ? originalName.slice(lastDot) : "";

    for (let attempt = 1; attempt <= 1000; attempt += 1) {
      const suffix = attempt === 1 ? " (copy)" : ` (copy ${attempt})`;
      const maxStemLength = Math.max(1, MAX_NODE_NAME_LENGTH - suffix.length - ext.length);
      const candidate = `${rawStem.slice(0, maxStemLength)}${suffix}${ext}`;
      const lower = candidate.toLowerCase();
      if (!existingLowerNames.has(lower)) {
        existingLowerNames.add(lower);
        return candidate;
      }
    }

    throw new AppError(
      "NAME_CONFLICT",
      409,
      `Could not find an available copy name for "${originalName}".`,
    );
  }

  private async copySingleFile(params: {
    readonly ownerId: string;
    readonly source: NodeRow;
    readonly parentId: string | null;
    readonly parentPath: string;
    readonly name: string;
    readonly workspacePlanBytes?: number | undefined;
    readonly workspaceBudget?: { remainingBytes: number } | undefined;
  }): Promise<NodeRow> {
    const { ownerId, source, parentId, parentPath, name, workspacePlanBytes, workspaceBudget } =
      params;
    if (workspaceBudget && source.size > workspaceBudget.remainingBytes) {
      throw new AppError(
        "QUOTA_EXCEEDED",
        413,
        "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
      );
    }

    const newFileId = Bun.randomUUIDv7();
    const newBlobKey = `blobs/${newFileId}`;
    const mimeType = source.mimeType ?? "application/octet-stream";

    if (source.storageKey) {
      const { stream: sourceStream } = await this.storage.getStream({
        key: source.storageKey,
        knownSize: source.size,
      });
      await this.storage.putStream({
        key: newBlobKey,
        stream: sourceStream,
        contentLength: source.size,
        mimeType,
      });
    } else {
      const emptyStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });
      await this.storage.putStream({
        key: newBlobKey,
        stream: emptyStream,
        contentLength: 0,
        mimeType,
      });
    }

    const outcome = await this.repos.nodes.insertFileNodeWithQuota({
      id: newFileId,
      ownerId,
      parentId,
      type: "FILE",
      name,
      path: `${parentPath}${newFileId}/`,
      size: source.size,
      mimeType: source.mimeType,
      storageKey: newBlobKey,
      thumbnailStatus: "NONE",
      workspacePlanBytes:
        workspacePlanBytes !== undefined && workspacePlanBytes > 0 ? workspacePlanBytes : undefined,
    });

    if (!outcome.ok) {
      await this.storage.delete(newBlobKey).catch(() => undefined);
      if (outcome.reason === "WORKSPACE_QUOTA_EXCEEDED") {
        throw new AppError(
          "QUOTA_EXCEEDED",
          413,
          "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
        );
      }
      if (outcome.reason === "QUOTA_EXCEEDED") {
        throw new AppError(
          "QUOTA_EXCEEDED",
          413,
          "Storage quota exceeded. Free up space or contact your administrator.",
        );
      }
      throw new AppError(
        "NAME_CONFLICT",
        409,
        `An item named "${name}" already exists in the destination folder.`,
      );
    }

    if (workspaceBudget) {
      workspaceBudget.remainingBytes = Math.max(0, workspaceBudget.remainingBytes - source.size);
    }

    if (source.thumbnailStatus === "READY" && source.thumbnailKey) {
      const newThumbKey = `thumbs/${newFileId}.webp`;
      try {
        const cachedThumb = await this.thumbnailCache?.get(source.thumbnailKey);
        if (cachedThumb) {
          await this.storage.putStream({
            key: newThumbKey,
            stream: cachedThumb.stream,
            contentLength: cachedThumb.size,
            mimeType: "image/webp",
          });
        } else {
          const thumbStat = await this.storage.stat(source.thumbnailKey);
          if (!thumbStat) return outcome.node;
          const { stream: thumbStream } = await this.storage.getStream({
            key: source.thumbnailKey,
            knownSize: thumbStat.size,
          });
          await this.storage.putStream({
            key: newThumbKey,
            stream: thumbStream,
            contentLength: thumbStat.size,
            mimeType: "image/webp",
          });
        }
        await this.repos.nodes.updateThumbnailState({
          ownerId,
          nodeId: newFileId,
          thumbnailStatus: "READY",
          thumbnailKey: newThumbKey,
        });
        return {
          ...outcome.node,
          thumbnailStatus: "READY",
          thumbnailKey: newThumbKey,
        };
      } catch {
        // Thumbnail copy is best-effort; never fail a completed file copy.
      }
    }

    return outcome.node;
  }

  public async copyNodes(
    ownerId: string,
    input: CopyNodesRequest,
  ): Promise<{ copiedCount: number; nodes: NodeDto[] }> {
    const uniqueNodeIds = [...new Set(input.nodeIds)];
    const sourceNodes = await this.repos.nodes.findManyByIdsForOwner(ownerId, uniqueNodeIds);
    if (sourceNodes.length !== uniqueNodeIds.length) {
      throw new AppError("NODE_NOT_FOUND", 404, "One or more selected items were not found.");
    }

    for (const node of sourceNodes) {
      if (node.deletedAt !== null) {
        throw new AppError("INVALID_NODE_MOVE", 400, "Cannot copy items that are in Trash.");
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
            "Cannot copy a folder into itself or one of its subfolders.",
          );
        }
      }
      targetParentPath = targetFolder.path;
    }

    // Deduplicate nested selections so descendants of a selected folder are copied once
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

    // Snapshot all folder subtrees upfront to enforce MAX_COPY_NODES (prevents zero-quota folder amplification DoS)
    const folderSources = rootSources.filter((s) => s.type === "FOLDER");
    const subtreesByRootId = new Map<string, NodeRow[]>();
    let plannedCopyNodeCount = rootSources.filter((s) => s.type === "FILE").length;
    for (const folder of folderSources) {
      const subtree = await this.repos.nodes.listActiveSubtreeNodes({
        ownerId,
        rootPaths: [folder.path],
      });
      plannedCopyNodeCount += subtree.length;
      if (plannedCopyNodeCount > MAX_COPY_NODES) {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          `Copy operation exceeds the maximum limit of ${MAX_COPY_NODES} items.`,
        );
      }
      subtreesByRootId.set(folder.id, subtree);
    }

    // Fetch existing sibling names once for destination folder (eliminates up to 1,000 queries/item)
    const existingSiblingNames = new Set(
      (await this.repos.nodes.listActiveSiblingNames(ownerId, input.targetParentId)).map((n) =>
        n.toLowerCase(),
      ),
    );

    // Check workspace storage plan capacity once per batch (authoritative atomic check also runs per file in DB tx).
    const planBytes = await this.repos.settings.get("storage_plan_bytes");
    let workspaceBudget: { remainingBytes: number } | undefined;
    if (planBytes > 0) {
      const stats = await this.repos.users.getAdminStats();
      workspaceBudget = { remainingBytes: Math.max(0, planBytes - stats.totalStorageUsed) };
    }

    const copiedNodes: NodeDto[] = [];

    for (const source of rootSources) {
      if (source.type === "FILE") {
        const copyName = this.resolveCopyNameFromSet(existingSiblingNames, source.name, false);
        const copiedFile = await this.copySingleFile({
          ownerId,
          source,
          parentId: input.targetParentId,
          parentPath: targetParentPath,
          name: copyName,
          workspacePlanBytes: planBytes,
          workspaceBudget,
        });
        copiedNodes.push(toNodeDto(copiedFile));
        continue;
      }

      const subtree = subtreesByRootId.get(source.id) ?? [];

      if (workspaceBudget) {
        const subtreeBytes = subtree.reduce(
          (sum, item) => (item.type === "FILE" ? sum + item.size : sum),
          0,
        );
        if (subtreeBytes > workspaceBudget.remainingBytes) {
          throw new AppError(
            "QUOTA_EXCEEDED",
            413,
            "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
          );
        }
      }

      const copyName = this.resolveCopyNameFromSet(existingSiblingNames, source.name, true);
      const newRootFolderId = Bun.randomUUIDv7();
      const newRootPath = `${targetParentPath}${newRootFolderId}/`;
      const createdRoot = await this.repos.nodes.createFolderNode({
        id: newRootFolderId,
        ownerId,
        parentId: input.targetParentId,
        type: "FOLDER",
        name: copyName,
        path: newRootPath,
      });
      copiedNodes.push(toNodeDto(createdRoot));

      const idMap = new Map<string, { id: string; path: string }>([
        [source.id, { id: newRootFolderId, path: newRootPath }],
      ]);

      for (const descendant of subtree) {
        if (descendant.id === source.id) continue;
        const mappedParent = descendant.parentId ? idMap.get(descendant.parentId) : undefined;
        if (!mappedParent) continue;

        if (descendant.type === "FOLDER") {
          const newFolderId = Bun.randomUUIDv7();
          const newFolderPath = `${mappedParent.path}${newFolderId}/`;
          await this.repos.nodes.createFolderNode({
            id: newFolderId,
            ownerId,
            parentId: mappedParent.id,
            type: "FOLDER",
            name: descendant.name,
            path: newFolderPath,
          });
          idMap.set(descendant.id, { id: newFolderId, path: newFolderPath });
        } else {
          await this.copySingleFile({
            ownerId,
            source: descendant,
            parentId: mappedParent.id,
            parentPath: mappedParent.path,
            name: descendant.name,
            workspacePlanBytes: planBytes,
            workspaceBudget,
          });
        }
      }
    }

    return { copiedCount: copiedNodes.length, nodes: copiedNodes };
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
      if (this.thumbnailCache) {
        await Promise.all(
          outcome.blobKeysToDelete
            .filter((key) => key.startsWith("thumbs/"))
            .map((key) => this.thumbnailCache?.delete(key).catch(() => undefined)),
        );
      }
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
      if (this.thumbnailCache) {
        await Promise.all(
          outcome.blobKeysToDelete
            .filter((key) => key.startsWith("thumbs/"))
            .map((key) => this.thumbnailCache?.delete(key).catch(() => undefined)),
        );
      }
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
    forceProxy?: boolean | undefined;
    rangeHeader?: string | undefined;
    ifNoneMatch?: string | undefined;
  }): Promise<StreamContentOutcome> {
    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    // Cloud direct-transfer mode (R2 / AWS S3 / Supabase Storage): offload bandwidth via short-lived Presigned GET
    if (
      !params.forceProxy &&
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
    const streamResult = await this.storage.getStream({
      key: node.storageKey,
      range: parsedRange ?? undefined,
      knownSize: fileSize,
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
   * Accepts a bounded client-extracted poster frame for an active video node,
   * sanitizes it through `ThumbnailService` (`sharp` -> 400x400 WebP), and marks
   * the node's thumbnail `READY`.
   */
  public async saveVideoThumbnail(params: {
    readonly ownerId: string;
    readonly nodeId: string;
    readonly stream: ReadableStream<Uint8Array>;
    readonly contentLength?: number | undefined;
  }): Promise<{ readonly thumbnailStatus: "READY" }> {
    if (!this.thumbnailService) {
      throw new AppError("INTERNAL_ERROR", 500, "Thumbnail service is unavailable.");
    }

    const node = await this.repos.nodes.findByIdForOwner(params.ownerId, params.nodeId);
    if (!node || node.deletedAt !== null || node.type !== "FILE") {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    if (!isVideoThumbnailable(node.name, node.mimeType)) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Client thumbnails are only supported for video files.",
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
    return { thumbnailStatus: saved.thumbnailStatus };
  }

  public async streamFileThumbnail(
    ownerId: string,
    nodeId: string,
    ifNoneMatch?: string | undefined,
    requestedVersion?: string | undefined,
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
    });

    return buildArchiveZipStream({
      storage: this.storage,
      selectedRoots,
      allSubtreeNodes,
    });
  }
}
