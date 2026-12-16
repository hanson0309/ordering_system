CREATE TABLE `account_kitchen_schedules` (
	`account_user_id` text PRIMARY KEY NOT NULL,
	`mode` text DEFAULT 'off' NOT NULL,
	`lunch_time` text,
	`dinner_time` text,
	`all_time` text,
	`language` text DEFAULT 'ms' NOT NULL,
	`effective_date` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`account_user_id`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE TABLE `account_kitchen_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`account_user_id` text NOT NULL,
	`report_date` text NOT NULL,
	`period` text NOT NULL,
	`status` text NOT NULL,
	`error_category` text,
	`order_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`account_user_id`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_kitchen_deliveries_slot_unique` ON `account_kitchen_deliveries` (`account_user_id`,`report_date`,`period`);
--> statement-breakpoint
CREATE INDEX `account_kitchen_deliveries_account_date_idx` ON `account_kitchen_deliveries` (`account_user_id`,`report_date`);
