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
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { SystemSettingKey, UploadedPartRecord } from "./types";

export const usersPg = pgTable(
  "users",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<UserRole>().default("USER").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    /** Quota in bytes; -1 denotes unlimited quota. */
    storageQuota: bigint("storage_quota", { mode: "number" }).notNull(),
    /** Current bytes stored; updated atomically via conditional SQL checks. */
    storageUsed: bigint("storage_used", { mode: "number" }).default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email),
    check("chk_users_role", sql`${t.role} IN ('ADMIN', 'USER')`),
    check("chk_users_storage_quota", sql`${t.storageQuota} >= -1`),
    check("chk_users_storage_used", sql`${t.storageUsed} >= 0`),
  ],
).enableRLS();

export const sessionsPg = pgTable(
  "sessions",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    userId: uuid("user_id")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    /** SHA-256 hex digest of the raw 32-byte cookie token. */
    tokenHash: text("token_hash").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_unique").on(t.tokenHash),
    index("idx_sessions_user_id").on(t.userId),
    index("idx_sessions_expires_at").on(t.expiresAt),
  ],
).enableRLS();

export const nodesPg = pgTable(
  "nodes",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    ownerId: uuid("owner_id")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => nodesPg.id, {
      onDelete: "cascade",
    }),
    type: text("type").$type<NodeType>().notNull(),
    name: text("name").notNull(),
    /** NFC-normalized Unicode case-folded sibling key for dialect-identical uniqueness. */
    nameLower: text("name_lower").default("").notNull(),
    /** Slash-delimited Materialized Path: `/<ancestor_uuid>/<node_uuid>/`. */
    path: text("path").notNull(),
    size: bigint("size", { mode: "number" }).default(0).notNull(),
    mimeType: text("mime_type"),
    storageKey: text("storage_key"),
    thumbnailKey: text("thumbnail_key"),
    thumbnailStatus: text("thumbnail_status").$type<ThumbnailStatus>().default("NONE").notNull(),
    thumbnailLockedUntil: bigint("thumbnail_locked_until", { mode: "number" }),
    thumbnailAttempts: integer("thumbnail_attempts").default(0).notNull(),
    checksumSha256: text("checksum_sha256"),
    isStarred: boolean("is_starred").default(false).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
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
    /** Enables B-tree index prefix scans (`path LIKE '/uuid/%'`) under non-C UTF-8 locales. */
    index("idx_nodes_owner_path_pattern").on(t.ownerId, t.path.op("text_pattern_ops")),
    index("idx_nodes_owner_name").on(t.ownerId, t.name),
    index("idx_nodes_parent_id").on(t.parentId),
    index("idx_nodes_owner_starred")
      .on(t.ownerId)
      .where(sql`${t.isStarred} = true AND ${t.deletedAt} IS NULL`),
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
    check("chk_nodes_type", sql`${t.type} IN ('FILE', 'FOLDER')`),
    check("chk_nodes_size", sql`${t.size} >= 0`),
    check(
      "chk_nodes_thumbnail_status",
      sql`${t.thumbnailStatus} IN ('NONE', 'PENDING', 'PROCESSING', 'READY', 'FAILED')`,
    ),
  ],
).enableRLS();

export const sharesPg = pgTable(
  "shares",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    token: text("token").notNull(),
    nodeId: uuid("node_id")
      .references(() => nodesPg.id, { onDelete: "cascade" })
      .notNull(),
    createdBy: uuid("created_by")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    permission: text("permission").$type<SharePermission>().default("VIEWER").notNull(),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    allowDownload: boolean("allow_download").default(true).notNull(),
    downloadCount: integer("download_count").default(0).notNull(),
    maxDownloads: integer("max_downloads"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("shares_token_unique").on(t.token),
    index("idx_shares_node_id").on(t.nodeId),
    index("idx_shares_created_by").on(t.createdBy),
    index("idx_shares_created_by_node_id").on(t.createdBy, t.nodeId),
    check("chk_shares_permission", sql`${t.permission} IN ('VIEWER', 'EDITOR')`),
    check("chk_shares_download_count", sql`${t.downloadCount} >= 0`),
    check("chk_shares_max_downloads", sql`${t.maxDownloads} IS NULL OR ${t.maxDownloads} > 0`),
  ],
).enableRLS();

export const uploadSessionsPg = pgTable(
  "upload_sessions",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    ownerId: uuid("owner_id")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    parentId: uuid("parent_id"),
    shareId: uuid("share_id").references(() => sharesPg.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    totalSize: bigint("total_size", { mode: "number" }).notNull(),
    chunkSize: integer("chunk_size").notNull(),
    totalParts: integer("total_parts").notNull(),
    /** Native JSONB array of UploadedPartRecord objects. */
    uploadedParts: jsonb("uploaded_parts")
      .$type<UploadedPartRecord[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    storageKey: text("storage_key").notNull(),
    providerUploadId: text("provider_upload_id"),
    status: text("status").$type<UploadSessionStatus>().default("ACTIVE").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (t) => [
    index("idx_upload_sessions_owner_id").on(t.ownerId),
    index("idx_upload_sessions_share_id").on(t.shareId),
    index("idx_upload_sessions_active_expires").on(t.expiresAt).where(sql`${t.status} = 'ACTIVE'`),
    index("idx_upload_sessions_expires_at").on(t.expiresAt),
    check("chk_upload_sessions_status", sql`${t.status} IN ('ACTIVE', 'COMPLETED', 'ABORTED')`),
    check(
      "chk_upload_sessions_dimensions",
      sql`${t.totalSize} > 0 AND ${t.chunkSize} > 0 AND ${t.totalParts} > 0`,
    ),
  ],
).enableRLS();

export const systemSettingsPg = pgTable("system_settings", {
  key: text("key").$type<SystemSettingKey>().primaryKey().notNull(),
  /** Native JSONB typed setting value. */
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .$defaultFn(() => new Date())
    .notNull(),
}).enableRLS();

export const invitesPg = pgTable(
  "invites",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    tokenHash: text("token_hash").notNull(),
    type: text("type").$type<InviteType>().notNull(),
    targetUserId: uuid("target_user_id").references(() => usersPg.id, {
      onDelete: "cascade",
    }),
    createdBy: uuid("created_by")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    maxUses: integer("max_uses").default(1).notNull(),
    usedCount: integer("used_count").default(0).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("invites_token_hash_unique").on(t.tokenHash),
    index("idx_invites_created_by").on(t.createdBy),
    index("idx_invites_target_user_id").on(t.targetUserId),
    index("idx_invites_expires_at").on(t.expiresAt),
    check("chk_invites_type", sql`${t.type} IN ('REGISTRATION_INVITE', 'PASSWORD_RESET')`),
    check("chk_invites_uses", sql`${t.maxUses} > 0 AND ${t.usedCount} >= 0`),
  ],
).enableRLS();

export const jobLocksPg = pgTable("job_locks", {
  jobName: text("job_name").primaryKey().notNull(),
  lockedBy: text("locked_by").notNull(),
  lockedUntil: bigint("locked_until", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}).enableRLS();

export const rateLimitBucketsPg = pgTable(
  "rate_limit_buckets",
  {
    bucketKey: text("bucket_key").primaryKey().notNull(),
    count: integer("count").notNull(),
    windowStart: bigint("window_start", { mode: "number" }).notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
  },
  (t) => [
    index("idx_rate_limit_buckets_expires_at").on(t.expiresAt),
    check("chk_rate_limit_buckets_count", sql`${t.count} >= 0`),
  ],
).enableRLS();
