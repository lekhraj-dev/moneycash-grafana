-- Database-driven LOS RBAC: permission catalog + role → permission grants + audit trail.
-- Backfill grants existing roles the default access below, classifying roles by the pre-RBAC rules:
--   * Agent-like = role named "agent" OR hierarchy_level >= 3   → "agent" grants
--   * Admin-like = role named "ADMIN" OR hierarchy_level = 1    → every permission
--   * any other role (e.g. Team Lead, level 2)                  → "agent" + "team_lead" grants
-- The role named ADMIN becomes the locked system role that implicitly holds every permission.
-- After this migration the Admin manages all grants from Role Management.
--
-- Resulting access:
--   Agent (13) — identical to main @ 80b3e3c (checked route-by-route, 127 routes):
--     dashboard.view, leads.view, leads.export, leads.reject, applications.view,
--     applications.export, applications.generate_loan_documents, loans.view, loans.export,
--     customers.view, contact_submissions.view, contact_submissions.update, bre.post_bureau_check
--     → Dashboard, Leads, Applications, Loans, Customers, Contact Us only.
--   Team Lead (15) — Agent's 13 + journeys.restart (Reapply button) + applications.recheck_bank
--     (bank-detail Recheck button). Intentionally narrower than main, where Team Lead had every
--     non-Admin-only module.
--   ADMIN (all 31) — the above + applications.decide, applications.retry_steps,
--     applications.bulk_disbursals, cibil.check, records.mark_internal_testing,
--     loans.refresh_payment, loans.send_noc, loans.waive_charges, reports.view, reports.export,
--     users.manage, roles.manage, roles.manage_permissions, masters.manage, bre.manage,
--     developer_tools.access

--
-- Re-runnable: MySQL auto-commits every DDL statement, so a failure part-way leaves earlier steps
-- applied. Each step below checks whether it already ran, and the data part runs in one
-- transaction, so after a failed deploy you can simply:
--   npx prisma migrate resolve --rolled-back 20261021120000_los_rbac_permissions
--   npm run prisma:migrate:deploy

-- user_role.is_system (MySQL has no ADD COLUMN IF NOT EXISTS → conditional prepared statement)
SET @rbac_sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_role' AND COLUMN_NAME = 'is_system') = 0,
  'ALTER TABLE `user_role` ADD COLUMN `is_system` BOOLEAN NOT NULL DEFAULT false AFTER `is_active`',
  'DO 0');
PREPARE rbac_stmt FROM @rbac_sql;
EXECUTE rbac_stmt;
DEALLOCATE PREPARE rbac_stmt;

