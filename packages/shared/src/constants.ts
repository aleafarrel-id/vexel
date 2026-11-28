export const USER_ROLES = ["ADMIN", "USER"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const NODE_TYPES = ["FOLDER", "FILE"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const SHARE_PERMISSIONS = ["VIEWER", "EDITOR"] as const;
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

export const REGISTRATION_MODES = ["OPEN", "INVITE_ONLY", "CLOSED"] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];

export const THUMBNAIL_STATUSES = ["NONE", "PENDING", "READY", "FAILED"] as const;
export type ThumbnailStatus = (typeof THUMBNAIL_STATUSES)[number];

export const UPLOAD_SESSION_STATUSES = ["ACTIVE", "COMPLETED", "ABORTED"] as const;
export type UploadSessionStatus = (typeof UPLOAD_SESSION_STATUSES)[number];

export const INVITE_TYPES = ["REGISTRATION_INVITE", "PASSWORD_RESET"] as const;
export type InviteType = (typeof INVITE_TYPES)[number];

export const NODE_SORT_FIELDS = ["name", "size", "updatedAt"] as const;
export type NodeSortField = (typeof NODE_SORT_FIELDS)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export const MAX_NODE_NAME_LENGTH = 255;
export const MIN_S3_PART_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_USER_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const DEFAULT_MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB
export const UNLIMITED_QUOTA = -1;
