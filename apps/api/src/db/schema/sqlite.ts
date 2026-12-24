import type {
  InviteType,
  NodeType,
  SharePermission,
  ThumbnailStatus,
  UploadSessionStatus,
  UserRole,
} from "@vexel/shared";
import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { SystemSettingKey } from "./types";

export const usersSqlite = sqliteTable(
  "users",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<UserRole>().default("USER").notNull(),
    isActive: integer("is_active", { mode: "boolean" }).default(true).notNull(),
    /** Quota in bytes; -1 denotes unlimited quota. */
    storageQuota: integer("storage_quota").notNull(),
    /** Current bytes stored; updated atomically via conditional SQL checks. */
    storageUsed: integer("storage_used").default(0).notNull(),
    createdAt: integer("created_at")
      .$defaultFn(() => Date.now())
      .notNull(),
    updatedAt: integer("updated_at")
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

export const sessionsSqlite = sqliteTable(
  "sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    userId: text("user_id")
      .references(() => usersSqlite.id, { onDelete: "cascade" })
      .notNull(),
    /** SHA-256 hex digest of the raw 32-byte cookie token. */
    tokenHash: text("token_hash").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at")
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_unique").on(t.tokenHash),
    index("idx_sessions_user_id").on(t.userId),
    index("idx_sessions_expires_at").on(t.expiresAt),
  ],
);

export const nodesSqlite = sqliteTable(
  "nodes",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    ownerId: text("owner_id")
      .references(() => usersSqlite.id, { onDelete: "cascade" })
      .notNull(),
    parentId: text("parent_id").references((): AnySQLiteColumn => nodesSqlite.id, {
      onDelete: "cascade",
    }),
    type: text("type").$type<NodeType>().notNull(),
    name: text("name").notNull(),
    /** NFC-normalized Unicode case-folded sibling key for dialect-identical uniqueness. */
    nameLower: text("name_lower").default("").notNull(),
    /** Slash-delimited Materialized Path: `/<ancestor_id>/<node_id>/`. */
    path: text("path").notNull(),
    size: integer("size").default(0).notNull(),
    mimeType: text("mime_type"),
    storageKey: text("storage_key"),
    thumbnailKey: text("thumbnail_key"),
    thumbnailStatus: text("thumbnail_status").$type<ThumbnailStatus>().default("NONE").notNull(),
    thumbnailLockedUntil: integer("thumbnail_locked_until"),
    thumbnailAttempts: integer("thumbnail_attempts").default(0).notNull(),
    checksumSha256: text("checksum_sha256"),
    isStarred: integer("is_starred", { mode: "boolean" }).default(false).notNull(),
    deletedAt: integer("deleted_at"),
    createdAt: integer("created_at")
      .$defaultFn(() => Date.now())
      .notNull(),
    updatedAt: integer("updated_at")
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    index("idx_nodes_owner_parent_deleted").on(t.ownerId, t.parentId, t.deletedAt),
    uniqueIndex("uq_nodes_active_sibling")
      .on(t.ownerId, t.parentId, t.nameLower)
      .where(sql`${t.deletedAt} IS NULL AND ${t.parentId} IS NOT NULL`),
    uniqueIndex("uq_nodes_active_root_sibling")
      .on(t.ownerId, t.nameLower)
      .where(sql`${t.deletedAt} IS NULL AND ${t.parentId} IS NULL`),
    index("idx_nodes_owner_path").on(t.ownerId, t.path),
    index("idx_nodes_owner_name").on(t.ownerId, t.name),
    index("idx_nodes_parent_id").on(t.parentId),
    index("idx_nodes_owner_starred")
      .on(t.ownerId)
      .where(sql`${t.isStarred} = 1 AND ${t.deletedAt} IS NULL`),
    index("idx_nodes_deleted_at").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`),
    index("idx_nodes_owner_deleted")
      .on(t.ownerId, t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL`),
    index("idx_nodes_file_created_at").on(t.createdAt).where(sql`${t.type} = 'FILE'`),
    index("idx_nodes_pending_thumbnails")
      .on(t.createdAt, t.id)
      .where(
        sql`${t.type} = 'FILE' AND ${t.thumbnailStatus} = 'PENDING' AND ${t.deletedAt} IS NULL`,
      ),
    index("idx_nodes_processing_thumbnails")
      .on(t.thumbnailLockedUntil)
      .where(
        sql`${t.type} = 'FILE' AND ${t.thumbnailStatus} = 'PROCESSING' AND ${t.deletedAt} IS NULL`,
      ),
  ],
);

