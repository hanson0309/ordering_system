ALTER TABLE `regions` ADD COLUMN `payment_qr_key` text;
--> statement-breakpoint
UPDATE `regions` SET `payment_qr_key` = (
  SELECT b.`payment_qr_key` FROM `branches` b
  WHERE b.`region_id` = `regions`.`id` AND b.`tenant_id` = `regions`.`tenant_id`
    AND b.`payment_qr_key` IS NOT NULL
  ORDER BY b.`is_default` DESC, b.`created_at` ASC, b.`id` ASC LIMIT 1
);
