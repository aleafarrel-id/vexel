ALTER TABLE "nodes" ADD COLUMN "name_lower" text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE "nodes" SET "name_lower" = LOWER("name") WHERE "name_lower" = '';--> statement-breakpoint
WITH ranked AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "owner_id", "parent_id", "name_lower"
      ORDER BY "created_at" ASC, "id" ASC
    ) AS rn
  FROM "nodes"
  WHERE "deleted_at" IS NULL
)
UPDATE "nodes" AS n
SET
  "name" = LEFT(n."name", 255 - LENGTH(' (' || r.rn::text || '-' || RIGHT(n."id"::text, 6) || ')')) || ' (' || r.rn::text || '-' || RIGHT(n."id"::text, 6) || ')',
  "name_lower" = LOWER(LEFT(n."name", 255 - LENGTH(' (' || r.rn::text || '-' || RIGHT(n."id"::text, 6) || ')')) || ' (' || r.rn::text || '-' || RIGHT(n."id"::text, 6) || ')')
FROM ranked AS r
WHERE n."id" = r."id" AND r.rn > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_nodes_active_sibling" ON "nodes" USING btree ("owner_id","parent_id","name_lower") WHERE "nodes"."deleted_at" IS NULL AND "nodes"."parent_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_nodes_active_root_sibling" ON "nodes" USING btree ("owner_id","name_lower") WHERE "nodes"."deleted_at" IS NULL AND "nodes"."parent_id" IS NULL;