export const sharesSqlite = sqliteTable(
  "shares",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    token: text("token").notNull(),
    nodeId: text("node_id")
      .references(() => nodesSqlite.id, { onDelete: "cascade" })
      .notNull(),
    createdBy: text("created_by")
      .references(() => usersSqlite.id, { onDelete: "cascade" })
      .notNull(),
    permission: text("permission").$type<SharePermission>().default("VIEWER").notNull(),
    passwordHash: text("password_hash"),
    expiresAt: integer("expires_at"),
    allowDownload: integer("allow_download", { mode: "boolean" }).default(true).notNull(),
    downloadCount: integer("download_count").default(0).notNull(),
    maxDownloads: integer("max_downloads"),
    createdAt: integer("created_at")
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    uniqueIndex("shares_token_unique").on(t.token),
    index("idx_shares_node_id").on(t.nodeId),
    index("idx_shares_created_by").on(t.createdBy),
    index("idx_shares_created_by_node_id").on(t.createdBy, t.nodeId),
  ],
);

export const uploadSessionsSqlite = sqliteTable(
  "upload_sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    ownerId: text("owner_id")
      .references(() => usersSqlite.id, { onDelete: "cascade" })
      .notNull(),
    parentId: text("parent_id"),
    shareId: text("share_id").references(() => sharesSqlite.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    totalSize: integer("total_size").notNull(),
    chunkSize: integer("chunk_size").notNull(),
    totalParts: integer("total_parts").notNull(),
    /** JSON-serialized UploadedPartRecord[] array. */
    uploadedPartsJson: text("uploaded_parts_json").default("[]").notNull(),
    storageKey: text("storage_key").notNull(),
    providerUploadId: text("provider_upload_id"),
    status: text("status").$type<UploadSessionStatus>().default("ACTIVE").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at")
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    index("idx_upload_sessions_owner_id").on(t.ownerId),
    index("idx_upload_sessions_share_id").on(t.shareId),
    index("idx_upload_sessions_active_expires").on(t.expiresAt).where(sql`${t.status} = 'ACTIVE'`),
    index("idx_upload_sessions_expires_at").on(t.expiresAt),
  ],
);

export const systemSettingsSqlite = sqliteTable("system_settings", {
  key: text("key").$type<SystemSettingKey>().primaryKey().notNull(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at")
    .$defaultFn(() => Date.now())
    .notNull(),
});

export const invitesSqlite = sqliteTable(
  "invites",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    tokenHash: text("token_hash").notNull(),
    type: text("type").$type<InviteType>().notNull(),
    targetUserId: text("target_user_id").references(() => usersSqlite.id, {
      onDelete: "cascade",
    }),
    createdBy: text("created_by")
      .references(() => usersSqlite.id, { onDelete: "cascade" })
      .notNull(),
    maxUses: integer("max_uses").default(1).notNull(),
    usedCount: integer("used_count").default(0).notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at")
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    uniqueIndex("invites_token_hash_unique").on(t.tokenHash),
    index("idx_invites_created_by").on(t.createdBy),
    index("idx_invites_target_user_id").on(t.targetUserId),
    index("idx_invites_expires_at").on(t.expiresAt),
  ],
);

export const jobLocksSqlite = sqliteTable("job_locks", {
  jobName: text("job_name").primaryKey().notNull(),
  lockedBy: text("locked_by").notNull(),
  lockedUntil: integer("locked_until").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const rateLimitBucketsSqlite = sqliteTable(
  "rate_limit_buckets",
  {
    bucketKey: text("bucket_key").primaryKey().notNull(),
    count: integer("count").notNull(),
    windowStart: integer("window_start").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("idx_rate_limit_buckets_expires_at").on(t.expiresAt)],
);
