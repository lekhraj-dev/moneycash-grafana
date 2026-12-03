'use client';

import {
  DataTable,
  hasActiveColumnFilters,
  isoDateTimestamp,
  LOS_LISTING_PAGE_SIZE,
  LOS_LISTING_PAGE_SIZE_OPTIONS,
  type ColumnFilters,
  type DataTableColumn,
  type SortState,
} from '@/components/ui/data-table';
import { DownloadDumpButton } from '@/components/ui/download-dump-button';
import { losStatusPillStyles } from '@/components/shared/los-status-pill';
import { CustomerTypeBadge } from '@/components/shared/customer-type-badge';
import { downloadLeadReportsExport, getLeadReports, getMasters, type LosLeadReportListItem, type LosLeadReportListResult } from '@/lib/api';
import { LOS_PERMISSIONS } from '@/lib/permissions';
import { formatCibilScoreLabel, formatReviewDateOnly, formatReviewInr, isDisplayedNtcCibilScore } from '@/lib/application-review-format';
import { getLosToken } from '@/lib/auth';
import { CUSTOMER_GRADE_FILTER_OPTIONS } from '@/lib/constants/customer-grades';
import { formatPersonName } from '@/lib/format-person-name';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const EMPTY_FILTER_VALUE = '__none__';

const LOAN_STATUS_FILTER_OPTIONS = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'OVERDUE', label: 'Overdue' },
  { value: 'CLOSED', label: 'Closed' },
  { value: 'SETTLED', label: 'Settled' },
  { value: 'WRITTEN_OFF', label: 'Written off' },
];

const REPAYMENT_STATUS_FILTER_OPTIONS = [
  { value: 'PENDING', label: 'Pending' },
  { value: 'OVERDUE', label: 'Overdue' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'PAID', label: 'Paid' },
  { value: 'PARTIALLY_PAID', label: 'Partially paid' },
  { value: 'WRITTEN_OFF', label: 'Written off' },
];

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function namedOptions(rows: Array<{ name: string }> | undefined) {
  const seen = new Set<string>();
  const options: Array<{ value: string; label: string }> = [];
  for (const row of rows ?? []) {
    const name = row.name.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    options.push({ value: name, label: name });
  }
  options.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  return options;
}

function statusOptions(rows: Array<{ code: string; displayName: string }> | undefined) {
  return (rows ?? []).map((row) => ({ value: row.code, label: row.displayName }));
}

const CIBIL_RANGE_PRESETS = [
  { label: '750+', min: 750 },
  { label: '700–749', min: 700, max: 749 },
  { label: '650–699', min: 650, max: 699 },
  { label: 'Below 650', min: 300, max: 649 },
  { label: 'NTC', min: -1, max: 1 },
];

