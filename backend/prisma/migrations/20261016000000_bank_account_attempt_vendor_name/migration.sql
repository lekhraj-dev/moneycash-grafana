-- Which penny-drop vendor (Tenacio / Credostack / …) produced each bank verification attempt.
ALTER TABLE `application_bank_account_detail`
  ADD COLUMN `vendor_name` VARCHAR(80) NULL AFTER `name_match_score`;

-- Backfill from the penny-drop vendor call logged just before each attempt row was written.
UPDATE `application_bank_account_detail` d
JOIN `application` a ON a.`id` = d.`application_id`
SET d.`vendor_name` = (
  SELECT l.`provider_name`
  FROM `vendor_api_log` l
  WHERE l.`lead_id` = a.`lead_id`
    AND l.`service_name` LIKE '%penny%'
    AND l.`responded_at` BETWEEN d.`created_at` - INTERVAL 5 MINUTE AND d.`created_at` + INTERVAL 5 SECOND
  ORDER BY l.`responded_at` DESC
  LIMIT 1
)
WHERE d.`vendor_name` IS NULL;
