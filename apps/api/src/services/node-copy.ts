import {
  type CopyNodesRequest,
  MAX_FOLDER_DEPTH,
  MAX_NODE_NAME_LENGTH,
  type NodeDto,
  getPathDepth,
  isWithinMaterializedPath,
  sliceUtf16Safe,
} from "@vexel/shared";
import type { Repositories } from "../db";
import { normalizeSiblingNameKey } from "../db/repositories/node.repo";
import type { NodeRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import type { ThumbnailCache } from "../storage/thumbnail-cache";

/** Maximum total nodes (files + folders) allowed in a single recursive `POST /api/nodes/copy` request. */
export const MAX_COPY_NODES = 2_000;
/** Maximum total file bytes allowed in a single recursive `POST /api/nodes/copy` request (10 GiB). */
export const MAX_COPY_TOTAL_BYTES = 10 * 1024 * 1024 * 1024;
/** Maximum concurrent recursive copy operations per API replica (anti-bandwidth/RAM exhaustion). */
export const MAX_CONCURRENT_COPIES = 4;

let activeCopyOperations = 0;

function resolveCopyNameFromSet(
  existingLowerNames: Set<string>,
  originalName: string,
  isFolder: boolean,
): string {
  const initialLower = normalizeSiblingNameKey(originalName);
  if (!existingLowerNames.has(initialLower)) {
    existingLowerNames.add(initialLower);
    return originalName;
  }

  const lastDot = isFolder ? -1 : originalName.lastIndexOf(".");
  const hasExtension = lastDot > 0 && lastDot < originalName.length - 1;
  const rawStem = hasExtension ? originalName.slice(0, lastDot) : originalName;
  const ext = hasExtension ? originalName.slice(lastDot) : "";

  for (let attempt = 1; attempt <= 1000; attempt += 1) {
    const suffix = attempt === 1 ? " (copy)" : ` (copy ${attempt})`;
    const maxExtLength = Math.max(0, MAX_NODE_NAME_LENGTH - suffix.length - 1);
    const safeExt = ext.length > maxExtLength ? sliceUtf16Safe(ext, maxExtLength) : ext;
    const maxStemLength = Math.max(1, MAX_NODE_NAME_LENGTH - suffix.length - safeExt.length);
    const candidate = `${sliceUtf16Safe(rawStem, maxStemLength)}${suffix}${safeExt}`;
    const lower = normalizeSiblingNameKey(candidate);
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

async function copySingleFile(params: {
  readonly repos: Repositories;
  readonly storage: StorageAdapter;
  readonly thumbnailCache?: ThumbnailCache | undefined;
  readonly ownerId: string;
  readonly source: NodeRow;
  readonly parentId: string | null;
  readonly parentPath: string;
  readonly name: string;
  readonly workspacePlanBytes?: number | undefined;
  readonly workspaceBudget?: { remainingBytes: number } | undefined;
  readonly writtenStorageKeys?: string[] | undefined;
}): Promise<NodeRow> {
  const {
    repos,
    storage,
    thumbnailCache,
    ownerId,
    source,
    parentId,
    parentPath,
    name,
    workspacePlanBytes,
    workspaceBudget,
    writtenStorageKeys,
  } = params;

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
    const { stream: sourceStream } = await storage.getStream({
      key: source.storageKey,
      knownSize: source.size,
    });
    await storage.putStream({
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
    await storage.putStream({
      key: newBlobKey,
      stream: emptyStream,
      contentLength: 0,
      mimeType,
    });
  }

  let outcome: Awaited<ReturnType<Repositories["nodes"]["insertFileNodeWithQuota"]>>;
  try {
    outcome = await repos.nodes.insertFileNodeWithQuota({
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
  } catch (err) {
    await storage.delete(newBlobKey).catch(() => undefined);
    throw err;
  }

  if (!outcome.ok) {
    await storage.delete(newBlobKey).catch(() => undefined);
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
  writtenStorageKeys?.push(newBlobKey);

  if (source.thumbnailStatus === "READY" && source.thumbnailKey) {
    const newThumbKey = `thumbs/${newFileId}.webp`;
    try {
      const cachedThumb = await thumbnailCache?.get(source.thumbnailKey);
      if (cachedThumb) {
        await storage.putStream({
          key: newThumbKey,
          stream: cachedThumb.stream,
          contentLength: cachedThumb.size,
          mimeType: "image/webp",
        });
      } else {
        const thumbStat = await storage.stat(source.thumbnailKey);
        if (!thumbStat) return outcome.node;
        const { stream: thumbStream } = await storage.getStream({
          key: source.thumbnailKey,
          knownSize: thumbStat.size,
        });
        await storage.putStream({
          key: newThumbKey,
          stream: thumbStream,
          contentLength: thumbStat.size,
          mimeType: "image/webp",
        });
      }
      const thumbUpdated = await repos.nodes.updateThumbnailState({
        ownerId,
        nodeId: newFileId,
        thumbnailStatus: "READY",
        thumbnailKey: newThumbKey,
      });
      if (!thumbUpdated) {
        await storage.delete(newThumbKey).catch(() => undefined);
        return outcome.node;
      }
      writtenStorageKeys?.push(newThumbKey);
      return {
        ...outcome.node,
        thumbnailStatus: "READY",
        thumbnailKey: newThumbKey,
      };
    } catch {
      await storage.delete(newThumbKey).catch(() => undefined);
      // Thumbnail copy is best-effort; never fail a completed file copy.
    }
  }

  return outcome.node;
}

/**
 * Recursively copies selected files and folder subtrees into `targetParentId` with
 * circular-copy protection, `MAX_COPY_NODES` cap, atomic quota enforcement, and
 * single-query sibling name disambiguation.
 */
export async function copyNodesSubtree(params: {
  readonly repos: Repositories;
  readonly storage: StorageAdapter;
  readonly thumbnailCache?: ThumbnailCache | undefined;
  readonly ownerId: string;
  readonly input: CopyNodesRequest;
  readonly toDto: (row: NodeRow) => NodeDto;
}): Promise<{ copiedCount: number; nodes: NodeDto[] }> {
  const { repos, storage, thumbnailCache, ownerId, input, toDto } = params;
  const uniqueNodeIds = [...new Set(input.nodeIds)];
  const sourceNodes = await repos.nodes.findManyByIdsForOwner(ownerId, uniqueNodeIds);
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
    const targetFolder = await repos.nodes.findByIdForOwner(ownerId, input.targetParentId);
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

  if (activeCopyOperations >= MAX_CONCURRENT_COPIES) {
    throw new AppError(
      "RATE_LIMITED",
      503,
      "Too many copy operations are currently running. Please retry shortly.",
      { retryAfterSec: 5 },
    );
  }
  activeCopyOperations += 1;

  try {
    // Snapshot all folder subtrees upfront with a hard SQL limit to enforce MAX_COPY_NODES
    // without loading unbounded trees into memory.
    const folderSources = rootSources.filter((s) => s.type === "FOLDER");
    const subtreesByRootId = new Map<string, NodeRow[]>();
    let plannedCopyNodeCount = rootSources.filter((s) => s.type === "FILE").length;
    for (const folder of folderSources) {
      const remainingAllowance = MAX_COPY_NODES - plannedCopyNodeCount;
      const subtree = await repos.nodes.listActiveSubtreeNodes({
        ownerId,
        rootPaths: [folder.path],
        limit: Math.max(1, remainingAllowance + 1),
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
      (await repos.nodes.listActiveSiblingNames(ownerId, input.targetParentId)).map((n) =>
        normalizeSiblingNameKey(n),
      ),
    );

    // Preflight folder depth, per-request byte cap, and owner/workspace storage quotas upfront.
    const targetBaseDepth = getPathDepth(targetParentPath);
    let totalCopyBytes = 0;
    for (const source of rootSources) {
      if (source.type === "FILE") {
        if (targetBaseDepth + 1 > MAX_FOLDER_DEPTH) {
          throw new AppError(
            "VALIDATION_ERROR",
            400,
            `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
          );
        }
        totalCopyBytes += Math.max(0, source.size);
        continue;
      }
      const subtree = subtreesByRootId.get(source.id) ?? [];
      const sourceRootDepth = getPathDepth(source.path);
      for (const item of subtree) {
        const relativeDepth = Math.max(0, getPathDepth(item.path) - sourceRootDepth);
        if (targetBaseDepth + 1 + relativeDepth > MAX_FOLDER_DEPTH) {
          throw new AppError(
            "VALIDATION_ERROR",
            400,
            `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
          );
        }
        if (item.type === "FILE") {
          totalCopyBytes += Math.max(0, item.size);
        }
      }
    }

    if (totalCopyBytes > MAX_COPY_TOTAL_BYTES) {
      throw new AppError(
        "FILE_TOO_LARGE",
        413,
        "Copy operation exceeds the maximum total size limit per request.",
      );
    }

    const owner = await repos.users.findById(ownerId);
    if (
      owner &&
      owner.storageQuota !== -1 &&
      owner.storageUsed + totalCopyBytes > owner.storageQuota
    ) {
      throw new AppError(
        "QUOTA_EXCEEDED",
        413,
        "Storage quota exceeded. Free up space or contact your administrator.",
      );
    }

    // Check workspace storage plan capacity once per batch (authoritative atomic check also runs per file in DB tx).
    const planBytes = await repos.settings.get("storage_plan_bytes");
    let workspaceBudget: { remainingBytes: number } | undefined;
    if (planBytes > 0) {
      const stats = await repos.users.getAdminStats();
      if (stats.totalStorageUsed + totalCopyBytes > planBytes) {
        throw new AppError(
          "QUOTA_EXCEEDED",
          413,
          "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
        );
      }
      workspaceBudget = { remainingBytes: Math.max(0, planBytes - stats.totalStorageUsed) };
    }

    const copiedNodes: NodeDto[] = [];
    const createdRootIds: string[] = [];
    const writtenStorageKeys: string[] = [];

    try {
      for (const source of rootSources) {
        if (source.type === "FILE") {
          const copyName = resolveCopyNameFromSet(existingSiblingNames, source.name, false);
          const copiedFile = await copySingleFile({
            repos,
            storage,
            thumbnailCache,
            ownerId,
            source,
            parentId: input.targetParentId,
            parentPath: targetParentPath,
            name: copyName,
            workspacePlanBytes: planBytes,
            workspaceBudget,
            writtenStorageKeys,
          });
          createdRootIds.push(copiedFile.id);
          copiedNodes.push(toDto(copiedFile));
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

        const copyName = resolveCopyNameFromSet(existingSiblingNames, source.name, true);
        const newRootFolderId = Bun.randomUUIDv7();
        const rootFolderOutcome = await repos.nodes.createFolderAtomic({
          id: newRootFolderId,
          ownerId,
          parentId: input.targetParentId,
          name: copyName,
        });
        if (!rootFolderOutcome.ok) {
          if (rootFolderOutcome.reason === "PARENT_NOT_FOUND") {
            throw new AppError("NODE_NOT_FOUND", 404, "Destination folder was not found.");
          }
          if (rootFolderOutcome.reason === "MAX_DEPTH_EXCEEDED") {
            throw new AppError(
              "VALIDATION_ERROR",
              400,
              `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
            );
          }
          throw new AppError(
            "NAME_CONFLICT",
            409,
            `An item named "${copyName}" already exists in the destination folder.`,
          );
        }
        const createdRoot = rootFolderOutcome.node;
        createdRootIds.push(createdRoot.id);
        copiedNodes.push(toDto(createdRoot));

        const idMap = new Map<string, { id: string; path: string }>([
          [source.id, { id: createdRoot.id, path: createdRoot.path }],
        ]);

        for (const descendant of subtree) {
          if (descendant.id === source.id) continue;
          const mappedParent = descendant.parentId ? idMap.get(descendant.parentId) : undefined;
          if (!mappedParent) continue;

          if (descendant.type === "FOLDER") {
            const newFolderId = Bun.randomUUIDv7();
            const folderOutcome = await repos.nodes.createFolderAtomic({
              id: newFolderId,
              ownerId,
              parentId: mappedParent.id,
              name: descendant.name,
            });
            if (!folderOutcome.ok) {
              if (folderOutcome.reason === "PARENT_NOT_FOUND") {
                throw new AppError("NODE_NOT_FOUND", 404, "Destination folder was not found.");
              }
              if (folderOutcome.reason === "MAX_DEPTH_EXCEEDED") {
                throw new AppError(
                  "VALIDATION_ERROR",
                  400,
                  `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
                );
              }
              throw new AppError(
                "NAME_CONFLICT",
                409,
                `An item named "${descendant.name}" already exists in the destination folder.`,
              );
            }
            idMap.set(descendant.id, { id: folderOutcome.node.id, path: folderOutcome.node.path });
          } else {
            await copySingleFile({
              repos,
              storage,
              thumbnailCache,
              ownerId,
              source: descendant,
              parentId: mappedParent.id,
              parentPath: mappedParent.path,
              name: descendant.name,
              workspacePlanBytes: planBytes,
              workspaceBudget,
              writtenStorageKeys,
            });
          }
        }
      }

      return { copiedCount: copiedNodes.length, nodes: copiedNodes };
    } catch (err) {
      // Best-effort rollback so a mid-copy failure never leaves half-copied trees,
      // orphaned storage blobs, or inflated `users.storage_used`.
      // Never delete `writtenStorageKeys` if DB rollback fails, or live rows would point to missing blobs.
      const keysToDelete = new Set<string>();
      if (createdRootIds.length > 0) {
        const rollbackOutcome = await repos.nodes
          .permanentlyDeleteSubtrees({
            ownerId,
            nodeIds: createdRootIds,
            rootPaths: [],
          })
          .catch(() => null);
        if (rollbackOutcome) {
          for (const key of writtenStorageKeys) {
            keysToDelete.add(key);
          }
          for (const key of rollbackOutcome.blobKeysToDelete) {
            keysToDelete.add(key);
          }
        }
      } else {
        for (const key of writtenStorageKeys) {
          keysToDelete.add(key);
        }
      }
      if (keysToDelete.size > 0) {
        await storage.deleteMany([...keysToDelete]).catch(() => undefined);
      }
      throw err;
    }
  } finally {
    activeCopyOperations = Math.max(0, activeCopyOperations - 1);
  }
}
