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
import { CustomerTypeBadge } from '@/components/shared/customer-type-badge';
import { formatCibilScoreLabel, isDisplayedNtcCibilScore } from '@/lib/application-review-format';
import {
  downloadBureauReportsExport,
  getBureauReports,
  getMasters,
  type LosBureauReportListItem,
  type LosBureauReportListResult,
} from '@/lib/api';
import { LOS_PERMISSIONS } from '@/lib/permissions';
import { getLosToken } from '@/lib/auth';
import { CUSTOMER_GRADE_FILTER_OPTIONS } from '@/lib/constants/customer-grades';
import { formatPersonName } from '@/lib/format-person-name';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const BUREAU_PAGE_SIZE_OPTIONS = [50, 100];
const DEFAULT_SORT = { key: 'fetched', dir: 'desc' } as const;

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function CibilScorePill({ score }: { score: number | null }) {
  if (score == null) return <span className="text-brand-muted">—</span>;
  return (
    <span
      className="inline-flex items-center justify-center min-w-[46px] h-7 px-2 rounded-[7px] text-[0.8rem] font-extrabold"
      style={
        isDisplayedNtcCibilScore(score)
          ? { background: 'rgba(99,102,241,0.12)', color: '#4f46e5' }
          : score >= 750
            ? { background: 'rgba(16,185,129,0.1)', color: '#10b981' }
            : score >= 650
              ? { background: 'rgba(245,158,11,0.1)', color: '#f59e0b' }
              : { background: 'rgba(239,68,68,0.1)', color: '#ef4444' }
      }
    >
      {formatCibilScoreLabel(score)}
    </span>
  );
}

const GRADE_TONE: Record<string, { background: string; color: string }> = {
  A: { background: 'rgba(16,185,129,0.1)', color: '#10b981' },
  B: { background: 'rgba(16,185,129,0.1)', color: '#10b981' },
  C: { background: 'rgba(16,185,129,0.1)', color: '#10b981' },
  D: { background: 'rgba(245,158,11,0.1)', color: '#f59e0b' },
  E: { background: 'rgba(245,158,11,0.1)', color: '#f59e0b' },
  F: { background: 'rgba(245,158,11,0.1)', color: '#f59e0b' },
  G: { background: 'rgba(239,68,68,0.1)', color: '#ef4444' },
  H: { background: 'rgba(239,68,68,0.1)', color: '#ef4444' },
};

function HighestDpdCell({ days }: { days: number | null }) {
  if (days == null) return <span className="text-brand-muted">—</span>;
  const style =
    days >= 90
      ? { background: 'rgba(239,68,68,0.1)', color: '#ef4444' }
      : days >= 30
        ? { background: 'rgba(245,158,11,0.1)', color: '#f59e0b' }
        : { background: 'rgba(16,185,129,0.1)', color: '#10b981' };
  return (
    <span
      className="inline-flex items-center justify-center min-w-[46px] h-7 px-2 rounded-[7px] text-[0.8rem] font-extrabold"
      style={style}
    >
      {days}
    </span>
  );
}

