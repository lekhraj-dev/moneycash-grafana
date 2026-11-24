'use client';

import {
  DataTable,
  hasActiveColumnFilters,
  isoDateTimestamp,
  LOS_LISTING_PAGE_SIZE,
  LOS_LISTING_PAGE_SIZE_OPTIONS,
  type ColumnFilters,
  type DataTableColumn,
  type DataTableRowKey,
  type SortState,
} from '@/components/ui/data-table';
import { CIBIL_SCORE_RANGE_FILTER } from '@/lib/constants/cibil-score-filter';
import { DownloadDumpButton } from '@/components/ui/download-dump-button';
import { CustomerTypeBadge } from '@/components/shared/customer-type-badge';
import { NBFC_PARTNER_FILTER_OPTIONS } from '@/lib/nbfc-partner';
import { ManualDisbursalUploadButton } from '@/components/applications/manual-disbursal-upload-button';
import {
  checkApplicationCibilScore,
  checkDisbursementStatus,
  getApplicationPileCounts,
  getApplications,
  downloadApplicationsExport,
  downloadManualDisbursalWorkbook,
  getMasters,
  markApplicationInternalTesting,
  type DisbursalStatusCheckOutcome,
  type LosApplication,
} from '@/lib/api';
import {
  formatBulkRecheckCibilSummary,
  isRecoverableBureauSoftPullRejectionRow,
  runBulkRecheckCibil,
  type BulkRecheckCibilSummary,
} from '@/lib/bureau-soft-pull';
import { LOS_PERMISSIONS, useLosPermission } from '@/lib/permissions';
import { formatCibilScoreLabel, isDisplayedNtcCibilScore } from '@/lib/application-review-format';
import { getLosToken as getToken } from '@/lib/auth';
import { APPLICATION_JOURNEY_STAGE_FILTER_OPTIONS } from '@/lib/constants/application-journey-stages';
import { CUSTOMER_GRADE_FILTER_OPTIONS } from '@/lib/constants/customer-grades';
import { resolveApplicationStageLabel } from '@/lib/customer-journey';
import { formatPersonName } from '@/lib/format-person-name';
import { parseMultiSelect } from '@/lib/multi-select';
import { BANK_DETAIL_FAILED_LABEL, PENNY_DROP_FAILED_LABEL } from '@/lib/penny-drop-grant-retry-eligibility';
import { rejectionReasonDisplayLabel } from '@/lib/rejection-reason-label';
import { MarkInternalTestingButton, useCanMarkInternalTesting } from '@/components/shared/mark-internal-testing-button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

function formatINR(value: string | null | undefined) {
  if (!value) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n);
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
  });
}

function isApplicationRowRejected(app: LosApplication): boolean {
  const code = app.statusCode.toUpperCase();
  return (
    app.leadStatusCode.toUpperCase().includes('REJECT') ||
    code.includes('REJECT') ||
    code === 'KYC_FAILED' ||
    code === 'PENNYDROP_FAILED'
  );
}

function applicationRowStatus(app: LosApplication): { label: string; code: string } {
  if (app.leadStatusCode.toUpperCase().includes('REJECT')) {
    return { label: app.leadStatusLabel, code: app.leadStatusCode };
  }
  return { label: app.statusLabel, code: app.statusCode };
}

function StatusMark({ label, code }: { label: string; code?: string }) {
  const s = (code ?? label).toUpperCase();
  const tone =
    s.includes('REJECT') || s.includes('FAIL') || s.includes('CANCEL')
      ? '#ef4444'
      : s.includes('APPROV') || s.includes('DISB') || s.includes('ACTIVE') || s.includes('COMPLETE')
        ? '#10b981'
        : s.includes('REVIEW') || s.includes('PEND')
          ? '#f59e0b'
          : '#1496f3';
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[0.8rem] font-semibold text-brand-text">
      <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tone }} />
      {label}
    </span>
  );
}

