ALTER TABLE `catalogue_products` ADD `variantGroup` varchar(160);--> statement-breakpoint
ALTER TABLE `catalogue_products` ADD `variantLabel` varchar(48);--> statement-breakpoint
CREATE INDEX `products_variant_group_idx` ON `catalogue_products` (`variantGroup`);