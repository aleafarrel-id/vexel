CREATE TABLE IF NOT EXISTS "job_locks" (
	"job_name" text PRIMARY KEY NOT NULL,
	"locked_by" text NOT NULL,
	"locked_until" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_locks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN IF NOT EXISTS "thumbnail_locked_until" bigint;
--> statement-breakpoint
ALTER TABLE "nodes" ADD COLUMN IF NOT EXISTS "thumbnail_attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "nodes" DROP CONSTRAINT IF EXISTS "chk_nodes_thumbnail_status";
--> statement-breakpoint
ALTER TABLE "nodes" ADD CONSTRAINT "chk_nodes_thumbnail_status" CHECK ("nodes"."thumbnail_status" IN ('NONE', 'PENDING', 'PROCESSING', 'READY', 'FAILED'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_nodes_processing_thumbnails" ON "nodes" USING btree ("thumbnail_locked_until") WHERE "nodes"."thumbnail_status" = 'PROCESSING' AND "nodes"."deleted_at" IS NULL;