CREATE TABLE IF NOT EXISTS `permission` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `key` VARCHAR(100) NOT NULL,
    `module` VARCHAR(50) NOT NULL,
    `label` VARCHAR(120) NOT NULL,
    `description` VARCHAR(255) NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `permission_key_key`(`key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_role_permission` (
    `role_id` SMALLINT NOT NULL,
    `permission_id` INTEGER UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `user_role_permission_permission_id_idx`(`permission_id`),
    PRIMARY KEY (`role_id`, `permission_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_role_permission_audit` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `role_id` SMALLINT NOT NULL,
    `changed_by_user_id` BIGINT UNSIGNED NOT NULL,
    `added_keys` JSON NOT NULL,
    `removed_keys` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `user_role_permission_audit_role_id_created_at_idx`(`role_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Foreign keys (no ADD CONSTRAINT IF NOT EXISTS in MySQL → conditional prepared statements)
SET @rbac_sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'user_role_permission'
      AND CONSTRAINT_NAME = 'user_role_permission_role_id_fkey') = 0,
  'ALTER TABLE `user_role_permission` ADD CONSTRAINT `user_role_permission_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `user_role`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
  'DO 0');
PREPARE rbac_stmt FROM @rbac_sql;
EXECUTE rbac_stmt;
DEALLOCATE PREPARE rbac_stmt;

SET @rbac_sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'user_role_permission'
      AND CONSTRAINT_NAME = 'user_role_permission_permission_id_fkey') = 0,
  'ALTER TABLE `user_role_permission` ADD CONSTRAINT `user_role_permission_permission_id_fkey` FOREIGN KEY (`permission_id`) REFERENCES `permission`(`id`) ON DELETE CASCADE ON UPDATE CASCADE',
  'DO 0');
PREPARE rbac_stmt FROM @rbac_sql;
EXECUTE rbac_stmt;
DEALLOCATE PREPARE rbac_stmt;

-- Data: one transaction, and every insert skips rows that already exist.
START TRANSACTION;

-- Catalog snapshot (kept in sync on boot from src/modules/los/auth/los-permissions.catalog.ts).
INSERT IGNORE INTO `permission` (`key`, `module`, `label`, `description`, `sort_order`, `updated_at`) VALUES
  ('dashboard.view', 'Dashboard', 'View dashboard', 'Open the LOS dashboard.', 10, CURRENT_TIMESTAMP(3)),
  ('leads.view', 'Leads', 'View leads', 'List leads and open lead details, including CIBIL reports.', 20, CURRENT_TIMESTAMP(3)),
  ('leads.export', 'Leads', 'Export leads', 'Download the leads list.', 30, CURRENT_TIMESTAMP(3)),
  ('leads.reject', 'Leads', 'Reject leads', 'Reject a lead.', 40, CURRENT_TIMESTAMP(3)),
  ('applications.view', 'Applications', 'View applications', 'List applications and open application details, KYC media, CIBIL reports and loan documents.', 50, CURRENT_TIMESTAMP(3)),
  ('applications.export', 'Applications', 'Export applications', 'Download the applications list.', 60, CURRENT_TIMESTAMP(3)),
  ('applications.generate_loan_documents', 'Applications', 'Generate loan documents', 'Generate loan documents for an application.', 70, CURRENT_TIMESTAMP(3)),
  ('applications.decide', 'Applications', 'Approve / reject / disburse', 'Approve, reject or disburse applications, approve name matches and check disbursement status.', 80, CURRENT_TIMESTAMP(3)),
  ('applications.retry_steps', 'Applications', 'Grant KYC / bank retries', 'Enable re-KYC and Aadhaar re-attempts, and grant customers a penny-drop re-attempt.', 90, CURRENT_TIMESTAMP(3)),
  ('applications.recheck_bank', 'Applications', 'Recheck bank details', 'Re-run penny drop on the last submitted bank account (Recheck button).', 100, CURRENT_TIMESTAMP(3)),
  ('applications.bulk_disbursals', 'Applications', 'Bulk disbursal tools', 'Bulk disbursal status checks and manual disbursal download / upload.', 110, CURRENT_TIMESTAMP(3)),
  ('cibil.check', 'Credit Bureau', 'Check CIBIL score', 'Pull CIBIL and run production post-BRE from LOS.', 120, CURRENT_TIMESTAMP(3)),
  ('records.mark_internal_testing', 'Leads & Applications', 'Mark internal testing', 'Flag a lead or application as internal testing.', 130, CURRENT_TIMESTAMP(3)),
  ('journeys.restart', 'Leads & Applications', 'Reapply (restart rejected journey)', 'Start a new customer journey from a rejected case (Reapply button).', 140, CURRENT_TIMESTAMP(3)),
  ('loans.view', 'Loans', 'View loans', 'List loans, open loan details and download NOC PDFs.', 150, CURRENT_TIMESTAMP(3)),
  ('loans.export', 'Loans', 'Export loans', 'Download the loans list.', 160, CURRENT_TIMESTAMP(3)),
  ('loans.refresh_payment', 'Loans', 'Refresh payment status', 'Re-sync a loan repayment from the payment gateway.', 170, CURRENT_TIMESTAMP(3)),
  ('loans.send_noc', 'Loans', 'Send NOC', 'Generate and email a loan-closure NOC.', 180, CURRENT_TIMESTAMP(3)),
  ('loans.waive_charges', 'Loans', 'Waive charges', 'Waive penal and overdue-days interest on an open loan.', 190, CURRENT_TIMESTAMP(3)),
  ('customers.view', 'Customers', 'View customers', 'List customers and open customer details.', 200, CURRENT_TIMESTAMP(3)),
  ('contact_submissions.view', 'Support', 'View Contact Us', 'List Contact Us submissions.', 210, CURRENT_TIMESTAMP(3)),
  ('contact_submissions.update', 'Support', 'Update Contact Us', 'Mark Contact Us submissions as read.', 220, CURRENT_TIMESTAMP(3)),
  ('reports.view', 'Reports', 'View reports', 'Open lead, transaction and bureau reports.', 230, CURRENT_TIMESTAMP(3)),
  ('reports.export', 'Reports', 'Export reports', 'Download lead, transaction and bureau reports.', 240, CURRENT_TIMESTAMP(3)),
  ('users.manage', 'Team', 'Manage users', 'List, invite, edit and activate / deactivate LOS users.', 250, CURRENT_TIMESTAMP(3)),
  ('roles.manage', 'Team', 'Manage roles', 'List, create, rename and activate / deactivate roles.', 260, CURRENT_TIMESTAMP(3)),
  ('roles.manage_permissions', 'Team', 'Manage role permissions', 'Choose which permissions each role has.', 270, CURRENT_TIMESTAMP(3)),
  ('masters.manage', 'Configuration', 'Manage masters & settings', 'Configuration, Sources & UTM: edit masters, settings, SMS templates and vendor APIs.', 280, CURRENT_TIMESTAMP(3)),
  ('bre.manage', 'BRE', 'Manage BRE', 'Edit eligibility criteria, credit limit tiers and negative pincode / city / state lists.', 290, CURRENT_TIMESTAMP(3)),
  ('bre.post_bureau_check', 'BRE', 'Run post-bureau check', 'Run the post-bureau BRE check on a CIBIL report.', 300, CURRENT_TIMESTAMP(3)),
  ('developer_tools.access', 'Developer Tool', 'Use developer tools', 'Vendor API logs and vendor / BRE test tools.', 310, CURRENT_TIMESTAMP(3));

-- "agent" grants: every existing role.
INSERT IGNORE INTO `user_role_permission` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `user_role` r
CROSS JOIN `permission` p
WHERE p.`key` IN (
  'dashboard.view',
  'leads.view',
  'leads.export',
  'leads.reject',
  'applications.view',
  'applications.export',
  'applications.generate_loan_documents',
  'loans.view',
  'loans.export',
  'customers.view',
  'contact_submissions.view',
  'contact_submissions.update',
  'bre.post_bureau_check'
);

-- "team_lead" grants: every role that is not Agent-like.
INSERT IGNORE INTO `user_role_permission` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `user_role` r
CROSS JOIN `permission` p
WHERE NOT (LOWER(TRIM(r.`name`)) = 'agent' OR r.`hierarchy_level` >= 3)
  AND p.`key` IN (
  'applications.recheck_bank',
  'journeys.restart'
);

-- "admin" grants: every Admin-like role.
INSERT IGNORE INTO `user_role_permission` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `user_role` r
CROSS JOIN `permission` p
WHERE (UPPER(TRIM(r.`name`)) = 'ADMIN' OR r.`hierarchy_level` = 1)
  AND p.`key` IN (
  'applications.decide',
  'applications.retry_steps',
  'applications.bulk_disbursals',
  'cibil.check',
  'records.mark_internal_testing',
  'loans.refresh_payment',
  'loans.send_noc',
  'loans.waive_charges',
  'reports.view',
  'reports.export',
  'users.manage',
  'roles.manage',
  'roles.manage_permissions',
  'masters.manage',
  'bre.manage',
  'developer_tools.access'
);

UPDATE `user_role` SET `is_system` = true WHERE UPPER(TRIM(`name`)) = 'ADMIN';

COMMIT;
