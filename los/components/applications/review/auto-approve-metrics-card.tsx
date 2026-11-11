'use client';

import {
  getApplicationAutoApproveMetrics,
  type AutoApproveMetricCheck,
  type AutoApproveMetrics,
} from '@/lib/api';
import { useCallback, useEffect, useState } from 'react';

function resultLabel(status: AutoApproveMetricCheck['status']): string {
  if (status === 'passed') return 'Passed';
  if (status === 'failed') return 'Failed';
  return 'Skipped';
}

export function AutoApproveMetricsCard({
  applicationUuid,
  authToken,
  refreshKey,
}: {
  applicationUuid: string;
  authToken: string | null;
  refreshKey: string;
}) {
  const [metrics, setMetrics] = useState<AutoApproveMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!authToken) {
      setMetrics(null);
      setError('Session expired - please log in again.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getApplicationAutoApproveMetrics(authToken, applicationUuid);
      setMetrics(data);
    } catch (e) {
      setMetrics(null);
      setError(e instanceof Error ? e.message : 'Failed to load auto-approve metrics.');
    } finally {
      setLoading(false);
    }
  }, [applicationUuid, authToken]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <section className="card auto-approve-metrics" aria-label="Auto-approve metrics">
      <div className="card-h">
        <span className="ico" aria-hidden>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M9 11l3 3L22 4" />
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
        </span>
        <h3>Auto-approve metrics</h3>
        {metrics ? (
          <div className="right">
            <span className="chip ok">{metrics.passedCount} passed</span>
            <span className={`chip${metrics.failedCount > 0 ? ' bad' : ''}`}>{metrics.failedCount} failed</span>
          </div>
        ) : null}
      </div>
      <div className="card-b">
        {loading ? (
          <p className="auto-approve-metrics-note">Loading auto-approve parameters…</p>
        ) : error ? (
          <div className="auto-approve-metrics-note">
            <p>{error}</p>
            <button type="button" className="navbtn" onClick={() => void load()}>
              Retry
            </button>
          </div>
        ) : metrics ? (
          <>
            <p className="auto-approve-metrics-note">
              {metrics.wouldAutoApprove
                ? 'All required auto-approve gates currently pass.'
                : 'Auto-approve did not pass. Failed parameters are listed below.'}
              {metrics.note ? ` ${metrics.note}` : ''}
            </p>
            <div className="auto-approve-metrics-table-wrap">
              <table className="auto-approve-metrics-table">
                <thead>
                  <tr>
                    <th>Parameter</th>
                    <th>Actual</th>
                    <th>Required</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.checks.map((check) => (
                    <tr key={check.key} className={`is-${check.status}`}>
                      <td>
                        <div className="aam-label">{check.label}</div>
                        {check.detail ? <div className="aam-detail">{check.detail}</div> : null}
                      </td>
                      <td>{check.actual ?? '—'}</td>
                      <td>{check.required ?? '—'}</td>
                      <td>
                        <span className={`chip${check.status === 'passed' ? ' ok' : check.status === 'failed' ? ' bad' : ''}`}>
                          {resultLabel(check.status)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
