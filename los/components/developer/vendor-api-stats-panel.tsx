'use client';

import { getVendorApiLogFilterOptions, getVendorApiLogStats, type VendorApiLogFilterOptions, type VendorApiLogStats } from '@/lib/api';
import { getLosToken } from '@/lib/auth';
import { useCallback, useEffect, useState } from 'react';

function isoDay(d: Date) {
  return d.toISOString().slice(0, 10);
}

function formatDay(day: string) {
  return new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

const inputCls =
  'min-h-[36px] rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-white px-3 text-[0.85rem] font-medium';

function StatCard({ label, value, tone }: { label: string; value: number; tone?: 'ok' | 'bad' | 'warn' }) {
  const color =
    tone === 'ok' ? 'text-[rgb(4,120,87)]' : tone === 'bad' ? 'text-[rgb(185,28,28)]' : tone === 'warn' ? 'text-[rgb(180,83,9)]' : 'text-brand-navy';
  return (
    <div className="rounded-[14px] border border-[rgba(23,44,113,0.1)] bg-white px-4 py-3">
      <span className="block text-[0.68rem] font-extrabold uppercase tracking-[0.08em] text-brand-muted">{label}</span>
      <p className={`m-0 mt-1 text-[1.6rem] font-extrabold leading-none ${color}`}>{value.toLocaleString('en-IN')}</p>
    </div>
  );
}

export function VendorApiStatsPanel() {
  const today = new Date();
  const weekAgo = new Date(Date.now() - 6 * 86_400_000);

  const [provider, setProvider] = useState('');
  const [service, setService] = useState('');
  const [from, setFrom] = useState(isoDay(weekAgo));
  const [to, setTo] = useState(isoDay(today));

  const [providers, setProviders] = useState<string[]>([]);
  const [services, setServices] = useState<string[]>([]);
  const [stats, setStats] = useState<VendorApiLogStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Provider list (reuse the existing filter-options endpoint)
  useEffect(() => {
    const token = getLosToken();
    if (!token) return;
    getVendorApiLogFilterOptions(token)
      .then((o: VendorApiLogFilterOptions) => setProviders(o.providerNames))
      .catch(() => {});
  }, []);

  // Services that belong to the selected provider (no date filter, so the list stays stable)
  useEffect(() => {
    setService('');
    setServices([]);
    const token = getLosToken();
    if (!token || !provider) return;
    getVendorApiLogStats(token, { provider })
      .then((s: VendorApiLogStats) => {
        const names = Array.from(new Set<string>(s.byService.map((r) => r.serviceName))).sort();
        setServices(names);
      })
      .catch(() => {});
  }, [provider]);

  const load = useCallback(async () => {
    const token = getLosToken();
    if (!token) {
      setError('Session expired - please log in again.');
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setStats(await getVendorApiLogStats(token, { provider, service, from, to }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load stats.');
    } finally {
      setLoading(false);
    }
  }, [provider, service, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const t = stats?.totals;
  const successRate = t && t.total ? ((t.success / t.total) * 100).toFixed(1) : '0.0';

  return (
    <div className="grid gap-4">
      {/* Filters */}
      <div className="flex flex-wrap items-end gap-3 rounded-[14px] border border-[rgba(23,44,113,0.1)] bg-white p-4">
        <label className="grid gap-1 text-[0.75rem] font-bold text-brand-muted">
          Provider
          <select className={inputCls} value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="">All providers</option>
            {providers.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-[0.75rem] font-bold text-brand-muted">
          Service
          <select className={inputCls} value={service} onChange={(e) => setService(e.target.value)} disabled={!provider}>
            <option value="">{provider ? 'All services' : 'Select provider first'}</option>
            {services.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-[0.75rem] font-bold text-brand-muted">
          From
          <input type="date" className={inputCls} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="grid gap-1 text-[0.75rem] font-bold text-brand-muted">
          To
          <input type="date" className={inputCls} value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button
          type="button"
          onClick={() => void load()}
          className="min-h-[36px] cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] px-3 text-[0.8rem] font-bold hover:bg-[rgba(20,150,243,0.05)]"
        >
          Refresh
        </button>
      </div>

      {error ? <p className="m-0 text-[0.9rem] font-bold text-[rgb(185,28,28)]">{error}</p> : null}
      {loading && !stats ? <p className="m-0 text-brand-muted">Loading…</p> : null}

      {t ? (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
            <StatCard label="Total calls" value={t.total} />
            <StatCard label="Success" value={t.success} tone="ok" />
            <StatCard label="Failed" value={t.failure} tone="bad" />
            <StatCard label="2xx (200s)" value={t.status2xx} tone="ok" />
            <StatCard label="4xx (400s)" value={t.status4xx} tone="warn" />
            <StatCard label="5xx" value={t.status5xx} tone="bad" />
            <StatCard label="No response" value={t.noResponse} tone="bad" />
          </div>

          {/* Day-wise table */}
          <div className="overflow-x-auto rounded-[14px] border border-[rgba(23,44,113,0.1)] bg-white">
            <h3 className="m-0 border-b border-[rgba(23,44,113,0.07)] px-4 py-3 text-[0.95rem] font-extrabold">
              Day-wise report
            </h3>
            <table className="w-full min-w-[760px] border-collapse text-left text-[0.84rem]">
              <thead className="bg-[rgba(248,250,255,0.96)]">
                <tr className="text-[0.68rem] font-extrabold uppercase tracking-[0.08em] text-brand-muted">
                  <th className="px-4 py-2">Date</th>
                  <th className="px-4 py-2 text-right">Total</th>
                  <th className="px-4 py-2 text-right">Success</th>
                  <th className="px-4 py-2 text-right">Failed</th>
                  <th className="px-4 py-2 text-right">2xx</th>
                  <th className="px-4 py-2 text-right">4xx</th>
                  <th className="px-4 py-2 text-right">5xx</th>
                  <th className="px-4 py-2 text-right">No response</th>
                </tr>
              </thead>
              <tbody>
                {stats!.byDay.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-brand-muted">
                      No calls in this range.
                    </td>
                  </tr>
                ) : (
                  [...stats!.byDay].reverse().map((d) => (
                    <tr key={d.date} className="border-b border-[rgba(23,44,113,0.06)] hover:bg-[rgba(20,150,243,0.03)]">
                      <td className="whitespace-nowrap px-4 py-2 font-medium">{formatDay(d.date)}</td>
                      <td className="px-4 py-2 text-right font-mono font-bold">{d.total}</td>
                      <td className="px-4 py-2 text-right font-mono text-[rgb(4,120,87)]">{d.success}</td>
                      <td className="px-4 py-2 text-right font-mono text-[rgb(185,28,28)]">{d.failure}</td>
                      <td className="px-4 py-2 text-right font-mono">{d.status2xx}</td>
                      <td className="px-4 py-2 text-right font-mono text-[rgb(180,83,9)]">{d.status4xx}</td>
                      <td className="px-4 py-2 text-right font-mono text-[rgb(185,28,28)]">{d.status5xx}</td>
                      <td className="px-4 py-2 text-right font-mono">{d.noResponse}</td>
                    </tr>
                  ))
                )}
              </tbody>
              {stats!.byDay.length > 0 ? (
                <tfoot>
                  <tr className="bg-[rgba(248,250,255,0.96)] font-extrabold">
                    <td className="px-4 py-2">Total</td>
                    <td className="px-4 py-2 text-right font-mono">{t.total}</td>
                    <td className="px-4 py-2 text-right font-mono text-[rgb(4,120,87)]">{t.success}</td>
                    <td className="px-4 py-2 text-right font-mono text-[rgb(185,28,28)]">{t.failure}</td>
                    <td className="px-4 py-2 text-right font-mono">{t.status2xx}</td>
                    <td className="px-4 py-2 text-right font-mono text-[rgb(180,83,9)]">{t.status4xx}</td>
                    <td className="px-4 py-2 text-right font-mono text-[rgb(185,28,28)]">{t.status5xx}</td>
                    <td className="px-4 py-2 text-right font-mono">{t.noResponse}</td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}