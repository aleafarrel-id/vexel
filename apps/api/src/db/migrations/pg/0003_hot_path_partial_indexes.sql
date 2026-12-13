CREATE INDEX IF NOT EXISTS "idx_nodes_owner_deleted" ON "nodes" USING btree ("owner_id","deleted_at") WHERE "nodes"."deleted_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_nodes_file_created_at" ON "nodes" USING btree ("created_at") WHERE "nodes"."type" = 'FILE';
