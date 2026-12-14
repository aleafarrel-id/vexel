DROP INDEX IF EXISTS `idx_nodes_pending_thumbnails`;--> statement-breakpoint
DROP INDEX IF EXISTS `idx_nodes_processing_thumbnails`;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_nodes_pending_thumbnails` ON `nodes` (`created_at`,`id`) WHERE "nodes"."type" = 'FILE' AND "nodes"."thumbnail_status" = 'PENDING' AND "nodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_nodes_processing_thumbnails` ON `nodes` (`thumbnail_locked_until`) WHERE "nodes"."type" = 'FILE' AND "nodes"."thumbnail_status" = 'PROCESSING' AND "nodes"."deleted_at" IS NULL;