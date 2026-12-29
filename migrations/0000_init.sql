CREATE TABLE `achievement` (
	`user_id` text NOT NULL,
	`badge_id` text NOT NULL,
	`unlocked_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `badge_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `circle_member` (
	`id` text PRIMARY KEY NOT NULL,
	`circle_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'MEMBER' NOT NULL,
	`joined_at` integer NOT NULL,
	FOREIGN KEY (`circle_id`) REFERENCES `circle`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `circle_member_circle_user` ON `circle_member` (`circle_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `circle_member_user` ON `circle_member` (`user_id`);--> statement-breakpoint
CREATE TABLE `circle_schedule` (
	`id` text PRIMARY KEY NOT NULL,
	`circle_id` text NOT NULL,
	`label` text NOT NULL,
	`local_time` text NOT NULL,
	`days_of_week` integer DEFAULT 127 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`circle_id`) REFERENCES `circle`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `circle_schedule_circle` ON `circle_schedule` (`circle_id`);--> statement-breakpoint
CREATE TABLE `circle` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`emoji` text DEFAULT '🍽️' NOT NULL,
	`created_by_id` text NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`meal_moment_window_minutes` integer DEFAULT 30 NOT NULL,
	`show_empty_slots` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `circle_created_by` ON `circle` (`created_by_id`);--> statement-breakpoint
CREATE TABLE `daily_log` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`date` integer NOT NULL,
	`total_calories` real DEFAULT 0 NOT NULL,
	`total_protein` real DEFAULT 0 NOT NULL,
	`total_carbs` real DEFAULT 0 NOT NULL,
	`total_fat` real DEFAULT 0 NOT NULL,
	`total_fiber` real DEFAULT 0 NOT NULL,
	`calorie_goal` real NOT NULL,
	`goal_met` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_log_user_date` ON `daily_log` (`user_id`,`date`);--> statement-breakpoint
CREATE TABLE `favorite_food` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`brand` text,
	`image_url` text,
	`barcode` text,
	`calories_per100g` real NOT NULL,
	`protein_per100g` real NOT NULL,
	`carbs_per100g` real NOT NULL,
	`fat_per100g` real NOT NULL,
	`fiber_per100g` real DEFAULT 0 NOT NULL,
	`sugar_per100g` real DEFAULT 0 NOT NULL,
	`sodium_per100g` real DEFAULT 0 NOT NULL,
	`data_source` text NOT NULL,
	`fat_secret_id` text,
	`open_food_facts_id` text,
	`usda_fdc_id` integer,
	`default_serving_size` real DEFAULT 100 NOT NULL,
	`default_serving_unit` text DEFAULT 'g' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `favorite_food_user_name_brand` ON `favorite_food` (`user_id`,`name`,`brand`);--> statement-breakpoint
CREATE UNIQUE INDEX `favorite_food_user_name` ON `favorite_food` (`user_id`,`name`) WHERE "brand" is null;--> statement-breakpoint
CREATE TABLE `food_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`barcode` text,
	`brand` text,
	`image_url` text,
	`calories` real NOT NULL,
	`protein` real,
	`carbs` real,
	`fat` real,
	`fiber` real,
	`sugar` real,
	`sodium` real,
	`serving_size` real NOT NULL,
	`serving_unit` text NOT NULL,
	`meal_type` text,
	`mood` text,
	`note` text,
	`logged_at` integer NOT NULL,
	`consumed_at` integer NOT NULL,
	`daily_log_id` text,
	`is_manual_entry` integer DEFAULT false NOT NULL,
	`data_source` text DEFAULT 'MANUAL' NOT NULL,
	`fat_secret_id` text,
	`open_food_facts_id` text,
	`usda_fdc_id` integer,
	`recipe_id` text,
	`meal_group_id` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`daily_log_id`) REFERENCES `daily_log`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `food_entry_user_consumed` ON `food_entry` (`user_id`,`consumed_at`);--> statement-breakpoint
CREATE INDEX `food_entry_daily_log` ON `food_entry` (`daily_log_id`);--> statement-breakpoint
CREATE TABLE `friend_code` (
	`user_id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `friend_code_code_unique` ON `friend_code` (`code`);--> statement-breakpoint
CREATE TABLE `friendship` (
	`id` text PRIMARY KEY NOT NULL,
	`user_a_id` text NOT NULL,
	`user_b_id` text NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`created_at` integer NOT NULL,
	`accepted_at` integer,
	FOREIGN KEY (`user_a_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_b_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `friendship_pair` ON `friendship` (`user_a_id`,`user_b_id`);--> statement-breakpoint
CREATE INDEX `friendship_user_b` ON `friendship` (`user_b_id`);--> statement-breakpoint
CREATE TABLE `meal_estimation_ingredient` (
	`id` text PRIMARY KEY NOT NULL,
	`estimation_id` text NOT NULL,
	`raw_line` text NOT NULL,
	`ingredient_name` text NOT NULL,
	`quantity` real NOT NULL,
	`unit` text NOT NULL,
	`normalized_grams` real NOT NULL,
	`matched_product_id` text,
	`matched_product_name` text,
	`matched_product_brand` text,
	`data_source` text,
	`calories_per100g` real,
	`protein_per100g` real,
	`carbs_per100g` real,
	`fat_per100g` real,
	`calories` real DEFAULT 0 NOT NULL,
	`protein` real DEFAULT 0 NOT NULL,
	`carbs` real DEFAULT 0 NOT NULL,
	`fat` real DEFAULT 0 NOT NULL,
	`has_match` integer DEFAULT false NOT NULL,
	`parse_error` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`estimation_id`) REFERENCES `meal_estimation`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `meal_estimation_ingredient_estimation` ON `meal_estimation_ingredient` (`estimation_id`);--> statement-breakpoint
CREATE TABLE `meal_estimation` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`raw_input_text` text NOT NULL,
	`name` text NOT NULL,
	`total_calories` real NOT NULL,
	`total_protein` real NOT NULL,
	`total_carbs` real NOT NULL,
	`total_fat` real NOT NULL,
	`total_grams` real NOT NULL,
	`food_entry_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `meal_estimation_user` ON `meal_estimation` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `meal_moment_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`moment_id` text NOT NULL,
	`user_id` text NOT NULL,
	`food_entry_id` text,
	`logged_at_ms` integer,
	`photo_url` text,
	`note` text,
	`mood` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`moment_id`) REFERENCES `meal_moment`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meal_moment_entry_moment_user` ON `meal_moment_entry` (`moment_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `meal_moment_entry_user` ON `meal_moment_entry` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `meal_moment_reaction` (
	`entry_id` text NOT NULL,
	`user_id` text NOT NULL,
	`emoji` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`entry_id`, `user_id`, `emoji`),
	FOREIGN KEY (`entry_id`) REFERENCES `meal_moment_entry`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `meal_moment_reaction_user` ON `meal_moment_reaction` (`user_id`);--> statement-breakpoint
CREATE TABLE `meal_moment` (
	`id` text PRIMARY KEY NOT NULL,
	`circle_id` text NOT NULL,
	`kind` text NOT NULL,
	`fired_at` integer NOT NULL,
	`closes_at` integer NOT NULL,
	`triggered_by_user_id` text,
	`schedule_id` text,
	`label` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`circle_id`) REFERENCES `circle`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`triggered_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`schedule_id`) REFERENCES `circle_schedule`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `meal_moment_circle_fired` ON `meal_moment` (`circle_id`,`fired_at`);--> statement-breakpoint
CREATE INDEX `meal_moment_schedule` ON `meal_moment` (`schedule_id`,`fired_at`);--> statement-breakpoint
CREATE INDEX `meal_moment_triggered_by` ON `meal_moment` (`triggered_by_user_id`);--> statement-breakpoint
CREATE TABLE `notification_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`friend_food_logged` integer DEFAULT true NOT NULL,
	`friend_goal_reached` integer DEFAULT true NOT NULL,
	`friend_added` integer DEFAULT true NOT NULL,
	`receive_nudges` integer DEFAULT true NOT NULL,
	`circle_meal_moment_enabled` integer DEFAULT true NOT NULL,
	`circle_adhoc_calls_enabled` integer DEFAULT true NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_settings_userId_unique` ON `notification_settings` (`user_id`);--> statement-breakpoint
CREATE TABLE `nudge` (
	`id` text PRIMARY KEY NOT NULL,
	`from_user_id` text NOT NULL,
	`to_user_id` text NOT NULL,
	`message` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`from_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `nudge_from_to` ON `nudge` (`from_user_id`,`to_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `nudge_to` ON `nudge` (`to_user_id`);--> statement-breakpoint
CREATE TABLE `profile` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`age` integer NOT NULL,
	`weight` real NOT NULL,
	`height` real NOT NULL,
	`gender` text NOT NULL,
	`activity_level` text NOT NULL,
	`bmr` real NOT NULL,
	`tdee` real NOT NULL,
	`calorie_goal` real NOT NULL,
	`weekly_calorie_budget` real,
	`week_start_day` integer DEFAULT 0 NOT NULL,
	`display_mode` text DEFAULT 'QUALITATIVE' NOT NULL,
	`energy_unit` text DEFAULT 'KCAL' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `profile_userId_unique` ON `profile` (`user_id`);--> statement-breakpoint
CREATE TABLE `push_subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text NOT NULL,
	`apn_token` text NOT NULL,
	`app_version` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_subscription_user_device` ON `push_subscription` (`user_id`,`device_id`);--> statement-breakpoint
CREATE TABLE `recipe_ingredient` (
	`id` text PRIMARY KEY NOT NULL,
	`recipe_id` text NOT NULL,
	`name` text NOT NULL,
	`quantity` real NOT NULL,
	`unit` text NOT NULL,
	`is_percentage` integer DEFAULT false NOT NULL,
	`base_ingredient_id` text,
	`calories_per100g` real NOT NULL,
	`protein_per100g` real NOT NULL,
	`carbs_per100g` real NOT NULL,
	`fat_per100g` real NOT NULL,
	`fiber_per100g` real DEFAULT 0 NOT NULL,
	`is_manual_entry` integer DEFAULT false NOT NULL,
	`data_source` text DEFAULT 'MANUAL' NOT NULL,
	`fat_secret_id` text,
	`open_food_facts_id` text,
	`usda_fdc_id` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`recipe_id`) REFERENCES `recipe`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recipe_ingredient_recipe` ON `recipe_ingredient` (`recipe_id`);--> statement-breakpoint
CREATE TABLE `recipe` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`image_url` text,
	`yield_weight` real NOT NULL,
	`yield_unit` text DEFAULT 'g' NOT NULL,
	`calories_per100g` real NOT NULL,
	`protein_per100g` real NOT NULL,
	`carbs_per100g` real NOT NULL,
	`fat_per100g` real NOT NULL,
	`fiber_per100g` real DEFAULT 0 NOT NULL,
	`instructions` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `recipe_user` ON `recipe` (`user_id`);--> statement-breakpoint
CREATE TABLE `search_cache` (
	`query_hash` text PRIMARY KEY NOT NULL,
	`query` text NOT NULL,
	`results` text NOT NULL,
	`total_count` integer NOT NULL,
	`sources` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `search_cache_expires` ON `search_cache` (`expires_at`);--> statement-breakpoint
CREATE TABLE `service_token` (
	`name` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `shopping_list_item` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`name` text NOT NULL,
	`quantity` text,
	`checked` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`list_id`) REFERENCES `shopping_list`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shopping_list_item_list` ON `shopping_list_item` (`list_id`);--> statement-breakpoint
CREATE TABLE `shopping_list` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shopping_list_user` ON `shopping_list` (`user_id`);--> statement-breakpoint
CREATE TABLE `translation_cache` (
	`original_hash` text PRIMARY KEY NOT NULL,
	`original_text` text NOT NULL,
	`detected_lang` text NOT NULL,
	`translated_text` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `translation_cache_expires` ON `translation_cache` (`expires_at`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`clerk_id` text NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`profile_completed` integer DEFAULT false NOT NULL,
	`current_streak` integer DEFAULT 0 NOT NULL,
	`longest_streak` integer DEFAULT 0 NOT NULL,
	`goal_streak` integer DEFAULT 0 NOT NULL,
	`longest_goal_streak` integer DEFAULT 0 NOT NULL,
	`last_log_date` integer,
	`streak_freezes` integer DEFAULT 0 NOT NULL,
	`rest_day_dates` text DEFAULT '[]' NOT NULL,
	`rest_days_remaining` integer DEFAULT 6 NOT NULL,
	`last_rest_day_reset` integer NOT NULL,
	`weekly_streak` integer DEFAULT 0 NOT NULL,
	`longest_weekly_streak` integer DEFAULT 0 NOT NULL,
	`current_week_days` integer DEFAULT 0 NOT NULL,
	`week_start_date` integer,
	`unlocked_theme` text DEFAULT 'default' NOT NULL,
	`avatar_frame` text DEFAULT 'none' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_clerkId_unique` ON `user` (`clerk_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);