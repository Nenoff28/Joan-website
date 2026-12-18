CREATE TABLE `integration_operations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`provider` varchar(32) NOT NULL,
	`operation` varchar(64) NOT NULL,
	`isTest` boolean NOT NULL,
	`ok` boolean NOT NULL,
	`durationMs` int NOT NULL,
	`httpStatus` int,
	`errorCode` varchar(64),
	`errorMessage` varchar(500),
	`orderRequestId` int,
	`actorId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `integration_operations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `integration_settings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`provider` varchar(32) NOT NULL,
	`enabled` boolean NOT NULL DEFAULT false,
	`mode` enum('test','live') NOT NULL DEFAULT 'test',
	`configJson` text NOT NULL,
	`lastSuccessAt` timestamp,
	`lastErrorAt` timestamp,
	`lastErrorMessage` varchar(500),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `integration_settings_id` PRIMARY KEY(`id`),
	CONSTRAINT `integration_settings_provider_unique` UNIQUE(`provider`)
);
--> statement-breakpoint
CREATE TABLE `order_shipping` (
	`id` int AUTO_INCREMENT NOT NULL,
	`orderRequestId` int NOT NULL,
	`provider` varchar(32),
	`serviceId` int,
	`deliveryType` enum('address','office','locker','pickup','quote_pending') NOT NULL,
	`officeCode` varchar(32),
	`addressJson` text,
	`quoteAmountEur` decimal(10,2),
	`quoteDeadline` datetime,
	`payer` enum('recipient','sender'),
	`codAmountEur` decimal(10,2),
	`parcelsJson` text NOT NULL,
	`status` enum('needs_review','quoted','confirmed') NOT NULL,
	`isTest` boolean NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `order_shipping_id` PRIMARY KEY(`id`),
	CONSTRAINT `order_shipping_orderRequestId_unique` UNIQUE(`orderRequestId`)
);
--> statement-breakpoint
CREATE TABLE `product_logistics` (
	`id` int AUTO_INCREMENT NOT NULL,
	`productId` int NOT NULL,
	`weightKg` decimal(10,3),
	`lengthCm` decimal(8,1),
	`widthCm` decimal(8,1),
	`heightCm` decimal(8,1),
	`unit` varchar(16),
	`packQuantity` decimal(10,3),
	`palletQuantity` decimal(10,3),
	`fragile` boolean NOT NULL DEFAULT false,
	`oversized` boolean NOT NULL DEFAULT false,
	`restricted` boolean NOT NULL DEFAULT false,
	`verifiedAt` timestamp,
	`verifiedBy` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `product_logistics_id` PRIMARY KEY(`id`),
	CONSTRAINT `product_logistics_productId_unique` UNIQUE(`productId`)
);
--> statement-breakpoint
CREATE TABLE `shipment_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`shipmentId` int NOT NULL,
	`code` varchar(32) NOT NULL,
	`label` varchar(255) NOT NULL,
	`place` varchar(160),
	`occurredAt` datetime NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `shipment_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `shipment_events_unique` UNIQUE(`shipmentId`,`occurredAt`,`code`)
);
--> statement-breakpoint
CREATE TABLE `shipments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`orderShippingId` int NOT NULL,
	`provider` varchar(32) NOT NULL,
	`idempotencyKey` varchar(64) NOT NULL,
	`state` enum('creating','unknown','created','cancelled','failed') NOT NULL,
	`shipmentNumber` varchar(32),
	`parcelNumbersJson` text,
	`priceEur` decimal(10,2),
	`pickupDate` date,
	`deliveryDeadline` datetime,
	`isTest` boolean NOT NULL,
	`createdBy` int NOT NULL,
	`cancelledAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `shipments_id` PRIMARY KEY(`id`),
	CONSTRAINT `shipments_idempotencyKey_unique` UNIQUE(`idempotencyKey`)
);
--> statement-breakpoint
ALTER TABLE `order_shipping` ADD CONSTRAINT `order_shipping_orderRequestId_order_requests_id_fk` FOREIGN KEY (`orderRequestId`) REFERENCES `order_requests`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `product_logistics` ADD CONSTRAINT `product_logistics_productId_catalogue_products_id_fk` FOREIGN KEY (`productId`) REFERENCES `catalogue_products`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `shipment_events` ADD CONSTRAINT `shipment_events_shipmentId_shipments_id_fk` FOREIGN KEY (`shipmentId`) REFERENCES `shipments`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `shipments` ADD CONSTRAINT `shipments_orderShippingId_order_shipping_id_fk` FOREIGN KEY (`orderShippingId`) REFERENCES `order_shipping`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `integration_operations_provider_created_idx` ON `integration_operations` (`provider`,`createdAt`);