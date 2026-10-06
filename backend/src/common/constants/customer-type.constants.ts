/** `customer_type.customer_type_key` values seeded by the master migration. */
export const CUSTOMER_TYPE_KEY = {
  NEW: 'NEW',
  RECURRING: 'RECURRING',
} as const;

export type CustomerTypeKey = (typeof CUSTOMER_TYPE_KEY)[keyof typeof CUSTOMER_TYPE_KEY];
