-- Needs / Ready list: WHERE application_status_id IN (...) ORDER BY created_at DESC LIMIT n
-- can walk this index instead of filtering a created_at scan.
CREATE INDEX `application_status_created_at_idx` ON `application`(`application_status_id`, `created_at`);
