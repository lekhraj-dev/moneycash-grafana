-- QR and checkout webhooks both need these fields queryable. `notes: []` has no loan.
ALTER TABLE `razorpay_repayment_notification`
  ADD COLUMN `currency` VARCHAR(8) NULL AFTER `amount`,
  ADD COLUMN `method` VARCHAR(20) NULL AFTER `currency`,
  ADD COLUMN `description` VARCHAR(255) NULL AFTER `method`,
  ADD COLUMN `vpa` VARCHAR(255) NULL AFTER `description`,
  ADD COLUMN `rrn` VARCHAR(64) NULL AFTER `vpa`,
  ADD COLUMN `fee` VARCHAR(20) NULL AFTER `rrn`,
  ADD COLUMN `tax` VARCHAR(20) NULL AFTER `fee`,
  ADD COLUMN `email` VARCHAR(255) NULL AFTER `tax`,
  ADD COLUMN `contact` VARCHAR(32) NULL AFTER `email`,
  ADD INDEX `razorpay_repayment_notification_rrn_created_at_idx`(`rrn`, `created_at`);

UPDATE `razorpay_repayment_notification`
SET
  `currency` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.currency')), 'null'),
  `method` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.method')), 'null'),
  `description` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.description')), 'null'),
  `vpa` = COALESCE(
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.vpa')), 'null'),
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.upi.vpa')), 'null')
  ),
  `rrn` = COALESCE(
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.acquirer_data.rrn')), 'null'),
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.acquirer_data.upi_transaction_id')), 'null')
  ),
  `fee` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.fee')), 'null'),
  `tax` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.tax')), 'null'),
  `email` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.email')), 'null'),
  `contact` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`payload`, '$.payload.payment.entity.contact')), 'null');
