-- Registered PAN name for the lead report, so list/export do not read vendor_api_log JSON.
ALTER TABLE `lead_detail`
  ADD COLUMN `pan_card_name` VARCHAR(100) NULL AFTER `full_name`;

-- Lead-report export cursor: is_internal_testing = false ORDER BY id DESC.
CREATE INDEX `lead_is_internal_testing_id_idx` ON `lead`(`is_internal_testing`, `id`);
