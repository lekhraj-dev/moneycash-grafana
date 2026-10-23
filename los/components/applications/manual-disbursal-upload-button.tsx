'use client';

import {
  uploadManualDisbursalFile,
  type ManualDisbursalRowOutcome,
  type ManualDisbursalUploadResult,
} from '@/lib/api';
import { getLosToken as getToken } from '@/lib/auth';
import { useRef, useState } from 'react';

const OUTCOME_LABELS: Record<ManualDisbursalRowOutcome, string> = {
  ready: 'Ready',
  disbursed: 'Disbursed',
  already_disbursed: 'Already disbursed',
  skipped: 'Skipped',
  error: 'Error',
};

const OUTCOME_STYLES: Record<ManualDisbursalRowOutcome, { background: string; color: string }> = {
  ready: { background: 'rgba(20,150,243,0.1)', color: '#1478c8' },
  disbursed: { background: 'rgba(16,185,129,0.12)', color: '#047857' },
  already_disbursed: { background: 'rgba(100,116,139,0.12)', color: '#475569' },
  skipped: { background: 'rgba(245,158,11,0.12)', color: '#b45309' },
  error: { background: 'rgba(239,68,68,0.1)', color: '#dc2626' },
};

const SUMMARY_ORDER: ManualDisbursalRowOutcome[] = ['ready', 'disbursed', 'already_disbursed', 'skipped', 'error'];

function formatAmount(amount: number | null): string {
  if (amount == null) return '—';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(amount);
}

/** Admin-only: upload the IDFC bank return sheet, preview the rows, then mark paid ones DISBURSED. */
export function ManualDisbursalUploadButton({ onCompleted }: { onCompleted: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<'validating' | 'applying' | null>(null);
  const [result, setResult] = useState<ManualDisbursalUploadResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = file != null;
  const applied = result != null && !result.dryRun;

  const run = async (selected: File, dryRun: boolean) => {
    const token = getToken();
    if (!token) {
      setError('Session expired — please log in again.');
      return;
    }
    setBusy(dryRun ? 'validating' : 'applying');
    setError(null);
    try {
      setResult(await uploadManualDisbursalFile(token, selected, dryRun));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process the disbursal file.');
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    if (busy) return;
    const shouldReload = applied;
    setFile(null);
    setResult(null);
    setError(null);
    if (shouldReload) onCompleted();
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="hidden"
        onChange={(event) => {
          const selected = event.target.files?.[0] ?? null;
          event.target.value = '';
          if (!selected) return;
          setFile(selected);
          setResult(null);
          void run(selected, true);
        }}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        title="Upload the IDFC bank return (.xlsx) to mark SUCCESS rows as disbursed and store UTRs"
        className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(16,185,129,0.4)] bg-[rgba(16,185,129,0.07)] px-3 text-[0.8rem] font-bold text-[#047857] transition-colors hover:bg-[rgba(16,185,129,0.14)]"
      >
        Upload disbursed file
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(10,28,66,0.42)] p-4 backdrop-blur-[4px]"
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-disbursal-upload-title"
        >
          <div
            className="flex max-h-[85vh] w-full max-w-[920px] flex-col rounded-[16px] border border-[rgba(23,44,113,0.12)] bg-white p-5 shadow-[0_20px_56px_rgba(23,44,113,0.22)]"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="manual-disbursal-upload-title" className="m-0 text-[1.05rem] font-extrabold text-brand-navy">
              {applied ? 'Manual disbursal applied' : 'Review manual disbursal file'}
            </h2>
            <p className="m-0 mt-1 text-[0.82rem] leading-snug text-brand-muted">
              <strong className="text-brand-text">{file.name}</strong> — rows with Status SUCCESS are marked disbursed on
              their Transaction Date and the UTR is stored. Account number and IFSC must match the application. No
              Easebuzz payout is sent.
            </p>

            {busy ? (
              <p className="m-0 mt-4 text-[0.86rem] font-semibold text-brand-text">
                {busy === 'validating' ? 'Checking rows…' : 'Marking applications disbursed…'}
              </p>
            ) : null}

            {error ? (
              <p className="m-0 mt-4 rounded-[10px] border border-[rgba(239,68,68,0.25)] bg-[rgba(254,242,242,0.8)] px-3 py-2 text-[0.82rem] font-semibold text-[#991b1b]">
                {error}
              </p>
            ) : null}

            {result && !busy ? (
              <>
                <div className="mt-4 flex flex-wrap gap-2">
                  {SUMMARY_ORDER.filter((outcome) => result.summary[outcome] > 0).map((outcome) => (
                    <span
                      key={outcome}
                      className="inline-flex items-center rounded-full px-2.5 py-1 text-[0.75rem] font-bold"
                      style={OUTCOME_STYLES[outcome]}
                    >
                      {result.summary[outcome]} {OUTCOME_LABELS[outcome].toLowerCase()}
                    </span>
                  ))}
                  <span className="inline-flex items-center px-1 text-[0.75rem] font-semibold text-brand-muted">
                    of {result.summary.total} rows
                  </span>
                </div>
                <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-[10px] border border-[rgba(23,44,113,0.1)]">
                  <table className="w-full border-collapse text-[0.78rem]">
                    <thead className="sticky top-0 bg-[#f6f8fc] text-left text-[0.68rem] uppercase tracking-[0.06em] text-brand-muted">
                      <tr>
                        <th className="px-3 py-2 font-extrabold">Row</th>
                        <th className="px-3 py-2 font-extrabold">Application ID</th>
                        <th className="px-3 py-2 font-extrabold">Disbursed date</th>
                        <th className="px-3 py-2 font-extrabold">Amount</th>
                        <th className="px-3 py-2 font-extrabold">Status</th>
                        <th className="px-3 py-2 font-extrabold">UTR</th>
                        <th className="px-3 py-2 font-extrabold">Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row) => (
                        <tr key={row.rowNumber} className="border-t border-[rgba(23,44,113,0.08)] align-top">
                          <td className="px-3 py-2 text-brand-muted">{row.rowNumber}</td>
                          <td className="px-3 py-2 font-mono font-semibold text-brand-text">{row.applicationNumber ?? '—'}</td>
                          <td className="whitespace-nowrap px-3 py-2">{row.disbursedDate ?? '—'}</td>
                          <td className="whitespace-nowrap px-3 py-2">{formatAmount(row.amount)}</td>
                          <td className="px-3 py-2">{row.bankTransferStatus ?? '—'}</td>
                          <td className="px-3 py-2 font-mono text-brand-text">{row.utr ?? '—'}</td>
                          <td className="px-3 py-2">
                            <span
                              className="inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[0.7rem] font-bold"
                              style={OUTCOME_STYLES[row.outcome]}
                            >
                              {OUTCOME_LABELS[row.outcome]}
                            </span>
                            {row.message ? <p className="m-0 mt-1 text-[0.74rem] text-brand-muted">{row.message}</p> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                disabled={busy != null}
                className="h-[36px] cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-4 text-[0.82rem] font-bold text-brand-text hover:bg-[rgba(20,150,243,0.06)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {applied ? 'Close' : 'Cancel'}
              </button>
              {!applied && result ? (
                <button
                  type="button"
                  onClick={() => void run(file, false)}
                  disabled={busy != null || result.summary.ready === 0}
                  className="h-[36px] cursor-pointer rounded-[8px] border-0 bg-[#059669] px-4 text-[0.82rem] font-bold text-white hover:bg-[#047857] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Mark {result.summary.ready} as disbursed
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
