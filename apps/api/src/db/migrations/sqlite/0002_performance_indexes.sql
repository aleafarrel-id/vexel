CREATE INDEX `idx_invites_expires_at` ON `invites` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_nodes_pending_thumbnails` ON `nodes` (`updated_at`) WHERE "nodes"."thumbnail_status" = 'PENDING' AND "nodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `idx_shares_created_by_node_id` ON `shares` (`created_by`,`node_id`);--> statement-breakpoint
CREATE INDEX `idx_upload_sessions_expires_at` ON `upload_sessions` (`expires_at`);