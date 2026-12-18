ALTER TABLE `customer_profiles` ADD `username` varchar(40);--> statement-breakpoint
ALTER TABLE `customer_profiles` ADD CONSTRAINT `customer_profiles_username_unique` UNIQUE(`username`);