import type {
  InviteType,
  NodeType,
  RegistrationMode,
  SharePermission,
  ThumbnailStatus,
  UploadSessionStatus,
  UserRole,
} from "@vexel/shared";

export interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly isActive: boolean;
  readonly storageQuota: number;
  readonly storageUsed: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NewUserInput {
  readonly id?: string;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly isActive?: boolean;
  readonly storageQuota: number;
  readonly storageUsed?: number;
  readonly createdAt?: number;
  readonly updatedAt?: number;
}

export interface SessionRow {
  readonly id: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly expiresAt: number;
  readonly createdAt: number;
}

export interface NewSessionInput {
  readonly id?: string;
  readonly userId: string;
  readonly tokenHash: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
  readonly expiresAt: number;
  readonly createdAt?: number;
}

export interface NodeRow {
  readonly id: string;
  readonly ownerId: string;
  readonly parentId: string | null;
  readonly type: NodeType;
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly mimeType: string | null;
  readonly storageKey: string | null;
  readonly thumbnailKey: string | null;
  readonly thumbnailStatus: ThumbnailStatus;
  readonly thumbnailLockedUntil: number | null;
  readonly thumbnailAttempts: number;
  readonly checksumSha256: string | null;
  readonly isStarred: boolean;
  readonly deletedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NewNodeInput {
  readonly id: string;
  readonly ownerId: string;
  readonly parentId: string | null;
  readonly type: NodeType;
  readonly name: string;
  readonly path: string;
  readonly size?: number;
  readonly mimeType?: string | null;
  readonly storageKey?: string | null;
  readonly thumbnailKey?: string | null;
  readonly thumbnailStatus?: ThumbnailStatus;
  readonly checksumSha256?: string | null;
  readonly isStarred?: boolean;
  readonly deletedAt?: number | null;
  readonly createdAt?: number;
  readonly updatedAt?: number;
}

export interface ShareRow {
  readonly id: string;
  readonly token: string;
  readonly nodeId: string;
  readonly createdBy: string;
  readonly permission: SharePermission;
  readonly passwordHash: string | null;
  readonly expiresAt: number | null;
  readonly allowDownload: boolean;
  readonly downloadCount: number;
  readonly maxDownloads: number | null;
  readonly createdAt: number;
}

export interface UploadedPartRecord {
  readonly partNumber: number;
  readonly etag: string;
  readonly size: number;
}

export interface UploadSessionRow {
  readonly id: string;
  readonly ownerId: string;
  readonly parentId: string | null;
  readonly shareId: string | null;
  readonly fileName: string;
  readonly mimeType: string;
  readonly totalSize: number;
  readonly chunkSize: number;
  readonly totalParts: number;
  readonly uploadedPartsJson: string;
  readonly storageKey: string;
  readonly providerUploadId: string | null;
  readonly status: UploadSessionStatus;
  readonly expiresAt: number;
  readonly createdAt: number;
}

export interface SystemSettingsMap {
  readonly setup_completed: boolean;
  readonly instance_name: string;
  readonly registration_mode: RegistrationMode;
  readonly default_quota_bytes: number;
  readonly max_file_size_bytes: number;
  readonly storage_plan_bytes: number;
  readonly archive_max_extract_bytes: number;
  readonly archive_rar_enabled: boolean;
  readonly archive_rar_max_bytes: number;
}

export type SystemSettingKey = keyof SystemSettingsMap;

export interface InviteRow {
  readonly id: string;
  readonly tokenHash: string;
  readonly type: InviteType;
  readonly targetUserId: string | null;
  readonly createdBy: string;
  readonly maxUses: number;
  readonly usedCount: number;
  readonly expiresAt: number;
  readonly createdAt: number;
}

export interface NewInviteInput {
  readonly id?: string;
  readonly tokenHash: string;
  readonly type: InviteType;
  readonly targetUserId?: string | null;
  readonly createdBy: string;
  readonly maxUses?: number;
  readonly expiresAt: number;
  readonly createdAt?: number;
}

export interface JobLockRow {
  readonly jobName: string;
  readonly lockedBy: string;
  readonly lockedUntil: number;
  readonly updatedAt: number;
}
