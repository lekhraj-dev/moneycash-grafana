import { CUSTOMER_TYPE, type CustomerType } from '../constants/customer-type.constants';

export type NewLeadCustomerTypeLookup = {
  loanAccount: {
    findFirst: (args: {
      where: { customerId: bigint };
      select: { id: true };
    }) => Promise<{ id: bigint } | null>;
  };
};

/**
 * Customer type to store on `lead.customer_type` when a lead is created: RECURRING when the customer
 * already has a loan account (a loan account exists only once disbursed; open, closed or settled alike) — the lead doesn't exist yet, so any such
 * loan belongs to a different journey. Reports, loans, applications and dumps read the stored column
 * rather than re-deriving it.
 */
export async function resolveCustomerTypeForNewLead(
  db: NewLeadCustomerTypeLookup,
  customerId: bigint,
): Promise<CustomerType> {
  const disbursed = await db.loanAccount.findFirst({
    where: { customerId },
    select: { id: true },
  });
  return disbursed ? CUSTOMER_TYPE.RECURRING : CUSTOMER_TYPE.NEW;
}
