UPDATE `setting`
SET
  `is_active` = 1,
  `value` = 'true',
  `description` = 'When active, if the assigned credit limit is above the average unsecured tradeline exposure (open and closed, including credit cards), cap the offer at that average rounded down to the nearest 500. If the average, or that rounded amount, is below MIN_LOAN_AMOUNT, do not offer a loan.',
  `updated_at` = NOW()
WHERE `key` = 'CAP_AT_AVG_UNSECURED_LOAN';
