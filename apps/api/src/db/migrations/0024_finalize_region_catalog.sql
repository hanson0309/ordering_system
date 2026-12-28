UPDATE `products` SET `category_id` = (
  SELECT MIN(`canonical`.`id`) FROM `categories` AS `canonical`
  WHERE `canonical`.`tenant_id` = `products`.`tenant_id`
    AND `canonical`.`region_id` = `products`.`region_id`
    AND `canonical`.`name` = (SELECT `original`.`name` FROM `categories` AS `original` WHERE `original`.`id` = `products`.`category_id`)
) WHERE `region_id` IS NOT NULL AND `category_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `categories` SET `region_id` = NULL WHERE `id` IN (
  SELECT `id` FROM (
    SELECT `id`, ROW_NUMBER() OVER (PARTITION BY `tenant_id`, `region_id`, `name` ORDER BY `id`) AS `position`
    FROM `categories` WHERE `region_id` IS NOT NULL
  ) WHERE `position` > 1
);
--> statement-breakpoint
UPDATE `products` SET `region_id` = NULL WHERE `id` IN (
  SELECT `id` FROM (
    SELECT `id`, ROW_NUMBER() OVER (
      PARTITION BY `tenant_id`, `region_id`, `name`, `price_sen`, `category_id`,
        `image_url`, `addon_config`, `kitchen_category`, `is_public`, `is_available`,
        `service_date`, `service_period`, `order_cutoff_at`, `weekly_day`, `weekly_cutoff_time`
      ORDER BY `id`
    ) AS `position` FROM `products` WHERE `region_id` IS NOT NULL
  ) WHERE `position` > 1
);
--> statement-breakpoint
UPDATE `categories` SET `branch_id` = NULL WHERE `branch_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `products` SET `branch_id` = NULL WHERE `branch_id` IS NOT NULL;
