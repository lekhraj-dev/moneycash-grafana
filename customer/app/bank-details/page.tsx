'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CustomerJourneyGuard } from '@/components/auth/customer-journey-guard';
import { lookupBankIfsc, submitVerifiedBankDetails } from '@/lib/api/lead';
import { formatAddressForDisplay } from '@/lib/format-address';
import { IFSC_CODE_LENGTH, getIfscValidationError, isValidIfscCode, normalizeIfscInput } from '@/lib/ifsc';
import { useCustomerSession } from '@/components/providers/customer-session-provider';
import { isBankVerificationRetryExhausted } from '@/lib/api/customer-session';
import { LoanLandingShell } from '@/components/home/loan-landing-shell';

/** Cap when the bank has no per-bank limit on file. */
const ACCOUNT_NUMBER_MAX_LENGTH = 18;

const DETAIL_LABELS: Record<string, string> = {
  bankName: 'Bank name',
  ifsc: 'IFSC',
  branch: 'Branch',
  address: 'Address',
  city: 'City',
  district: 'District',
  state: 'State',
  pincode: 'Pincode',
  centre: 'Centre',
  micr: 'MICR',
  contact: 'Contact',
  bankCode: 'Bank code',
  iso3166: 'Region',
  rtgsAvailable: 'RTGS',
  neftAvailable: 'NEFT',
  impsAvailable: 'IMPS',
  upiAvailable: 'UPI',
  swift: 'SWIFT',
};

/** Location fields the IFSC vendor returns in ALL CAPS; codes like IFSC/MICR must stay as-is. */
const TITLE_CASED_DETAIL_KEYS = new Set(['bankName', 'branch', 'address', 'city', 'district', 'state', 'centre']);

function formatCell(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const s = String(v).trim();
  return s.length ? s : null;
}

