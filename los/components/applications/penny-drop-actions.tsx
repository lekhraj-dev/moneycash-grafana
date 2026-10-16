'use client';

import {
  getPennyDropVendors,
  grantPennyDropAttempt,
  recheckPennyDrop,
  type LosApplicationDetails,
  type PennyDropRecheckVendor,
} from '@/lib/api';
import { canRetryLosApplicationSteps } from '@/lib/access';
import { getLosStoredUser } from '@/lib/auth';
import {
  canGrantPennyDropAttemptFromRow,
  canRecheckPennyDropFromRow,
} from '@/lib/penny-drop-grant-retry-eligibility';
import { useEffect, useRef, useState } from 'react';

type PennyDropActionsRow = Pick<
  LosApplicationDetails,
  | 'canGrantPennyDropAttempt'
  | 'canRecheckPennyDrop'
  | 'statusCode'
  | 'lead'
  | 'disbursement'
  | 'loanAccount'
  | 'nameMatchPendingReview'
  | 'bankAccountAttempts'
  | 'pennyDropVerification'
>;

type Feedback = { tone: 'ok' | 'bad'; text: string };

/** Which penny-drop actions the signed-in LOS user can take on this application. */
export function usePennyDropActionEligibility(row: PennyDropActionsRow) {
  const [allowed] = useState(() => {
    const user = getLosStoredUser();
    return canRetryLosApplicationSteps(user?.roleName ?? user?.role, user?.hierarchyLevel);
  });
  return {
    canGrant: allowed && (row.canGrantPennyDropAttempt || canGrantPennyDropAttemptFromRow(row)),
    canRecheck: allowed && (row.canRecheckPennyDrop || canRecheckPennyDropFromRow(row)),
  };
}

function actionHint(row: PennyDropActionsRow, canGrant: boolean): string {
  const attempts = row.pennyDropVerification;
  const used = attempts ? `${attempts.attemptsUsed} of ${attempts.attemptsAllowed} attempts used` : null;
  if (canGrant) {
    return `${used ? `${used}. ` : ''}Allow a customer reattempt on the next priority vendor, or recheck the last submitted account yourself.`;
  }
  return `${used ? `${used}. ` : ''}Recheck the last submitted account without using a customer attempt.`;
}

