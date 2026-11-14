'use client';

import { disburseRejectedApplications, type RejectedCaseDisbursalResult } from '@/lib/api';
import { NBFC_PARTNER_FILTER_OPTIONS } from '@/lib/nbfc-partner';
import { FormEvent, useState } from 'react';
import { cx, getLosToken } from '@/components/eligibility/eligibility-ui';

const INPUT_CLASS =
  'rounded-[10px] border border-[rgba(23,44,113,0.12)] px-3 py-2 text-[0.88rem] font-normal';
const MAX_APPLICATIONS = 50;

function parseApplicationNumbers(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const id = part.trim().toUpperCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function kfsLabel(row: RejectedCaseDisbursalResult['rows'][number]): string {
  if (row.kfsEmail === 'sent') return 'Sent';
  if (row.kfsEmail === 'failed') return row.kfsMessage ?? 'Not sent';
  return '—';
}

export function RejectedDisbursalPanel() {
  const [applicationNumbers, setApplicationNumbers] = useState('');
  const [nbfc, setNbfc] = useState('');
  const [disbursedDate, setDisbursedDate] = useState('');
  const [utr, setUtr] = useState('');
  const [sendSanctionKfs, setSendSanctionKfs] = useState(false);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [result, setResult] = useState<RejectedCaseDisbursalResult | null>(null);

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setRequestError(null);
    setResult(null);

    const token = getLosToken();
    if (!token) {
      setRequestError('Session expired. Sign in again.');
      return;
    }

    const numbers = parseApplicationNumbers(applicationNumbers);
    if (numbers.length === 0) {
      setRequestError('Enter at least one application number.');
      return;
    }
    if (numbers.length > MAX_APPLICATIONS) {
      setRequestError(`Enter at most ${MAX_APPLICATIONS} application numbers.`);
      return;
    }
    const invalid = numbers.find((id) => !/^[A-Z0-9]{12}$/.test(id));
    if (invalid) {
      setRequestError(`${invalid} is not a 12-character application number.`);
      return;
    }
    const selectedNbfc = nbfc === 'AASRA' || nbfc === 'ZONEX' ? nbfc : null;
    if (!selectedNbfc) {
      setRequestError('Select an NBFC.');
      return;
    }
    const utrValue = utr.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9/-]{5,49}$/.test(utrValue)) {
      setRequestError('UTR must be 6–50 letters, digits, or hyphens.');
      return;
    }

    setLoading(true);
    try {
      const response = await disburseRejectedApplications(token, {
        applicationNumbers: numbers,
        nbfc: selectedNbfc,
        disbursedDate,
        utr: utrValue,
        sendSanctionKfs,
      });
      setResult(response);
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Could not mark these applications disbursed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid gap-5">
      <p className="m-0 max-w-3xl text-[0.88rem] leading-[1.55] text-brand-muted">
        Record rejected applications as disbursed when the money has already gone out. The same NBFC,
        disbursed date, and UTR are saved on every application in this submit. No bank payout is sent.
        Each case needs a selected loan amount, interest, fees, and bank account. The lead is moved off
        Rejected so the application shows as Disbursed.
      </p>

      <form onSubmit={handleSubmit} className="grid gap-4 rounded-[16px] border border-[rgba(23,44,113,0.1)] bg-white p-5">
        <label className="grid gap-1.5 text-[0.8rem] font-bold text-brand-navy">
          Application numbers
          <textarea
            required
            rows={5}
            value={applicationNumbers}
            onChange={(e) => setApplicationNumbers(e.target.value.toUpperCase())}
            className={`${INPUT_CLASS} font-mono`}
            placeholder={'MCA2026K7M2Q\nAPP2026ABCD12'}
          />
          <span className="font-normal text-brand-muted">
            Separate with commas, spaces, or new lines. Up to {MAX_APPLICATIONS}.
          </span>
        </label>

        <div className="grid gap-4 md:grid-cols-3">
          <label className="grid gap-1.5 text-[0.8rem] font-bold text-brand-navy">
            NBFC
            <select
              required
              value={nbfc}
              onChange={(e) => setNbfc(e.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">Select NBFC</option>
              {NBFC_PARTNER_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-[0.8rem] font-bold text-brand-navy">
            Disbursed date
            <input
              type="date"
              required
              max={today}
              value={disbursedDate}
              onChange={(e) => setDisbursedDate(e.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="grid gap-1.5 text-[0.8rem] font-bold text-brand-navy">
            UTR number
            <input
              type="text"
              required
              minLength={6}
              maxLength={50}
              value={utr}
              onChange={(e) => setUtr(e.target.value.trim())}
              className={`${INPUT_CLASS} font-mono`}
              placeholder="HDFCN52026111412345678"
            />
          </label>
        </div>

        <label className="flex items-start gap-2 text-[0.84rem] font-bold text-brand-navy">
          <input
            type="checkbox"
            className="mt-1"
            checked={sendSanctionKfs}
            onChange={(e) => setSendSanctionKfs(e.target.checked)}
          />
          <span>
            Send Sanction cum KFS to customer
            <span className="mt-0.5 block font-normal text-brand-muted">
              The letter uses the selected NBFC. The NBFC is saved either way.
              Send a small batch when this is checked — each letter is generated before the result returns.
            </span>
          </span>
        </label>

        <button
          type="submit"
          disabled={loading}
          className="w-fit cursor-pointer rounded-[12px] bg-brand-blue px-5 py-2.5 text-[0.88rem] font-extrabold text-white disabled:opacity-60"
        >
          {loading ? 'Marking disbursed…' : 'Mark disbursed'}
        </button>
      </form>

      {requestError ? <p className="m-0 text-[0.84rem] font-bold text-[#991b1b]">{requestError}</p> : null}

      {result ? (
        <div className="grid gap-3">
          <p className="m-0 text-[0.88rem] font-bold text-brand-navy">
            {result.summary.disbursed} disbursed, {result.summary.skipped} skipped
            {result.sendSanctionKfs ? '. Sanction cum KFS was requested.' : '.'}
          </p>
          <div className="overflow-x-auto rounded-[16px] border border-[rgba(23,44,113,0.1)] bg-white">
            <table className="w-full min-w-[640px] border-collapse text-left text-[0.84rem]">
              <thead>
                <tr className="border-b border-[rgba(23,44,113,0.08)] text-[0.72rem] uppercase tracking-[0.08em] text-brand-muted">
                  <th className="px-4 py-3 font-extrabold">Application</th>
                  <th className="px-4 py-3 font-extrabold">Result</th>
                  <th className="px-4 py-3 font-extrabold">Loan</th>
                  <th className="px-4 py-3 font-extrabold">Sanction cum KFS</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr key={row.applicationNumber} className="border-b border-[rgba(23,44,113,0.06)] last:border-b-0">
                    <td className="px-4 py-3 font-mono font-bold text-brand-navy">{row.applicationNumber}</td>
                    <td className="px-4 py-3">
                      <span className={cx('font-bold', row.outcome === 'disbursed' ? 'text-[#047857]' : 'text-[#991b1b]')}>
                        {row.outcome === 'disbursed' ? 'Disbursed' : 'Skipped'}
                      </span>
                      {row.message ? <span className="mt-0.5 block text-brand-muted">{row.message}</span> : null}
                    </td>
                    <td className="px-4 py-3 font-mono">{row.loanNumber ?? '—'}</td>
                    <td className="px-4 py-3">{kfsLabel(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
