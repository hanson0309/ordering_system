ALTER TABLE `categories` ADD COLUMN `region_id` text REFERENCES `regions`(`id`);
--> statement-breakpoint
ALTER TABLE `products` ADD COLUMN `region_id` text REFERENCES `regions`(`id`);
--> statement-breakpoint
UPDATE `categories` SET `region_id` = (SELECT `region_id` FROM `branches` WHERE `branches`.`id` = `categories`.`branch_id` AND `branches`.`tenant_id` = `categories`.`tenant_id`) WHERE `branch_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `products` SET `region_id` = (SELECT `region_id` FROM `branches` WHERE `branches`.`id` = `products`.`branch_id` AND `branches`.`tenant_id` = `products`.`tenant_id`) WHERE `branch_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `categories_region_idx` ON `categories` (`tenant_id`, `region_id`);
--> statement-breakpoint
CREATE INDEX `products_region_idx` ON `products` (`tenant_id`, `region_id`);
