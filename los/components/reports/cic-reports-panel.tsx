'use client';

import {
  DataTable,
  hasActiveColumnFilters,
  isoDateTimestamp,
  type ColumnFilters,
  type DataTableColumn,
  type SortState,
} from '@/components/ui/data-table';
import { DownloadDumpButton } from '@/components/ui/download-dump-button';
import {
  downloadCicReportsExport,
  getCicReports,
  type LosCicReportListItem,
} from '@/lib/api';
import { LOS_PERMISSIONS } from '@/lib/permissions';
import { getLosToken } from '@/lib/auth';
import { formatPersonName } from '@/lib/format-person-name';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';

const PAGE_SIZE_OPTIONS = [50, 100];
const DEFAULT_SORT = { key: 'disbursedAt', dir: 'desc' } as const;

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatDate(iso: string | null | undefined) {
  if (!iso) return '—';
  const ymd = iso.slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (m) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatINR(value: string | null | undefined) {
  if (value == null || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(n);
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <article
      className="rounded-[10px] border border-[rgba(23,44,113,0.1)] px-4 py-3"
      style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.97), rgba(240,246,255,0.94))' }}
    >
      <span className="block text-[0.78rem] text-brand-muted">{label}</span>
      <strong className="mt-0.5 block text-[1.55rem] font-extrabold leading-none tracking-[-0.03em]">
        {value}
      </strong>
    </article>
  );
}

function StatusPill({ label, code }: { label: string; code: string }) {
  const tone =
    code === 'OVERDUE'
      ? { background: 'rgba(239,68,68,0.1)', color: '#ef4444' }
      : code === 'WRITTEN_OFF'
        ? { background: 'rgba(107,114,128,0.12)', color: '#4b5563' }
        : code === 'SETTLED'
          ? { background: 'rgba(245,158,11,0.12)', color: '#d97706' }
          : { background: 'rgba(16,185,129,0.1)', color: '#059669' };
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-1 text-[0.72rem] font-bold"
      style={tone}
    >
      {label}
    </span>
  );
}

