import { REPAID_LOAN_STATUS_NAMES } from '../constants/loan.constants';
import { CUSTOMER_TYPE, type CustomerType } from '../constants/customer-type.constants';

export type NewLeadCustomerTypeLookup = {
  loanAccount: {
    findFirst: (args: {
      where: { customerId: bigint; closedAt: { not: null }; loanStatus: { name: { in: string[] }; isActive: boolean } };
      select: { id: true };
    }) => Promise<{ id: bigint } | null>;
  };
};

/**
 * Customer type to store on `lead.customer_type` when a lead is created: RECURRING when the customer
 * already has a fully repaid (CLOSED or SETTLED) loan — the lead doesn't exist yet, so any such loan belongs to a
 * different journey. Same "repaid" rule used to lock identity fields and reuse bureau data (see
 * `findLatestPriorLeadDetailForCustomer`): written-off, rejected, or still-open loans don't count.
 * Reports, loans, applications and dumps read the stored column rather than re-deriving it.
 */
export async function resolveCustomerTypeForNewLead(
  db: NewLeadCustomerTypeLookup,
  customerId: bigint,
): Promise<CustomerType> {
  const repaid = await db.loanAccount.findFirst({
    where: { customerId, closedAt: { not: null }, loanStatus: { name: { in: REPAID_LOAN_STATUS_NAMES }, isActive: true } },
    select: { id: true },
  });
  return repaid ? CUSTOMER_TYPE.RECURRING : CUSTOMER_TYPE.NEW;
}
