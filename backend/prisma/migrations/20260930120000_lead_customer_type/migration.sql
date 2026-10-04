-- Store customer type (NEW / RECURRING) on the lead (journey) instead of deriving it on every read.
-- New leads get it at creation (see `resolveCustomerTypeForNewLead`); this backfills existing leads
-- with the same rule: RECURRING when the customer already has a loan account, i.e. a disbursed loan (whether or not it has
-- been closed or settled) under a *different* lead.
ALTER TABLE `lead`
  ADD COLUMN `customer_type` VARCHAR(10) NOT NULL DEFAULT 'NEW' AFTER `source_id`;

UPDATE `lead` l
SET l.`customer_type` = 'RECURRING'
WHERE EXISTS (
  SELECT 1
  FROM `loan_account` la
  JOIN `application` a ON a.`id` = la.`application_id`
  WHERE la.`customer_id` = l.`customer_id`
    AND a.`lead_id` <> l.`id`
);

CREATE INDEX `lead_customer_type_idx` ON `lead`(`customer_type`);
