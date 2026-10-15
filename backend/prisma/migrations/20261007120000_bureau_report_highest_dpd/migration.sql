-- Highest days-past-due across tradeline payment history, for Bureau Report and Lead Report.
ALTER TABLE `bureau_report`
  ADD COLUMN `highest_dpd` INT NULL AFTER `cibil_score`;

CREATE INDEX `bureau_report_highest_dpd_idx` ON `bureau_report`(`highest_dpd`);
