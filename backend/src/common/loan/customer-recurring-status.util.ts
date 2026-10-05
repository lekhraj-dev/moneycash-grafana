import { CUSTOMER_TYPE, type CustomerType } from '../constants/customer-type.constants';

export type NewLeadCustomerTypeLookup = {
  loanAccount: {
    findFirst: (args: {
      where: { customerId: bigint; loanStatus: { name: { in: string[] } } };
      select: { id: true };
    }) => Promise<{ id: bigint } | null>;
  };
};

/** Loan statuses that count as fully repaid. */
const REPAID_LOAN_STATUSES = ['CLOSED', 'SETTLED'];

/**
 * Customer type to store on `lead.customer_type` when a lead is created: RECURRING when the customer
 * already has a fully repaid loan (status CLOSED or SETTLED) — the lead doesn't exist yet, so any such
 * loan belongs to a different journey. Customers with only an open (active/overdue) loan stay NEW.
 * Reports, loans, applications and dumps read the stored column rather than re-deriving it.
 */
export async function resolveCustomerTypeForNewLead(
  db: NewLeadCustomerTypeLookup,
  customerId: bigint,
): Promise<CustomerType> {
  const repaid = await db.loanAccount.findFirst({
    where: { customerId, loanStatus: { name: { in: REPAID_LOAN_STATUSES } } },
    select: { id: true },
  });
  return repaid ? CUSTOMER_TYPE.RECURRING : CUSTOMER_TYPE.NEW;
}
