ALTER TABLE `nodes` ADD `name_lower` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `nodes` SET `name_lower` = LOWER(`name`) WHERE `name_lower` = '';--> statement-breakpoint
WITH ranked AS (
  SELECT
    `id`,
    ROW_NUMBER() OVER (
      PARTITION BY `owner_id`, COALESCE(`parent_id`, ''), `name_lower`
      ORDER BY `created_at` ASC, `id` ASC
    ) AS rn
  FROM `nodes`
  WHERE `deleted_at` IS NULL
)
UPDATE `nodes`
SET
  `name` = SUBSTR(`nodes`.`name`, 1, 255 - LENGTH(' (' || ranked.rn || '-' || SUBSTR(`nodes`.`id`, -6) || ')')) || ' (' || ranked.rn || '-' || SUBSTR(`nodes`.`id`, -6) || ')',
  `name_lower` = LOWER(SUBSTR(`nodes`.`name`, 1, 255 - LENGTH(' (' || ranked.rn || '-' || SUBSTR(`nodes`.`id`, -6) || ')')) || ' (' || ranked.rn || '-' || SUBSTR(`nodes`.`id`, -6) || ')')
FROM ranked
WHERE `nodes`.`id` = ranked.`id` AND ranked.rn > 1;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_nodes_active_sibling` ON `nodes` (`owner_id`,`parent_id`,`name_lower`) WHERE "nodes"."deleted_at" IS NULL AND "nodes"."parent_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_nodes_active_root_sibling` ON `nodes` (`owner_id`,`name_lower`) WHERE "nodes"."deleted_at" IS NULL AND "nodes"."parent_id" IS NULL;
