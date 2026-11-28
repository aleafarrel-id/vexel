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
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { SystemSettingKey } from "./types";

export const usersPg = pgTable(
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
    isActive: boolean("is_active").default(true).notNull(),
    /** Quota in bytes; -1 denotes unlimited quota. */
    storageQuota: bigint("storage_quota", { mode: "number" }).notNull(),
    /** Current bytes stored; updated atomically via conditional SQL checks. */
    storageUsed: bigint("storage_used", { mode: "number" }).default(0).notNull(),
    createdAt: bigint("created_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
    updatedAt: bigint("updated_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
).enableRLS();

export const sessionsPg = pgTable(
  "sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    userId: text("user_id")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    /** SHA-256 hex digest of the raw 32-byte cookie token. */
    tokenHash: text("token_hash").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    createdAt: bigint("created_at", { mode: "number" })
      .$defaultFn(() => Date.now())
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
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    ownerId: text("owner_id")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    parentId: text("parent_id").references((): AnyPgColumn => nodesPg.id, {
      onDelete: "cascade",
    }),
    type: text("type").$type<NodeType>().notNull(),
    name: text("name").notNull(),
    /** Slash-delimited Materialized Path: `/<ancestor_id>/<node_id>/`. */
    path: text("path").notNull(),
    size: bigint("size", { mode: "number" }).default(0).notNull(),
    mimeType: text("mime_type"),
    storageKey: text("storage_key"),
    thumbnailKey: text("thumbnail_key"),
    thumbnailStatus: text("thumbnail_status").$type<ThumbnailStatus>().default("NONE").notNull(),
    checksumSha256: text("checksum_sha256"),
    isStarred: boolean("is_starred").default(false).notNull(),
    deletedAt: bigint("deleted_at", { mode: "number" }),
    createdAt: bigint("created_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
    updatedAt: bigint("updated_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    index("idx_nodes_owner_parent_deleted").on(t.ownerId, t.parentId, t.deletedAt),
    index("idx_nodes_owner_path").on(t.ownerId, t.path),
    /** Enables B-tree index prefix scans (`path LIKE '/uuid/%'`) under non-C UTF-8 locales. */
    index("idx_nodes_owner_path_pattern").on(t.ownerId, t.path.op("text_pattern_ops")),
    index("idx_nodes_owner_name").on(t.ownerId, t.name),
    index("idx_nodes_parent_id").on(t.parentId),
    index("idx_nodes_owner_starred")
      .on(t.ownerId)
      .where(sql`${t.isStarred} = true AND ${t.deletedAt} IS NULL`),
    index("idx_nodes_deleted_at").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`),
  ],
).enableRLS();

export const sharesPg = pgTable(
  "shares",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    token: text("token").notNull(),
    nodeId: text("node_id")
      .references(() => nodesPg.id, { onDelete: "cascade" })
      .notNull(),
    createdBy: text("created_by")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    permission: text("permission").$type<SharePermission>().default("VIEWER").notNull(),
    passwordHash: text("password_hash"),
    expiresAt: bigint("expires_at", { mode: "number" }),
    allowDownload: boolean("allow_download").default(true).notNull(),
    downloadCount: integer("download_count").default(0).notNull(),
    maxDownloads: integer("max_downloads"),
    createdAt: bigint("created_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    uniqueIndex("shares_token_unique").on(t.token),
    index("idx_shares_node_id").on(t.nodeId),
    index("idx_shares_created_by").on(t.createdBy),
  ],
).enableRLS();

export const uploadSessionsPg = pgTable(
  "upload_sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    ownerId: text("owner_id")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    parentId: text("parent_id"),
    shareId: text("share_id").references(() => sharesPg.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    totalSize: bigint("total_size", { mode: "number" }).notNull(),
    chunkSize: integer("chunk_size").notNull(),
    totalParts: integer("total_parts").notNull(),
    /** JSON-serialized UploadedPartRecord[] array. */
    uploadedPartsJson: text("uploaded_parts_json").default("[]").notNull(),
    storageKey: text("storage_key").notNull(),
    providerUploadId: text("provider_upload_id"),
    status: text("status").$type<UploadSessionStatus>().default("ACTIVE").notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    createdAt: bigint("created_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    index("idx_upload_sessions_owner_id").on(t.ownerId),
    index("idx_upload_sessions_share_id").on(t.shareId),
    index("idx_upload_sessions_active_expires").on(t.expiresAt).where(sql`${t.status} = 'ACTIVE'`),
  ],
).enableRLS();

export const systemSettingsPg = pgTable("system_settings", {
  key: text("key").$type<SystemSettingKey>().primaryKey().notNull(),
  value: text("value").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" })
    .$defaultFn(() => Date.now())
    .notNull(),
}).enableRLS();

export const invitesPg = pgTable(
  "invites",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7())
      .notNull(),
    tokenHash: text("token_hash").notNull(),
    type: text("type").$type<InviteType>().notNull(),
    targetUserId: text("target_user_id").references(() => usersPg.id, {
      onDelete: "cascade",
    }),
    createdBy: text("created_by")
      .references(() => usersPg.id, { onDelete: "cascade" })
      .notNull(),
    maxUses: integer("max_uses").default(1).notNull(),
    usedCount: integer("used_count").default(0).notNull(),
    expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
    createdAt: bigint("created_at", { mode: "number" })
      .$defaultFn(() => Date.now())
      .notNull(),
  },
  (t) => [
    uniqueIndex("invites_token_hash_unique").on(t.tokenHash),
    index("idx_invites_created_by").on(t.createdBy),
    index("idx_invites_target_user_id").on(t.targetUserId),
  ],
).enableRLS();
