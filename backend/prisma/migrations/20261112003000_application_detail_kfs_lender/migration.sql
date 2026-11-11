ALTER TABLE `application_detail`
  ADD COLUMN `kfs_lender` ENUM('AASRA', 'ZONEX') NOT NULL DEFAULT 'ZONEX' AFTER `loan_documents_reviewed_ip`;

-- In-progress applications that already ticked the Aasra sanction letter stay on Aasra.
UPDATE `application_detail`
SET `kfs_lender` = 'AASRA'
WHERE `loan_documents_reviewed_at` IS NOT NULL;

-- Everyone else is Zonex. Drop any unsigned Aasra PDF so the KYC letter regenerates.
UPDATE `application_detail`
SET
  `key_fact_pdf_relative_path` = NULL,
  `key_fact_esigned` = 0
WHERE `loan_documents_reviewed_at` IS NULL;