function CibilScore({ score }: { score: number | null | undefined }) {
  if (score == null) return <span className="text-brand-muted">—</span>;
  if (isDisplayedNtcCibilScore(score)) {
    return <span className="font-semibold text-brand-navy">{formatCibilScoreLabel(score)}</span>;
  }
  const color = score >= 750 ? '#10b981' : score >= 650 ? '#d97706' : '#ef4444';
  return (
    <span className="tabular-nums font-semibold" style={{ color }}>
      {score}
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

function GradeBadge({ category }: { category: string | null | undefined }) {
  if (!category) return <span className="text-brand-muted">—</span>;
  const style = GRADE_TONE[category] ?? { background: 'rgba(99,102,241,0.12)', color: '#4f46e5' };
  return (
    <span className="inline-flex items-center justify-center min-w-[32px] h-7 px-2 rounded-[7px] text-[0.8rem] font-extrabold" style={style}>
      {category}
    </span>
  );
}

function applicationStageLabel(app: LosApplication): string {
  if (app.stage) return app.stage;
  return resolveApplicationStageLabel({
    statusCode: app.statusCode,
    statusLabel: app.statusLabel,
    kycStatus: app.kycStatus,
    kycStatusLabel: app.kycStatusLabel,
    kycCompletedAt: app.kycCompletedAt,
    emailVerifiedAt: app.emailVerifiedAt,
    loanDocumentsReviewedAt: app.loanDocumentsReviewedAt,
    loanDocumentsAcceptedAt: app.loanDocumentsAcceptedAt,
    livenessPassed: app.livenessPassed,
    aadhaarKycCompleted: app.aadhaarKycCompleted,
    selfieCaptured: app.selfieCaptured,
    selectedLoanAmount: app.selectedLoanAmount,
    referencesCount: app.referencesCount,
    bankAccountNumber: app.bankAccountNumber,
    disbursedAt: app.disbursedAt,
    fullName: app.fullName,
    leadStatusCode: app.leadStatusCode,
    leadStatusLabel: app.leadStatusLabel,
    leadStatusNote: app.leadStatusNote,
    panVerified: app.panVerified,
    bureauFetched: app.bureauFetched,
    nameMatchPendingReview: app.nameMatchPendingReview,
    aadhaarNameMatchPendingReview: app.aadhaarNameMatchPendingReview,
    isAutoApproved: app.isAutoApproved,
  });
}

function StageCell({ app }: { app: LosApplication }) {
  const label = applicationStageLabel(app);
  const rejected =
    app.leadStatusCode.toUpperCase().includes('REJECT') ||
    app.statusCode.toUpperCase().includes('REJECT') ||
    app.statusCode.toUpperCase() === 'KYC_FAILED' ||
    app.statusCode.toUpperCase() === 'PENNYDROP_FAILED' ||
    label === BANK_DETAIL_FAILED_LABEL;

  return (
    <span className={`block max-w-[160px] truncate text-[0.8rem] font-semibold ${rejected ? 'text-[#dc2626]' : 'text-brand-text'}`} title={label}>
      {label}
    </span>
  );
}

type ApplicationPile = 'needs' | 'documents' | 'ready';

/** Hidden until the agent turns them on in Columns. */
const APPLICATION_QUEUE_HIDDEN = ['mobile', 'email', 'grade', 'customerType', 'reason', 'reasonNote', 'created', 'modified'];

const EMPTY_PILES: { needs: number; documents: number | null; ready: number } = {
  needs: 0,
  documents: null,
  ready: 0,
};

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

const APPLICATION_PILES: { id: ApplicationPile; label: string }[] = [
  { id: 'needs', label: 'Needs review' },
  { id: 'documents', label: 'Documents pending' },
  { id: 'ready', label: 'Ready to disburse' },
];

function applicationRejectionLabel(app: LosApplication): string {
  const noteRaw = app.leadStatusNote?.trim() ?? '';
  const note = noteRaw.toLowerCase();
  const pennyDropFailed =
    app.statusCode.toUpperCase() === 'PENNYDROP_FAILED' ||
    app.leadRejectionReason?.code === 'PENNYDROP_FAILED' ||
    note === BANK_DETAIL_FAILED_LABEL.toLowerCase() ||
    note === PENNY_DROP_FAILED_LABEL.toLowerCase();
  return (
    (app.leadRejectionReason?.code
      ? rejectionReasonDisplayLabel(app.leadRejectionReason.code)
      : app.leadRejectionReason?.label?.trim()) ||
    (pennyDropFailed ? PENNY_DROP_FAILED_LABEL : '')
  );
}

const BULK_DISBURSAL_CHECK_CONCURRENCY = 3;
const MANUAL_DISBURSAL_STATUSES: ReadonlySet<string> = new Set(['APPROVED', 'DISBURSAL_FAILED']);

const DISBURSAL_CHECK_OUTCOME_LABELS: Record<DisbursalStatusCheckOutcome, string> = {
  disbursed: 'disbursed',
  failed: 'disbursal failed',
  in_process: 'still in process',
  status_unavailable: 'bank status unavailable',
  already_disbursed: 'already disbursed',
  no_transfer: 'no transfer found',
};

type BulkDisbursalCheckSummary = {
  checked: number;
  outcomes: Partial<Record<DisbursalStatusCheckOutcome, number>>;
  errors: Array<{ applicationNumber: string; message: string }>;
};

export function ApplicationsPanel() {
  const [applications, setApplications] = useState<LosApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Array<{ code: string; displayName: string }>>([]);
  const [customerTypeOptions, setCustomerTypeOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [rejectionReasonOptions, setRejectionReasonOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [busyUuid, setBusyUuid] = useState<string | null>(null);
  const [selectedRows, setSelectedRows] = useState<Map<string, LosApplication>>(() => new Map());
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkSummary, setBulkSummary] = useState<BulkDisbursalCheckSummary | null>(null);
  const [cibilRecheckProgress, setCibilRecheckProgress] = useState<{ done: number; total: number } | null>(null);
  const [cibilRecheckSummary, setCibilRecheckSummary] = useState<BulkRecheckCibilSummary | null>(null);
  const [manualDisbursalDownloading, setManualDisbursalDownloading] = useState(false);
  const [pile, setPile] = useState<ApplicationPile | null>('needs');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(LOS_LISTING_PAGE_SIZE);
  const [sort, setSort] = useState<SortState>(null);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const [total, setTotal] = useState(0);
  const [piles, setPiles] = useState(EMPTY_PILES);
  const [queueReady, setQueueReady] = useState(false);
  const debouncedFilters = useDebouncedValue(filters, 300);
  const requestSeq = useRef(0);
  const canMarkTesting = useCanMarkInternalTesting();
  const canManageDisbursals = useLosPermission(LOS_PERMISSIONS.APPLICATIONS_BULK_DISBURSALS);
  const canRecheckCibil = useLosPermission(LOS_PERMISSIONS.CIBIL_CHECK);
  const canSelectRows = canManageDisbursals || canRecheckCibil;
  const bulkBusy = bulkProgress != null || cibilRecheckProgress != null;
  const selectedKeys = useMemo(() => new Set<DataTableRowKey>(selectedRows.keys()), [selectedRows]);

  useEffect(() => {
    const token = getToken();
    if (!token) return;
    void getMasters(token)
      .then((masters) => {
        setStatuses(masters.applicationStatuses.filter((s) => s.isActive).map((s) => ({ code: s.code, displayName: s.displayName })));
        setCustomerTypeOptions(masters.customerTypes);
        setRejectionReasonOptions(
          masters.rejectionReasons.map((r) => ({ value: r.name, label: rejectionReasonDisplayLabel(r.name) })),
        );
      })
      .catch(() => {});
  }, []);

  const loadApplications = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setFetchError(null);
    const token = getToken();
    if (!token) {
      if (seq !== requestSeq.current) return;
      setFetchError('Session expired — please log in again.');
      setLoading(false);
      return;
    }
    try {
      const listQuery = {
        page,
        pageSize,
        sortBy: sort?.key,
        sortDir: sort?.dir,
        pile: pile ?? undefined,
        ...debouncedFilters,
      };
      const appsRes = await getApplications(token, listQuery);
      if (seq !== requestSeq.current) return;
      setApplications(appsRes.items);
      setTotal(appsRes.total);
      setPiles(appsRes.piles);
      if (appsRes.piles.documents == null) {
        void getApplicationPileCounts(token, listQuery)
          .then((counts) => {
            if (seq !== requestSeq.current) return;
            setPiles(counts);
          })
          .catch(() => {});
      }
      setQueueReady(true);
      if (appsRes.page !== page) setPage(appsRes.page);
      setSelectedRows((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Map(prev);
        for (const row of appsRes.items) {
          if (!next.has(row.uuid)) continue;
          next.set(row.uuid, row);
          changed = true;
        }
        return changed ? next : prev;
      });
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setFetchError(err instanceof Error ? err.message : 'Failed to load applications');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters, pile]);

  useEffect(() => {
    if (filters !== debouncedFilters) return;
    void loadApplications();
  }, [loadApplications, filters, debouncedFilters]);

  const selectedApplications = useMemo(() => [...selectedRows.values()], [selectedRows]);

  const selectedManualDisbursal = useMemo(
    () => selectedApplications.filter((row) => MANUAL_DISBURSAL_STATUSES.has(row.statusCode)),
    [selectedApplications],
  );

  const selectedSoftPullRecheck = useMemo(
    () =>
      selectedApplications.filter((row) =>
        isRecoverableBureauSoftPullRejectionRow({
          leadStatusCode: row.leadStatusCode,
          rejectionReasonCode: row.leadRejectionReason?.code,
          leadStatusNote: row.leadStatusNote,
        }),
      ),
    [selectedApplications],
  );

  const downloadManualDisbursal = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    if (selectedManualDisbursal.length === 0) return;
    setManualDisbursalDownloading(true);
    try {
      await downloadManualDisbursalWorkbook(token, selectedManualDisbursal.map((row) => row.uuid));
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to download the manual disbursal file.');
    } finally {
      setManualDisbursalDownloading(false);
    }
  }, [selectedManualDisbursal]);

  const checkSelectedDisbursalStatus = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    const targets = selectedApplications;
    if (targets.length === 0) return;

    const summary: BulkDisbursalCheckSummary = { checked: 0, outcomes: {}, errors: [] };
    setBulkSummary(null);
    setBulkProgress({ done: 0, total: targets.length });

    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const app = targets[cursor++];
        try {
          const { outcome } = await checkDisbursementStatus(token, app.uuid);
          summary.outcomes[outcome] = (summary.outcomes[outcome] ?? 0) + 1;
        } catch (err) {
          summary.errors.push({
            applicationNumber: app.applicationNumber,
            message: err instanceof Error ? err.message : 'Failed to check disbursal status.',
          });
        }
        summary.checked += 1;
        setBulkProgress({ done: summary.checked, total: targets.length });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(BULK_DISBURSAL_CHECK_CONCURRENCY, targets.length) }, () => worker()),
    );

    setBulkProgress(null);
    setBulkSummary(summary);
    await loadApplications();
  }, [selectedApplications, loadApplications]);

  const recheckSelectedCibil = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    const targets = selectedSoftPullRecheck;
    if (targets.length === 0) return;

    setCibilRecheckSummary(null);
    setCibilRecheckProgress({ done: 0, total: targets.length });
    const summary = await runBulkRecheckCibil({
      targets,
      onProgress: (done, total) => setCibilRecheckProgress({ done, total }),
      check: (app) => checkApplicationCibilScore(token, app.uuid),
      labelOf: (app) => app.applicationNumber,
    });
    setCibilRecheckProgress(null);
    setCibilRecheckSummary(summary);
    setSelectedRows(new Map());
    await loadApplications();
  }, [selectedSoftPullRecheck, loadApplications]);

  const markAsInternalTesting = useCallback(async (applicationUuid: string) => {
    const token = getToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    setBusyUuid(applicationUuid);
    setFetchError(null);
    try {
      await markApplicationInternalTesting(token, applicationUuid);
      setApplications((prev) => prev.filter((row) => row.uuid !== applicationUuid));
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to mark application as internal testing');
    } finally {
      setBusyUuid(null);
    }
  }, []);

  const allColumns = useMemo((): DataTableColumn<LosApplication>[] => [
    {
      key: 'app-id',
      label: 'Application ID',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) =>
        [row.applicationNumber, row.leadNumber, row.uuid, row.leadUuid].filter(Boolean).join(' '),
      getSortValue: (row) => (row.applicationNumber ?? '').toUpperCase(),
      filter: { type: 'text', placeholder: 'Search…' },
      render: (app) => (
        <a
          href={`/applications/${app.uuid}`}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => event.stopPropagation()}
          className="font-mono text-[0.82rem] font-semibold text-brand-blue no-underline hover:underline whitespace-nowrap"
          title={app.applicationNumber}
        >
          {app.applicationNumber}
        </a>
      ),
    },
    {
      key: 'mobile',
      label: 'Mobile',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.mobileNumber,
      filter: { type: 'text', placeholder: 'Search mobile…' },
      cellClassName: 'font-mono text-[0.82rem] text-brand-text whitespace-nowrap',
      render: (app) => app.mobileNumber,
    },
    {
      key: 'name',
      label: 'Name',
      headerClassName: 'min-w-[140px]',
      getFilterValue: (row) => row.fullName?.trim() || 'Details pending',
      getSortValue: (row) => (row.fullName?.trim() || 'Details pending').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search name…' },
      render: (app) => {
        const name = formatPersonName(app.fullName, 'Details pending');
        return <span className="font-semibold text-brand-navy whitespace-nowrap">{name}</span>;
      },
    },
    {
      key: 'status',
      label: 'Status',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => applicationRowStatus(row).code,
      getSortValue: (row) => applicationRowStatus(row).label.toLowerCase(),
      filter: {
        type: 'multi-select',
        placeholder: 'Statuses',
        options: statuses.map((s) => ({ value: s.code, label: s.displayName })),
        matches: (row, value) => {
          const code = applicationRowStatus(row).code;
          return parseMultiSelect(value).some((selected) =>
            selected === 'REJECTED' ? code.toUpperCase().includes('REJECT') : code === selected,
          );
        },
      },
      render: (app) => {
        const status = applicationRowStatus(app);
        return <StatusMark label={status.label} code={status.code} />;
      },
    },
    {
      key: 'stage',
      label: 'Stage',
      headerClassName: 'min-w-[120px]',
      getFilterValue: (row) => applicationStageLabel(row),
      getSortValue: (row) => applicationStageLabel(row).toLowerCase(),
      filter: {
        type: 'multi-select',
        placeholder: 'Stages',
        options: [
          ...APPLICATION_JOURNEY_STAGE_FILTER_OPTIONS,
          // Journey-complete applications report their status label as the stage.
          ...statuses
            .filter((s) => s.code === 'IN_REVIEW')
            .map((s) => ({ value: s.displayName, label: 'In review' })),
        ],
      },
      render: (app) => <StageCell app={app} />,
    },
    {
      key: 'loan',
      label: 'Amount',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.selectedLoanAmount ?? '',
      getSortValue: (row) => {
        const n = Number(row.selectedLoanAmount);
        return Number.isFinite(n) ? n : null;
      },
      filter: { type: 'number-range', placeholder: 'Amount range', min: 0 },
      cellClassName: 'text-right font-semibold tabular-nums text-brand-navy whitespace-nowrap',
      render: (app) => formatINR(app.selectedLoanAmount),
    },
    {
      key: 'cibil',
      label: 'CIBIL',
      headerClassName: 'whitespace-nowrap text-right',
      getFilterValue: (row) => row.cibilScore,
      getSortValue: (row) => row.cibilScore,
      filter: CIBIL_SCORE_RANGE_FILTER,
      cellClassName: 'text-right',
      render: (app) => <CibilScore score={app.cibilScore} />,
    },
    {
      key: 'email',
      label: 'Email',
      headerClassName: 'min-w-[160px]',
      getFilterValue: (row) => row.email ?? '',
      getSortValue: (row) => (row.email ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search email…' },
      cellClassName: 'text-brand-muted text-[0.82rem]',
      render: (app) => (
        <span className="block max-w-[180px] truncate" title={app.email ?? undefined}>{app.email ?? '—'}</span>
      ),
    },
    {
      key: 'grade',
      label: 'Grade',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.cibilCreditAssessmentCategory ?? '',
      getSortValue: (row) => row.cibilCreditAssessmentCategory ?? '',
      filter: {
        type: 'multi-select',
        placeholder: 'Grades',
        options: CUSTOMER_GRADE_FILTER_OPTIONS,
      },
      render: (app) => <GradeBadge category={app.cibilCreditAssessmentCategory} />,
    },
    {
      key: 'customerType',
      label: 'Customer type',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.customerType,
      getSortValue: (row) => row.customerTypeLabel.toLowerCase(),
      filter: {
        type: 'select',
        options: customerTypeOptions,
        matches: (row, value) => row.customerType === value,
      },
      render: (row) => <CustomerTypeBadge label={row.customerTypeLabel} />,
    },
    {
      key: 'nbfc',
      label: 'NBFC',
      sortable: false,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.kfsLender ?? '',
      filter: {
        type: 'multi-select',
        placeholder: 'NBFC',
        options: [...NBFC_PARTNER_FILTER_OPTIONS],
      },
      render: (row) => row.nbfcName ?? '—',
    },
    {
      key: 'reason',
      label: 'Rejection reason',
      headerClassName: 'min-w-[320px]',
      getFilterValue: (row) => row.leadRejectionReason?.code ?? '',
      getSortValue: (row) => applicationRejectionLabel(row).toLowerCase(),
      filter: {
        type: 'multi-select',
        placeholder: 'Reasons',
        options: rejectionReasonOptions,
      },
      render: (app) => {
        const label = applicationRejectionLabel(app);
        return label ? (
          <span className="block max-w-[320px] text-[0.72rem] font-extrabold uppercase tracking-[0.04em] text-[#991b1b] line-clamp-2" title={label}>
            {label}
          </span>
        ) : (
          <span className="text-brand-muted">—</span>
        );
      },
    },
    {
      key: 'reasonNote',
      label: 'Rejection note',
      headerClassName: 'min-w-[440px]',
      getFilterValue: (row) => row.leadStatusNote?.trim() ?? '',
      getSortValue: (row) => (row.leadStatusNote ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search note…' },
      render: (app) => {
        const note = app.leadStatusNote?.trim();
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
      key: 'created',
      label: 'Created',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.createdAt,
      getSortValue: (row) => isoDateTimestamp(row.createdAt),
      filter: { type: 'datetime-range', placeholder: 'Date & time range' },
      cellClassName: 'text-brand-muted whitespace-nowrap text-[0.78rem]',
      render: (app) => formatDateTime(app.createdAt),
    },
    {
      key: 'modified',
      label: 'Last modified',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.updatedAt,
      getSortValue: (row) => isoDateTimestamp(row.updatedAt),
      filter: { type: 'datetime-range', placeholder: 'Date & time range' },
      cellClassName: 'text-brand-muted whitespace-nowrap text-[0.78rem]',
      render: (app) => formatDateTime(app.updatedAt),
    },
    {
      key: 'actions',
      label: 'Actions',
      headerClassName: 'whitespace-nowrap',
      sortable: false,
      filter: false,
      render: (app) => (
        <MarkInternalTestingButton
          busy={busyUuid === app.uuid}
          onConfirm={() => void markAsInternalTesting(app.uuid)}
        />
      ),
    },
  ], [statuses, customerTypeOptions, rejectionReasonOptions, busyUuid, markAsInternalTesting]);

  const columns = canMarkTesting
    ? allColumns
    : allColumns.filter((column) => column.key !== 'actions');

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-4">
      {queueReady ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {APPLICATION_PILES.map((item) => {
            const active = pile === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setPile((current) => (current === item.id ? null : item.id));
                  setPage(1);
                }}
                className={`inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border px-3 text-[0.78rem] font-semibold ${
                  active
                    ? 'border-[rgba(20,150,243,0.45)] bg-[rgba(20,150,243,0.12)] text-brand-blue'
                    : 'border-[var(--los-input-border)] bg-transparent text-brand-text hover:bg-[rgba(20,150,243,0.06)]'
                }`}
              >
                {item.label}
                <span className={active ? 'tabular-nums text-brand-blue' : 'tabular-nums text-brand-muted'}>
                  {piles[item.id] == null ? '…' : piles[item.id]}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {bulkSummary ? (
        <div className="flex items-start gap-3 rounded-[12px] border border-[rgba(20,150,243,0.22)] bg-[rgba(20,150,243,0.06)] px-4 py-3 text-[0.82rem] text-brand-text">
          <div className="min-w-0 flex-1">
            <p className="m-0 font-bold">
              Checked {bulkSummary.checked}:{' '}
              {[
                ...(Object.keys(DISBURSAL_CHECK_OUTCOME_LABELS) as DisbursalStatusCheckOutcome[])
                  .filter((outcome) => bulkSummary.outcomes[outcome])
                  .map((outcome) => `${bulkSummary.outcomes[outcome]} ${DISBURSAL_CHECK_OUTCOME_LABELS[outcome]}`),
                ...(bulkSummary.errors.length > 0 ? [`${bulkSummary.errors.length} errored`] : []),
              ].join(', ')}
              .
            </p>
            {bulkSummary.errors.length > 0 ? (
              <ul className="m-0 mt-1.5 list-disc pl-5 text-[0.78rem] text-[#8d3434]">
                {bulkSummary.errors.map((e) => (
                  <li key={e.applicationNumber}>
                    <span className="font-mono font-semibold">{e.applicationNumber}</span>: {e.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setBulkSummary(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-[0.9rem] font-bold text-brand-muted hover:text-brand-text"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      ) : null}

      {cibilRecheckSummary ? (
        <div className="flex items-start gap-3 rounded-[12px] border border-[rgba(20,150,243,0.22)] bg-[rgba(20,150,243,0.06)] px-4 py-3 text-[0.82rem] text-brand-text">
          <div className="min-w-0 flex-1">
            <p className="m-0 font-bold">
              Rechecked CIBIL for {cibilRecheckSummary.checked}: {formatBulkRecheckCibilSummary(cibilRecheckSummary)}.
            </p>
            {cibilRecheckSummary.errors.length > 0 ? (
              <ul className="m-0 mt-1.5 list-disc pl-5 text-[0.78rem] text-[#8d3434]">
                {cibilRecheckSummary.errors.map((e) => (
                  <li key={e.label}>
                    <span className="font-mono font-semibold">{e.label}</span>: {e.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setCibilRecheckSummary(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-[0.9rem] font-bold text-brand-muted hover:text-brand-text"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      ) : null}

      <DataTable
        items={applications}
        columns={columns}
        getRowKey={(app) => app.uuid}
        selectedKeys={canSelectRows ? selectedKeys : undefined}
        onSelectedKeysChange={
          canSelectRows
            ? (keys) => {
                setSelectedRows((prev) => {
                  const next = new Map<string, LosApplication>();
                  for (const key of keys) {
                    const id = String(key);
                    const fromPage = applications.find((row) => row.uuid === id);
                    if (fromPage) next.set(id, fromPage);
                    else {
                      const kept = prev.get(id);
                      if (kept) next.set(id, kept);
                    }
                  }
                  return next;
                });
              }
            : undefined
        }
        entityLabel="applications"
        variant="queue"
        tableId="applications"
        defaultHiddenKeys={APPLICATION_QUEUE_HIDDEN}
        extraFiltersActive={pile != null}
        onClearFilters={() => {
          setPile(null);
          setPage(1);
        }}
        loading={loading}
        error={fetchError}
        onRetry={() => void loadApplications()}
        emptyMessage="No applications available right now."
        noResultsMessage="No applications match your filters or sort."
        minWidth="1280px"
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
        renderRowClassName={(app) =>
          isApplicationRowRejected(app)
            ? 'border-l-[3px] border-l-[#ef4444] bg-[rgba(254,242,242,0.55)] hover:bg-[rgba(254,226,226,0.65)]'
            : undefined
        }
        toolbarActions={
          <div className="flex items-center gap-2">
            {canSelectRows && selectedRows.size > 0 ? (
              <span className="whitespace-nowrap text-[0.78rem] font-semibold text-brand-muted">
                {selectedRows.size} selected
                <button
                  type="button"
                  onClick={() => setSelectedRows(new Map())}
                  disabled={bulkBusy}
                  className="ml-1.5 cursor-pointer border-0 bg-transparent p-0 text-[0.78rem] font-bold text-brand-blue hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Clear
                </button>
              </span>
            ) : null}
            {canRecheckCibil && selectedSoftPullRecheck.length > 0 ? (
              <button
                type="button"
                onClick={() => void recheckSelectedCibil()}
                disabled={bulkBusy}
                title={
                  selectedSoftPullRecheck.length < selectedApplications.length
                    ? `Recheck CIBIL for ${selectedSoftPullRecheck.length} Bureau soft-pull failed ${selectedSoftPullRecheck.length === 1 ? 'application' : 'applications'}; ${selectedApplications.length - selectedSoftPullRecheck.length} other selected will be skipped`
                    : `Recheck CIBIL and run post-BRE for ${selectedSoftPullRecheck.length} selected ${selectedSoftPullRecheck.length === 1 ? 'application' : 'applications'}`
                }
                className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(245,158,11,0.4)] bg-[rgba(245,158,11,0.08)] px-3 text-[0.8rem] font-bold text-[#b45309] transition-colors hover:bg-[rgba(245,158,11,0.14)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[rgba(245,158,11,0.08)]"
              >
                {cibilRecheckProgress
                  ? `Rechecking CIBIL ${cibilRecheckProgress.done}/${cibilRecheckProgress.total}…`
                  : `Recheck CIBIL (${selectedSoftPullRecheck.length})`}
              </button>
            ) : null}
            {canManageDisbursals ? (
              <>
                <button
                  type="button"
                  onClick={() => void checkSelectedDisbursalStatus()}
                  disabled={bulkBusy || selectedApplications.length === 0}
                  title={
                    selectedApplications.length === 0
                      ? 'Select applications to check their Easebuzz disbursal status'
                      : `Check Easebuzz disbursal status for ${selectedApplications.length} selected ${selectedApplications.length === 1 ? 'application' : 'applications'}`
                  }
                  className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(20,150,243,0.35)] bg-[rgba(20,150,243,0.08)] px-3 text-[0.8rem] font-bold text-brand-blue transition-colors hover:bg-[rgba(20,150,243,0.14)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[rgba(20,150,243,0.08)]"
                >
                  {bulkProgress
                    ? `Checking ${bulkProgress.done}/${bulkProgress.total}…`
                    : `Check disbursal status${selectedApplications.length > 0 ? ` (${selectedApplications.length})` : ''}`}
                </button>
                <button
                  type="button"
                  onClick={() => void downloadManualDisbursal()}
                  disabled={manualDisbursalDownloading || bulkBusy || selectedManualDisbursal.length === 0}
                  title={
                    selectedManualDisbursal.length === 0
                      ? 'Select Approved or Disbursal failed applications to download the IDFC bulk payment (BLKPAY) file'
                      : selectedManualDisbursal.length < selectedApplications.length
                        ? `Download the IDFC bulk payment file for ${selectedManualDisbursal.length} Approved / Disbursal failed ${selectedManualDisbursal.length === 1 ? 'application' : 'applications'}; ${selectedApplications.length - selectedManualDisbursal.length} other selected will be skipped`
                        : `Download the IDFC bulk payment file for ${selectedManualDisbursal.length} Approved / Disbursal failed ${selectedManualDisbursal.length === 1 ? 'application' : 'applications'}`
                  }
                  className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(239,68,68,0.35)] bg-[rgba(239,68,68,0.06)] px-3 text-[0.8rem] font-bold text-[#dc2626] transition-colors hover:bg-[rgba(239,68,68,0.12)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[rgba(239,68,68,0.06)]"
                >
                  {manualDisbursalDownloading
                    ? 'Downloading…'
                    : `Download for manual disbursal${selectedManualDisbursal.length > 0 ? ` (${selectedManualDisbursal.length})` : ''}`}
                </button>
                <ManualDisbursalUploadButton onCompleted={() => void loadApplications()} />
              </>
            ) : null}
            <DownloadDumpButton
              filtersActive={hasActiveColumnFilters(debouncedFilters)}
              loading={loading || filters !== debouncedFilters}
              resultCount={total}
              permission={LOS_PERMISSIONS.APPLICATIONS_EXPORT}
              onDownload={(token) => downloadApplicationsExport(token, debouncedFilters)}
              onSessionExpired={() => setFetchError('Session expired — please log in again.')}
              onError={(message) => setFetchError(message)}
              className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.06)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            />
            <button
              type="button"
              onClick={() => void loadApplications()}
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
