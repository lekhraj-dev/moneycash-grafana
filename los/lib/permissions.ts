import { useMemo, useSyncExternalStore } from 'react';
import { getLosMe } from './api';
import { getLosStoredSession, getLosToken, LOS_STORAGE_KEY } from './auth';

/**
 * LOS permission keys — mirror of `backend/src/modules/los/auth/los-permissions.catalog.ts`.
 * The backend is the source of truth and enforces every key; the UI only uses them to hide
 * what the signed-in role cannot do.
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

const PERMISSIONS_CHANGED_EVENT = 'los-permissions-changed';

/** Permission keys from the stored session, or null when the session predates RBAC / is missing. */
export function getLosPermissions(): readonly string[] | null {
  const permissions = getLosStoredSession()?.user?.permissions;
  return Array.isArray(permissions) ? permissions : null;
}

export function hasLosPermission(key: LosPermissionKey): boolean {
  return getLosPermissions()?.includes(key) ?? false;
}

/** Writes fresh permissions into the stored session and notifies every subscribed component. */
export function storeLosPermissions(permissions: readonly string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(LOS_STORAGE_KEY);
    if (!raw) return;
    const session = JSON.parse(raw) as { user?: Record<string, unknown> };
    if (!session.user) return;
    const current = session.user.permissions;
    if (Array.isArray(current) && current.length === permissions.length && permissions.every((p) => current.includes(p))) {
      return;
    }
    session.user.permissions = [...permissions];
    window.localStorage.setItem(LOS_STORAGE_KEY, JSON.stringify(session));
    window.dispatchEvent(new Event(PERMISSIONS_CHANGED_EVENT));
  } catch {
    // Ignore malformed sessions; the next login rewrites them.
  }
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === LOS_STORAGE_KEY) onChange();
  };
  window.addEventListener(PERMISSIONS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PERMISSIONS_CHANGED_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** True when the signed-in role holds `key`; re-renders when the Admin changes the role. */
export function useLosPermission(key: LosPermissionKey): boolean {
  return useSyncExternalStore(subscribe, () => hasLosPermission(key), () => false);
}

/** The role's permission keys, or null until a pre-RBAC session has been refreshed. */
export function useLosPermissionList(): readonly string[] | null {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => getLosPermissions()?.join(',') ?? null,
    () => null,
  );
  return useMemo(() => (snapshot === null ? null : snapshot.split(',').filter(Boolean)), [snapshot]);
}

const REFRESH_MIN_INTERVAL_MS = 30_000;
let lastRefreshAt = 0;

/** Pulls the role's current permissions from the backend so Admin changes apply without a re-login. */
export async function refreshLosPermissions(options: { force?: boolean } = {}): Promise<void> {
  const token = getLosToken();
  if (!token) return;
  const now = Date.now();
  if (!options.force && now - lastRefreshAt < REFRESH_MIN_INTERVAL_MS) return;
  lastRefreshAt = now;
  try {
    const me = await getLosMe(token);
    if (Array.isArray(me.user?.permissions)) storeLosPermissions(me.user.permissions);
  } catch {
    lastRefreshAt = 0;
  }
}
