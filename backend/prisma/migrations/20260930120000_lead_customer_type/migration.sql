-- Store customer type (NEW / RECURRING) on the lead (journey) instead of deriving it on every read.
-- New leads get it at creation (see `resolveCustomerTypeForNewLead`); this backfills existing leads:
-- RECURRING when the customer has a fully repaid (CLOSED or SETTLED) loan under an *earlier* lead
-- (lower id), so a customer's first lead stays NEW even if a later lead's loan is closed.
ALTER TABLE `lead`
  ADD COLUMN `customer_type` VARCHAR(10) NOT NULL DEFAULT 'NEW' AFTER `source_id`;

UPDATE `lead` l
SET l.`customer_type` = 'RECURRING'
WHERE EXISTS (
  SELECT 1
  FROM `loan_account` la
  JOIN `loan_status` ls ON ls.`id` = la.`loan_status_id`
  JOIN `application` a ON a.`id` = la.`application_id`
  WHERE la.`customer_id` = l.`customer_id`
    AND ls.`name` IN ('CLOSED', 'SETTLED')
    AND a.`lead_id` < l.`id`
);

CREATE INDEX `lead_customer_type_idx` ON `lead`(`customer_type`);
