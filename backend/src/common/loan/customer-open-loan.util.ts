import type { Prisma, PrismaClient } from '@prisma/client';
import { LOAN_STATUS } from '../constants/loan.constants';

/** Loan statuses that block starting another application. */
export const OPEN_LOAN_STATUS_NAMES = [LOAN_STATUS.ACTIVE, LOAN_STATUS.OVERDUE] as const;

type LoanAccountDb = PrismaClient | Prisma.TransactionClient;

/** Seeded `loan_status.id` for ACTIVE and OVERDUE. */
let openLoanStatusIds: number[] | undefined;

/**
 * Joining `loan_status` by name makes MySQL skip `loan_account (customer_id, loan_status_id)`.
 * Resolve the two ids once, then filter the loan table by those ids.
 */
async function activeOpenLoanStatusIds(prisma: LoanAccountDb): Promise<number[]> {
  if (openLoanStatusIds) return openLoanStatusIds;
  const rows = await prisma.loanStatus.findMany({
    where: { name: { in: [...OPEN_LOAN_STATUS_NAMES] }, isActive: true },
    select: { id: true },
  });
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) openLoanStatusIds = ids;
  return ids;
}

/** Application ids for a lead, via `application (lead_id, created_at)`. */
async function applicationIdsForLead(prisma: LoanAccountDb, leadId: bigint): Promise<bigint[]> {
  const applications = await prisma.application.findMany({
    where: { leadId },
    select: { id: true },
  });
  return applications.map((application) => application.id);
}

/**
 * True when the customer has a disbursed loan still ACTIVE or OVERDUE
 * (not CLOSED / WRITTEN_OFF). Blocks a further loan application.
 */
export async function customerHasOpenLoan(
  prisma: LoanAccountDb,
  customerId: bigint,
): Promise<boolean> {
  const statusIds = await activeOpenLoanStatusIds(prisma);
  if (statusIds.length === 0) return false;
  const open = await prisma.loanAccount.findFirst({
    where: {
      customerId,
      closedAt: null,
      loanStatusId: { in: statusIds },
    },
    select: { id: true },
  });
  return Boolean(open);
}

/**
 * True when this lead has an ACTIVE/OVERDUE loan account.
 */
export async function leadHasOpenLoan(
  prisma: LoanAccountDb,
  leadId: bigint,
): Promise<boolean> {
  const applicationIds = await applicationIdsForLead(prisma, leadId);
  if (applicationIds.length === 0) return false;
  const statusIds = await activeOpenLoanStatusIds(prisma);
  if (statusIds.length === 0) return false;
  const open = await prisma.loanAccount.findFirst({
    where: {
      applicationId: { in: applicationIds },
      closedAt: null,
      loanStatusId: { in: statusIds },
    },
    select: { id: true },
  });
  return Boolean(open);
}

/**
 * Latest lead id (active or inactive) that owns an open loan for this customer.
 * Used to keep / restore the CONVERTED lead after disbursement.
 */
export async function findLeadIdWithOpenLoanForCustomer(
  prisma: LoanAccountDb,
  customerId: bigint,
): Promise<bigint | null> {
  const statusIds = await activeOpenLoanStatusIds(prisma);
  if (statusIds.length === 0) return null;
  const open = await prisma.loanAccount.findFirst({
    where: {
      customerId,
      closedAt: null,
      loanStatusId: { in: statusIds },
    },
    orderBy: { disbursedAt: 'desc' },
    select: { applicationId: true },
  });
  if (!open) return null;
  const application = await prisma.application.findUnique({
    where: { id: open.applicationId },
    select: { leadId: true },
  });
  return application?.leadId ?? null;
}

/**
 * CONVERTED leads may be deactivated for reapply only after their loan is settled
 * (CLOSED / WRITTEN_OFF) — never merely because the loan was disbursed.
 */
export async function canDeactivateConvertedLeadForReapply(
  prisma: LoanAccountDb,
  leadId: bigint,
): Promise<boolean> {
  if (await leadHasOpenLoan(prisma, leadId)) {
    return false;
  }
  const applicationIds = await applicationIdsForLead(prisma, leadId);
  if (applicationIds.length === 0) return false;
  const settledLoan = await prisma.loanAccount.findFirst({
    where: {
      applicationId: { in: applicationIds },
      OR: [
        { closedAt: { not: null } },
        { loanStatus: { name: { in: [LOAN_STATUS.CLOSED, LOAN_STATUS.SETTLED, LOAN_STATUS.WRITTEN_OFF] } } },
      ],
    },
    select: { id: true },
  });
  return Boolean(settledLoan);
}
