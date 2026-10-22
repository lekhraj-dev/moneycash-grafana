'use client';

import { LOS_PERMISSIONS, useLosPermission } from '@/lib/permissions';

const BUTTON_CLASS =
  'h-[28px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(20,150,243,0.28)] bg-[rgba(20,150,243,0.08)] px-2 text-[0.72rem] font-bold text-brand-blue transition-colors hover:bg-[rgba(20,150,243,0.14)] disabled:cursor-not-allowed disabled:opacity-50';

export function useCanRefreshLoanPayment() {
  return useLosPermission(LOS_PERMISSIONS.LOANS_REFRESH_PAYMENT);
}

export function RefreshPaymentButton({
  busy,
  onClick,
}: {
  busy: boolean;
  onClick: () => void;
}) {
  const allowed = useCanRefreshLoanPayment();
  if (!allowed) return null;

  return (
    <button
      type="button"
      disabled={busy}
      className={BUTTON_CLASS}
      title="Fetch the latest status from Easebuzz and record the repayment if it is already paid."
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
    >
      {busy ? 'Refreshing…' : 'Refresh payment'}
    </button>
  );
}
