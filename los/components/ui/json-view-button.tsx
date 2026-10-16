'use client';

import { useState } from 'react';

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** "View" button that opens a JSON payload in a modal with copy support. */
export function JsonViewButton({ label, value }: { label: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  if (value == null) {
    return <span className="text-brand-muted">—</span>;
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(formatJson(value));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="inline-flex min-h-[30px] items-center rounded-[8px] border border-[rgba(23,44,113,0.12)] bg-white px-2.5 text-[0.72rem] font-bold text-brand-blue hover:border-[rgba(20,150,243,0.35)]"
        onClick={() => setOpen(true)}
      >
        View
      </button>
      {open ? (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-[rgba(15,26,46,0.45)] p-4"
          role="dialog"
          aria-modal="true"
          aria-label={label}
          onClick={() => setOpen(false)}
        >
          <div
            className="flex max-h-[min(82vh,880px)] w-full max-w-[720px] flex-col overflow-hidden rounded-[16px] border border-[rgba(23,44,113,0.12)] bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-[rgba(23,44,113,0.08)] px-4 py-3">
              <h3 className="m-0 text-[0.92rem] font-extrabold text-brand-navy">{label}</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-[32px] items-center rounded-full border border-[rgba(23,44,113,0.12)] bg-white px-3 text-[0.74rem] font-bold text-brand-navy hover:border-[rgba(20,150,243,0.35)]"
                  onClick={() => void handleCopy()}
                >
                  {copied ? 'Copied' : 'Copy JSON'}
                </button>
                <button
                  type="button"
                  className="inline-flex min-h-[32px] items-center rounded-full border border-[rgba(23,44,113,0.12)] bg-white px-3 text-[0.74rem] font-bold text-brand-muted hover:text-brand-navy"
                  onClick={() => setOpen(false)}
                >
                  Close
                </button>
              </div>
            </div>
            <pre className="m-0 flex-1 overflow-auto bg-[#0f172a] p-4 text-[0.72rem] leading-relaxed text-[#e2e8f0]">
              <code>{formatJson(value)}</code>
            </pre>
          </div>
        </div>
      ) : null}
    </>
  );
}
