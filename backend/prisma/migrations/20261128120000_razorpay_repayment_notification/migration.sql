-- Inbound Razorpay payment webhooks, kept so the payment status can be inspected.
CREATE TABLE `razorpay_repayment_notification` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `uuid` CHAR(36) NOT NULL,
  `event` VARCHAR(40) NOT NULL DEFAULT '',
  `payment_id` VARCHAR(64) NOT NULL DEFAULT '',
  `order_id` VARCHAR(64) NOT NULL DEFAULT '',
  `status` VARCHAR(40) NULL,
  `amount` VARCHAR(20) NULL,
  `loan_account_id` BIGINT UNSIGNED NULL,
  `payload` JSON NOT NULL,
  `process_result` VARCHAR(20) NULL,
  `process_code` VARCHAR(64) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `razorpay_repayment_notification_uuid_key`(`uuid`),
  INDEX `razorpay_repayment_notification_payment_id_created_at_idx`(`payment_id`, `created_at`),
  INDEX `razorpay_repayment_notification_order_id_created_at_idx`(`order_id`, `created_at`),
  INDEX `razorpay_repayment_notification_status_created_at_idx`(`status`, `created_at`),
  INDEX `razorpay_repayment_notification_event_created_at_idx`(`event`, `created_at`),
  INDEX `razorpay_repayment_notification_loan_account_id_created_at_idx`(`loan_account_id`, `created_at`),
  CONSTRAINT `razorpay_repayment_notification_loan_account_id_fkey`
    FOREIGN KEY (`loan_account_id`) REFERENCES `loan_account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
