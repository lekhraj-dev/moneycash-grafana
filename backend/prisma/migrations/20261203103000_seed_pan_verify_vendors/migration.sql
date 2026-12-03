-- PAN NSDL vendors: Credostack primary (priority 1, ACTIVE), Tenacio standby (priority 2, INACTIVE).
INSERT INTO `vendor_api_config`
  (`api_code`, `api_name`, `vendor_name`, `priority`, `status`, `notes`, `is_active`, `created_at`, `updated_at`)
VALUES
  ('pan_verify', 'pan_nsdl', 'Credostack', 1, 'ACTIVE', 'PAN NSDL verification via Credostack.', 1, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)),
  ('pan_verify', 'pan_nsdl', 'Tenacio', 2, 'INACTIVE', 'PAN NSDL verification via Tenacio. Set ACTIVE to switch from Credostack.', 1, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE
  `api_name` = VALUES(`api_name`),
  `priority` = VALUES(`priority`),
  `status` = VALUES(`status`),
  `notes` = VALUES(`notes`),
  `is_active` = 1,
  `updated_at` = CURRENT_TIMESTAMP(3);
