export const USER_ROLES = ["ADMIN", "USER"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const NODE_TYPES = ["FOLDER", "FILE"] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const SHARE_PERMISSIONS = ["VIEWER", "EDITOR"] as const;
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

export const REGISTRATION_MODES = ["OPEN", "INVITE_ONLY", "CLOSED"] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];

export const THUMBNAIL_STATUSES = ["NONE", "PENDING", "PROCESSING", "READY", "FAILED"] as const;
export type ThumbnailStatus = (typeof THUMBNAIL_STATUSES)[number];

export const UPLOAD_SESSION_STATUSES = ["ACTIVE", "COMPLETED", "ABORTED"] as const;
export type UploadSessionStatus = (typeof UPLOAD_SESSION_STATUSES)[number];

export const INVITE_TYPES = ["REGISTRATION_INVITE", "PASSWORD_RESET"] as const;
export type InviteType = (typeof INVITE_TYPES)[number];

export const NODE_SORT_FIELDS = ["name", "size", "updatedAt"] as const;
export type NodeSortField = (typeof NODE_SORT_FIELDS)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export const UUID_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const MAX_NODE_NAME_LENGTH = 255;
/** Maximum allowed folder nesting depth in Materialized Path (prevents path-length & ReDoS/depth bombs). */
export const MAX_FOLDER_DEPTH = 50;
export const MIN_S3_PART_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_USER_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const DEFAULT_MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB
export const UNLIMITED_QUOTA = -1;

/** Returns the nesting depth of a Materialized Path (`"/"` -> 0, `"/a/"` -> 1, `"/a/b/"` -> 2). */
export function getPathDepth(materializedPath: string): number {
  let depth = 0;
  for (const segment of materializedPath.split("/")) {
    if (segment.length > 0) depth += 1;
  }
  return depth;
}
