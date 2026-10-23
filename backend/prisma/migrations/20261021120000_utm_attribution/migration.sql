-- AlterTable
ALTER TABLE `customer`
  ADD COLUMN `attribution_utm_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `attribution_lead_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `attribution_channel` ENUM('MARKETING', 'ORGANIC', 'REPEAT') NULL,
  ADD COLUMN `attribution_assigned_at` DATETIME(3) NULL,
  ADD COLUMN `attribution_locked_until` DATETIME(3) NULL,
  ADD COLUMN `latest_source` VARCHAR(255) NULL,
  ADD COLUMN `latest_medium` VARCHAR(255) NULL,
  ADD COLUMN `latest_campaign` VARCHAR(255) NULL,
  ADD COLUMN `latest_utm_at` DATETIME(3) NULL,
  ADD COLUMN `previous_owner_source` VARCHAR(255) NULL,
  ADD COLUMN `owner_changed_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `lead`
  ADD COLUMN `attribution_utm_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `attribution_channel` ENUM('MARKETING', 'ORGANIC', 'REPEAT') NOT NULL DEFAULT 'ORGANIC',
  ADD COLUMN `latest_source` VARCHAR(255) NULL,
  ADD COLUMN `latest_medium` VARCHAR(255) NULL,
  ADD COLUMN `latest_campaign` VARCHAR(255) NULL,
  ADD COLUMN `latest_utm_at` DATETIME(3) NULL,
  ADD COLUMN `previous_owner_source` VARCHAR(255) NULL,
  ADD COLUMN `owner_changed_at` DATETIME(3) NULL;

-- CreateIndex
CREATE INDEX `customer_attribution_utm_id_idx` ON `customer`(`attribution_utm_id`);
CREATE INDEX `customer_attribution_lead_id_idx` ON `customer`(`attribution_lead_id`);
CREATE INDEX `customer_attribution_channel_idx` ON `customer`(`attribution_channel`);
CREATE INDEX `customer_latest_source_idx` ON `customer`(`latest_source`);
CREATE INDEX `customer_previous_owner_source_idx` ON `customer`(`previous_owner_source`);

CREATE INDEX `lead_attribution_utm_id_idx` ON `lead`(`attribution_utm_id`);
CREATE INDEX `lead_attribution_channel_created_at_idx` ON `lead`(`attribution_channel`, `created_at`);
CREATE INDEX `lead_latest_source_idx` ON `lead`(`latest_source`);
CREATE INDEX `lead_previous_owner_source_idx` ON `lead`(`previous_owner_source`);

-- AddForeignKey
ALTER TABLE `customer` ADD CONSTRAINT `customer_attribution_utm_id_fkey` FOREIGN KEY (`attribution_utm_id`) REFERENCES `lead_utm`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `customer` ADD CONSTRAINT `customer_attribution_lead_id_fkey` FOREIGN KEY (`attribution_lead_id`) REFERENCES `lead`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead` ADD CONSTRAINT `lead_attribution_utm_id_fkey` FOREIGN KEY (`attribution_utm_id`) REFERENCES `lead_utm`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Settings
INSERT INTO `setting` (`key`, `value`, `description`, `is_active`, `created_at`, `updated_at`)
VALUES
  ('UTM_ATTRIBUTION_LOCK_DAYS', '30', 'Days a credited owner (UTM or ORGANIC) keeps the customer before a new UTM can replace it', 1, NOW(3), NOW(3)),
  ('UTM_ATTRIBUTION_REPEAT_REOPEN_DAYS', '180', 'Days after the last disbursal before a repeat customer returns to the open attribution market', 1, NOW(3), NOW(3))
ON DUPLICATE KEY UPDATE
  `value` = VALUES(`value`),
  `description` = VALUES(`description`);
