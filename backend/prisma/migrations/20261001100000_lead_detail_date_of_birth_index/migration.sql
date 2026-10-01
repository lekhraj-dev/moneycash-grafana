-- DOB date-range filter on the Lead Report / Transaction Report pages and their dumps.
CREATE INDEX `lead_detail_date_of_birth_idx` ON `lead_detail`(`date_of_birth`);
