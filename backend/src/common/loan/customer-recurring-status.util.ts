import { CUSTOMER_TYPE, type CustomerType } from '../constants/customer-type.constants';
import { REPAID_LOAN_ACCOUNT_WHERE } from '../constants/loan.constants';

export type NewLeadCustomerTypeLookup = {
  loanAccount: {
    findFirst: (args: {
      where: {
        customerId: bigint;
        closedAt: { not: null };
        loanStatus: { name: { in: string[] }; isActive: boolean };
      };
      select: { id: true };
    }) => Promise<{ id: bigint } | null>;
  };
};

/**
 * Customer type to store on `lead.customer_type` when a lead is created: RECURRING when the customer
 * already has a fully repaid loan (same criteria as `findLatestPriorLeadDetailForCustomer`, see
 * `REPAID_LOAN_ACCOUNT_WHERE`) — the lead doesn't exist yet, so any such loan belongs to a different
 * journey. Customers with only an open (active/overdue) loan stay NEW.
 * Reports, loans, applications and dumps read the stored column rather than re-deriving it.
 */
export async function resolveCustomerTypeForNewLead(
  db: NewLeadCustomerTypeLookup,
  customerId: bigint,
): Promise<CustomerType> {
  const repaid = await db.loanAccount.findFirst({
    where: { customerId, ...REPAID_LOAN_ACCOUNT_WHERE },
    select: { id: true },
  });
  return repaid ? CUSTOMER_TYPE.RECURRING : CUSTOMER_TYPE.NEW;
}
