/** Badge for the customer-type column. The label comes from the backend `customer_type.display_name`, which
 * can change in the DB, so the style never depends on the type key or label. */
export function CustomerTypeBadge({ label }: { label: string }) {
  return (
    <span
      className="inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[0.72rem] font-extrabold uppercase tracking-[0.04em]"
      style={{ background: 'rgba(20,150,243,0.12)', color: '#0b4f86' }}
    >
      {label}
    </span>
  );
}
