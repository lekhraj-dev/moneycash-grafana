-- DigiLocker vendors: Credostack primary (priority 1), Surepass (2), Tenacio (3).
-- Existing Surepass/Tenacio rows are only re-prioritised; their flow is otherwise untouched.
UPDATE `vendor_api_config`
SET `priority` = 2, `updated_at` = CURRENT_TIMESTAMP(3)
WHERE `api_name` = 'kyc_digilocker' AND `vendor_name` = 'Surepass';

UPDATE `vendor_api_config`
SET `priority` = 3, `updated_at` = CURRENT_TIMESTAMP(3)
WHERE `api_name` = 'kyc_digilocker' AND `vendor_name` = 'Tenacio';

INSERT INTO `vendor_api_config`
  (`api_code`, `api_name`, `vendor_name`, `priority`, `status`, `notes`, `is_active`, `created_at`, `updated_at`)
VALUES
  ('kyc', 'kyc_digilocker', 'Credostack', 1, 'ACTIVE', 'Fetch aadhaar from digilocker via Credostack (Digitap).', 1, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE
  `api_name` = VALUES(`api_name`),
  `priority` = VALUES(`priority`),
  `status` = VALUES(`status`),
  `is_active` = 1,
  `updated_at` = CURRENT_TIMESTAMP(3);
