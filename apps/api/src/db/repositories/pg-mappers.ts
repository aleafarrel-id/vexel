import type {
  invitesPg,
  nodesPg,
  sessionsPg,
  sharesPg,
  uploadSessionsPg,
  usersPg,
} from "../schema/pg";
import type {
  InviteRow,
  NodeRow,
  SessionRow,
  ShareRow,
  UploadSessionRow,
  UserRow,
} from "../schema/types";

export function toPgDate(ms: number): Date {
  return new Date(ms);
}

export function toPgNullableDate(ms: number | null | undefined): Date | null {
  return ms === null || ms === undefined ? null : new Date(ms);
}

export function mapPgUserRow(row: typeof usersPg.$inferSelect): UserRow {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.passwordHash,
    role: row.role,
    isActive: row.isActive,
    storageQuota: row.storageQuota,
    storageUsed: row.storageUsed,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

export function mapPgSessionRow(row: typeof sessionsPg.$inferSelect): SessionRow {
  return {
    id: row.id,
    userId: row.userId,
    tokenHash: row.tokenHash,
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    expiresAt: row.expiresAt.getTime(),
    createdAt: row.createdAt.getTime(),
  };
}

export function mapPgNodeRow(row: typeof nodesPg.$inferSelect): NodeRow {
  return {
    id: row.id,
    ownerId: row.ownerId,
    parentId: row.parentId,
    type: row.type,
    name: row.name,
    path: row.path,
    size: row.size,
    mimeType: row.mimeType,
    storageKey: row.storageKey,
    thumbnailKey: row.thumbnailKey,
    thumbnailStatus: row.thumbnailStatus,
    thumbnailLockedUntil: row.thumbnailLockedUntil ?? null,
    thumbnailAttempts: row.thumbnailAttempts,
    checksumSha256: row.checksumSha256,
    isStarred: row.isStarred,
    deletedAt: row.deletedAt ? row.deletedAt.getTime() : null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

export function mapPgShareRow(row: typeof sharesPg.$inferSelect): ShareRow {
  return {
    id: row.id,
    token: row.token,
    nodeId: row.nodeId,
    createdBy: row.createdBy,
    permission: row.permission,
    passwordHash: row.passwordHash,
    expiresAt: row.expiresAt ? row.expiresAt.getTime() : null,
    allowDownload: row.allowDownload,
    downloadCount: row.downloadCount,
    maxDownloads: row.maxDownloads,
    createdAt: row.createdAt.getTime(),
  };
}

export function mapPgUploadSessionRow(row: typeof uploadSessionsPg.$inferSelect): UploadSessionRow {
  return {
    id: row.id,
    ownerId: row.ownerId,
    parentId: row.parentId,
    shareId: row.shareId,
    fileName: row.fileName,
    mimeType: row.mimeType,
    totalSize: row.totalSize,
    chunkSize: row.chunkSize,
    totalParts: row.totalParts,
    uploadedPartsJson: JSON.stringify(row.uploadedParts ?? []),
    storageKey: row.storageKey,
    providerUploadId: row.providerUploadId,
    status: row.status,
    expiresAt: row.expiresAt.getTime(),
    createdAt: row.createdAt.getTime(),
  };
}

export function mapPgInviteRow(row: typeof invitesPg.$inferSelect): InviteRow {
  return {
    id: row.id,
    tokenHash: row.tokenHash,
    type: row.type,
    targetUserId: row.targetUserId,
    createdBy: row.createdBy,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    expiresAt: row.expiresAt.getTime(),
    createdAt: row.createdAt.getTime(),
  };
}
