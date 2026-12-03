ALTER TABLE `bureau_report`
  ADD COLUMN `date_of_birth` DATE NULL AFTER `highest_dpd`,
  ADD COLUMN `date_of_birth_resolved` BOOLEAN NOT NULL DEFAULT false AFTER `date_of_birth`;

CREATE INDEX `bureau_report_date_of_birth_idx` ON `bureau_report`(`date_of_birth`);