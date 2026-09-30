INSERT INTO `setting` (`key`, `value`, `description`, `is_active`, `created_at`, `updated_at`)
VALUES (
  'DISBURSEMENT_PAYMENT_MODE',
  'IMPS',
  'Easebuzz payout mode for LOS loan disbursement: IMPS or NEFT. Read on every Disburse click, so a change applies to the next payout.',
  1,
  NOW(),
  NOW()
)
ON DUPLICATE KEY UPDATE
  `description` = VALUES(`description`);
