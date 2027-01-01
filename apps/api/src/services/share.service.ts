import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type {
  ArchivePreviewResponse,
  BreadcrumbItem,
  CreateShareRequest,
  NodeDto,
  ShareDto,
  ShareNodeSummaryDto,
  SharePublicInfoDto,
  UpdateShareRequest,
} from "@vexel/shared";
import {
  MAX_FOLDER_DEPTH,
  getPathDepth,
  isWithinMaterializedPath,
  preserveFileExtension,
  resolveContentDisposition,
  sanitizeNodeName,
} from "@vexel/shared";
import type { Repositories } from "../db";
import type { NodeRow, ShareRow } from "../db/schema/types";
import { AppError } from "../errors/app-error";
import type { StorageAdapter } from "../storage/adapter";
import {
  type ThumbnailCache,
  computeStrongEtag,
  computeThumbnailVersion,
  resolveThumbnailOutcome,
} from "../storage/thumbnail-cache";
import type {
  ArchiveExtractStreamResult,
  ArchiveInspectorService,
} from "./archive-inspector.service";
import type { StreamContentOutcome } from "./node.service";
import {
  MAX_ARCHIVE_NODES,
  buildArchiveZipStream,
  parseHttpByteRange,
  toNodeDto,
  validateArchiveSubtreeLimits,
} from "./node.service";

// ---------------------------------------------------------------------------
// Share unlock cookie helpers
// ---------------------------------------------------------------------------

/** Cookie name for a password-unlocked share: `vexel_share_<shareId>`. */
export function shareUnlockCookieName(shareId: string): string {
  return `vexel_share_${shareId}`;
}

/** Short-lived seek cookie name binding an already-counted download to a specific `(shareId, nodeId)`. */
export function shareSeekCookieName(shareId: string): string {
  return `vexel_seek_${shareId}`;
}

const SHARE_SEEK_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_PUBLIC_PROXY_FULL_BYTES = 64 * 1024 * 1024; // 64 MiB preview cap for ?proxy=1 on S3
const MAX_PUBLIC_PROXY_RANGE_BYTES = 2 * 1024 * 1024; // 2 MiB metadata/text Range probe cap

