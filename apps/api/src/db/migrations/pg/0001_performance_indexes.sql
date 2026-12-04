CREATE INDEX "idx_invites_expires_at" ON "invites" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_nodes_pending_thumbnails" ON "nodes" USING btree ("updated_at") WHERE "nodes"."thumbnail_status" = 'PENDING' AND "nodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_shares_created_by_node_id" ON "shares" USING btree ("created_by","node_id");--> statement-breakpoint
CREATE INDEX "idx_upload_sessions_expires_at" ON "upload_sessions" USING btree ("expires_at");