export function PennyDropActions({
  row,
  applicationUuid,
  authToken,
  onSuccess,
  className = 'mb-4',
}: {
  row: PennyDropActionsRow;
  applicationUuid: string;
  authToken: string | null;
  onSuccess?: () => void;
  className?: string;
}) {
  const { canGrant, canRecheck } = usePennyDropActionEligibility(row);
  const [busy, setBusy] = useState<'grant' | 'recheck' | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  if (!canGrant && !canRecheck && !feedback) return null;

  const handleGrant = async () => {
    if (!authToken || busy) return;
    const confirmed = window.confirm(
      'Give this customer one more bank verification (penny drop) attempt?\n\nTheir next try will use the next priority penny-drop vendor (not the one that already failed). Ask them to refresh the bank details page.',
    );
    if (!confirmed) return;

    setBusy('grant');
    setFeedback(null);
    try {
      const result = await grantPennyDropAttempt(authToken, applicationUuid);
      const vendorHint = result.nextVendorName
        ? ` Next try starts on ${result.nextVendorName}.`
        : ' Next try uses the primary vendor again (no further backup configured).';
      setFeedback({
        tone: 'ok',
        text: `One more bank verification attempt granted (${result.attemptsRemaining} remaining).${vendorHint} Ask the customer to refresh the bank details page and try again.`,
      });
      onSuccess?.();
    } catch (e) {
      setFeedback({
        tone: 'bad',
        text: e instanceof Error ? e.message : 'Failed to grant another bank verification attempt.',
      });
    } finally {
      setBusy(null);
    }
  };

  const handleRecheck = async (vendor: PennyDropRecheckVendor) => {
    if (!authToken || busy) return;
    const confirmed = window.confirm(
      `Recheck penny drop via ${vendor.vendorName} on the last submitted bank account?\n\nThis calls bank verification again and updates the result. It does not use one of the customer’s attempts.`,
    );
    if (!confirmed) return;

    setBusy('recheck');
    setFeedback(null);
    try {
      const result = await recheckPennyDrop(authToken, applicationUuid, vendor.vendorName);
      setFeedback({ tone: result.pennyDropOk ? 'ok' : 'bad', text: result.message });
      onSuccess?.();
    } catch (e) {
      setFeedback({ tone: 'bad', text: e instanceof Error ? e.message : 'Failed to recheck penny drop.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`grid gap-2 ${className}`}>
      {canGrant ? (
        <button
          type="button"
          className="los-btn-primary min-h-[40px] w-full max-w-full px-4 text-[0.84rem]"
          disabled={!authToken || busy !== null}
          onClick={() => void handleGrant()}
        >
          {busy === 'grant' ? 'Granting…' : 'Allow reattempt'}
        </button>
      ) : null}
      {canRecheck ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[rgba(23,44,113,0.1)] bg-[#f8fafd] px-4 py-3">
          <div className="min-w-0 flex-[1_1_220px]">
            <p className="m-0 text-[0.84rem] font-bold text-brand-navy">Bank verification</p>
            <p className="m-0 mt-0.5 text-[0.78rem] leading-[1.45] text-brand-muted">
              {actionHint(row, canGrant)}
            </p>
          </div>
          <RecheckPennyDropMenu
            applicationUuid={applicationUuid}
            authToken={authToken}
            busy={busy === 'recheck'}
            disabled={!authToken || busy !== null}
            onSelect={(vendor) => void handleRecheck(vendor)}
          />
        </div>
      ) : canGrant ? (
        <p className="m-0 text-[0.78rem] leading-[1.45] text-brand-muted">{actionHint(row, true)}</p>
      ) : null}
      {feedback ? (
        <p
          role="status"
          className={`m-0 text-[0.82rem] leading-[1.45] ${
            feedback.tone === 'ok' ? 'text-[var(--ok,#15803d)]' : 'text-[var(--bad,#b91c1c)]'
          }`}
        >
          {feedback.text}
        </p>
      ) : null}
    </div>
  );
}

function RecheckPennyDropMenu({
  applicationUuid,
  authToken,
  busy,
  disabled,
  onSelect,
}: {
  applicationUuid: string;
  authToken: string | null;
  busy: boolean;
  disabled: boolean;
  onSelect: (vendor: PennyDropRecheckVendor) => void;
}) {
  const [open, setOpen] = useState(false);
  const [vendors, setVendors] = useState<PennyDropRecheckVendor[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || vendors || !authToken) return;
    let cancelled = false;
    setLoadError(null);
    getPennyDropVendors(authToken, applicationUuid)
      .then((rows) => {
        if (!cancelled) setVendors(rows);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Failed to load penny-drop vendors.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, vendors, authToken, applicationUuid]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        className="inline-flex min-h-[38px] items-center gap-2 whitespace-nowrap rounded-[8px] border border-[rgba(23,44,113,0.22)] bg-white px-4 text-[0.82rem] font-bold text-brand-navy hover:bg-[rgba(23,44,113,0.04)] disabled:cursor-not-allowed disabled:opacity-55"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {busy ? 'Rechecking…' : 'Recheck'}
        {busy ? null : (
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0 opacity-80">
            <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        )}
      </button>
      {open && !disabled ? (
        <div
          role="menu"
          aria-label="Choose penny-drop vendor"
          className="absolute right-0 top-[calc(100%+6px)] z-40 min-w-[220px] overflow-hidden rounded-[12px] border border-[rgba(23,44,113,0.12)] bg-white p-1 shadow-[0_12px_36px_rgba(23,44,113,0.14)]"
        >
          <p className="m-0 px-3 pb-1 pt-2 text-[0.64rem] font-extrabold uppercase tracking-[0.08em] text-brand-muted">
            Penny-drop vendor
          </p>
          {loadError ? (
            <p className="m-0 px-3 py-2 text-[0.8rem] text-[var(--bad,#b91c1c)]">{loadError}</p>
          ) : !vendors ? (
            <p className="m-0 px-3 py-2 text-[0.8rem] text-brand-muted">Loading vendors…</p>
          ) : vendors.length === 0 ? (
            <p className="m-0 px-3 py-2 text-[0.8rem] text-brand-muted">
              No active penny-drop vendor in Vendor API config.
            </p>
          ) : (
            vendors.map((vendor, index) => (
              <button
                key={vendor.vendorName}
                type="button"
                role="menuitem"
                disabled={!vendor.supported}
                className="flex w-full min-h-[40px] items-center justify-between gap-3 rounded-[8px] px-3 text-left text-[0.82rem] font-bold text-brand-navy hover:bg-[rgba(20,150,243,0.08)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                onClick={() => {
                  setOpen(false);
                  onSelect(vendor);
                }}
              >
                <span className="truncate">{vendor.vendorName}</span>
                <span className="shrink-0 text-[0.68rem] font-semibold text-brand-muted">
                  {!vendor.supported ? 'Not integrated' : index === 0 ? 'Primary' : 'Backup'}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
