INSERT INTO `setting` (`key`, `value`, `description`, `is_active`, `created_at`, `updated_at`)
VALUES (
  'CAP_AT_AVG_UNSECURED_LOAN',
  'true',
  'When active, cap the assigned credit limit at the average unsecured tradeline exposure (open and closed, including credit cards). If that average is below MIN_LOAN_AMOUNT, do not offer a loan.',
  0,
  NOW(),
  NOW()
)
ON DUPLICATE KEY UPDATE
  `description` = VALUES(`description`);

INSERT INTO `rejection_reason` (`name`, `is_active`)
VALUES ('AVG_UNSECURED_LOAN_BELOW_MIN', 1)
ON DUPLICATE KEY UPDATE `is_active` = 1;
