CREATE INDEX IF NOT EXISTS `idx_nodes_owner_deleted` ON `nodes` (`owner_id`, `deleted_at`) WHERE `deleted_at` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_nodes_file_created_at` ON `nodes` (`created_at`) WHERE `type` = 'FILE';
