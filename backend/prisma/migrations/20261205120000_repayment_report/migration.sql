-- Repayment Report: range scans on loan_repayment.paid_at across all loans.
-- Access uses the existing reports.view / reports.export permissions, like every other report.
CREATE INDEX `loan_repayment_paid_at_idx` ON `loan_repayment`(`paid_at`);
