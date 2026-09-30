-- Store customer type (NEW / RECURRING) on the lead (journey) instead of deriving it on every read.
-- New leads get it at creation (see `resolveCustomerTypeForNewLead`); this backfills existing leads
-- with the same rule: RECURRING when the customer has a fully repaid loan (CLOSED, or SETTLED after a
-- charge waiver) under a *different* lead.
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
    AND la.`closed_at` IS NOT NULL
    AND ls.`name` IN ('CLOSED', 'SETTLED')
    AND ls.`is_active` = 1
    AND a.`lead_id` <> l.`id`
);

CREATE INDEX `lead_customer_type_idx` ON `lead`(`customer_type`);
