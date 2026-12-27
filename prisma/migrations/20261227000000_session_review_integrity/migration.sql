-- Preflight: duplicate (orderId, authorRole) groups must be zero.
-- This constraint never deletes or merges historical review rows.
ALTER TABLE `Review` ADD UNIQUE INDEX `Review_orderId_authorRole_key` (`orderId`, `authorRole`);
