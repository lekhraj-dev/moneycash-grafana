-- Promote AUTO_APPROVED → APPROVED (admin default grant; catalog also syncs on boot).
INSERT INTO `permission` (`key`, `module`, `label`, `description`, `sort_order`, `updated_at`)
VALUES (
  'applications.approve_auto_approved',
  'Applications',
  'Approve auto-approved',
  'Promote AUTO_APPROVED applications to APPROVED after eSign auto-approve gates passed.',
  85,
  CURRENT_TIMESTAMP(3)
)
ON DUPLICATE KEY UPDATE
  `module` = VALUES(`module`),
  `label` = VALUES(`label`),
  `description` = VALUES(`description`),
  `sort_order` = VALUES(`sort_order`),
  `updated_at` = CURRENT_TIMESTAMP(3);

INSERT IGNORE INTO `user_role_permission` (`role_id`, `permission_id`)
SELECT r.`id`, p.`id`
FROM `user_role` r
CROSS JOIN `permission` p
WHERE (UPPER(TRIM(r.`name`)) = 'ADMIN' OR r.`hierarchy_level` = 1)
  AND p.`key` = 'applications.approve_auto_approved';