export function signShareSeekCookie(shareId: string, nodeId: string, appSecret: string): string {
  const expMs = Date.now() + SHARE_SEEK_TTL_MS;
  const payload = `${shareId}.${nodeId}.${expMs}`;
  const sig = createHmac("sha256", appSecret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyShareSeekCookie(
  cookieValue: string | undefined,
  shareId: string,
  nodeId: string,
  appSecret: string,
): boolean {
  if (!cookieValue) return false;
  try {
    const parts = cookieValue.split(".");
    if (parts.length !== 4) return false;
    const [cShareId, cNodeId, cExpStr, cSig] = parts as [string, string, string, string];
    if (cShareId !== shareId || cNodeId !== nodeId) return false;
    const expMs = Number.parseInt(cExpStr, 10);
    if (!Number.isFinite(expMs) || Date.now() > expMs) return false;
    const payload = `${shareId}.${nodeId}.${expMs}`;
    const expected = createHmac("sha256", appSecret).update(payload).digest("base64url");
    const sigBuf = Buffer.from(cSig, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.byteLength !== expBuf.byteLength) return false;
    return timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}

/**
 * Derives an 8-char base64url fingerprint of the full Argon2id password hash.
 * Using a digest instead of a raw prefix avoids matching the constant `$argon2i` PHC header,
 * ensuring password rotation immediately invalidates every existing unlock cookie.
 */
function passwordHashFingerprint(passwordHash: string): string {
  return createHash("sha256").update(passwordHash).digest("base64url").slice(0, 8);
}

/** HMAC-SHA256 payload: `<shareId>.<pwdHashFingerprint8>.<exp>` */
function buildUnlockCookiePayload(shareId: string, pwdFingerprint8: string, expMs: number): string {
  return `${shareId}.${pwdFingerprint8}.${expMs}`;
}

/** Sign the unlock cookie payload with APP_SECRET. */
export function signUnlockCookie(shareId: string, passwordHash: string, appSecret: string): string {
  const expMs = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7-day unlock window
  const fingerprint = passwordHashFingerprint(passwordHash);
  const payload = buildUnlockCookiePayload(shareId, fingerprint, expMs);
  const sig = createHmac("sha256", appSecret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

/** Verify an unlock cookie. Returns true if valid, false otherwise. */
export function verifyUnlockCookie(
  cookieValue: string | undefined,
  shareId: string,
  passwordHash: string,
  appSecret: string,
): boolean {
  if (!cookieValue) return false;
  try {
    const parts = cookieValue.split(".");
    if (parts.length !== 4) return false;
    const [cookieShareId, cookiePwdFingerprint, cookieExpStr, cookieSig] = parts as [
      string,
      string,
      string,
      string,
    ];
    if (cookieShareId !== shareId) return false;
    if (cookiePwdFingerprint !== passwordHashFingerprint(passwordHash)) return false;
    const expMs = Number.parseInt(cookieExpStr, 10);
    if (!Number.isFinite(expMs) || Date.now() > expMs) return false;
    const payload = buildUnlockCookiePayload(shareId, cookiePwdFingerprint, expMs);
    const expected = createHmac("sha256", appSecret).update(payload).digest("base64url");
    const sigBuf = Buffer.from(cookieSig, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.byteLength !== expBuf.byteLength) return false;
    return timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Pure ShareScope assertion (reused by ShareService & UploadService)
// ---------------------------------------------------------------------------

/**
 * Verifies that `targetNode` is inside the ShareScope of `rootNode`, and blocks
 * guest rename/delete mutations on `rootNode` itself.
 */
export function assertNodeWithinShareScope(params: {
  targetNode: NodeRow;
  rootNode: NodeRow;
  operation?: "rename" | "delete" | "read";
}): void {
  const { targetNode, rootNode } = params;
  const isWithinScope =
    targetNode.ownerId === rootNode.ownerId &&
    targetNode.deletedAt === null &&
    isWithinMaterializedPath({
      rootId: rootNode.id,
      rootPath: rootNode.path,
      targetId: targetNode.id,
      targetPath: targetNode.path,
    });

  if (!isWithinScope) {
    throw new AppError(
      "NODE_OUT_OF_SHARE_SCOPE",
      403,
      "The requested item is outside the shared scope.",
    );
  }

  if (
    (params.operation === "rename" || params.operation === "delete") &&
    targetNode.id === rootNode.id
  ) {
    throw new AppError("SHARE_ROOT_IMMUTABLE", 403, "Cannot modify the root shared item.");
  }
}

// ---------------------------------------------------------------------------
// DTO mapper
// ---------------------------------------------------------------------------

function toShareNodeSummaryDto(node: NodeRow): ShareNodeSummaryDto {
  return {
    id: node.id,
    parentId: node.parentId,
    name: node.name,
    type: node.type,
    size: node.size,
    mimeType: node.mimeType,
    thumbnailStatus: node.thumbnailStatus,
    deletedAt: node.deletedAt,
  };
}

export function toShareDto(row: ShareRow, node?: NodeRow | null): ShareDto {
  return {
    id: row.id,
    token: row.token,
    nodeId: row.nodeId,
    permission: row.permission,
    requiresPassword: row.passwordHash !== null,
    expiresAt: row.expiresAt,
    allowDownload: row.allowDownload,
    downloadCount: row.downloadCount,
    maxDownloads: row.maxDownloads,
    createdAt: row.createdAt,
    ...(node ? { node: toShareNodeSummaryDto(node) } : {}),
  };
}

// ---------------------------------------------------------------------------
// ShareAccessContext
// ---------------------------------------------------------------------------

export interface ShareAccessContext {
  readonly share: ShareRow;
  readonly rootNode: NodeRow;
  readonly isUnlocked: boolean;
}

export type UnlockCookieLookup = (shareId: string) => string | undefined;

// ---------------------------------------------------------------------------
// ShareService
// ---------------------------------------------------------------------------

export class ShareService {
  constructor(
    private readonly repos: Repositories,
    private readonly storage: StorageAdapter,
    private readonly appSecret: string,
    private readonly thumbnailCache?: ThumbnailCache | undefined,
    private readonly archiveInspector?: ArchiveInspectorService | undefined,
  ) {}

  // ---- Owner endpoints ------------------------------------------------

  async listShares(userId: string, nodeId?: string): Promise<ShareDto[]> {
    const rows = nodeId
      ? await this.repos.shares.listByNodeId(nodeId, userId)
      : await this.repos.shares.listByCreatedBy(userId);
    if (rows.length === 0) return [];

    const uniqueNodeIds = [...new Set(rows.map((row) => row.nodeId))];
    const targetNodes = await this.repos.nodes.findManyByIdsForOwner(userId, uniqueNodeIds);
    const nodesById = new Map(targetNodes.map((n) => [n.id, n]));

    return rows.map((row) => toShareDto(row, nodesById.get(row.nodeId)));
  }

  async createShare(userId: string, input: CreateShareRequest): Promise<ShareDto> {
    const node = await this.repos.nodes.findByIdForOwner(userId, input.nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found or has been deleted.");
    }

    if (node.type === "FILE" && input.permission === "EDITOR") {
      throw new AppError("VALIDATION_ERROR", 400, "Edit permission is only supported for folders.");
    }

    if (input.expiresAt !== undefined && input.expiresAt <= Date.now()) {
      throw new AppError("VALIDATION_ERROR", 400, "Expiration time must be in the future.");
    }

    let passwordHash: string | null = null;
    if (input.password) {
      passwordHash = await Bun.password.hash(input.password, {
        algorithm: "argon2id",
        memoryCost: 19456,
        timeCost: 2,
      });
    }

    const row = await this.repos.shares.create({
      nodeId: input.nodeId,
      createdBy: userId,
      permission: input.permission,
      passwordHash,
      expiresAt: input.expiresAt ?? null,
      allowDownload: input.allowDownload,
      maxDownloads: input.maxDownloads ?? null,
    });
    return toShareDto(row, node);
  }

  async updateShare(shareId: string, userId: string, input: UpdateShareRequest): Promise<ShareDto> {
    const existing = await this.repos.shares.findById(shareId);
    if (!existing || existing.createdBy !== userId) {
      throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");
    }

    const targetNode = await this.repos.nodes.findByIdForOwner(userId, existing.nodeId);
    if (!targetNode || targetNode.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "The shared item is no longer available.");
    }

    if (targetNode.type === "FILE" && input.permission === "EDITOR") {
      throw new AppError("VALIDATION_ERROR", 400, "Edit permission is only supported for folders.");
    }

    if (
      input.expiresAt !== undefined &&
      input.expiresAt !== null &&
      input.expiresAt <= Date.now()
    ) {
      throw new AppError("VALIDATION_ERROR", 400, "Expiration time must be in the future.");
    }

    let passwordHash: string | null | undefined = undefined;
    if ("password" in input) {
      if (input.password === null) {
        passwordHash = null;
      } else if (input.password) {
        passwordHash = await Bun.password.hash(input.password, {
          algorithm: "argon2id",
          memoryCost: 19456,
          timeCost: 2,
        });
      }
    }

    const row = await this.repos.shares.update(shareId, userId, {
      ...(input.permission !== undefined ? { permission: input.permission } : {}),
      ...(passwordHash !== undefined ? { passwordHash } : {}),
      ...("expiresAt" in input ? { expiresAt: input.expiresAt ?? null } : {}),
      ...(input.allowDownload !== undefined ? { allowDownload: input.allowDownload } : {}),
      ...("maxDownloads" in input ? { maxDownloads: input.maxDownloads ?? null } : {}),
    });
    if (!row) {
      throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");
    }

    // When downgrading EDITOR -> VIEWER, abort any active guest upload sessions so their
    // pending quota reservations and temporary multipart parts are released immediately.
    if (existing.permission === "EDITOR" && row.permission === "VIEWER") {
      const abortedUploads = await this.repos.uploadSessions.claimActiveByShareId(shareId);
      for (const upload of abortedUploads) {
        if (!upload.providerUploadId) continue;
        await this.storage
          .abortMultipartUpload({
            key: upload.storageKey,
            providerUploadId: upload.providerUploadId,
          })
          .catch(() => undefined);
      }
    }

    return toShareDto(row, targetNode);
  }

  async revokeShare(shareId: string, userId: string): Promise<void> {
    const share = await this.repos.shares.findById(shareId);
    if (!share || share.createdBy !== userId) {
      throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");
    }
    const activeUploads = await this.repos.uploadSessions.claimActiveByShareId(shareId, userId);
    const deleted = await this.repos.shares.deleteById(shareId, userId);
    if (!deleted) {
      throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");
    }
    // Best-effort abort of any multipart uploads tied to the revoked share (whose DB rows
    // were removed via ON DELETE CASCADE) so local/S3 temp parts do not leak.
    for (const upload of activeUploads) {
      if (!upload.providerUploadId) continue;
      await this.storage
        .abortMultipartUpload({
          key: upload.storageKey,
          providerUploadId: upload.providerUploadId,
        })
        .catch(() => undefined);
    }
  }

  // ---- Public resolution -----------------------------------------------------

  /**
   * Resolves and validates a share token, enforcing all security checks defined
   * in `Security-and-Access-Control.md §3.2`:
   * 1. Token existence
   * 2. Expiry
   * 3. Download count limit (when `checkDownloadLimit: true`)
   * 4. Password cookie verification (`vexel_share_<share.id>`)
   * 5. Root node existence & not deleted
   * 6. Required permission tier
   * 7. Subtree containment check enforced via `assertWithinScope`
   */
  async resolveShareAccess(params: {
    token: string;
    requiredPermission: "VIEWER" | "EDITOR";
    getUnlockCookie?: UnlockCookieLookup | undefined;
    checkDownloadLimit?: boolean;
  }): Promise<ShareAccessContext> {
    const share = await this.repos.shares.findByToken(params.token);
    if (!share) throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");

    if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
      throw new AppError("SHARE_EXPIRED", 410, "This share link has expired.");
    }

    if (
      params.checkDownloadLimit &&
      share.maxDownloads !== null &&
      share.downloadCount >= share.maxDownloads
    ) {
      throw new AppError(
        "SHARE_DOWNLOAD_LIMIT_REACHED",
        410,
        "This share link has reached its download limit.",
      );
    }

    let isUnlocked = share.passwordHash === null;
    if (share.passwordHash !== null) {
      const unlockCookieValue = params.getUnlockCookie?.(share.id);
      isUnlocked = verifyUnlockCookie(
        unlockCookieValue,
        share.id,
        share.passwordHash,
        this.appSecret,
      );
      if (!isUnlocked) {
        throw new AppError(
          "SHARE_PASSWORD_REQUIRED",
          401,
          "This share link is password protected. Please unlock it first.",
        );
      }
    }

    const rootNode = await this.repos.nodes.findById(share.nodeId);
    if (!rootNode || rootNode.deletedAt !== null) {
      throw new AppError("SHARE_NOT_FOUND", 404, "The shared item is no longer available.");
    }

    const owner = await this.repos.users.findById(rootNode.ownerId);
    if (!owner || !owner.isActive) {
      throw new AppError("SHARE_NOT_FOUND", 404, "The shared item is no longer available.");
    }

    if (params.requiredPermission === "EDITOR" && share.permission !== "EDITOR") {
      throw new AppError("FORBIDDEN", 403, "This share link does not allow editing.");
    }

    return { share, rootNode, isUnlocked };
  }

  assertWithinScope(params: {
    targetNode: NodeRow;
    rootNode: NodeRow;
    operation?: "rename" | "delete" | "read";
  }): void {
    assertNodeWithinShareScope(params);
  }

  /**
   * Build public info DTO (no authentication required).
   */
  async getPublicInfo(
    token: string,
    getUnlockCookie?: UnlockCookieLookup | undefined,
  ): Promise<SharePublicInfoDto> {
    const share = await this.repos.shares.findByToken(token);
    if (!share) throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");

    if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
      throw new AppError("SHARE_EXPIRED", 410, "This share link has expired.");
    }

    const rootNode = await this.repos.nodes.findById(share.nodeId);
    if (!rootNode || rootNode.deletedAt !== null) {
      throw new AppError("SHARE_NOT_FOUND", 404, "The shared item is no longer available.");
    }

    const owner = await this.repos.users.findById(rootNode.ownerId);
    if (!owner || !owner.isActive) {
      throw new AppError("SHARE_NOT_FOUND", 404, "The shared item is no longer available.");
    }

    const requiresPassword = share.passwordHash !== null;
    const isUnlocked = requiresPassword
      ? verifyUnlockCookie(
          getUnlockCookie?.(share.id),
          share.id,
          share.passwordHash ?? "",
          this.appSecret,
        )
      : true;

    return {
      id: share.id,
      name: rootNode.name,
      type: rootNode.type,
      permission: share.permission,
      requiresPassword,
      isUnlocked,
      allowDownload: share.allowDownload,
      expiresAt: share.expiresAt,
    };
  }

  /**
   * Verify share password and return `{ shareId, cookieValue }`.
   * Rate limiting is enforced at the route layer.
   */
  async unlockShare(
    token: string,
    password: string,
  ): Promise<{ shareId: string; cookieValue: string }> {
    const share = await this.repos.shares.findByToken(token);
    if (!share) throw new AppError("SHARE_NOT_FOUND", 404, "Share link not found.");
    if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
      throw new AppError("SHARE_EXPIRED", 410, "This share link has expired.");
    }
    const rootNode = await this.repos.nodes.findById(share.nodeId);
    if (!rootNode || rootNode.deletedAt !== null) {
      throw new AppError("SHARE_NOT_FOUND", 404, "The shared item is no longer available.");
    }
    const owner = await this.repos.users.findById(rootNode.ownerId);
    if (!owner || !owner.isActive) {
      throw new AppError("SHARE_NOT_FOUND", 404, "The shared item is no longer available.");
    }
    if (!share.passwordHash) {
      throw new AppError("VALIDATION_ERROR", 400, "This share link is not password protected.");
    }
    const valid = await Bun.password.verify(password, share.passwordHash);
    if (!valid) {
      throw new AppError("SHARE_INVALID_PASSWORD", 401, "Incorrect share password.");
    }
    const cookieValue = signUnlockCookie(share.id, share.passwordHash, this.appSecret);
    return { shareId: share.id, cookieValue };
  }

  // ---- Public browse & stream -----------------------------------------------

  async listShareNodes(
    ctx: ShareAccessContext,
    parentId: string | null,
  ): Promise<{ items: NodeDto[]; breadcrumbs: BreadcrumbItem[] }> {
    const rootBreadcrumb: BreadcrumbItem = { id: ctx.rootNode.id, name: ctx.rootNode.name };

    if (ctx.rootNode.type === "FILE") {
      if (parentId !== null && parentId !== ctx.rootNode.id) {
        throw new AppError(
          "NODE_OUT_OF_SHARE_SCOPE",
          403,
          "The requested item is outside the shared scope.",
        );
      }
      return {
        items: [toNodeDto(ctx.rootNode, { isShared: true })],
        breadcrumbs: [rootBreadcrumb],
      };
    }

    const resolvedParentId = parentId ?? ctx.rootNode.id;
    let breadcrumbs: BreadcrumbItem[] = [rootBreadcrumb];

    if (resolvedParentId !== ctx.rootNode.id) {
      const parentNode = await this.repos.nodes.findById(resolvedParentId);
      if (!parentNode) {
        throw new AppError(
          "NODE_OUT_OF_SHARE_SCOPE",
          403,
          "The requested item is outside the shared scope.",
        );
      }
      this.assertWithinScope({ targetNode: parentNode, rootNode: ctx.rootNode, operation: "read" });
      if (parentNode.type !== "FOLDER") {
        throw new AppError("NODE_NOT_FOUND", 404, "Folder not found.");
      }

      // Slice breadcrumbs strictly from rootSharedNode downward so ancestors above the share never leak
      const fullBreadcrumbs = await this.repos.nodes.getBreadcrumbs(
        ctx.rootNode.ownerId,
        parentNode.path,
      );
      const rootIndex = fullBreadcrumbs.findIndex((b) => b.id === ctx.rootNode.id);
      breadcrumbs = rootIndex >= 0 ? fullBreadcrumbs.slice(rootIndex) : [rootBreadcrumb];
    }

    const items = await this.repos.nodes.listChildrenForShare(
      ctx.rootNode.ownerId,
      resolvedParentId,
    );
    return { items: items.map((row) => toNodeDto(row, { isShared: true })), breadcrumbs };
  }

  async createShareArchiveZipStream(
    ctx: ShareAccessContext,
    nodeIds?: readonly string[] | undefined,
    signal?: AbortSignal | undefined,
  ): Promise<{
    readonly stream: ReadableStream<Uint8Array>;
    readonly archiveFileName: string;
    readonly estimatedBytes: number;
    readonly fileCount: number;
  }> {
    if (!ctx.share.allowDownload) {
      throw new AppError("FORBIDDEN", 403, "Downloading is not allowed for this share link.");
    }

    let selectedRoots: NodeRow[];
    if (!nodeIds || nodeIds.length === 0) {
      selectedRoots = [ctx.rootNode];
    } else {
      const uniqueIds = [...new Set(nodeIds)];
      const found = await this.repos.nodes.findManyByIdsForOwner(ctx.rootNode.ownerId, uniqueIds);
      if (found.length !== uniqueIds.length) {
        throw new AppError(
          "NODE_OUT_OF_SHARE_SCOPE",
          403,
          "One or more requested items are outside the shared scope.",
        );
      }
      for (const node of found) {
        this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "read" });
      }
      selectedRoots = found;
    }

    const allSubtreeNodes = await this.repos.nodes.listActiveSubtreeNodes({
      ownerId: ctx.rootNode.ownerId,
      rootPaths: selectedRoots.map((n) => n.path),
      limit: MAX_ARCHIVE_NODES + 1,
    });

    // Validate archive count/size caps AND acquire ZIP concurrency slot BEFORE burning
    // `maxDownloads`, so `503 ARCHIVE_BUSY` never consumes a share's remaining downloads.
    validateArchiveSubtreeLimits(allSubtreeNodes);

    const archive = buildArchiveZipStream({
      storage: this.storage,
      selectedRoots,
      allSubtreeNodes,
      signal,
    });

    try {
      const allowed = await this.repos.shares.atomicIncrementDownload(ctx.share.id);
      if (!allowed) {
        throw new AppError(
          "SHARE_DOWNLOAD_LIMIT_REACHED",
          410,
          "This share link has reached its download limit.",
        );
      }
    } catch (err) {
      await archive.stream.cancel().catch(() => undefined);
      throw err;
    }

    return archive;
  }

  async inspectShareArchive(
    ctx: ShareAccessContext,
    nodeId: string,
    signal?: AbortSignal | undefined,
  ): Promise<ArchivePreviewResponse> {
    if (!this.archiveInspector) {
      throw new AppError("ARCHIVE_FORMAT_DISABLED", 501, "Archive preview is not enabled.");
    }
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "read" });
    if (node.type !== "FILE" || !node.storageKey) {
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
      signal,
    });
  }

  async headShareArchiveEntry(
    ctx: ShareAccessContext,
    nodeId: string,
    entryPath: string,
    signal?: AbortSignal | undefined,
  ): Promise<{ readonly fileName: string; readonly declaredSize: number }> {
    if (!this.archiveInspector) {
      throw new AppError("ARCHIVE_FORMAT_DISABLED", 501, "Archive preview is not enabled.");
    }
    if (!ctx.share.allowDownload) {
      throw new AppError("FORBIDDEN", 403, "Downloading is not allowed for this share link.");
    }
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "read" });
    if (node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    const settings = await this.repos.settings.getAll();
    return this.archiveInspector.headArchiveEntry({
      storageKey: node.storageKey,
      fileSize: node.size,
      entryPath,
      maxExtractBytes: settings.archive_max_extract_bytes,
      rarEnabled: settings.archive_rar_enabled,
      maxRarBytes: settings.archive_rar_max_bytes,
      signal,
    });
  }

  async extractShareArchiveEntry(
    ctx: ShareAccessContext,
    nodeId: string,
    entryPath: string,
    signal?: AbortSignal | undefined,
  ): Promise<ArchiveExtractStreamResult> {
    if (!this.archiveInspector) {
      throw new AppError("ARCHIVE_FORMAT_DISABLED", 501, "Archive preview is not enabled.");
    }
    if (!ctx.share.allowDownload) {
      throw new AppError("FORBIDDEN", 403, "Downloading is not allowed for this share link.");
    }
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "read" });
    if (node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    const settings = await this.repos.settings.getAll();
    const extracted = await this.archiveInspector.extractArchiveEntry({
      storageKey: node.storageKey,
      fileSize: node.size,
      entryPath,
      maxExtractBytes: settings.archive_max_extract_bytes,
      rarEnabled: settings.archive_rar_enabled,
      maxRarBytes: settings.archive_rar_max_bytes,
      signal,
    });

    try {
      const allowed = await this.repos.shares.atomicIncrementDownload(ctx.share.id);
      if (!allowed) {
        throw new AppError(
          "SHARE_DOWNLOAD_LIMIT_REACHED",
          410,
          "This share link has reached its download limit.",
        );
      }
    } catch (err) {
      await extracted.stream.cancel().catch(() => undefined);
      throw err;
    }

    return extracted;
  }

  async streamShareFile(
    ctx: ShareAccessContext,
    nodeId: string,
    params: {
      forceDownload: boolean;
      forceProxy?: boolean | undefined;
      rangeHeader?: string | undefined;
      seekCookieValue?: string | undefined;
      headOnly?: boolean | undefined;
    },
  ): Promise<{
    readonly outcome: StreamContentOutcome;
    readonly seekCookieValue?: string | undefined;
  }> {
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "read" });

    if (node.type !== "FILE" || !node.storageKey) {
      throw new AppError("NODE_NOT_FOUND", 404, "File not found.");
    }

    const disposition = resolveContentDisposition({
      mimeType: node.mimeType,
      fileName: node.name,
      forceDownload: params.forceDownload,
    });

    if (
      !ctx.share.allowDownload &&
      (params.forceDownload || disposition.dispositionType === "attachment")
    ) {
      throw new AppError("FORBIDDEN", 403, "Downloading is not allowed for this share link.");
    }

    // Permit ?proxy=1 on S3 direct-transfer public shares only for bounded in-app previews
    // (Office <= 32 MiB, PDF <= 64 MiB, or small Range probes <= 2 MiB) to prevent egress abuse.
    const parsedProbeRange =
      params.rangeHeader && node.size > 0
        ? parseHttpByteRange(params.rangeHeader, node.size)
        : null;
    const isBoundedRangeProbe =
      parsedProbeRange !== null &&
      parsedProbeRange.end - parsedProbeRange.start + 1 <= MAX_PUBLIC_PROXY_RANGE_BYTES;
    const allowProxyOnS3 =
      Boolean(params.forceProxy) &&
      !params.forceDownload &&
      (node.size <= MAX_PUBLIC_PROXY_FULL_BYTES || isBoundedRangeProbe);

    // Presigned redirect (S3 direct transfer).
    // NEVER mint a presigned GetObject URL on `HEAD`: doing so both bypasses `maxDownloads`
    // (attacker extracts Location and GETs directly from S3) and breaks compliant clients
    // following redirects with `HEAD` (S3 rejects HEAD on a GET-signed URL with 403).
    if (
      !params.headOnly &&
      !allowProxyOnS3 &&
      this.storage.supportsPresignedUrls &&
      this.storage.getPresignedDownloadUrl
    ) {
      const allowed = await this.repos.shares.atomicIncrementDownload(ctx.share.id);
      if (!allowed) {
        throw new AppError(
          "SHARE_DOWNLOAD_LIMIT_REACHED",
          410,
          "This share link has reached its download limit.",
        );
      }

      const url = await this.storage.getPresignedDownloadUrl({
        key: node.storageKey,
        fileName: node.name,
        mimeType: node.mimeType ?? "application/octet-stream",
        inline: !params.forceDownload,
        expiresInSec: 300,
      });
      return {
        outcome: { kind: "redirect", url, headers: { "Cache-Control": "private, no-store" } },
      };
    }

    let fileSize = node.size >= 0 ? node.size : -1;
    let statEtag: string | undefined;
    if (fileSize < 0) {
      const stat = await this.storage.stat(node.storageKey);
      if (!stat) throw new AppError("NODE_NOT_FOUND", 404, "File content is unavailable.");
      fileSize = stat.size;
      statEtag = stat.etag;
    }

    const parsedRange = parseHttpByteRange(params.rangeHeader, fileSize);
    const etag = statEtag ?? computeStrongEtag(["file", node.storageKey, fileSize]);

    if (params.headOnly) {
      if (ctx.share.maxDownloads !== null && ctx.share.downloadCount >= ctx.share.maxDownloads) {
        throw new AppError(
          "SHARE_DOWNLOAD_LIMIT_REACHED",
          410,
          "This share link has reached its download limit.",
        );
      }
      const contentLength = parsedRange ? parsedRange.end - parsedRange.start + 1 : fileSize;
      const headers: Record<string, string> = {
        "Content-Type": disposition.safeContentType,
        "Content-Disposition": disposition.contentDispositionHeader,
        "Accept-Ranges": "bytes",
        "Content-Length": contentLength.toString(),
        "Cache-Control": "private, no-store",
        ETag: etag,
        ...disposition.securityHeaders,
      };
      if (parsedRange) {
        headers["Content-Range"] = `bytes ${parsedRange.start}-${parsedRange.end}/${fileSize}`;
      }
      return {
        outcome: {
          kind: "head",
          status: parsedRange ? 206 : 200,
          headers,
        },
      };
    }

    // Prevent maxDownloads bypass via direct `Range: bytes=1-` requests:
    // uncounted mid-stream seeks (start > 0) require a signed seek cookie issued after
    // a counted initial request for this exact (shareId, nodeId).
    const isAuthorizedMidStreamSeek =
      parsedRange !== null &&
      parsedRange.start > 0 &&
      verifyShareSeekCookie(params.seekCookieValue, ctx.share.id, node.id, this.appSecret);

    let issuedSeekCookie: string | undefined;
    if (!isAuthorizedMidStreamSeek) {
      const allowed = await this.repos.shares.atomicIncrementDownload(ctx.share.id);
      if (!allowed) {
        throw new AppError(
          "SHARE_DOWNLOAD_LIMIT_REACHED",
          410,
          "This share link has reached its download limit.",
        );
      }
      issuedSeekCookie = signShareSeekCookie(ctx.share.id, node.id, this.appSecret);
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
        outcome: { kind: "stream", status: 206, stream: streamResult.stream, headers },
        seekCookieValue: issuedSeekCookie,
      };
    }
    return {
      outcome: { kind: "stream", status: 200, stream: streamResult.stream, headers },
      seekCookieValue: issuedSeekCookie,
    };
  }

  async streamShareThumbnail(
    ctx: ShareAccessContext,
    nodeId: string,
    ifNoneMatch?: string | undefined,
    requestedVersion?: string | undefined,
    headOnly?: boolean | undefined,
  ): Promise<StreamContentOutcome> {
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "read" });

    if (!node.thumbnailKey || node.thumbnailStatus !== "READY") {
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
    if (!outcome) throw new AppError("NODE_NOT_FOUND", 404, "Thumbnail not available.");
    return outcome;
  }

  async createGuestFolder(
    ctx: ShareAccessContext,
    rawName: string,
    parentId?: string | null,
  ): Promise<NodeDto> {
    if (ctx.rootNode.type !== "FOLDER") {
      throw new AppError("FORBIDDEN", 403, "Cannot create folders inside a single-file share.");
    }

    const sanitized = sanitizeNodeName(rawName);
    if (!sanitized.ok) throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);

    let targetParent = ctx.rootNode;
    if (parentId && parentId !== ctx.rootNode.id) {
      const candidate = await this.repos.nodes.findById(parentId);
      if (!candidate) {
        throw new AppError(
          "NODE_OUT_OF_SHARE_SCOPE",
          403,
          "The destination folder is outside the shared scope.",
        );
      }
      this.assertWithinScope({ targetNode: candidate, rootNode: ctx.rootNode, operation: "read" });
      if (candidate.type !== "FOLDER") {
        throw new AppError("NODE_NOT_FOUND", 404, "Destination folder not found.");
      }
      targetParent = candidate;
    }

    if (getPathDepth(targetParent.path) + 1 > MAX_FOLDER_DEPTH) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
      );
    }

    const folderId = Bun.randomUUIDv7();
    const outcome = await this.repos.nodes.createFolderAtomic({
      id: folderId,
      ownerId: ctx.rootNode.ownerId,
      parentId: targetParent.id,
      name: sanitized.name,
      scopeRootId: ctx.rootNode.id,
    });
    if (!outcome.ok) {
      if (outcome.reason === "OUT_OF_SHARE_SCOPE") {
        throw new AppError(
          "NODE_OUT_OF_SHARE_SCOPE",
          403,
          "The destination folder is outside the shared scope.",
        );
      }
      if (outcome.reason === "PARENT_NOT_FOUND") {
        throw new AppError("NODE_NOT_FOUND", 404, "Destination folder not found.");
      }
      if (outcome.reason === "MAX_DEPTH_EXCEEDED") {
        throw new AppError(
          "VALIDATION_ERROR",
          400,
          `Maximum folder nesting depth of ${MAX_FOLDER_DEPTH} exceeded.`,
        );
      }
      throw new AppError("NAME_CONFLICT", 409, `An item named "${sanitized.name}" already exists.`);
    }
    return toNodeDto(outcome.node);
  }

  async renameGuestNode(
    ctx: ShareAccessContext,
    nodeId: string,
    rawName: string,
  ): Promise<NodeDto> {
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "rename" });

    const effectiveName =
      node.type === "FILE" ? preserveFileExtension(node.name, rawName) : rawName;
    const sanitized = sanitizeNodeName(effectiveName);
    if (!sanitized.ok) throw new AppError("VALIDATION_ERROR", 400, sanitized.reason);

    const outcome = await this.repos.nodes.renameNodeAtomic({
      ownerId: ctx.rootNode.ownerId,
      nodeId,
      newName: sanitized.name,
      scopeRootId: ctx.rootNode.id,
    });
    if (!outcome.ok) {
      if (outcome.reason === "SHARE_ROOT_IMMUTABLE") {
        throw new AppError(
          "SHARE_ROOT_IMMUTABLE",
          403,
          "The shared root item cannot be renamed by guests.",
        );
      }
      if (outcome.reason === "OUT_OF_SHARE_SCOPE") {
        throw new AppError(
          "NODE_OUT_OF_SHARE_SCOPE",
          403,
          "The requested item is outside the shared scope.",
        );
      }
      if (outcome.reason === "NAME_CONFLICT") {
        throw new AppError(
          "NAME_CONFLICT",
          409,
          `An item named "${sanitized.name}" already exists.`,
        );
      }
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }
    return toNodeDto(outcome.node);
  }

  async deleteGuestNode(ctx: ShareAccessContext, nodeId: string): Promise<void> {
    const node = await this.repos.nodes.findById(nodeId);
    if (!node || node.deletedAt !== null) {
      throw new AppError("NODE_NOT_FOUND", 404, "Item not found.");
    }
    this.assertWithinScope({ targetNode: node, rootNode: ctx.rootNode, operation: "delete" });

    const trashedCount = await this.repos.nodes.trashSubtrees({
      ownerId: ctx.rootNode.ownerId,
      nodeIds: [nodeId],
      rootPaths: [node.path],
      scopeRootId: ctx.rootNode.id,
    });
    if (trashedCount === 0) {
      throw new AppError(
        "NODE_OUT_OF_SHARE_SCOPE",
        403,
        "Item is no longer within the shared scope.",
      );
    }

    // Abort any active uploads targeting the trashed folder or nested shares inside it.
    const trashed = await this.repos.nodes.findByIdForOwner(ctx.rootNode.ownerId, nodeId);
    if (trashed && trashed.deletedAt !== null) {
      const abortedUploads = await this.repos.uploadSessions.claimActiveForNodeSubtrees(
        ctx.rootNode.ownerId,
        [trashed.path],
        { onlyTrashed: true },
      );
      for (const upload of abortedUploads) {
        if (!upload.providerUploadId) continue;
        await this.storage
          .abortMultipartUpload({
            key: upload.storageKey,
            providerUploadId: upload.providerUploadId,
          })
          .catch(() => undefined);
      }
    }
  }
}
