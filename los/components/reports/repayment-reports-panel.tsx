'use client';

import {
  DataTable,
  type ColumnFilters,
  type DataTableColumn,
  type SortState,
} from '@/components/ui/data-table';
import { DownloadDumpButton } from '@/components/ui/download-dump-button';
import {
  downloadRepaymentReportsExport,
  getRepaymentReports,
  type LosRepaymentReportListItem,
  type LosRepaymentReportListResult,
  type LosRepaymentStatus,
} from '@/lib/api';
import { getLosToken } from '@/lib/auth';
import {
  datetimeRangeFromPreset,
  getIstParts,
  IST_TIME_ZONE,
  istYmd,
  serializeDatetimeRange,
} from '@/lib/datetime-range';
import { formatPersonName } from '@/lib/format-person-name';
import { LOS_PERMISSIONS } from '@/lib/permissions';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';

const PAGE_SIZE_OPTIONS = [50, 100, 200, 500];
const DEFAULT_SORT = { key: 'repaymentAt', dir: 'desc' } as const;

/** `COLLECTED` = SUCCESS + PARTIAL (money received). "All" (empty) also shows failed attempts. */
const STATUS_FILTER_OPTIONS = [
  { value: 'COLLECTED', label: 'Collected (Success + Partial)' },
  { value: 'SUCCESS', label: 'Success' },
  { value: 'PARTIAL', label: 'Partial' },
  { value: 'FAILED', label: 'Failed' },
];

const PAYMENT_MODE_OPTIONS = ['UPI', 'NEFT', 'IMPS', 'CASH', 'CARD', 'NETBANKING', 'WALLET'].map(
  (mode) => ({ value: mode, label: mode }),
);

function initialFilters(): ColumnFilters {
  return {
    repaymentAt: serializeDatetimeRange(datetimeRangeFromPreset('today')),
    status: 'COLLECTED',
  };
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatDateTime(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: IST_TIME_ZONE,
  });
}