function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function emptyAwareValue(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? '';
  return !trimmed || trimmed === 'NOT_APPLICABLE' ? EMPTY_FILTER_VALUE : trimmed;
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

function GradeBadge({ category }: { category: string | null | undefined }) {
  if (!category) return <span className="text-brand-muted">—</span>;
  const style = GRADE_TONE[category] ?? { background: 'rgba(99,102,241,0.12)', color: '#4f46e5' };
  return (
    <span className="inline-flex items-center justify-center min-w-[32px] h-7 px-2 rounded-[7px] text-[0.8rem] font-extrabold" style={style}>
      {category}
    </span>
  );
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

function StatusBadge({ code, label }: { code: string | null; label: string | null }) {
  if (!code || !label || code === 'NOT_APPLICABLE') {
    return <span className="text-brand-muted">—</span>;
  }
  const s = losStatusPillStyles(code);
  return (
    <span
      className="inline-flex max-w-full items-center rounded-full px-3 py-1 text-[0.72rem] font-extrabold uppercase tracking-[0.07em] ring-1 ring-inset"
      style={{ backgroundColor: s.bg, color: s.text, boxShadow: `inset 0 0 0 1px ${s.ring}` }}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

function RejectionReasonCell({ row }: { row: LosLeadReportListItem }) {
  const label = row.rejectionReasonLabel?.trim() ?? '';
  if (!label) return <span className="text-brand-muted">—</span>;
  return (
    <span className="block max-w-[320px] text-[0.72rem] font-extrabold uppercase tracking-[0.04em] text-[#991b1b] line-clamp-2" title={label}>
      {label}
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

export function LeadReportsPanel() {
  const [reports, setReports] = useState<LosLeadReportListItem[]>([]);
  const [summary, setSummary] = useState<LosLeadReportListResult['summary'] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [customerTypeOptions, setCustomerTypeOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [cityOptions, setCityOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [stateOptions, setStateOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [purposeOptions, setPurposeOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [leadStatusOptions, setLeadStatusOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [applicationStatusOptions, setApplicationStatusOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(LOS_LISTING_PAGE_SIZE);
  const [sort, setSort] = useState<SortState>({ key: 'created', dir: 'desc' });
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
      const reportsRes = await getLeadReports(token, {
        page,
        pageSize,
        sortBy: sort?.key ?? 'created',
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
      setFetchError(err instanceof Error ? err.message : 'Failed to load lead reports');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters]);

  useEffect(() => {
    if (filters !== debouncedFilters) return;
    void load();
  }, [load, filters, debouncedFilters]);

  useEffect(() => {
    const token = getLosToken();
    if (!token) return;
    void getMasters(token)
      .then((masters) => {
        setCustomerTypeOptions(masters.customerTypes);
        setCityOptions(namedOptions(masters.cities));
        setStateOptions(namedOptions(masters.states));
        setPurposeOptions(namedOptions(masters.reasonsForLoan));
        setLeadStatusOptions(statusOptions(masters.leadStatuses));
        setApplicationStatusOptions(statusOptions(masters.applicationStatuses));
      })
      .catch(() => {
        // Filters fall back to an empty list if masters fail to load.
      });
  }, []);

  const columns = useMemo((): DataTableColumn<LosLeadReportListItem>[] => [
    {
      key: 'lead',
      label: 'Application ID',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.leadNumber,
      getSortValue: (row) => row.leadNumber.toLowerCase(),
      filter: { type: 'text', placeholder: 'Search lead…' },
      render: (row) => (
        <Link
          href={`/reports/lead-report/${row.uuid}`}
          className="font-mono text-[0.82rem] font-semibold text-brand-blue no-underline hover:underline whitespace-nowrap"
        >
          {row.leadNumber}
        </Link>
      ),
    },
    {
      key: 'customer',
      label: 'PAN card name',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.panCardName?.trim() ?? row.fullName?.trim() ?? '',
      getSortValue: (row) => (row.panCardName?.trim() ?? row.fullName?.trim() ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search name…' },
      render: (row) => (
        <Link
          href={`/reports/lead-report/${row.uuid}`}
          className="font-semibold text-brand-navy no-underline hover:underline whitespace-nowrap"
        >
          {formatPersonName(row.panCardName ?? row.fullName)}
        </Link>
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
      key: 'dob',
      label: 'Customer DOB',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.dateOfBirth ?? '',
      getSortValue: (row) => row.dateOfBirth ?? '',
      filter: { type: 'date-range', placeholder: 'Date range' },
      cellClassName: 'whitespace-nowrap text-[0.82rem] text-brand-text',
      render: (row) => formatReviewDateOnly(row.dateOfBirth),
    },
    {
      key: 'cibilDob',
      label: 'CIBIL DOB',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.cibilDateOfBirth ?? '',
      getSortValue: (row) => row.cibilDateOfBirth ?? '',
      filter: { type: 'date-range', placeholder: 'Date range' },
      cellClassName: 'whitespace-nowrap text-[0.82rem] text-brand-text',
      render: (row) => formatReviewDateOnly(row.cibilDateOfBirth),
    },
    {
      key: 'city',
      label: 'City',
      headerClassName: 'min-w-[108px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.city),
      getSortValue: (row) => (row.city ?? '').toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Cities', options: cityOptions },
      cellClassName: 'whitespace-nowrap',
      render: (row) => row.city ?? '—',
    },
    {
      key: 'state',
      label: 'State',
      headerClassName: 'min-w-[108px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.state),
      getSortValue: (row) => (row.state ?? '').toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'States', options: stateOptions },
      cellClassName: 'whitespace-nowrap',
      render: (row) => row.state ?? '—',
    },
    {
      key: 'purpose',
      label: 'Purpose of loan',
      headerClassName: 'min-w-[140px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.purposeOfLoan),
      getSortValue: (row) => (row.purposeOfLoan ?? '').toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Purposes', options: purposeOptions },
      cellClassName: 'whitespace-nowrap',
      render: (row) => row.purposeOfLoan ?? '—',
    },
    {
      key: 'offerAmount',
      label: 'Loan offer amount',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      getFilterValue: (row) => (row.loanOfferAmount == null ? null : Number(row.loanOfferAmount)),
      getSortValue: (row) => (row.loanOfferAmount == null ? null : Number(row.loanOfferAmount)),
      filter: { type: 'number-range', placeholder: 'Amount range', min: 0 },
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.loanOfferAmount),
    },
    {
      key: 'selectedAmount',
      label: 'Loan selected amount',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      getFilterValue: (row) => (row.loanSelectedAmount == null ? null : Number(row.loanSelectedAmount)),
      getSortValue: (row) => (row.loanSelectedAmount == null ? null : Number(row.loanSelectedAmount)),
      filter: { type: 'number-range', placeholder: 'Amount range', min: 0 },
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.loanSelectedAmount),
    },
    // Loan balance columns are computed per row, so they're display-only
    // (no server-side sort / filter). They add up as:
    // loan amount + interest + overdue amount = total payable;
    // total payable − waived − total paid = remaining.
    {
      key: 'principalAmount',
      label: 'Loan amount',
      headerClassName: 'min-w-[120px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.principalAmount),
    },
    {
      key: 'netDisbursedAmount',
      label: 'Net disbursed',
      headerClassName: 'min-w-[120px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.netDisbursedAmount),
    },
    {
      key: 'interestAmount',
      label: 'Interest',
      headerClassName: 'min-w-[110px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => (row.loanUuid ? formatReviewInr(row.interestAmount) : <span className="text-brand-muted">—</span>),
    },
    {
      key: 'overdueDays',
      label: 'Overdue days',
      headerClassName: 'min-w-[108px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap',
      render: (row) => (row.overdueDays == null ? <span className="text-brand-muted">—</span> : row.overdueDays),
    },
    {
      key: 'overdueAmount',
      label: 'Overdue amount',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.overdueAmount),
    },
    {
      key: 'totalPayableAmount',
      label: 'Total payable',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-extrabold text-brand-navy',
      render: (row) => formatReviewInr(row.totalPayableAmount),
    },
    {
      key: 'waivedAmount',
      label: 'Waived amount',
      headerClassName: 'min-w-[120px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.waivedAmount),
    },
    {
      key: 'totalPaidAmount',
      label: 'Total paid',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.totalPaidAmount),
    },
    {
      key: 'remainingAmount',
      label: 'Remaining amount',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.remainingAmount),
    },
    {
      key: 'settlementAmount',
      label: 'Settlement amount',
      headerClassName: 'min-w-[136px] whitespace-nowrap',
      sortable: false,
      filter: false,
      cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
      render: (row) => formatReviewInr(row.settlementAmount),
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
        presets: CIBIL_RANGE_PRESETS,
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
      key: 'leadStatus',
      label: 'Lead status',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.leadStatusCode),
      getSortValue: (row) => row.leadStatusLabel.toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Statuses', options: leadStatusOptions },
      cellClassName: 'whitespace-nowrap',
      render: (row) => <StatusBadge code={row.leadStatusCode} label={row.leadStatusLabel} />,
    },
    {
      key: 'reason',
      label: 'Rejection reason',
      headerClassName: 'min-w-[320px]',
      getFilterValue: (row) => row.rejectionReasonLabel ?? '',
      getSortValue: (row) => (row.rejectionReasonLabel ?? '').toLowerCase(),
      filter: {
        type: 'text',
        placeholder: 'Search reason…',
      },
      render: (row) => <RejectionReasonCell row={row} />,
    },
    {
      key: 'reasonNote',
      label: 'Rejection note',
      headerClassName: 'min-w-[440px]',
      getFilterValue: (row) => row.rejectionNote ?? '',
      getSortValue: (row) => (row.rejectionNote ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search note…' },
      render: (row) => {
        const note = row.rejectionNote?.trim();
        return note ? (
          <span className="block max-w-[440px] text-[0.78rem] font-semibold leading-snug text-brand-text line-clamp-2" title={note}>
            {note}
          </span>
        ) : (
          <span className="text-brand-muted">—</span>
        );
      },
    },
    {
      key: 'applicationStatus',
      label: 'Application status',
      headerClassName: 'min-w-[148px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.applicationStatusCode),
      getSortValue: (row) => (row.applicationStatusLabel ?? '').toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Statuses', options: applicationStatusOptions },
      cellClassName: 'whitespace-nowrap',
      render: (row) => (
        <StatusBadge code={row.applicationStatusCode} label={row.applicationStatusLabel} />
      ),
    },
    {
      key: 'loanStatus',
      label: 'Loan status',
      headerClassName: 'min-w-[128px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.loanStatusCode),
      getSortValue: (row) => (row.loanStatusLabel ?? '').toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Statuses', options: LOAN_STATUS_FILTER_OPTIONS },
      cellClassName: 'whitespace-nowrap',
      render: (row) => <StatusBadge code={row.loanStatusCode} label={row.loanStatusLabel} />,
    },
    {
      key: 'repaymentStatus',
      label: 'Repayment status',
      headerClassName: 'min-w-[148px] whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.repaymentStatusCode),
      getSortValue: (row) => row.repaymentStatusLabel.toLowerCase(),
      filter: { type: 'multi-select', placeholder: 'Statuses', options: REPAYMENT_STATUS_FILTER_OPTIONS },
      cellClassName: 'whitespace-nowrap',
      render: (row) => (
        <StatusBadge code={row.repaymentStatusCode} label={row.repaymentStatusLabel} />
      ),
    },
    // Reference columns are display-only (no server-side sort / filter).
    ...([1, 2] as const).flatMap((n): DataTableColumn<LosLeadReportListItem>[] => {
      const name = (row: LosLeadReportListItem) => (n === 1 ? row.reference1Name : row.reference2Name);
      const relation = (row: LosLeadReportListItem) => (n === 1 ? row.reference1Relation : row.reference2Relation);
      const mobile = (row: LosLeadReportListItem) => (n === 1 ? row.reference1Mobile : row.reference2Mobile);
      return [
        {
          key: `reference${n}Name`,
          label: `Reference ${n} name`,
          headerClassName: 'min-w-[150px] whitespace-nowrap',
          sortable: false,
          filter: false,
          cellClassName: 'whitespace-nowrap font-semibold text-brand-navy',
          render: (row) => {
            const value = name(row);
            return value ? formatPersonName(value) : <span className="text-brand-muted">—</span>;
          },
        },
        {
          key: `reference${n}Relation`,
          label: `Reference ${n} relation`,
          headerClassName: 'min-w-[130px] whitespace-nowrap',
          sortable: false,
          filter: false,
          cellClassName: 'whitespace-nowrap',
          render: (row) => relation(row) ?? <span className="text-brand-muted">—</span>,
        },
        {
          key: `reference${n}Mobile`,
          label: `Reference ${n} mobile`,
          headerClassName: 'min-w-[130px] whitespace-nowrap',
          sortable: false,
          filter: false,
          cellClassName: 'font-mono text-[0.82rem] text-brand-text whitespace-nowrap',
          render: (row) => mobile(row) ?? <span className="text-brand-muted">—</span>,
        },
      ];
    }),
    {
      key: 'attributionChannel',
      label: 'Channel',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => emptyAwareValue(row.attributionChannel),
      getSortValue: (row) => (row.attributionChannel ?? '').toLowerCase(),
      filter: {
        type: 'multi-select',
        placeholder: 'Channels',
        options: [
          { value: 'MARKETING', label: 'Marketing' },
          { value: 'ORGANIC', label: 'Organic' },
          { value: 'REPEAT', label: 'Repeat' },
        ],
      },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) =>
        row.attributionChannel === 'REPEAT'
          ? 'Repeat'
          : row.attributionChannel === 'ORGANIC'
            ? 'Organic'
            : row.attributionChannel === 'MARKETING'
              ? 'Marketing'
              : '—',
    },
    {
      key: 'ownerSource',
      label: 'Owner source',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.ownerSource ?? '',
      getSortValue: (row) => (row.ownerSource ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search owner…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.ownerSource ?? '—',
    },
    {
      key: 'latestSource',
      label: 'Latest source',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.latestSource ?? '',
      getSortValue: (row) => (row.latestSource ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search latest…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.latestSource ?? '—',
    },
    {
      key: 'previousOwnerSource',
      label: 'Previous owner source',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.previousOwnerSource ?? '',
      getSortValue: (row) => (row.previousOwnerSource ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search previous…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.previousOwnerSource ?? '—',
    },
    {
      key: 'ownerChangedAt',
      label: 'Owner changed at',
      headerClassName: 'min-w-[188px] whitespace-nowrap',
      getFilterValue: (row) => row.ownerChangedAt ?? '',
      getSortValue: (row) => isoDateTimestamp(row.ownerChangedAt),
      filter: { type: 'datetime-range', placeholder: 'Date & time range' },
      cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
      render: (row) => (row.ownerChangedAt ? formatDateTime(row.ownerChangedAt) : '—'),
    },
    {
      key: 'utmSource',
      label: 'UTM source',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.utmSource ?? '',
      getSortValue: (row) => (row.utmSource ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search source…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.utmSource ?? '—',
    },
    {
      key: 'utmMedium',
      label: 'UTM medium',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.utmMedium ?? '',
      getSortValue: (row) => (row.utmMedium ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search medium…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.utmMedium ?? '—',
    },
    {
      key: 'utmCampaign',
      label: 'UTM campaign',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.utmCampaign ?? '',
      getSortValue: (row) => (row.utmCampaign ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search campaign…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.utmCampaign ?? '—',
    },
    {
      key: 'utmTerm',
      label: 'UTM term',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.utmTerm ?? '',
      getSortValue: (row) => (row.utmTerm ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search term…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.utmTerm ?? '—',
    },
    {
      key: 'utmContent',
      label: 'UTM content',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.utmContent ?? '',
      getSortValue: (row) => (row.utmContent ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search content…' },
      cellClassName: 'text-brand-muted text-[0.82rem] whitespace-nowrap',
      render: (row) => row.utmContent ?? '—',
    },
    {
      key: 'created',
      label: 'Created',
      headerClassName: 'min-w-[188px] whitespace-nowrap',
      getFilterValue: (row) => row.createdAt,
      getSortValue: (row) => isoDateTimestamp(row.createdAt),
      filter: { type: 'datetime-range', placeholder: 'Date & time range' },
      cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
      render: (row) => formatDateTime(row.createdAt),
    },
  ], [applicationStatusOptions, cityOptions, customerTypeOptions, leadStatusOptions, purposeOptions, stateOptions]);

  const filtersActive = hasActiveColumnFilters(debouncedFilters);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-3">
      {summary && !fetchError ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <SummaryCard label="Total leads" value={summary.total} />
          <SummaryCard label="With application" value={summary.withApplication} />
          <SummaryCard label="Disbursed" value={summary.disbursed} />
          <SummaryCard label="Overdue" value={summary.overdue} />
          <SummaryCard label="Paid" value={summary.paid} />
        </div>
      ) : null}

      <DataTable
        items={reports}
        columns={columns}
        getRowKey={(row) => row.uuid}
        entityLabel="leads"
        variant="queue"
        tableId="lead-reports"
        loading={loading}
        error={fetchError}
        onRetry={() => void load()}
        emptyMessage="No leads have been recorded yet."
        noResultsMessage="No leads match your filters."
        minWidth="5200px"
        pageSize={pageSize}
        pageSizeOptions={LOS_LISTING_PAGE_SIZE_OPTIONS}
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
            setSort(next);
            setPage(1);
          },
          onFiltersChange: (next) => {
            setFilters(next);
            setPage(1);
          },
        }}
        toolbarActions={
          <div className="flex items-center gap-2">
            <DownloadDumpButton
              filtersActive={filtersActive}
              loading={loading}
              resultCount={total}
              permission={LOS_PERMISSIONS.REPORTS_EXPORT}
              onDownload={(token) => downloadLeadReportsExport(token, debouncedFilters)}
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
