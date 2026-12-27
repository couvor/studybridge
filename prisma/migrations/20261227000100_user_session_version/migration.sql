-- Additive change; existing users retain their role. Old cookies require a sign-in.
ALTER TABLE `User` ADD COLUMN `sessionVersion` INT NOT NULL DEFAULT 0, ADD COLUMN `ssoUsername` VARCHAR(191) NULL;
