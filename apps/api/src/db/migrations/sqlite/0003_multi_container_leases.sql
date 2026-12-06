CREATE TABLE IF NOT EXISTS `job_locks` (
	`job_name` text PRIMARY KEY NOT NULL,
	`locked_by` text NOT NULL,
	`locked_until` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `nodes` ADD `thumbnail_locked_until` integer;
--> statement-breakpoint
ALTER TABLE `nodes` ADD `thumbnail_attempts` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_nodes_processing_thumbnails` ON `nodes` (`thumbnail_locked_until`) WHERE `thumbnail_status` = 'PROCESSING' AND `deleted_at` IS NULL;