function formatINR(value: string | null | undefined) {
  if (value == null || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(n);
}

function SummaryCard({ label, value }: { label: string; value: string | number }) {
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

function StatusPill({ status }: { status: LosRepaymentStatus }) {
  const tone =
    status === 'FAILED'
      ? { background: 'rgba(239,68,68,0.1)', color: '#ef4444' }
      : status === 'PARTIAL'
        ? { background: 'rgba(245,158,11,0.12)', color: '#d97706' }
        : { background: 'rgba(16,185,129,0.1)', color: '#059669' };
  const label = status === 'SUCCESS' ? 'Success' : status === 'PARTIAL' ? 'Partial' : 'Failed';
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-1 text-[0.72rem] font-bold"
      style={tone}
    >
      {label}
    </span>
  );
}

function Mono({ value }: { value: string | null }) {
  if (!value) return <span className="text-brand-muted">—</span>;
  return <span className="font-mono text-[0.76rem]">{value}</span>;
}

export function RepaymentReportsPanel() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [filters, setFilters] = useState<ColumnFilters>(initialFilters);
  const debouncedFilters = useDebouncedValue(filters, 300);
  const [rows, setRows] = useState<LosRepaymentReportListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<LosRepaymentReportListResult['summary'] | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  // A repayment cannot be in the future: the date filter stops at today (IST).
  const todayYmd = istYmd(getIstParts());

  const load = useCallback(async () => {
    const token = getLosToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    setLoading(true);
    setFetchError(null);
    try {
      const result = await getRepaymentReports(token, {
        page,
        pageSize,
        sortBy: sort?.key,
        sortDir: sort?.dir,
        ...debouncedFilters,
      });
      setRows(result.items);
      setTotal(result.total);
      setSummary(debouncedFilters.repaymentAt?.trim() ? result.summary : null);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to load repayment report');
      setRows([]);
      setTotal(0);
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters]);

  useEffect(() => {
    void load();
  }, [load]);

  const columns = useMemo<DataTableColumn<LosRepaymentReportListItem>[]>(
    () => [
      {
        key: 'loan',
        label: 'Loan ID',
        headerClassName: 'min-w-[140px] whitespace-nowrap',
        getFilterValue: (row) => row.loanNumber,
        getSortValue: (row) => row.loanNumber.toLowerCase(),
        filter: { type: 'text', placeholder: 'Loan ID…' },
        render: (row) => (
          <Link href={`/loans/${row.loanUuid}`} className="font-bold text-brand-blue hover:underline">
            {row.loanNumber}
          </Link>
        ),
      },
      {
        key: 'repaymentAt',
        label: 'Repayment date',
        // The required date filter: keep it next to Loan ID so it is on screen, and never hidden.
        pinned: true,
        headerClassName: 'min-w-[200px] whitespace-nowrap',
        getFilterValue: (row) => row.repaymentAt,
        getSortValue: (row) => row.repaymentAt,
        filter: { type: 'date-range', placeholder: 'Required date range', maxDate: todayYmd },
        cellClassName: 'text-[0.78rem] font-semibold whitespace-nowrap',
        render: (row) => formatDateTime(row.repaymentAt),
      },
      {
        key: 'repaymentAmount',
        label: 'Repayment amount',
        headerClassName: 'whitespace-nowrap text-right',
        getSortValue: (row) => Number(row.repaymentAmount),
        filter: false,
        cellClassName: 'text-right font-semibold whitespace-nowrap',
        render: (row) => formatINR(row.repaymentAmount),
      },
      {
        key: 'paymentMode',
        label: 'Mode',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.paymentMode,
        getSortValue: (row) => row.paymentMode,
        filter: { type: 'multi-select', options: PAYMENT_MODE_OPTIONS, placeholder: 'All' },
        render: (row) => row.paymentMode,
      },
      {
        key: 'status',
        label: 'Status',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.status,
        getSortValue: (row) => row.status,
        filter: { type: 'select', options: STATUS_FILTER_OPTIONS },
        render: (row) => <StatusPill status={row.status} />,
      },
      {
        key: 'totalLoanAmount',
        label: 'Total loan amount',
        headerClassName: 'whitespace-nowrap text-right',
        getSortValue: (row) => Number(row.totalLoanAmount),
        filter: false,
        cellClassName: 'text-right whitespace-nowrap',
        render: (row) => formatINR(row.totalLoanAmount),
      },
      {
        key: 'mobile',
        label: 'Mobile',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.mobileNumber,
        sortable: false,
        filter: { type: 'text', placeholder: 'Mobile…' },
        render: (row) => row.mobileNumber,
      },
      {
        key: 'customer',
        label: 'Name',
        headerClassName: 'min-w-[160px]',
        getFilterValue: (row) => row.fullName,
        getSortValue: (row) => (row.fullName ?? '').toLowerCase(),
        filter: { type: 'text', placeholder: 'Name…' },
        render: (row) => formatPersonName(row.fullName) || '—',
      },
      {
        key: 'email',
        label: 'Email ID',
        headerClassName: 'min-w-[180px]',
        getFilterValue: (row) => row.email,
        sortable: false,
        filter: { type: 'text', placeholder: 'Email…' },
        cellClassName: 'text-[0.8rem]',
        render: (row) => row.email || '—',
      },
      {
        key: 'utr',
        label: 'UTR no',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.utr,
        sortable: false,
        filter: { type: 'text', placeholder: 'UTR…' },
        render: (row) => <Mono value={row.utr} />,
      },
      {
        key: 'merchantTxnid',
        label: 'Merchant ID (txnid)',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.merchantTxnid,
        sortable: false,
        filter: { type: 'text', placeholder: 'txnid…' },
        render: (row) => <Mono value={row.merchantTxnid} />,
      },
      {
        key: 'transactionId',
        label: 'Transaction ID',
        headerClassName: 'whitespace-nowrap',
        getFilterValue: (row) => row.transactionId,
        sortable: false,
        filter: { type: 'text', placeholder: 'Transaction ID…' },
        render: (row) => <Mono value={row.transactionId} />,
      },
      {
        key: 'disbursedAt',
        label: 'Disbursal date',
        headerClassName: 'whitespace-nowrap',
        getSortValue: (row) => row.disbursedAt,
        filter: false,
        cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
        render: (row) => formatDateTime(row.disbursedAt),
      },
    ],
    [todayYmd],
  );

  const rangeActive = Boolean(debouncedFilters.repaymentAt?.trim());

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-3">
      {summary ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <SummaryCard label="Transactions" value={summary.transactions} />
          <SummaryCard label="Repayment amount" value={formatINR(summary.repaymentAmount)} />
          <SummaryCard label="Loans" value={summary.loans} />
        </div>
      ) : null}

      {!rangeActive && !loading ? (
        <p className="rounded-[10px] border border-[rgba(245,158,11,0.35)] bg-[rgba(245,158,11,0.08)] px-4 py-3 text-[0.88rem] text-[#92400e]">
          Set a <strong>Repayment date</strong> range to load the repayment transactions made in that
          period.
        </p>
      ) : null}

      <DataTable
        items={rows}
        columns={columns}
        getRowKey={(row) => row.uuid}
        entityLabel="repayments"
        variant="queue"
        tableId="repayment-reports"
        loading={loading}
        error={fetchError}
        onRetry={() => void load()}
        emptyMessage="Set a repayment date range to load repayment transactions."
        noResultsMessage="No repayments match this date range and filters."
        minWidth="1600px"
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
              onDownload={(token) => downloadRepaymentReportsExport(token, debouncedFilters)}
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
