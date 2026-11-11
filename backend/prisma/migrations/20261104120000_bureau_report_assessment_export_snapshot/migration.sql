-- Precomputed Credit Assessment export row for LOS Bureau Report dumps (avoids re-parsing raw_payload).
ALTER TABLE `bureau_report`
  ADD COLUMN `assessment_export_snapshot` JSON NULL
  AFTER `raw_payload`;

-- Date-filtered export: WHERE created_at BETWEEN ? AND ? ORDER BY id DESC
CREATE INDEX `bureau_report_created_at_id_idx` ON `bureau_report`(`created_at`, `id`);
