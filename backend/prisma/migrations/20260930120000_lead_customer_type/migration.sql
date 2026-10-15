-- customer_type master (NEW / RECURRING) and lead.customer_type_id FK, instead of deriving it on every read.
-- New leads get it at creation (see `resolveCustomerTypeForNewLead`); this backfills existing leads:
-- RECURRING when the customer has a fully repaid (CLOSED or SETTLED) loan under an *earlier* lead
-- (lower id), so a customer's first lead stays NEW even if a later lead's loan is closed.
-- Idempotent: production partially applied this before failing, and MySQL DDL is not transactional.
CREATE TABLE IF NOT EXISTS `customer_type` (
  `id` SMALLINT NOT NULL AUTO_INCREMENT,
  `customer_type_key` VARCHAR(20) NOT NULL,
  `display_name` VARCHAR(50) NOT NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT true,
  UNIQUE INDEX `customer_type_customer_type_key_key`(`customer_type_key`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO `customer_type` (`id`, `customer_type_key`, `display_name`, `is_active`) VALUES
  (1, 'NEW', 'New', true),
  (2, 'RECURRING', 'Recurring', true);

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lead' AND COLUMN_NAME = 'customer_type_id') = 0,
  'ALTER TABLE `lead` ADD COLUMN `customer_type_id` SMALLINT NOT NULL DEFAULT 1 AFTER `source_id`',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `lead` l
SET l.`customer_type_id` = 2
WHERE EXISTS (
  SELECT 1
  FROM `loan_account` la
  JOIN `loan_status` ls ON ls.`id` = la.`loan_status_id`
  JOIN `application` a ON a.`id` = la.`application_id`
  WHERE la.`customer_id` = l.`customer_id`
    AND ls.`name` IN ('CLOSED', 'SETTLED')
    AND a.`lead_id` < l.`id`
);

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lead' AND INDEX_NAME = 'lead_customer_type_id_idx') = 0,
  'CREATE INDEX `lead_customer_type_id_idx` ON `lead`(`customer_type_id`)',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @stmt = IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lead'
     AND CONSTRAINT_NAME = 'lead_customer_type_id_fkey' AND CONSTRAINT_TYPE = 'FOREIGN KEY') = 0,
  'ALTER TABLE `lead` ADD CONSTRAINT `lead_customer_type_id_fkey` FOREIGN KEY (`customer_type_id`) REFERENCES `customer_type`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1'
);
PREPARE stmt FROM @stmt;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
