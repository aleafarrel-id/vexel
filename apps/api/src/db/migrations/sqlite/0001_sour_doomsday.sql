DROP INDEX `idx_upload_sessions_status_expires`;--> statement-breakpoint
CREATE INDEX `idx_upload_sessions_active_expires` ON `upload_sessions` (`expires_at`) WHERE "upload_sessions"."status" = 'ACTIVE';--> statement-breakpoint
DROP INDEX `idx_nodes_deleted_at`;--> statement-breakpoint
CREATE INDEX `idx_nodes_owner_starred` ON `nodes` (`owner_id`) WHERE "nodes"."is_starred" = 1 AND "nodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `idx_nodes_deleted_at` ON `nodes` (`deleted_at`) WHERE "nodes"."deleted_at" IS NOT NULL;