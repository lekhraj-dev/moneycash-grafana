UPDATE `setting`
SET
  `is_active` = 1,
  `value` = 'true',
  `description` = 'When active, cap the credit limit at the average unsecured tradeline exposure (open and closed, incl. credit cards), rounded down to the nearest 500. If the average or rounded amount is below MIN_LOAN_AMOUNT, do not offer a loan.',
  `updated_at` = NOW()
WHERE `key` = 'CAP_AT_AVG_UNSECURED_LOAN';
