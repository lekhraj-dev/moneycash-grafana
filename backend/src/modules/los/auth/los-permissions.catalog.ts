/**
 * Every LOS permission the backend enforces. The `permission` table is synced from this list on
 * boot (labels, modules, order); which roles hold which keys lives in `user_role_permission` and is
 * managed by the Admin from Role Management.
 *
 * Adding a feature: add a key here, guard the route with `@RequireLosPermission(key)`, and gate the
 * UI with the same key in `los/lib/permissions.ts`. New keys are granted to no role except the
 * system ADMIN role until the Admin ticks them (or a migration grants them).
 */
export const LOS_PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard.view',

  LEADS_VIEW: 'leads.view',
  LEADS_EXPORT: 'leads.export',
  LEADS_REJECT: 'leads.reject',

  APPLICATIONS_VIEW: 'applications.view',
  APPLICATIONS_EXPORT: 'applications.export',
  APPLICATIONS_GENERATE_LOAN_DOCUMENTS: 'applications.generate_loan_documents',
  APPLICATIONS_DECIDE: 'applications.decide',
  APPLICATIONS_APPROVE_AUTO_APPROVED: 'applications.approve_auto_approved',
  APPLICATIONS_RETRY_STEPS: 'applications.retry_steps',
  APPLICATIONS_RECHECK_BANK: 'applications.recheck_bank',
  APPLICATIONS_BULK_DISBURSALS: 'applications.bulk_disbursals',

  CIBIL_CHECK: 'cibil.check',
  RECORDS_MARK_INTERNAL_TESTING: 'records.mark_internal_testing',
  JOURNEYS_RESTART: 'journeys.restart',

  LOANS_VIEW: 'loans.view',
  LOANS_EXPORT: 'loans.export',
  LOANS_REFRESH_PAYMENT: 'loans.refresh_payment',
  LOANS_SEND_NOC: 'loans.send_noc',
  LOANS_WAIVE_CHARGES: 'loans.waive_charges',

  CUSTOMERS_VIEW: 'customers.view',

  CONTACT_SUBMISSIONS_VIEW: 'contact_submissions.view',
  CONTACT_SUBMISSIONS_UPDATE: 'contact_submissions.update',

  REPORTS_VIEW: 'reports.view',
  REPORTS_EXPORT: 'reports.export',

  USERS_MANAGE: 'users.manage',
  ROLES_MANAGE: 'roles.manage',
  ROLES_MANAGE_PERMISSIONS: 'roles.manage_permissions',

  MASTERS_MANAGE: 'masters.manage',
  BRE_MANAGE: 'bre.manage',
  BRE_POST_BUREAU_CHECK: 'bre.post_bureau_check',
  DEVELOPER_TOOLS_ACCESS: 'developer_tools.access',
} as const;

export type LosPermissionKey = (typeof LOS_PERMISSIONS)[keyof typeof LOS_PERMISSIONS];

/**
 * Lowest default role that is granted the permission (cumulative: agent ⊂ team_lead ⊂ admin). Used
 * only to seed grants — by the RBAC migration backfill and `role-permission.seed.ts`; afterwards the
 * Admin manages grants from Role Management.
 *   agent     — every role (same access Agent had before RBAC)
 *   team_lead — every role except Agent-like ones (Agent access + Reapply + bank recheck)
 *   admin     — Admin-like roles only
 */
export type LosDefaultGrant = 'agent' | 'team_lead' | 'admin';

export type LosPermissionDefinition = {
  key: LosPermissionKey;
  module: string;
  label: string;
  description: string;
  defaultGrant: LosDefaultGrant;
};

const P = LOS_PERMISSIONS;

