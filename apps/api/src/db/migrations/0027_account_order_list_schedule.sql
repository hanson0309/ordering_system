CREATE TABLE `account_order_list_schedules` (
	`account_user_id` text NOT NULL,
	`lunch_time` text,
	`dinner_time` text,
	`effective_date` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY (`account_user_id`,`effective_date`),
	FOREIGN KEY (`account_user_id`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE TABLE `account_order_list_deliveries` (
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
CREATE UNIQUE INDEX `account_order_list_deliveries_slot_unique` ON `account_order_list_deliveries` (`account_user_id`,`report_date`,`period`);
--> statement-breakpoint
CREATE INDEX `account_order_list_deliveries_account_date_idx` ON `account_order_list_deliveries` (`account_user_id`,`report_date`);
--> statement-breakpoint
CREATE TABLE `account_order_list_delivery_orders` (
	`delivery_id` text NOT NULL,
	`order_id` text NOT NULL,
	PRIMARY KEY (`delivery_id`,`order_id`),
	FOREIGN KEY (`delivery_id`) REFERENCES `account_order_list_deliveries`(`id`) ON DELETE CASCADE,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`)
);