export function CicReportsPanel() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const debouncedFilters = useDebouncedValue(filters, 300);
  const [rows, setRows] = useState<LosCicReportListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<{ total: number; overdue: number; closedInRange: number } | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const collectionDate = debouncedFilters.collectionDate?.trim() || null;

  const load = useCallback(async () => {
    const token = getLosToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    setLoading(true);
    setFetchError(null);
    try {
      const result = await getCicReports(token, {
        page,
        pageSize,
        sortBy: sort?.key,
        sortDir: sort?.dir,
        ...debouncedFilters,
      });
      setRows(result.items);
      setTotal(result.total);
      setSummary(result.summary);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to load CIC reports');
      setRows([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters]);

  useEffect(() => {
    void load();
  }, [load]);

  const columns = useMemo<DataTableColumn<LosCicReportListItem>[]>(
    () => [
      {
        key: 'repayment',
        label: 'Repayment range',
        headerClassName: 'min-w-[200px] whitespace-nowrap',
        getFilterValue: () => null,
        getSortValue: () => null,
        filter: { type: 'datetime-range', placeholder: 'Required date range' },
        render: () => (
          <span className="text-[0.75rem] text-brand-muted">Filter required for rows</span>
        ),
      },
      {
        key: 'collectionDate',
        label: 'Report date',
        headerClassName: 'min-w-[150px] whitespace-nowrap',
        getFilterValue: () => null,
        getSortValue: () => null,
        filter: { type: 'date', placeholder: 'Date Reported' },
        render: () => (
          <span className="text-[0.75rem] text-brand-muted">
            {collectionDate ? `As of ${formatDate(collectionDate)}` : 'As of range end'}
          </span>
        ),
      },
      {
        key: 'loan',
        label: 'Loan',
        headerClassName: 'min-w-[140px] whitespace-nowrap',
        getFilterValue: (row) => row.loanNumber,
        getSortValue: (row) => row.loanNumber.toLowerCase(),
        filter: { type: 'text', placeholder: 'Loan / account…' },
        render: (row) => (
          <Link
            href={`/loans/${row.uuid}`}
            className="font-bold text-brand-blue hover:underline"
          >
            {row.loanNumber}
          </Link>
        ),
      },
      {
        key: 'customer',
        label: 'Customer',
        headerClassName: 'min-w-[160px]',
        getFilterValue: (row) => row.fullName,
        getSortValue: (row) => (row.fullName ?? '').toLowerCase(),
        filter: { type: 'text', placeholder: 'Name…' },
        render: (row) => formatPersonName(row.fullName) || '—',
      },
      {
        key: 'mobile',
        label: 'Mobile',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.mobileNumber,
        getSortValue: (row) => row.mobileNumber,
        filter: { type: 'text', placeholder: 'Mobile…' },
        render: (row) => row.mobileNumber,
      },
      {
        key: 'pan',
        label: 'PAN',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.panNumber,
        getSortValue: (row) => (row.panNumber ?? '').toLowerCase(),
        filter: { type: 'text', placeholder: 'PAN…' },
        render: (row) => row.panNumber || '—',
      },
      {
        key: 'status',
        label: 'Status',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.statusLabel,
        getSortValue: (row) => row.statusLabel.toLowerCase(),
        filter: { type: 'text', placeholder: 'Status…' },
        render: (row) => <StatusPill label={row.statusLabel} code={row.statusCode} />,
      },
      {
        key: 'disbursedAt',
        label: 'Disbursed',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.disbursedAt,
        getSortValue: (row) => isoDateTimestamp(row.disbursedAt),
        cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
        render: (row) => formatDate(row.disbursedAt),
      },
      {
        key: 'dueDate',
        label: 'Due date',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.dueDate,
        getSortValue: (row) => row.dueDate ?? '',
        cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
        render: (row) => formatDate(row.dueDate),
      },
      {
        key: 'closedAt',
        label: 'Closed',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.closedAt,
        getSortValue: (row) => (row.closedAt ? isoDateTimestamp(row.closedAt) : 0),
        cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
        render: (row) => formatDate(row.closedAt),
      },
      {
        key: 'daysPastDue',
        label: 'DPD',
        headerClassName: 'whitespace-nowrap text-right',
        getFilterValue: (row) => row.daysPastDue,
        getSortValue: (row) => row.daysPastDue ?? -1,
        cellClassName: 'text-right font-semibold whitespace-nowrap',
        render: (row) =>
          row.daysPastDue == null ? (
            <span className="text-brand-muted">—</span>
          ) : (
            row.daysPastDue
          ),
      },
      {
        key: 'outstanding',
        label: 'Outstanding',
        headerClassName: 'whitespace-nowrap text-right',
        getFilterValue: (row) => Number(row.outstandingAmount),
        getSortValue: (row) => Number(row.outstandingAmount),
        cellClassName: 'text-right font-semibold whitespace-nowrap',
        render: (row) => formatINR(row.outstandingAmount),
      },
    ],
    [collectionDate],
  );

  const repaymentActive = Boolean(debouncedFilters.repayment?.trim());
  const filtersActive = repaymentActive && hasActiveColumnFilters(debouncedFilters);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-3">
      {summary ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <SummaryCard label="Total in range" value={summary.total} />
          <SummaryCard label="Overdue" value={summary.overdue} />
          <SummaryCard label="Closed in range" value={summary.closedInRange} />
        </div>
      ) : null}

      {!repaymentActive && !loading ? (
        <p className="rounded-[10px] border border-[rgba(245,158,11,0.35)] bg-[rgba(245,158,11,0.08)] px-4 py-3 text-[0.88rem] text-[#92400e]">
          Set a <strong>Repayment range</strong> filter to load Overdue loans and
          Closed/Settled/Written-off loans closed in that period. Optionally set a{' '}
          <strong>Report date</strong> (Date Reported) for DPD / status as of that day,
          and to count only repayments paid up to then.
        </p>
      ) : null}

      <DataTable
        items={rows}
        columns={columns}
        getRowKey={(row) => row.uuid}
        entityLabel="CIC report rows"
        variant="queue"
        tableId="cic-reports"
        loading={loading}
        error={fetchError}
        onRetry={() => void load()}
        emptyMessage="Set a repayment date range to load CIC report rows."
        noResultsMessage="No loans match this repayment range and filters."
        minWidth="1280px"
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
              filtersActive={filtersActive}
              loading={loading || filters !== debouncedFilters}
              resultCount={total}
              permission={LOS_PERMISSIONS.REPORTS_EXPORT}
              onDownload={(token) => downloadCicReportsExport(token, debouncedFilters)}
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