export const LOS_PERMISSION_CATALOG: readonly LosPermissionDefinition[] = [
  { key: P.DASHBOARD_VIEW, module: 'Dashboard', label: 'View dashboard', description: 'Open the LOS dashboard.', defaultGrant: 'agent' },

  { key: P.LEADS_VIEW, module: 'Leads', label: 'View leads', description: 'List leads and open lead details, including CIBIL reports.', defaultGrant: 'agent' },
  { key: P.LEADS_EXPORT, module: 'Leads', label: 'Export leads', description: 'Download the leads list.', defaultGrant: 'agent' },
  { key: P.LEADS_REJECT, module: 'Leads', label: 'Reject leads', description: 'Reject a lead.', defaultGrant: 'agent' },

  { key: P.APPLICATIONS_VIEW, module: 'Applications', label: 'View applications', description: 'List applications and open application details, KYC media, CIBIL reports and loan documents.', defaultGrant: 'agent' },
  { key: P.APPLICATIONS_EXPORT, module: 'Applications', label: 'Export applications', description: 'Download the applications list.', defaultGrant: 'agent' },
  { key: P.APPLICATIONS_GENERATE_LOAN_DOCUMENTS, module: 'Applications', label: 'Generate loan documents', description: 'Generate loan documents for an application.', defaultGrant: 'agent' },
  { key: P.APPLICATIONS_DECIDE, module: 'Applications', label: 'Approve / reject / disburse', description: 'Approve, reject or disburse applications, approve name matches and check disbursement status.', defaultGrant: 'admin' },
  { key: P.APPLICATIONS_APPROVE_AUTO_APPROVED, module: 'Applications', label: 'Approve auto-approved', description: 'Promote AUTO_APPROVED applications to APPROVED after eSign auto-approve gates passed.', defaultGrant: 'admin' },
  { key: P.APPLICATIONS_RETRY_STEPS, module: 'Applications', label: 'Grant KYC / bank retries', description: 'Enable re-KYC and Aadhaar re-attempts, and grant customers a penny-drop re-attempt.', defaultGrant: 'admin' },
  { key: P.APPLICATIONS_RECHECK_BANK, module: 'Applications', label: 'Recheck bank details', description: 'Re-run penny drop on the last submitted bank account (Recheck button).', defaultGrant: 'team_lead' },
  { key: P.APPLICATIONS_BULK_DISBURSALS, module: 'Applications', label: 'Bulk disbursal tools', description: 'Bulk disbursal status checks, manual disbursal download / upload, and marking rejected cases disbursed.', defaultGrant: 'admin' },

  { key: P.CIBIL_CHECK, module: 'Credit Bureau', label: 'Check CIBIL score', description: 'Pull CIBIL and run production post-BRE from LOS.', defaultGrant: 'admin' },
  { key: P.RECORDS_MARK_INTERNAL_TESTING, module: 'Leads & Applications', label: 'Mark internal testing', description: 'Flag a lead or application as internal testing.', defaultGrant: 'admin' },
  { key: P.JOURNEYS_RESTART, module: 'Leads & Applications', label: 'Reapply (restart rejected journey)', description: 'Start a new customer journey from a rejected case (Reapply button).', defaultGrant: 'team_lead' },

  { key: P.LOANS_VIEW, module: 'Loans', label: 'View loans', description: 'List loans, open loan details and download NOC PDFs.', defaultGrant: 'agent' },
  { key: P.LOANS_EXPORT, module: 'Loans', label: 'Export loans', description: 'Download the loans list.', defaultGrant: 'agent' },
  { key: P.LOANS_REFRESH_PAYMENT, module: 'Loans', label: 'Refresh payment status', description: 'Re-sync a loan repayment from the payment gateway.', defaultGrant: 'admin' },
  { key: P.LOANS_SEND_NOC, module: 'Loans', label: 'Send NOC', description: 'Generate and email a loan-closure NOC.', defaultGrant: 'admin' },
  { key: P.LOANS_WAIVE_CHARGES, module: 'Loans', label: 'Waive charges', description: 'Waive penal and overdue-days interest on an open loan.', defaultGrant: 'admin' },

  { key: P.CUSTOMERS_VIEW, module: 'Customers', label: 'View customers', description: 'List customers and open customer details.', defaultGrant: 'agent' },

  { key: P.CONTACT_SUBMISSIONS_VIEW, module: 'Support', label: 'View Contact Us', description: 'List Contact Us submissions.', defaultGrant: 'agent' },
  { key: P.CONTACT_SUBMISSIONS_UPDATE, module: 'Support', label: 'Update Contact Us', description: 'Mark Contact Us submissions as read.', defaultGrant: 'agent' },

  { key: P.REPORTS_VIEW, module: 'Reports', label: 'View reports', description: 'Open lead, transaction and bureau reports.', defaultGrant: 'admin' },
  { key: P.REPORTS_EXPORT, module: 'Reports', label: 'Export reports', description: 'Download lead, transaction and bureau reports.', defaultGrant: 'admin' },

  { key: P.USERS_MANAGE, module: 'Team', label: 'Manage users', description: 'List, invite, edit and activate / deactivate LOS users.', defaultGrant: 'admin' },
  { key: P.ROLES_MANAGE, module: 'Team', label: 'Manage roles', description: 'List, create, rename and activate / deactivate roles.', defaultGrant: 'admin' },
  { key: P.ROLES_MANAGE_PERMISSIONS, module: 'Team', label: 'Manage role permissions', description: 'Choose which permissions each role has.', defaultGrant: 'admin' },

  { key: P.MASTERS_MANAGE, module: 'Configuration', label: 'Manage masters & settings', description: 'Configuration, Sources & UTM: edit masters, settings, SMS templates and vendor APIs.', defaultGrant: 'admin' },
  { key: P.BRE_MANAGE, module: 'BRE', label: 'Manage BRE', description: 'Edit eligibility criteria, credit limit tiers, mobiles that skip post-BRE, and negative pincode / city / state lists.', defaultGrant: 'admin' },
  { key: P.BRE_POST_BUREAU_CHECK, module: 'BRE', label: 'Run post-bureau check', description: 'Run the post-bureau BRE check on a CIBIL report.', defaultGrant: 'agent' },
  { key: P.DEVELOPER_TOOLS_ACCESS, module: 'Developer Tool', label: 'Use developer tools', description: 'Vendor API logs and vendor / BRE test tools.', defaultGrant: 'admin' },
];

export const LOS_ALL_PERMISSION_KEYS: readonly LosPermissionKey[] = LOS_PERMISSION_CATALOG.map((p) => p.key);
