import type {
  CompleteUploadRequest,
  InitUploadRequest,
  NodeDto,
  UploadSessionDto,
} from "@vexel/shared";
import {
  MAX_FOLDER_DEPTH,
  getPathDepth,
  isThumbnailableMime,
  sanitizeNodeName,
} from "@vexel/shared";
import type { Repositories } from "../db";
import type { UploadSessionRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { StorageAdapter, UploadedPartInfo } from "../storage/adapter";
import { toNodeDto } from "./node.service";
import { type ShareAccessContext, assertNodeWithinShareScope } from "./share.service";
import type { ThumbnailService } from "./thumbnail.service";

// S3 hard cap is 10,000 parts per multipart upload
const MAX_PARTS = 10_000;
const PART_URL_TTL_SEC = 3600; // 1 hour
/** Maximum concurrent unexpired ACTIVE private upload sessions per owner (anti-disk-exhaustion). */
export const MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER = 32;
/** Isolated concurrent ACTIVE guest EDITOR share upload cap per owner (prevents guest lockout of owner). */
export const MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER = 8;

// ---------------------------------------------------------------------------
// UploadService
// ---------------------------------------------------------------------------

export class UploadService {
  constructor(
    private readonly repos: Repositories,
    private readonly storage: StorageAdapter,
    private readonly thumbnailService?: ThumbnailService | undefined,
  ) {}

  private async assertWithinWorkspacePlan(
    additionalBytes: number,
    isGuest: boolean,
  ): Promise<number> {
    const planBytes = await this.repos.settings.get("storage_plan_bytes");
    if (planBytes <= 0) return 0;
    const [stats, globalPending] = await Promise.all([
      this.repos.users.getAdminStats(),
      this.repos.uploadSessions.getGlobalPendingBytes(),
    ]);
    const relevantPendingBytes = isGuest
      ? globalPending.totalPendingBytes
      : globalPending.ownerPendingBytes;
    if (stats.totalStorageUsed + relevantPendingBytes + additionalBytes > planBytes) {
      throw new AppError(
        "QUOTA_EXCEEDED",
        413,
        "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
      );
    }
    return planBytes;
  }

  private async requireActiveSession(params: {
    uploadId: string;
    ownerId: string;
    shareId: string | null;
  }): Promise<UploadSessionRow> {
    const session = await this.repos.uploadSessions.findByIdScoped({
      id: params.uploadId,
      ownerId: params.ownerId,
      shareId: params.shareId,
    });
    if (!session || session.status !== "ACTIVE") {
      throw new AppError("UPLOAD_SESSION_NOT_FOUND", 404, "Upload session not found.");
    }
    if (session.expiresAt <= Date.now()) {
      throw new AppError(
        "UPLOAD_SESSION_EXPIRED",
        410,
        "This upload session has expired. Please start a new upload.",
      );
    }
    return session;
  }

  /**
   * Initialize a resumable multipart upload session.
   * Supports both authenticated owner uploads and guest EDITOR uploads via `shareCtx`.
   */
  async initUpload(params: {
    ownerId: string;
    input: InitUploadRequest;
    shareCtx?: ShareAccessContext | null | undefined;
    chunkSize: number;
    maxFileSizeBytes: number;
  }): Promise<UploadSessionDto> {
    const { ownerId, input, chunkSize, shareCtx } = params;

    const sanitized = sanitizeNodeName(input.fileName);
    if (!sanitized.ok) throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);

    if (input.totalSize > params.maxFileSizeBytes) {
      throw new AppError(
        "FILE_TOO_LARGE",
        413,
        `File size ${input.totalSize} bytes exceeds the maximum allowed ${params.maxFileSizeBytes} bytes.`,
      );
    }

    // Early quota & account-active check against owner_id (re-verified atomically in createWithLimits)
    const owner = await this.repos.users.findById(ownerId);
    if (!owner) throw new AppError("UNAUTHORIZED", 401, "Account not found.");
    if (!owner.isActive) {
      throw new AppError(
        "ACCOUNT_SUSPENDED",
        403,
        "This account has been suspended. Contact your administrator.",
      );
    }
    const isGuest = Boolean(shareCtx);
    const usage = await this.repos.uploadSessions.getActiveUsageForOwner(ownerId);
    const effectiveOwnerPendingBytes = isGuest
      ? usage.ownerPendingBytes + usage.guestPendingBytes
      : usage.ownerPendingBytes;
    if (
      owner.storageQuota !== -1 &&
      owner.storageUsed + effectiveOwnerPendingBytes + input.totalSize > owner.storageQuota
    ) {
      throw new AppError(
        "QUOTA_EXCEEDED",
        413,
        "Storage quota exceeded. Free up space or contact your administrator.",
      );
    }

    const workspacePlanBytes = await this.assertWithinWorkspacePlan(input.totalSize, isGuest);

    if (isGuest) {
      if (usage.guestCount >= MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER) {
        throw new AppError(
          "RATE_LIMITED",
          429,
          "Too many guest uploads are currently in progress. Please wait for existing uploads to finish or cancel them.",
        );
      }
    } else if (usage.ownerCount >= MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER) {
      throw new AppError(
        "RATE_LIMITED",
        429,
        "Too many uploads are currently in progress. Please wait for existing uploads to finish or cancel them.",
      );
    }

    // Resolve destination parent folder & enforce ShareScope for guest uploads
    let resolvedParentId: string | null;
    let resolvedParentPath = "/";
    if (shareCtx) {
      if (shareCtx.rootNode.type !== "FOLDER") {
        throw new AppError("FORBIDDEN", 403, "Cannot upload files into a single-file share.");
      }
      if (input.parentId === null || input.parentId === shareCtx.rootNode.id) {
        resolvedParentId = shareCtx.rootNode.id;
        resolvedParentPath = shareCtx.rootNode.path;
      } else {
        const targetParent = await this.repos.nodes.findById(input.parentId);
        if (!targetParent) {
          throw new AppError(
            "NODE_OUT_OF_SHARE_SCOPE",
            403,
            "Destination folder is outside the shared scope.",
          );
        }
        assertNodeWithinShareScope({
          targetNode: targetParent,
          rootNode: shareCtx.rootNode,
          operation: "read",
        });
        if (targetParent.type !== "FOLDER") {
          throw new AppError("NODE_NOT_FOUND", 404, "Destination folder not found.");
        }
        resolvedParentId = targetParent.id;
        resolvedParentPath = targetParent.path;
      }
    } else {
      resolvedParentId = input.parentId;
      if (resolvedParentId !== null) {
        const parent = await this.repos.nodes.findByIdForOwner(ownerId, resolvedParentId);
        if (!parent || parent.deletedAt !== null || parent.type !== "FOLDER") {
          throw new AppError("NODE_NOT_FOUND", 404, "Destination folder not found.");
        }
        resolvedParentPath = parent.path;
      }
    }

    if (getPathDepth(resolvedParentPath) + 1 > MAX_FOLDER_DEPTH) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
      );
    }

    const conflict = await this.repos.nodes.hasActiveSiblingConflict({
      ownerId,
      parentId: resolvedParentId,
      name: sanitized.name,
    });
    if (conflict) {
      throw new AppError(
        "NAME_CONFLICT",
        409,
        `An item named "${sanitized.name}" already exists in this folder.`,
      );
    }

    const totalParts = Math.max(1, Math.ceil(input.totalSize / chunkSize));
    if (totalParts > MAX_PARTS) {
      throw new AppError(
        "FILE_TOO_LARGE",
        413,
        `Upload requires ${totalParts} parts which exceeds the maximum of ${MAX_PARTS}.`,
      );
    }

    const storageKey = `blobs/${Bun.randomUUIDv7()}`;
    const { providerUploadId } = await this.storage.initMultipartUpload({
      key: storageKey,
      mimeType: input.mimeType,
    });

    let session: UploadSessionRow;
    try {
      const outcome = await this.repos.uploadSessions.createWithLimits({
        ownerId,
        parentId: resolvedParentId,
        shareId: shareCtx?.share.id ?? null,
        fileName: sanitized.name,
        mimeType: input.mimeType,
        totalSize: input.totalSize,
        chunkSize,
        totalParts,
        storageKey,
        providerUploadId,
        maxOwnerSessions: MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER,
        maxGuestSessions: MAX_ACTIVE_GUEST_UPLOAD_SESSIONS_PER_OWNER,
        workspacePlanBytes,
      });
      if (!outcome.ok) {
        if (outcome.reason === "OWNER_NOT_FOUND") {
          throw new AppError("UNAUTHORIZED", 401, "Account not found.");
        }
        if (outcome.reason === "ACCOUNT_SUSPENDED") {
          throw new AppError(
            "ACCOUNT_SUSPENDED",
            403,
            "This account has been suspended. Contact your administrator.",
          );
        }
        if (outcome.reason === "TOO_MANY_GUEST_SESSIONS") {
          throw new AppError(
            "RATE_LIMITED",
            429,
            "Too many guest uploads are currently in progress. Please wait for existing uploads to finish or cancel them.",
          );
        }
        if (outcome.reason === "TOO_MANY_OWNER_SESSIONS") {
          throw new AppError(
            "RATE_LIMITED",
            429,
            "Too many uploads are currently in progress. Please wait for existing uploads to finish or cancel them.",
          );
        }
        if (outcome.reason === "WORKSPACE_QUOTA_EXCEEDED") {
          throw new AppError(
            "QUOTA_EXCEEDED",
            413,
            "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
          );
        }
        throw new AppError(
          "QUOTA_EXCEEDED",
          413,
          "Storage quota exceeded. Free up space or contact your administrator.",
        );
      }
      session = outcome.session;
    } catch (err) {
      await this.storage
        .abortMultipartUpload({ key: storageKey, providerUploadId })
        .catch(() => undefined);
      throw err;
    }

    const directUpload =
      this.storage.supportsPresignedUrls && Boolean(this.storage.getPresignedPartUploadUrl);

    return {
      uploadId: session.id,
      chunkSize,
      totalParts,
      directUpload,
    };
  }

  /**
   * Returns a presigned S3 PUT URL for a specific part (`directUpload === true`).
   */
  async getPartUrl(params: {
    uploadId: string;
    ownerId: string;
    shareId: string | null;
    partNumber: number;
  }): Promise<{ url: string; expiresInSec: number }> {
    if (!this.storage.supportsPresignedUrls || !this.storage.getPresignedPartUploadUrl) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Direct part upload is not enabled for the current storage driver.",
      );
    }

    const session = await this.requireActiveSession({
      uploadId: params.uploadId,
      ownerId: params.ownerId,
      shareId: params.shareId,
    });

    if (params.partNumber < 1 || params.partNumber > session.totalParts) {
      throw new AppError(
        "UPLOAD_PART_MISMATCH",
        400,
        `Part number ${params.partNumber} is out of range (1–${session.totalParts}).`,
      );
    }

    if (!session.providerUploadId) {
      throw new AppError("INTERNAL_ERROR", 500, "Upload session is missing providerUploadId.");
    }

    const expectedPartBytes =
      params.partNumber === session.totalParts
        ? session.totalSize - (session.totalParts - 1) * session.chunkSize
        : session.chunkSize;
    const contentLength = Math.max(1, Math.min(session.chunkSize, expectedPartBytes));

    const url = await this.storage.getPresignedPartUploadUrl({
      key: session.storageKey,
      providerUploadId: session.providerUploadId,
      partNumber: params.partNumber,
      expiresInSec: PART_URL_TTL_SEC,
      contentLength,
    });

    return { url, expiresInSec: PART_URL_TTL_SEC };
  }

  /**
   * Stream-upload a bounded binary chunk (`<= session.chunkSize`) for non-presigned uploads.
   */
  async uploadPart(params: {
    uploadId: string;
    ownerId: string;
    shareId: string | null;
    partNumber: number;
    stream: ReadableStream<Uint8Array>;
    contentLength?: number | undefined;
  }): Promise<{ partNumber: number; etag: string }> {
    const session = await this.requireActiveSession({
      uploadId: params.uploadId,
      ownerId: params.ownerId,
      shareId: params.shareId,
    });

    if (params.partNumber < 1 || params.partNumber > session.totalParts) {
      throw new AppError(
        "UPLOAD_PART_MISMATCH",
        400,
        `Part number ${params.partNumber} is out of range (1–${session.totalParts}).`,
      );
    }

    // Bound each part by both chunkSize and the session's declared totalSize (preventing
    // low-quota users or guests from declaring a tiny file and writing 5 MiB per part to disk).
    const maxAllowedPartBytes =
      params.partNumber === session.totalParts
        ? Math.min(
            session.chunkSize,
            Math.max(1, session.totalSize - (session.totalParts - 1) * session.chunkSize),
          )
        : session.chunkSize;

    if (
      params.contentLength !== undefined &&
      Number.isFinite(params.contentLength) &&
      params.contentLength > maxAllowedPartBytes
    ) {
      throw new AppError(
        "FILE_TOO_LARGE",
        413,
        `Upload part exceeds maximum allowed size of ${maxAllowedPartBytes} bytes.`,
      );
    }

    if (!session.providerUploadId) {
      throw new AppError("INTERNAL_ERROR", 500, "Upload session is missing providerUploadId.");
    }

    // Read bounded chunk bytes while enforcing hard ceiling <= maxAllowedPartBytes (anti-OOM & anti-quota-bypass)
    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;
    const reader = params.stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        receivedBytes += value.byteLength;
        if (receivedBytes > maxAllowedPartBytes) {
          await reader.cancel().catch(() => undefined);
          throw new AppError(
            "FILE_TOO_LARGE",
            413,
            `Upload part exceeds maximum allowed size of ${maxAllowedPartBytes} bytes.`,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    if (receivedBytes === 0) {
      throw new AppError("VALIDATION_ERROR", 400, "Upload part body cannot be empty.");
    }

    let data: Uint8Array;
    if (chunks.length === 1 && chunks[0]) {
      data = chunks[0];
    } else {
      data = new Uint8Array(receivedBytes);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }

    const info = await this.storage.uploadPart({
      key: session.storageKey,
      providerUploadId: session.providerUploadId,
      partNumber: params.partNumber,
      data,
    });

    return { partNumber: info.partNumber, etag: info.etag };
  }

  /**
   * Complete a multipart upload with post-completion actual-size verification
   * and a single atomic DB transaction for name-conflict, quota increment, and node insert.
   */
  async completeUpload(params: {
    uploadId: string;
    ownerId: string;
    shareCtx: ShareAccessContext | null;
    input: CompleteUploadRequest;
    maxFileSizeBytes: number;
  }): Promise<NodeDto> {
    const shareId = params.shareCtx?.share.id ?? null;
    const session = await this.requireActiveSession({
      uploadId: params.uploadId,
      ownerId: params.ownerId,
      shareId,
    });

    // Verify exact, duplicate-free coverage of part numbers 1..session.totalParts
    if (params.input.parts.length !== session.totalParts) {
      throw new AppError(
        "UPLOAD_PART_MISMATCH",
        400,
        `Expected ${session.totalParts} parts but received ${params.input.parts.length}.`,
      );
    }
    const seenParts = new Set<number>();
    for (const part of params.input.parts) {
      if (
        part.partNumber < 1 ||
        part.partNumber > session.totalParts ||
        seenParts.has(part.partNumber)
      ) {
        throw new AppError(
          "UPLOAD_PART_MISMATCH",
          400,
          `Invalid or duplicate part number ${part.partNumber}.`,
        );
      }
      seenParts.add(part.partNumber);
    }

    if (!session.providerUploadId) {
      throw new AppError("INTERNAL_ERROR", 500, "Upload session is missing providerUploadId.");
    }

    // Atomically claim the ACTIVE session before finalizing storage so concurrent
    // complete requests can never double-complete or delete a live blob on retry.
    const claimed = await this.repos.uploadSessions.markCompleted(session.id);
    if (!claimed) {
      throw new AppError(
        "UPLOAD_SESSION_NOT_FOUND",
        404,
        "Upload session has already been completed or aborted.",
      );
    }

    const partsForCompletion: UploadedPartInfo[] = params.input.parts.map((p) => ({
      partNumber: p.partNumber,
      etag: p.etag,
    }));

    let actualSize: number;
    let checksumSha256: string | undefined;
    try {
      const completed = await this.storage.completeMultipartUpload({
        key: session.storageKey,
        providerUploadId: session.providerUploadId,
        parts: partsForCompletion,
      });
      actualSize = completed.size;
      checksumSha256 = completed.checksumSha256;
    } catch (err) {
      if (err instanceof AppError && err.details?.nonReopenable === true) {
        await this.repos.uploadSessions.markAborted(session.id).catch(() => undefined);
      } else {
        // Only restore ACTIVE if the target parent & guest EDITOR permission are still valid
        // (avoids resurrecting a session whose folder was trashed or share downgraded mid-complete).
        let canReopen = true;
        if (session.shareId) {
          const currentShare = await this.repos.shares.findById(session.shareId).catch(() => null);
          if (!currentShare || currentShare.permission !== "EDITOR") {
            canReopen = false;
          }
        }
        if (canReopen && session.parentId !== null) {
          const currentParent = await this.repos.nodes
            .findByIdForOwner(params.ownerId, session.parentId)
            .catch(() => null);
          if (
            !currentParent ||
            currentParent.deletedAt !== null ||
            currentParent.type !== "FOLDER"
          ) {
            canReopen = false;
          }
        }
        if (canReopen) {
          await this.repos.uploadSessions.reopenClaimed(session.id).catch(() => undefined);
        } else {
          await this.repos.uploadSessions.markAborted(session.id).catch(() => undefined);
          if (session.providerUploadId) {
            await this.storage
              .abortMultipartUpload({
                key: session.storageKey,
                providerUploadId: session.providerUploadId,
              })
              .catch(() => undefined);
          }
        }
      }
      throw err;
    }

    let cleanedUp = false;
    const cleanupOrphanedBlob = async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      await this.storage.delete(session.storageKey).catch(() => undefined);
      await this.repos.uploadSessions.markAborted(session.id).catch(() => undefined);
    };

    try {
      // Anti-spoofing size check: verify actual assembled/HeadObject size against maxFileSizeBytes
      if (actualSize > params.maxFileSizeBytes) {
        await cleanupOrphanedBlob();
        throw new AppError(
          "FILE_TOO_LARGE",
          413,
          `Uploaded file size ${actualSize} bytes exceeds the maximum allowed ${params.maxFileSizeBytes} bytes.`,
        );
      }

      const workspacePlanBytes = await this.repos.settings.get("storage_plan_bytes");

      // Guest uploads must always resolve to a non-null folder inside ShareScope.
      // On PostgreSQL, `upload_sessions.parent_id` uses `ON DELETE SET NULL`, so if the target
      // folder was permanently deleted mid-upload, `session.parentId` becomes `null` - reject
      // immediately instead of letting the file escape into the owner's private drive root (`/`).
      if (params.shareCtx) {
        if (session.parentId === null) {
          await cleanupOrphanedBlob();
          throw new AppError("NODE_NOT_FOUND", 404, "Destination folder is no longer available.");
        }
        // Re-verify the share was not revoked or downgraded to VIEWER during multipart assembly.
        const currentShare = await this.repos.shares.findById(params.shareCtx.share.id);
        if (
          !currentShare ||
          currentShare.permission !== "EDITOR" ||
          (currentShare.expiresAt !== null && currentShare.expiresAt <= Date.now())
        ) {
          await cleanupOrphanedBlob();
          throw new AppError(
            "FORBIDDEN",
            403,
            "Upload permission is no longer valid for this share link.",
          );
        }
      }

      // Re-verify destination folder still exists and remains within ShareScope
      let parentPath = "/";
      if (session.parentId !== null) {
        const parent = await this.repos.nodes.findByIdForOwner(params.ownerId, session.parentId);
        if (!parent || parent.deletedAt !== null || parent.type !== "FOLDER") {
          await cleanupOrphanedBlob();
          throw new AppError("NODE_NOT_FOUND", 404, "Destination folder is no longer available.");
        }
        if (params.shareCtx) {
          assertNodeWithinShareScope({
            targetNode: parent,
            rootNode: params.shareCtx.rootNode,
            operation: "read",
          });
        }
        parentPath = parent.path;
      }

      // Single atomic DB transaction: parent liveness + ShareScope + depth + fresh path + sibling conflict + quota + insert
      const nodeId = Bun.randomUUIDv7();
      const shouldGenerateThumb = Boolean(
        this.thumbnailService && isThumbnailableMime(session.mimeType),
      );
      const insertOutcome = await this.repos.nodes.insertFileNodeWithQuota({
        id: nodeId,
        ownerId: params.ownerId,
        parentId: session.parentId,
        type: "FILE",
        name: session.fileName,
        path: `${parentPath}${nodeId}/`,
        size: actualSize,
        mimeType: session.mimeType,
        storageKey: session.storageKey,
        thumbnailStatus: shouldGenerateThumb ? "PENDING" : "NONE",
        checksumSha256: checksumSha256 ?? null,
        workspacePlanBytes: workspacePlanBytes > 0 ? workspacePlanBytes : undefined,
        scopeRootId: params.shareCtx?.rootNode.id,
      });

      if (!insertOutcome.ok) {
        await cleanupOrphanedBlob();
        if (insertOutcome.reason === "PARENT_NOT_FOUND") {
          throw new AppError("NODE_NOT_FOUND", 404, "Destination folder is no longer available.");
        }
        if (insertOutcome.reason === "OUT_OF_SHARE_SCOPE") {
          throw new AppError(
            "NODE_OUT_OF_SHARE_SCOPE",
            403,
            "Destination folder is outside the shared scope.",
          );
        }
        if (insertOutcome.reason === "MAX_DEPTH_EXCEEDED") {
          throw new AppError(
            "VALIDATION_ERROR",
            400,
            `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
          );
        }
        if (insertOutcome.reason === "WORKSPACE_QUOTA_EXCEEDED") {
          throw new AppError(
            "QUOTA_EXCEEDED",
            413,
            "Workspace storage limit exceeded. Free up space or increase the limit in Workspace settings.",
          );
        }
        if (insertOutcome.reason === "QUOTA_EXCEEDED") {
          throw new AppError(
            "QUOTA_EXCEEDED",
            413,
            "Storage quota exceeded. Free up space or contact your administrator.",
          );
        }
        throw new AppError(
          "NAME_CONFLICT",
          409,
          `An item named "${session.fileName}" already exists in this folder.`,
        );
      }

      const committedNode = insertOutcome.node;
      // Post-commit steps sit outside the orphan-cleanup catch so a committed DB row's blob
      // can never be deleted after transaction commit.
      try {
        if (shouldGenerateThumb && this.thumbnailService) {
          // Best-effort local enqueue: if this replica has ENABLE_WORKERS=false, is shutting down,
          // or its local queue is saturated, intentionally leave thumbnailStatus as "PENDING" so
          // worker replicas and HousekeepingJob's recoverStuckThumbnails can process it.
          this.thumbnailService.enqueue({
            nodeId: committedNode.id,
            ownerId: params.ownerId,
            storageKey: session.storageKey,
            mimeType: session.mimeType,
          });
        }
      } catch {
        // Non-fatal: HousekeepingJob recovers PENDING thumbnails.
      }

      return toNodeDto(committedNode);
    } catch (err) {
      await cleanupOrphanedBlob();
      throw err;
    }
  }

  /**
   * Abort a multipart upload - cleans up storage state and marks session ABORTED.
   */
  async abortUpload(params: {
    uploadId: string;
    ownerId: string;
    shareId: string | null;
  }): Promise<void> {
    const session = await this.repos.uploadSessions.findByIdScoped({
      id: params.uploadId,
      ownerId: params.ownerId,
      shareId: params.shareId,
    });
    if (!session || session.status !== "ACTIVE") {
      throw new AppError("UPLOAD_SESSION_NOT_FOUND", 404, "Upload session not found.");
    }

    // Atomically transition ACTIVE -> ABORTED before removing provider parts so concurrent
    // completeUpload or uploadPart calls cannot race with abort.
    const claimed = await this.repos.uploadSessions.claimForAbort(session.id);
    if (!claimed) {
      throw new AppError(
        "UPLOAD_SESSION_NOT_FOUND",
        404,
        "Upload session has already been completed or aborted.",
      );
    }

    if (session.providerUploadId) {
      await this.storage.abortMultipartUpload({
        key: session.storageKey,
        providerUploadId: session.providerUploadId,
      });
    }
  }
}