function GradeBadge({ category }: { category: string | null }) {
  if (!category) return <span className="text-brand-muted">—</span>;
  const style = GRADE_TONE[category] ?? { background: 'rgba(99,102,241,0.12)', color: '#4f46e5' };
  return (
    <span className="inline-flex items-center justify-center min-w-[32px] h-7 px-2 rounded-[7px] text-[0.8rem] font-extrabold" style={style}>
      {category}
    </span>
  );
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

export function BureauReportsPanel() {
  const [reports, setReports] = useState<LosBureauReportListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<LosBureauReportListResult['summary'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [customerTypeOptions, setCustomerTypeOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(BUREAU_PAGE_SIZE_OPTIONS[1]);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const debouncedFilters = useDebouncedValue(filters, 300);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setFetchError(null);
    const token = getLosToken();
    if (!token) {
      if (seq !== requestSeq.current) return;
      setFetchError('Session expired — please log in again.');
      setLoading(false);
      return;
    }
    try {
      const reportsRes = await getBureauReports(token, {
        page,
        pageSize,
        sortBy: sort?.key ?? 'fetched',
        sortDir: sort?.dir ?? 'desc',
        ...debouncedFilters,
      });
      if (seq !== requestSeq.current) return;
      setReports(reportsRes.items);
      setTotal(reportsRes.total);
      setSummary(reportsRes.summary);
      if (reportsRes.page !== page) setPage(reportsRes.page);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setFetchError(err instanceof Error ? err.message : 'Failed to load bureau reports');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters]);

  useEffect(() => {
    // Page resets as soon as a filter changes. Wait for the debounced value so that
    // reset does not fetch the previous, unfiltered page first.
    if (filters !== debouncedFilters) return;
    void load();
  }, [load, filters, debouncedFilters]);

  useEffect(() => {
    const token = getLosToken();
    if (!token) return;
    void getMasters(token)
      .then((masters) => setCustomerTypeOptions(masters.customerTypes))
      .catch(() => {
        // The customer-type filter falls back to an empty list if masters fail to load.
      });
  }, []);

  const columns = useMemo((): DataTableColumn<LosBureauReportListItem>[] => [
    {
      key: 'lead',
      label: 'Application ID',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.leadNumber ?? '',
      getSortValue: (row) => (row.leadNumber ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search lead…' },
      render: (row) =>
        row.leadUuid && row.leadNumber ? (
          <Link
            href={`/reports/bureau-report/${row.leadUuid}`}
            className="font-mono text-[0.82rem] font-semibold text-brand-blue no-underline hover:underline whitespace-nowrap"
          >
            {row.leadNumber}
          </Link>
        ) : (
          <span className="text-brand-muted">—</span>
        ),
    },
    {
      key: 'customer',
      label: 'Customer',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.fullName?.trim() ?? '',
      getSortValue: (row) => (row.fullName?.trim() ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search name…' },
      render: (row) =>
        row.leadUuid ? (
          <Link
            href={`/reports/bureau-report/${row.leadUuid}`}
            className="font-semibold text-brand-blue no-underline hover:underline whitespace-nowrap"
          >
            {formatPersonName(row.fullName)}
          </Link>
        ) : (
          <span className="font-semibold whitespace-nowrap">{formatPersonName(row.fullName)}</span>
        ),
    },
    {
      key: 'mobile',
      label: 'Mobile',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.mobileNumber,
      filter: { type: 'text', placeholder: 'Search mobile…' },
      cellClassName: 'font-mono text-[0.82rem] text-brand-text whitespace-nowrap',
      render: (row) => row.mobileNumber,
    },
    {
      key: 'pan',
      label: 'PAN',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.panNumber ?? '',
      getSortValue: (row) => (row.panNumber ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search PAN…' },
      cellClassName: 'font-mono text-[0.82rem] whitespace-nowrap',
      render: (row) => row.panNumber ?? '—',
    },
    {
      key: 'cibil',
      label: 'CIBIL',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      getFilterValue: (row) => row.cibilScore,
      getSortValue: (row) => row.cibilScore,
      filter: {
        type: 'number-range',
        placeholder: 'Score range',
        min: -1,
        max: 900,
        presets: [
          { label: '750+', min: 750 },
          { label: '700–749', min: 700, max: 749 },
          { label: '650–699', min: 650, max: 699 },
          { label: 'Below 650', min: 300, max: 649 },
          { label: 'NTC', min: -1, max: 1 },
        ],
      },
      cellClassName: 'whitespace-nowrap',
      render: (row) => <CibilScorePill score={row.cibilScore} />,
    },
    {
      key: 'highestDpd',
      label: 'Highest DPD',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      getFilterValue: (row) => row.highestDpd,
      getSortValue: (row) => row.highestDpd,
      filter: {
        type: 'number-range',
        placeholder: 'DPD range',
        min: 0,
        max: 999,
        presets: [
          { label: '90+', min: 90 },
          { label: '30–89', min: 30, max: 89 },
          { label: '1–29', min: 1, max: 29 },
          { label: '0', min: 0, max: 0 },
        ],
      },
      cellClassName: 'whitespace-nowrap',
      render: (row) => <HighestDpdCell days={row.highestDpd} />,
    },
    {
      key: 'grade',
      label: 'Grade',
      headerClassName: 'min-w-[108px] whitespace-nowrap',
      getFilterValue: (row) => row.cibilCreditAssessmentCategory ?? '',
      getSortValue: (row) => row.cibilCreditAssessmentCategory ?? '',
      filter: {
        type: 'multi-select',
        placeholder: 'Grades',
        options: CUSTOMER_GRADE_FILTER_OPTIONS,
      },
      cellClassName: 'whitespace-nowrap',
      render: (row) => <GradeBadge category={row.cibilCreditAssessmentCategory} />,
    },
    {
      key: 'customerType',
      label: 'Customer type',
      headerClassName: 'min-w-[120px] whitespace-nowrap',
      getFilterValue: (row) => row.customerType,
      getSortValue: (row) => row.customerTypeLabel.toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Type', options: customerTypeOptions },
      cellClassName: 'whitespace-nowrap',
      render: (row) => <CustomerTypeBadge label={row.customerTypeLabel} />,
    },
    {
      key: 'source',
      label: 'Source',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => (row.dummyFetched ? 'dummy' : 'live'),
      getSortValue: (row) => (row.dummyFetched ? 1 : 0),
      filter: {
        type: 'select',
        options: [
          { value: 'live', label: 'Live' },
          { value: 'dummy', label: 'Dummy' },
        ],
        matches: (row, value) => (value === 'dummy' ? row.dummyFetched : !row.dummyFetched),
      },
      render: (row) => (
        <span
          className="inline-flex items-center rounded-full px-2.5 py-1 text-[0.72rem] font-bold"
          style={
            row.dummyFetched
              ? { background: 'rgba(245,158,11,0.12)', color: '#d97706' }
              : { background: 'rgba(16,185,129,0.1)', color: '#059669' }
          }
        >
          {row.dummyFetched ? 'Dummy' : 'Live'}
        </span>
      ),
    },
    {
      key: 'fetched',
      label: 'Fetched',
      headerClassName: 'min-w-[188px] whitespace-nowrap',
      getFilterValue: (row) => row.fetchedAt,
      getSortValue: (row) => isoDateTimestamp(row.fetchedAt),
      filter: { type: 'datetime-range', placeholder: 'Date & time range' },
      cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
      render: (row) => formatDateTime(row.fetchedAt),
    },
  ], [customerTypeOptions]);

  const filtersActive = hasActiveColumnFilters(debouncedFilters);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-3">
      {summary ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <SummaryCard label="Total reports" value={summary.total} />
          <SummaryCard label="Fetched today" value={summary.fetchedToday} />
          <SummaryCard label="Dummy pulls" value={summary.dummy} />
        </div>
      ) : null}

      <DataTable
        items={reports}
        columns={columns}
        getRowKey={(row) => row.uuid}
        entityLabel="bureau reports"
        variant="queue"
        tableId="bureau-reports"
        loading={loading}
        error={fetchError}
        onRetry={() => void load()}
        emptyMessage="No bureau reports have been stored yet."
        noResultsMessage="No bureau reports match your filters."
        minWidth="1340px"
        pageSizeOptions={BUREAU_PAGE_SIZE_OPTIONS}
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
              onDownload={(token) => downloadBureauReportsExport(token, debouncedFilters)}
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
