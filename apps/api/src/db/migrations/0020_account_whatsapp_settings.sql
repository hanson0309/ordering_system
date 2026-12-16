CREATE TABLE `account_whatsapp_settings` (
	`account_user_id` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`account_user_id`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
UPDATE `notification_jobs` SET `error_category` = 'whatsapp_not_configured' WHERE `error_category` = 'telegram_not_configured';
