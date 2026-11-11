-- Auto-approved path after eSign when KYC/identity gates pass.
INSERT INTO `application_status` (`name`, `display_name`, `is_active`)
VALUES ('AUTO_APPROVED', 'Auto Approved', 1)
ON DUPLICATE KEY UPDATE
  `is_active` = 1,
  `display_name` = VALUES(`display_name`);

ALTER TABLE `application`
  ADD COLUMN `auto_approved_at` DATETIME(3) NULL;

CREATE INDEX `application_auto_approved_at_idx` ON `application` (`auto_approved_at`);

INSERT INTO `setting` (`key`, `value`, `description`, `is_active`, `created_at`, `updated_at`)
VALUES
  ('AUTO_APPROVE_ENABLED', 'true', 'When true, evaluate auto-approve gates at eSign and set AUTO_APPROVED when all pass; otherwise leave IN_REVIEW', 1, NOW(3), NOW(3)),
  ('AUTO_APPROVE_SELFIE_QUALITY_MIN', '0.70', 'Minimum selfie face quality score (0–1, from bestComputedConfidence) required for AUTO_APPROVED', 1, NOW(3), NOW(3)),
  ('AUTO_APPROVE_AADHAAR_FACE_MATCH_MIN', '0.60', 'Minimum Aadhaar face-match score (0–1) required for AUTO_APPROVED', 1, NOW(3), NOW(3)),
  ('AUTO_APPROVE_ACTIVE_LIVENESS_MIN', '0.95', 'Minimum active liveness (head-movement) score (0–1) required for AUTO_APPROVED', 1, NOW(3), NOW(3)),
  ('AUTO_APPROVE_REQUIRE_NAME_MATCH', 'true', 'When true, require normalized name equality across Application, PAN, Aadhaar, CIBIL, and Bank for AUTO_APPROVED', 1, NOW(3), NOW(3)),
  ('AUTO_APPROVE_REQUIRE_DOB_MATCH', 'true', 'When true, require exact DOB equality across Application, PAN, Aadhaar, and CIBIL for AUTO_APPROVED', 1, NOW(3), NOW(3))
ON DUPLICATE KEY UPDATE
  `description` = VALUES(`description`),
  `is_active` = 1,
  `updated_at` = NOW(3);