function IfscDetailPanel({ details }: { details: Record<string, unknown> }) {
  const rows: Array<{ key: string; label: string; value: string }> = [];
  const orderedKeys = [
    ...Object.keys(DETAIL_LABELS),
    ...Object.keys(details).filter((k) => !DETAIL_LABELS[k] && k !== 'vendorResponse'),
  ];
  const seen = new Set<string>();
  for (const k of orderedKeys) {
    if (seen.has(k)) continue;
    const val = formatCell(details[k]);
    if (!val) continue;
    seen.add(k);
    const label =
      DETAIL_LABELS[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
    const value = TITLE_CASED_DETAIL_KEYS.has(k) ? (formatAddressForDisplay(val) ?? val) : val;
    rows.push({ key: k, label, value });
  }
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/90 p-4">
      <p className="m-0 mb-3 text-[0.7rem] font-black text-slate-500 uppercase tracking-wider">IFSC details</p>
      <dl className="grid gap-2 text-sm max-h-[280px] overflow-y-auto pr-1">
        {rows.slice(0, 18).map((row) => (
          <div key={row.key} className="grid grid-cols-[minmax(0,0.42fr)_1fr] gap-2">
            <dt className="text-brand-muted font-medium">{row.label}</dt>
            <dd className="m-0 text-brand-navy font-semibold break-words">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function BankDetailsPage() {
  const router = useRouter();
  const { session, refresh, loading: sessionLoading } = useCustomerSession();

  const [accountNumber, setAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [ifscTouched, setIfscTouched] = useState(false);

  const [ifscLookup, setIfscLookup] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [ifscDetails, setIfscDetails] = useState<Record<string, unknown> | null>(null);
  const [ifscLookupNote, setIfscLookupNote] = useState('');
  /** Longest valid account number for the looked-up bank; null until the lookup returns or when unknown. */
  const [bankMaxAccountLength, setBankMaxAccountLength] = useState<number | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [verificationProgress, setVerificationProgress] = useState<{
    attemptsUsed: number;
    attemptsAllowed: number;
    retryLimitReached: boolean;
  } | null>(null);

  const accountHolderDisplay =
    session?.authenticated === true ? (session.profile?.fullName?.trim() ?? '') : '';

  const normalizedAccount = accountNumber.replace(/\D/g, '');
  const normalizedConfirmAccount = confirmAccountNumber.replace(/\D/g, '');
  const accountMaxLength = bankMaxAccountLength ?? ACCOUNT_NUMBER_MAX_LENGTH;
  const bankDisplayName =
    ifscDetails && typeof ifscDetails.bankName === 'string' && ifscDetails.bankName.trim()
      ? ifscDetails.bankName.trim()
      : 'this bank';
  // Derived (not event-driven) so it holds whichever of account number / IFSC is entered first.
  // Never trim what the customer typed: an extra digit can be anywhere, so they must fix it themselves.
  const accountTooLong =
    normalizedAccount.length > accountMaxLength || normalizedConfirmAccount.length > accountMaxLength;
  const accountTooLongMessage = accountTooLong
    ? bankMaxAccountLength !== null
      ? `Account number for ${bankDisplayName} can have at most ${bankMaxAccountLength} digits. Please check and correct it.`
      : `Account number can have at most ${ACCOUNT_NUMBER_MAX_LENGTH} digits. Please check and correct it.`
    : null;
  const accountsMatch =
    normalizedAccount.length >= 9 &&
    normalizedConfirmAccount.length >= 9 &&
    normalizedAccount === normalizedConfirmAccount;
  const accountMismatch =
    normalizedConfirmAccount.length >= 9 && normalizedAccount !== normalizedConfirmAccount;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (sessionLoading) return;
    if (session?.authenticated !== true) return;
    // DigiLocker capture alone is not full KYC — keep users off bank until journey.kycCompleted.
    if (!session.journey.kycCompleted) {
      router.replace('/kyc');
      return;
    }
    if (session.journey.bankNameReviewPending) {
      router.replace(
        session.journey.referencesCompleted && session.journey.loanDocumentsAccepted
          ? '/thank-you'
          : '/references',
      );
      return;
    }
    if (
      isBankVerificationRetryExhausted(session) &&
      session.journey.referencesCompleted &&
      session.journey.loanDocumentsAccepted
    ) {
      router.replace('/thank-you');
    }
  }, [router, session, sessionLoading]);

  useEffect(() => {
    if (session?.authenticated !== true) return;
    setVerificationProgress(session.bankVerificationProgress ?? null);
  }, [session]);

  const retryLimitReached = verificationProgress?.retryLimitReached === true;
  const attemptsRemaining = verificationProgress
    ? Math.max(0, verificationProgress.attemptsAllowed - verificationProgress.attemptsUsed)
    : null;

  const normalizedIfsc = ifscCode.trim().toUpperCase();
  const ifscValidationError = getIfscValidationError(ifscCode, {
    touched: ifscTouched || normalizedIfsc.length === IFSC_CODE_LENGTH,
  });

  useEffect(() => {
    setBankMaxAccountLength(null);
    if (!isValidIfscCode(normalizedIfsc)) {
      setIfscLookup('idle');
      setIfscDetails(null);
      setIfscLookupNote('');
      return;
    }

    let cancelled = false;
    setIfscLookup('loading');
    setIfscLookupNote('');
    const handle = setTimeout(() => {
      void (async () => {
        try {
          const out = await lookupBankIfsc(normalizedIfsc);
          if (cancelled) return;
          if (!out) {
            setIfscLookup('error');
            setIfscDetails(null);
            setIfscLookupNote('No response from IFSC lookup.');
            return;
          }
          if (!out.configured) {
            setIfscLookup('error');
            setIfscDetails(null);
            setIfscLookupNote(out.skipReason ?? 'IFSC lookup is not configured.');
            return;
          }
          if (!out.ok || !out.details || Object.keys(out.details).length === 0) {
            setIfscLookup('error');
            setIfscDetails(null);
            setIfscLookupNote('Something went wrong while looking up this IFSC. Please try again.');
            return;
          }
          setIfscDetails(out.details);
          setBankMaxAccountLength(
            typeof out.maxAccountLength === 'number' && out.maxAccountLength > 0 ? out.maxAccountLength : null,
          );
          setIfscLookup('ok');
        } catch (e) {
          if (cancelled) return;
          setIfscLookup('error');
          setIfscDetails(null);
          setIfscLookupNote(e instanceof Error ? e.message : 'IFSC lookup failed.');
        }
      })();
    }, 480);

    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [normalizedIfsc]);

  const ifscFieldMessage = ifscValidationError ?? (ifscLookup === 'error' ? ifscLookupNote : null);
  const ifscFieldMessageIsError = Boolean(ifscValidationError || ifscLookup === 'error');

  const canSubmit =
    !retryLimitReached &&
    accountHolderDisplay.length >= 2 &&
    accountsMatch &&
    /^\d{9,18}$/.test(normalizedAccount) &&
    !accountTooLong &&
    isValidIfscCode(normalizedIfsc) &&
    ifscLookup === 'ok' &&
    ifscDetails !== null;

  function openConfirm() {
    setError('');
    setIfscTouched(true);
    if (ifscValidationError) {
      setError(ifscValidationError);
      return;
    }
    if (accountTooLongMessage) {
      setError(accountTooLongMessage);
      return;
    }
    if (!canSubmit) {
      if (ifscLookup === 'loading') {
        setError('Please wait while we fetch branch details for your IFSC.');
        return;
      }
      if (ifscLookup === 'error' && ifscLookupNote) {
        setError(ifscLookupNote);
        return;
      }
      setError('Enter a valid account number and confirmation, wait for branch details to load, and ensure your name is on file.');
      return;
    }
    setConfirmOpen(true);
  }

  async function confirmAndVerify() {
    // Last guard before the vendor call: never send an account number longer than the bank allows.
    if (accountTooLongMessage) {
      setConfirmOpen(false);
      setError(accountTooLongMessage);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const bankName =
        ifscDetails && typeof ifscDetails.bankName === 'string' ? ifscDetails.bankName.trim() : undefined;
      const res = await submitVerifiedBankDetails({
        accountNumber: normalizedAccount,
        confirmAccountNumber: normalizedConfirmAccount,
        ifscCode: ifscCode.trim().toUpperCase(),
        verifiedBankName: bankName,
      });
      if (!res) {
        setConfirmOpen(false);
        setError('Empty response from bank verification.');
        return;
      }
      setVerificationProgress({
        attemptsUsed: res.attemptsUsed,
        attemptsAllowed: res.attemptsAllowed,
        retryLimitReached: res.retryLimitReached,
      });
      if (!res.success || !res.pennyDropOk) {
        setConfirmOpen(false);
        const terminal =
          res.applicationStatus === 'PENNYDROP_FAILED' || res.retryLimitReached === true;
        await refresh();
        if (terminal) {
          router.replace('/references');
          return;
        }
        setError(
          res.message?.trim() ||
            'Bank verification failed. Please check your account details and try again.',
        );
        return;
      }
      setConfirmOpen(false);
      await refresh();
      router.replace('/references');
    } catch (e) {
      setConfirmOpen(false);
      setError(e instanceof Error ? e.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  }

  const journeyPanel = retryLimitReached ? (
    <div className="h-full flex flex-col justify-center">
      <div className="mb-6">
        <h1 className="text-2xl md:text-[2.2rem] font-extrabold text-brand-navy mb-4 tracking-tight leading-[1.1]">
          Continue your application
        </h1>
        <p className="m-0 text-[0.95rem] leading-relaxed text-slate-600">
          We could not verify your bank account automatically. You can still finish the remaining steps.
        </p>
        <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm font-semibold text-amber-950 leading-relaxed">
          After you complete references and eSign, one of our representatives will call you shortly.
        </div>
        <button
          type="button"
          className="mt-6 mc-btn-primary py-3 px-6"
          onClick={() => router.replace('/references')}
        >
          Continue
        </button>
      </div>
    </div>
  ) : (
    <div className="h-full flex flex-col justify-center">
      <div className="mb-6">
        <h1 className="text-2xl md:text-[2.2rem] font-extrabold text-brand-navy mb-4 tracking-tight leading-[1.1]">
          Verify your bank details
        </h1>

        <div className="grid gap-4">
          <div>
            <label className="block text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">
              Account holder name
            </label>
            <input
              className="w-full h-[52px] rounded-xl border border-slate-200 bg-slate-50 px-4 text-[0.95rem] font-bold text-brand-navy outline-none cursor-default"
              type="text"
              readOnly
              aria-readonly="true"
              value={accountHolderDisplay}
              placeholder="From your application — complete personal details if empty"
            />
          </div>
          <div>
            <label className="block text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">
              IFSC code
            </label>
            <input
              className={[
                'w-full h-[52px] rounded-xl border bg-white px-4 text-[0.95rem] font-bold text-brand-navy focus:ring-2 outline-none transition-all uppercase',
                ifscFieldMessageIsError
                  ? 'border-red-300 focus:ring-red-200'
                  : 'border-slate-200 focus:ring-brand-blue/20',
              ].join(' ')}
              type="text"
              placeholder="HDFC0001234"
              value={ifscCode}
              maxLength={IFSC_CODE_LENGTH}
              onChange={(e) => {
                setIfscTouched(false);
                setIfscCode(normalizeIfscInput(e.target.value));
              }}
              onBlur={() => setIfscTouched(true)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={ifscFieldMessageIsError}
              aria-describedby="ifsc-field-help"
              disabled={retryLimitReached}
            />
            {ifscLookup === 'loading' ? (
              <p className="mt-1.5 ml-1 text-[0.75rem] text-slate-500">Looking up IFSC…</p>
            ) : null}
            {ifscFieldMessage ? (
              <p
                className={[
                  'mt-1.5 ml-1 text-[0.75rem] font-semibold',
                  ifscFieldMessageIsError ? 'text-red-600' : 'text-slate-500',
                ].join(' ')}
              >
                {ifscFieldMessage}
              </p>
            ) : null}
            {ifscLookup === 'ok' && ifscDetails ? (
              <p className="mt-1.5 ml-1 text-[0.75rem] font-semibold text-emerald-600">IFSC verified — branch details loaded.</p>
            ) : null}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">
                Account number
              </label>
              <input
                className="w-full h-[52px] rounded-xl border border-slate-200 bg-white px-4 text-[0.95rem] font-bold text-brand-navy focus:ring-2 focus:ring-brand-blue/20 outline-none transition-all tracking-widest"
                type="password"
                placeholder={`9-${accountMaxLength} digit number`}
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, ACCOUNT_NUMBER_MAX_LENGTH))}
                inputMode="numeric"
                autoComplete="off"
                disabled={retryLimitReached}
              />
              {accountTooLongMessage ? (
                <p className="mt-1.5 ml-1 text-[0.75rem] font-semibold text-red-600">{accountTooLongMessage}</p>
              ) : null}
            </div>
            <div>
              <label className="block text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider mb-2 ml-1">
                Confirm account number
              </label>
              <input
                className={[
                  'w-full h-[52px] rounded-xl border bg-white px-4 text-[0.95rem] font-bold text-brand-navy focus:ring-2 outline-none transition-all',
                  accountMismatch
                    ? 'border-red-300 focus:ring-red-200'
                    : 'border-slate-200 focus:ring-brand-blue/20',
                ].join(' ')}
                type="text"
                placeholder="Re-enter account number"
                value={confirmAccountNumber}
                onChange={(e) => setConfirmAccountNumber(e.target.value.replace(/\D/g, '').slice(0, ACCOUNT_NUMBER_MAX_LENGTH))}
                inputMode="numeric"
                disabled={retryLimitReached}
              />
              {accountMismatch ? (
                <p className="mt-1.5 ml-1 text-[0.75rem] font-semibold text-red-600">
                  Account numbers do not match.
                </p>
              ) : null}
            </div>
          </div>
          {ifscLookup === 'ok' && ifscDetails ? <IfscDetailPanel details={ifscDetails} /> : null}

          {attemptsRemaining !== null && !retryLimitReached ? (
            <p className="m-0 text-[0.8rem] text-slate-500">
              Bank verification attempts remaining: <strong>{attemptsRemaining}</strong> of{' '}
              {verificationProgress?.attemptsAllowed ?? attemptsRemaining}
            </p>
          ) : null}

          {retryLimitReached ? (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-100 text-amber-900 text-[0.85rem] font-semibold leading-relaxed">
              We could not verify your bank account automatically. You can still finish your application — one of
              our representatives will call you after you complete the remaining steps.
            </div>
          ) : null}

          {error ? (
            <div className="p-3 rounded-lg bg-red-50 border border-red-100 flex items-center gap-2 text-red-600 text-[0.85rem] font-bold">
              {error}
            </div>
          ) : null}

          <div className="mt-2 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              disabled={busy || !canSubmit}
              onClick={() => openConfirm()}
              className="mc-btn-primary flex-1 py-4 text-[1rem] disabled:opacity-50"
            >
              Submit details
            </button>
          </div>
        </div>
      </div>

      {confirmOpen ? (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bank-confirm-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl border border-slate-200 grid gap-4">
            <h2 id="bank-confirm-title" className="m-0 text-lg font-black text-brand-navy">
              Confirm details
            </h2>
            <p className="m-0 text-sm text-slate-600 leading-relaxed">
              Please confirm the bank account and IFSC details below are correct. We will run a one-paise verification
              with your bank using the account holder name on file.
            </p>
            <ul className="m-0 pl-4 text-sm text-brand-navy space-y-1.5 list-disc">
              <li>
                <span className="font-semibold">Account holder:</span> {accountHolderDisplay || '—'}
              </li>
              <li>
                <span className="font-semibold">Account number:</span> {normalizedAccount || '—'}
              </li>
              <li>
                <span className="font-semibold">IFSC:</span> {ifscCode.trim().toUpperCase() || '—'}
              </li>
              {ifscDetails && formatCell(ifscDetails.bankName) ? (
                <li>
                  <span className="font-semibold">Bank:</span> {String(ifscDetails.bankName)}
                </li>
              ) : null}
              {ifscDetails && formatCell(ifscDetails.branch) ? (
                <li>
                  <span className="font-semibold">Branch:</span> {String(ifscDetails.branch)}
                </li>
              ) : null}
            </ul>
            <div className="flex flex-col-reverse sm:flex-row gap-3 pt-2">
              <button
                type="button"
                className="py-3 rounded-xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200"
                disabled={busy}
                onClick={() => setConfirmOpen(false)}
              >
                No, go back
              </button>
              <button
                type="button"
                className="mc-btn-primary flex-1 py-3"
                disabled={busy}
                onClick={() => void confirmAndVerify()}
              >
                {busy ? 'Verifying…' : 'Yes, verify & submit'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <CustomerJourneyGuard>
      <div className="flex min-h-screen w-full flex-col selection:bg-[#ffc519]/30 bg-[#fffdf8] lg:min-h-0 lg:bg-transparent">
        <main className="relative flex grow flex-col items-center justify-center p-0">
          <div className="pointer-events-none absolute inset-0 overflow-hidden lg:hidden">
            <div className="absolute top-0 left-1/2 h-[600px] w-[100vw] -translate-x-1/2 bg-[radial-gradient(ellipse_at_top,_rgba(20,150,243,0.06)_0%,_transparent_60%)]" />
          </div>

          <LoanLandingShell
            showSpeedometer
            journeyPanel={journeyPanel}
            leftTitle={
              <>
                Instant <span className="text-[#60a5fa]">Disbursement</span>
              </>
            }
            leftDescription="We verify your account securely before crediting your loan. Review IFSC details, then confirm to submit your application for review."
            leftInfographic={
              <svg viewBox="0 0 400 400" className="w-full h-full drop-shadow-2xl" fill="none" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <linearGradient id="moneyGrad" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#34d399" />
                    <stop offset="100%" stopColor="#059669" />
                  </linearGradient>
                </defs>
                <g transform="translate(100, 120)">
                  <path d="M0 120 H200 V140 H0 Z" fill="#1e3a8a" />
                  <path d="M20 120 V50 H180 V120" fill="#1e40af" />
                  <path d="M10 50 L100 0 L190 50 Z" fill="#1e3a8a" />
                  <rect x="40" y="70" width="20" height="30" fill="rgba(255,255,255,0.2)" />
                  <rect x="90" y="70" width="20" height="30" fill="rgba(255,255,255,0.2)" />
                  <rect x="140" y="70" width="20" height="30" fill="rgba(255,255,255,0.2)" />
                  <circle cx="220" cy="40" r="30" fill="url(#moneyGrad)" className="animate-bounce" />
                  <text x="220" y="50" textAnchor="middle" fill="white" fontSize="30" fontWeight="bold">
                    ₹
                  </text>
                  <path d="M180 40 Q250 40 250 100" stroke="#facc15" strokeWidth="6" strokeDasharray="10,5" fill="none" />
                  <path d="M245 95 L250 105 L255 95" fill="#facc15" />
                </g>
              </svg>
            }
            mobileStepLabel="Bank"
            mobileOnBack={() => router.push('/kyc')}
          />
        </main>
      </div>
    </CustomerJourneyGuard>
  );
}
