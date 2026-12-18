ALTER TABLE `order_requests` ADD `idempotencyKey` varchar(64);--> statement-breakpoint
ALTER TABLE `order_requests` ADD CONSTRAINT `order_requests_idempotencyKey_unique` UNIQUE(`idempotencyKey`);