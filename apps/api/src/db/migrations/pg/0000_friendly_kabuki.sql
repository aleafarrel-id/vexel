CREATE TABLE "invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"type" text NOT NULL,
	"target_user_id" uuid,
	"created_by" uuid NOT NULL,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_invites_type" CHECK ("invites"."type" IN ('REGISTRATION_INVITE', 'PASSWORD_RESET')),
	CONSTRAINT "chk_invites_uses" CHECK ("invites"."max_uses" > 0 AND "invites"."used_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "nodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"parent_id" uuid,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"size" bigint DEFAULT 0 NOT NULL,
	"mime_type" text,
	"storage_key" text,
	"thumbnail_key" text,
	"thumbnail_status" text DEFAULT 'NONE' NOT NULL,
	"checksum_sha256" text,
	"is_starred" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_nodes_type" CHECK ("nodes"."type" IN ('FILE', 'FOLDER')),
	CONSTRAINT "chk_nodes_size" CHECK ("nodes"."size" >= 0),
	CONSTRAINT "chk_nodes_thumbnail_status" CHECK ("nodes"."thumbnail_status" IN ('NONE', 'PENDING', 'READY', 'FAILED'))
);
--> statement-breakpoint
ALTER TABLE "nodes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shares" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"node_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"permission" text DEFAULT 'VIEWER' NOT NULL,
	"password_hash" text,
	"expires_at" timestamp with time zone,
	"allow_download" boolean DEFAULT true NOT NULL,
	"download_count" integer DEFAULT 0 NOT NULL,
	"max_downloads" integer,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_shares_permission" CHECK ("shares"."permission" IN ('VIEWER', 'EDITOR')),
	CONSTRAINT "chk_shares_download_count" CHECK ("shares"."download_count" >= 0),
	CONSTRAINT "chk_shares_max_downloads" CHECK ("shares"."max_downloads" IS NULL OR "shares"."max_downloads" > 0)
);
--> statement-breakpoint
ALTER TABLE "shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "system_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "system_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "upload_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"parent_id" uuid,
	"share_id" uuid,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"total_size" bigint NOT NULL,
	"chunk_size" integer NOT NULL,
	"total_parts" integer NOT NULL,
	"uploaded_parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"storage_key" text NOT NULL,
	"provider_upload_id" text,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_upload_sessions_status" CHECK ("upload_sessions"."status" IN ('ACTIVE', 'COMPLETED', 'ABORTED')),
	CONSTRAINT "chk_upload_sessions_dimensions" CHECK ("upload_sessions"."total_size" > 0 AND "upload_sessions"."chunk_size" > 0 AND "upload_sessions"."total_parts" > 0)
);
--> statement-breakpoint
ALTER TABLE "upload_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text DEFAULT 'USER' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"storage_quota" bigint NOT NULL,
	"storage_used" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "chk_users_role" CHECK ("users"."role" IN ('ADMIN', 'USER')),
	CONSTRAINT "chk_users_storage_quota" CHECK ("users"."storage_quota" >= -1),
	CONSTRAINT "chk_users_storage_used" CHECK ("users"."storage_used" >= 0)
);
--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "nodes_parent_id_nodes_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shares" ADD CONSTRAINT "shares_node_id_nodes_id_fk" FOREIGN KEY ("node_id") REFERENCES "public"."nodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shares" ADD CONSTRAINT "shares_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_parent_id_nodes_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_share_id_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."shares"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invites_token_hash_unique" ON "invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_invites_created_by" ON "invites" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "idx_invites_target_user_id" ON "invites" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_parent_deleted" ON "nodes" USING btree ("owner_id","parent_id","deleted_at");--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_path" ON "nodes" USING btree ("owner_id","path");--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_path_pattern" ON "nodes" USING btree ("owner_id","path" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_name" ON "nodes" USING btree ("owner_id","name");--> statement-breakpoint
CREATE INDEX "idx_nodes_parent_id" ON "nodes" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_starred" ON "nodes" USING btree ("owner_id") WHERE "nodes"."is_starred" = true AND "nodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_nodes_deleted_at" ON "nodes" USING btree ("deleted_at") WHERE "nodes"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_token_hash_unique" ON "sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_sessions_user_id" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_sessions_expires_at" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shares_token_unique" ON "shares" USING btree ("token");--> statement-breakpoint
CREATE INDEX "idx_shares_node_id" ON "shares" USING btree ("node_id");--> statement-breakpoint
CREATE INDEX "idx_shares_created_by" ON "shares" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "idx_upload_sessions_owner_id" ON "upload_sessions" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "idx_upload_sessions_share_id" ON "upload_sessions" USING btree ("share_id");--> statement-breakpoint
CREATE INDEX "idx_upload_sessions_active_expires" ON "upload_sessions" USING btree ("expires_at") WHERE "upload_sessions"."status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree ("email");