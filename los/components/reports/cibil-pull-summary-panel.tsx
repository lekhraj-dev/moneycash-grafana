'use client';

import {
  DataTable,
  type ColumnFilters,
  type DataTableColumn,
  type SortState,
} from '@/components/ui/data-table';
import { DownloadDumpButton } from '@/components/ui/download-dump-button';
import {
  downloadCibilPullSummaryExport,
  getCibilPullSummary,
  type LosCibilPullSummaryRow,
} from '@/lib/api';
import { addIstDays, getIstParts, istYmd } from '@/lib/datetime-range';
import { LOS_PERMISSIONS } from '@/lib/permissions';
import { getLosToken } from '@/lib/auth';
import { useCallback, useEffect, useMemo, useState } from 'react';

const PAGE_SIZE_OPTIONS = [50, 100, 200];
const DEFAULT_SORT = { key: 'pulledAt', dir: 'asc' } as const;

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatDate(ymd: string | null | undefined) {
  if (!ymd) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return ymd;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <article
      className="rounded-[10px] border border-[rgba(23,44,113,0.1)] px-4 py-3"
      style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.97), rgba(240,246,255,0.94))' }}
    >
      <span className="block text-[0.78rem] text-brand-muted">{label}</span>
      <strong className="mt-0.5 block text-[1.55rem] font-extrabold leading-none tracking-[-0.03em]">
        {value.toLocaleString('en-IN')}
      </strong>
    </article>
  );
}

