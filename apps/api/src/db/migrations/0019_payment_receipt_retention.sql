ALTER TABLE `tenant_settings` ADD COLUMN `receipt_retention_days` integer NOT NULL DEFAULT 90;
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `payment_receipt_cleanup_status` text NOT NULL DEFAULT 'active';
--> statement-breakpoint
ALTER TABLE `orders` ADD COLUMN `payment_receipt_deleted_at` integer;
--> statement-breakpoint
CREATE INDEX `orders_receipt_cleanup_idx` ON `orders` (`tenant_id`,`payment_receipt_cleanup_status`,`status`,`payment_receipt_uploaded_at`);
