DROP INDEX "idx_upload_sessions_status_expires";--> statement-breakpoint
DROP INDEX "idx_nodes_deleted_at";--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_path_pattern" ON "nodes" USING btree ("owner_id","path" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "idx_nodes_owner_starred" ON "nodes" USING btree ("owner_id") WHERE "nodes"."is_starred" = true AND "nodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_upload_sessions_active_expires" ON "upload_sessions" USING btree ("expires_at") WHERE "upload_sessions"."status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "idx_nodes_deleted_at" ON "nodes" USING btree ("deleted_at") WHERE "nodes"."deleted_at" IS NOT NULL;