export function CibilPullSummaryPanel() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const debouncedFilters = useDebouncedValue(filters, 300);
  const [rows, setRows] = useState<LosCibilPullSummaryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<{
    totalHits: number;
    http4xx: number;
    http5xx: number;
    successful: number;
    unsuccessful: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingClassification, setPendingClassification] = useState(0);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const rangeActive = Boolean(debouncedFilters.pulledAt?.trim());

  const load = useCallback(async (quiet = false) => {
    if (!debouncedFilters.pulledAt?.trim()) {
      setRows([]);
      setTotal(0);
      setSummary(null);
      setPendingClassification(0);
      setFetchError(null);
      return;
    }
    const token = getLosToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    if (!quiet) {
      setLoading(true);
      setFetchError(null);
    }
    try {
      const result = await getCibilPullSummary(token, {
        page,
        pageSize,
        sortBy: sort?.key,
        sortDir: sort?.dir,
        pulledAt: debouncedFilters.pulledAt,
        provider: debouncedFilters.provider,
      });
      setRows(result.items);
      setTotal(result.total);
      setSummary(result.summary);
      setPendingClassification(result.pendingClassification ?? 0);
      if (quiet) setFetchError(null);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to load the CIBIL pull summary');
      if (!quiet) {
        setRows([]);
        setTotal(0);
        setSummary(null);
        setPendingClassification(0);
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (pendingClassification <= 0) return;
    const timer = window.setInterval(() => {
      void load(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [pendingClassification, load]);

  const yesterday = addIstDays(istYmd(getIstParts()), -1);

  const columns = useMemo<DataTableColumn<LosCibilPullSummaryRow>[]>(
    () => [
      {
        key: 'pulledAt',
        label: 'Date',
        headerClassName: 'min-w-[150px] whitespace-nowrap',
        getFilterValue: (row) => row.date,
        getSortValue: (row) => row.date,
        filter: { type: 'date-range', placeholder: 'Through yesterday', maxDate: yesterday },
        render: (row) => formatDate(row.date),
      },
      {
        key: 'provider',
        label: 'Provider name',
        headerClassName: 'min-w-[160px]',
        getFilterValue: (row) => row.providerName,
        getSortValue: (row) => row.providerName.toLowerCase(),
        filter: { type: 'text', placeholder: 'Provider…' },
        render: (row) => row.providerName,
      },
      {
        key: 'totalHits',
        label: 'Total hits',
        headerClassName: 'whitespace-nowrap text-right',
        cellClassName: 'text-right font-semibold tabular-nums',
        getSortValue: (row) => row.totalHits,
        render: (row) => row.totalHits.toLocaleString('en-IN'),
      },
      {
        key: 'http4xx',
        label: 'HTTP 400–499',
        headerClassName: 'whitespace-nowrap text-right',
        cellClassName: 'text-right tabular-nums',
        getSortValue: (row) => row.http4xx,
        render: (row) => row.http4xx.toLocaleString('en-IN'),
      },
      {
        key: 'http5xx',
        label: 'HTTP 500+',
        headerClassName: 'whitespace-nowrap text-right',
        cellClassName: 'text-right tabular-nums',
        getSortValue: (row) => row.http5xx,
        render: (row) => row.http5xx.toLocaleString('en-IN'),
      },
      {
        key: 'successful',
        label: 'Successful',
        headerClassName: 'min-w-[130px] whitespace-nowrap text-right',
        cellClassName: 'text-right font-semibold tabular-nums text-[#059669]',
        getSortValue: (row) => row.successful,
        render: (row) => row.successful.toLocaleString('en-IN'),
      },
      {
        key: 'unsuccessful',
        label: 'Unsuccessful',
        headerClassName: 'min-w-[140px] whitespace-nowrap text-right',
        cellClassName: 'text-right tabular-nums text-[#d97706]',
        getSortValue: (row) => row.unsuccessful,
        render: (row) => row.unsuccessful.toLocaleString('en-IN'),
      },
    ],
    [yesterday],
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-3">
      {summary ? (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
          <SummaryCard label="Total hits" value={summary.totalHits} />
          <SummaryCard label="HTTP 400–499" value={summary.http4xx} />
          <SummaryCard label="HTTP 500+" value={summary.http5xx} />
          <SummaryCard label="Successful" value={summary.successful} />
          <SummaryCard label="Unsuccessful" value={summary.unsuccessful} />
        </div>
      ) : null}

      <p className="text-[0.82rem] leading-snug text-brand-muted">
        One row per day and provider, from the first date through the last, including days with no pulls.
        Dates run through yesterday. Today and later dates are not available. Successful is HTTP 200 with a
        bureau report fetched. Unsuccessful is HTTP 200 where the report was
        not fetched. HTTP 400–499 and HTTP 500+ are separate. Timeouts and other statuses stay in Total hits only.
      </p>

      {!rangeActive && !loading ? (
        <p className="rounded-[10px] border border-[rgba(245,158,11,0.35)] bg-[rgba(245,158,11,0.08)] px-4 py-3 text-[0.88rem] text-[#92400e]">
          Set a <strong>Date</strong> range through yesterday to list every day in that period.
        </p>
      ) : null}

      {pendingClassification > 0 ? (
        <p className="rounded-[10px] border border-[rgba(245,158,11,0.35)] bg-[rgba(245,158,11,0.08)] px-4 py-3 text-[0.88rem] text-[#92400e]">
          Classifying older pulls ({pendingClassification.toLocaleString('en-IN')} left). Successful and
          unsuccessful counts fill in on this page. Download once they stop changing.
        </p>
      ) : null}

      <DataTable
        items={rows}
        columns={columns}
        getRowKey={(row) => `${row.date}:${row.providerName}`}
        entityLabel="days"
        variant="queue"
        tableId="cibil-pull-summary"
        loading={loading}
        error={fetchError}
        onRetry={() => void load()}
        emptyMessage="Set a date range to load the CIBIL pull summary."
        noResultsMessage="No days match this date range and provider."
        minWidth="1100px"
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        remote={{
          page,
          pageSize,
          total,
          sort,
          filters,
          onPageChange: setPage,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setPage(1);
          },
          onSortChange: (next) => {
            setSort(next ?? DEFAULT_SORT);
            setPage(1);
          },
          onFiltersChange: (next) => {
            setFilters(next);
            setPage(1);
          },
          defaultSort: DEFAULT_SORT,
        }}
        toolbarActions={
          <div className="flex items-center gap-2">
            <DownloadDumpButton
              filtersActive={rangeActive}
              loading={loading || filters !== debouncedFilters}
              resultCount={total}
              permission={LOS_PERMISSIONS.REPORTS_EXPORT}
              onDownload={(token) =>
                downloadCibilPullSummaryExport(token, {
                  pulledAt: debouncedFilters.pulledAt,
                  provider: debouncedFilters.provider,
                })
              }
              onSessionExpired={() => setFetchError('Session expired — please log in again.')}
              onError={(message) => setFetchError(message)}
              label="⬇ Download"
              className="inline-flex h-[32px] cursor-pointer items-center whitespace-nowrap rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.06)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            />
            <button
              type="button"
              onClick={() => void load()}
              className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.06)]"
            >
              ↺ Refresh
            </button>
          </div>
        }
      />
    </div>
  );
}
