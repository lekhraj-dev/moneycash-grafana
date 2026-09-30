export const CUSTOMER_TYPE = {
  NEW: 'NEW',
  RECURRING: 'RECURRING',
} as const;

export type CustomerType = (typeof CUSTOMER_TYPE)[keyof typeof CUSTOMER_TYPE];

export const CUSTOMER_TYPE_LABEL: Record<CustomerType, string> = {
  [CUSTOMER_TYPE.NEW]: 'New',
  [CUSTOMER_TYPE.RECURRING]: 'Recurring',
};

/** Narrows the stored `lead.customer_type` string to a `CustomerType` (anything unexpected reads as NEW). */
export function toCustomerType(value: string | null | undefined): CustomerType {
  return value === CUSTOMER_TYPE.RECURRING ? CUSTOMER_TYPE.RECURRING : CUSTOMER_TYPE.NEW;
}

/**
 * Parses a comma-separated multi-select filter (`NEW,RECURRING`) into the values to match against
 * `lead.customer_type` in a DB `where`. Returns null when no filter is set; unknown values match nothing.
 */
export function parseCustomerTypeFilter(filter: string | null | undefined): CustomerType[] | null {
  const selected = [...new Set((filter ?? '').split(',').map((v) => v.trim().toUpperCase()).filter(Boolean))];
  if (selected.length === 0) return null;
  return selected.filter((v): v is CustomerType => v === CUSTOMER_TYPE.NEW || v === CUSTOMER_TYPE.RECURRING);
}
