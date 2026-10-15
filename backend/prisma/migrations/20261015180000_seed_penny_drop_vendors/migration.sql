-- Penny-drop vendors: Tenacio primary (priority 1), Credostack backup (priority 2).
INSERT INTO `vendor_api_config`
  (`api_code`, `api_name`, `vendor_name`, `priority`, `status`, `notes`, `is_active`, `created_at`, `updated_at`)
VALUES
  ('penny_drop', 'Penny drop', 'Tenacio', 1, 'ACTIVE', 'Primary penny-drop (bank account verification) vendor.', 1, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)),
  ('penny_drop', 'Penny drop', 'Credostack', 2, 'ACTIVE', 'Backup penny-drop (bank account verification) vendor.', 1, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))
ON DUPLICATE KEY UPDATE
  `api_name` = VALUES(`api_name`),
  `priority` = VALUES(`priority`),
  `status` = VALUES(`status`),
  `is_active` = 1,
  `updated_at` = CURRENT_TIMESTAMP(3);
