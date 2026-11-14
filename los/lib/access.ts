import { LOS_PERMISSIONS, type LosPermissionKey } from './permissions';

/**
 * Permission needed to open each LOS page (and to see its sidebar entry). The backend enforces the
 * same keys on the APIs behind these pages; this map only keeps the UI in step.
 */
const LOS_PATH_PERMISSIONS: readonly (readonly [prefix: string, permission: LosPermissionKey])[] = [
  ['/dashboard', LOS_PERMISSIONS.DASHBOARD_VIEW],
  ['/leads', LOS_PERMISSIONS.LEADS_VIEW],
  ['/applications', LOS_PERMISSIONS.APPLICATIONS_VIEW],
  ['/loans', LOS_PERMISSIONS.LOANS_VIEW],
  ['/customers', LOS_PERMISSIONS.CUSTOMERS_VIEW],
  ['/contact-submissions', LOS_PERMISSIONS.CONTACT_SUBMISSIONS_VIEW],
  ['/reports', LOS_PERMISSIONS.REPORTS_VIEW],
  ['/agents', LOS_PERMISSIONS.USERS_MANAGE],
  ['/roles', LOS_PERMISSIONS.ROLES_MANAGE],
  ['/masters', LOS_PERMISSIONS.MASTERS_MANAGE],
  ['/eligibility-criteria', LOS_PERMISSIONS.BRE_MANAGE],
  ['/developer-tools/rejected-disbursal', LOS_PERMISSIONS.APPLICATIONS_BULK_DISBURSALS],
  ['/developer-tools', LOS_PERMISSIONS.DEVELOPER_TOOLS_ACCESS],
];

/** Permission required to open `pathname`, or null when the page is open to any signed-in user. */
export function requiredPermissionForPath(pathname: string): LosPermissionKey | null {
  const match = LOS_PATH_PERMISSIONS.find(
    ([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  return match ? match[1] : null;
}

export function canOpenLosPath(pathname: string, permissions: readonly string[] | null): boolean {
  const required = requiredPermissionForPath(pathname);
  return required === null || (permissions?.includes(required) ?? false);
}
