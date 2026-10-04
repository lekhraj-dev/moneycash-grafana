/** Config / admin modules that the Agent role must not see or open. */
export const LOS_AGENT_HIDDEN_NAV_SECTIONS = new Set([
  'Reports',
  'Team',
  'Configuration',
  'Sources & Utm',
  'BRE',
  'Developer Tool',
]);

const LOS_AGENT_RESTRICTED_PATH_PREFIXES = [
  '/reports',
  '/agents',
  '/roles',
  '/masters',
  '/eligibility-criteria',
  '/developer-tools',
] as const;

export function isAgentRole(roleName?: string | null, hierarchyLevel?: number | null): boolean {
  if ((roleName ?? '').trim().toLowerCase() === 'agent') return true;
  return typeof hierarchyLevel === 'number' && hierarchyLevel >= 3;
}

export function canAccessLosConfigModules(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return !isAgentRole(roleName, hierarchyLevel);
}

export function canMarkInternalTesting(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return !isAgentRole(roleName, hierarchyLevel);
}

/** Pull CIBIL and run production post-BRE from LOS — not available to Agent. */
export function canCheckCibilScore(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return !isAgentRole(roleName, hierarchyLevel);
}

/** Generate and email a loan-closure NOC — Admin only. */
export function canSendLoanNoc(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return isLosAdminRole(roleName, hierarchyLevel);
}

/** Waive penal + overdue-days interest on an open loan — Admin only. */
export function canWaiveLoanCharges(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return isLosAdminRole(roleName, hierarchyLevel);
}

/** Reject / Approve / Disburse on LOS applications — not available to Agent. */
export function canDecideLosApplication(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return !isAgentRole(roleName, hierarchyLevel);
}

/** Bulk "Check disbursal status" + "Download for manual disbursal" on the applications list — Admin only. */
export function canBulkManageDisbursals(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return isLosAdminRole(roleName, hierarchyLevel);
}

/** Re-enable KYC selfie / bank verification retries — not available to Agent. */
export function canRetryLosApplicationSteps(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return !isAgentRole(roleName, hierarchyLevel);
}

export function isLosAdminRole(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  if ((roleName ?? '').trim().toUpperCase() === 'ADMIN') return true;
  return hierarchyLevel === 1;
}

/** Start a new journey from a rejected case — Admin only. */
export function canRestartRejectedJourney(
  roleName?: string | null,
  hierarchyLevel?: number | null,
): boolean {
  return isLosAdminRole(roleName, hierarchyLevel);
}

export function isLosConfigPath(pathname: string): boolean {
  return LOS_AGENT_RESTRICTED_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
