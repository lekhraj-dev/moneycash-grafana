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
import {
  checkLeadCibilScore,
  getNewLeads,
  downloadLeadsExport,
  getMasters,
  markLeadInternalTesting,
  type LosLead,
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
import { formatPersonName } from '@/lib/format-person-name';
import { CustomerTypeBadge } from '@/components/shared/customer-type-badge';
import { NBFC_PARTNER_FILTER_OPTIONS } from '@/lib/nbfc-partner';
import { rejectionReasonDisplayLabel } from '@/lib/rejection-reason-label';
import { MarkInternalTestingButton, useCanMarkInternalTesting } from '@/components/shared/mark-internal-testing-button';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const DEFAULT_SORT = { key: 'created', dir: 'desc' } as const;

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
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function ownerSourceLabel(
  channel: LosLead['attributionChannel'] | null | undefined,
  attributionUtmSource: string | null | undefined,
  sourceName: string | null | undefined,
): string | null {
  if (channel === 'REPEAT') return 'Repeat';
  if (channel === 'ORGANIC') return 'Organic';
  return attributionUtmSource ?? sourceName ?? null;
}

function sourceLabel(lead: LosLead) {
  const owner =
    lead.ownerSource ??
    ownerSourceLabel(lead.attributionChannel, lead.utmSource, lead.sourceName);
  if (owner) return owner;
  if (lead.sourceName) return lead.sourceType ? `${lead.sourceName} · ${lead.sourceType}` : lead.sourceName;
  if (lead.utmSource) return lead.utmMedium ? `${lead.utmSource} · ${lead.utmMedium}` : lead.utmSource;
  return 'Unattributed';
}

function getInitials(name: string | null | undefined) {
  if (!name?.trim()) return '?';
  const parts = name.trim().split(/\s+/);
  return parts.length >= 2
    ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
    : name.trim().slice(0, 2).toUpperCase();
}

function StatusPill({ label, code }: { label: string; code?: string }) {
  const s = (code ?? label).toUpperCase();
  const isRejected = s.includes('REJECT') || s.includes('FAIL') || s.includes('DENI');
  const isApproved = s.includes('APPROV') || s.includes('DISB') || s.includes('ACTIVE');
  const isPending  = s.includes('PEND') || s.includes('REVIEW') || s.includes('PROGRESS');
  const style = isRejected
    ? { background: 'rgba(239,68,68,0.1)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.2)' }
    : isApproved
    ? { background: 'rgba(16,185,129,0.1)', color: '#10b981', border: '1px solid rgba(16,185,129,0.2)' }
    : isPending
    ? { background: 'rgba(245,158,11,0.1)', color: '#f59e0b', border: '1px solid rgba(245,158,11,0.2)' }
    : { background: 'rgba(99,102,241,0.1)', color: '#6366f1', border: '1px solid rgba(99,102,241,0.2)' };
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.7rem] font-bold whitespace-nowrap" style={style}>
      {label}
    </span>
  );
}

function PanPill({ lead }: { lead: LosLead }) {
  const verified = lead.panVerified === 1;
  const failed   = lead.panVerified === 2;
  const style = verified
    ? { background: 'rgba(16,185,129,0.1)', color: '#10b981', border: '1px solid rgba(16,185,129,0.2)' }
    : failed
    ? { background: 'rgba(239,68,68,0.08)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.18)' }
    : { background: 'rgba(100,116,139,0.08)', color: '#64748b', border: '1px solid rgba(100,116,139,0.16)' };
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.7rem] font-bold whitespace-nowrap" style={style}>
      {lead.panVerifiedLabel}
    </span>
  );
}

function RejectionReasonCell({ lead }: { lead: LosLead }) {
  const reason = lead.rejectionReason?.label?.trim() || null;
  if (!reason) return <span className="text-brand-muted">—</span>;
  return (
    <span className="block max-w-[320px] text-[0.72rem] font-extrabold uppercase tracking-[0.04em] text-[#991b1b] line-clamp-2" title={reason}>
      {reason}
    </span>
  );
}

const PAN_VERIFIED_FILTER_OPTIONS = [
  { value: '0', label: 'Not checked' },
  { value: '1', label: 'Verified' },
  { value: '2', label: 'Not verified' },
  { value: '3', label: 'API failure' },
];

function namedOptions(values: Array<string | null | undefined>) {
  const seen = new Map<string, string>();
  for (const value of values) {
    const name = value?.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, name);
  }
  return [...seen.values()]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map((name) => ({ value: name, label: name }));
}

function StatCard({ label, value, sub, color }: { label: string; value: number | string; sub?: string; color: string }) {
  return (
    <div
      className="flex flex-col gap-0.5 rounded-lg border px-3 py-2"
      style={{ background: `${color}09`, borderColor: `${color}22` }}
    >
      <span className="text-[0.62rem] font-semibold uppercase tracking-[0.08em]" style={{ color: `${color}cc` }}>{label}</span>
      <span className="text-[1.15rem] font-semibold leading-none tracking-tight" style={{ color }}>{value}</span>
      {sub ? <span className="text-[0.68rem] text-brand-muted">{sub}</span> : null}
    </div>
  );
}

export function LeadsPanel() {
  const [leads, setLeads] = useState<LosLead[]>([]);
  const [total, setTotal] = useState(0);
  const [queueTotal, setQueueTotal] = useState<number | null>(null);
  const [createdToday, setCreatedToday] = useState(0);
  const [panVerified, setPanVerified] = useState(0);
  const [highCibil, setHighCibil] = useState(0);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Array<{ code: string; displayName: string }>>([]);
  const [customerTypeOptions, setCustomerTypeOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [rejectionReasonOptions, setRejectionReasonOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [occupationNames, setOccupationNames] = useState<string[]>([]);
  const [masterCities, setMasterCities] = useState<string[]>([]);
  const [busyUuid, setBusyUuid] = useState<string | null>(null);
  const [selectedRows, setSelectedRows] = useState<Map<string, LosLead>>(() => new Map());
  const [cibilRecheckProgress, setCibilRecheckProgress] = useState<{ done: number; total: number } | null>(null);
  const [cibilRecheckSummary, setCibilRecheckSummary] = useState<BulkRecheckCibilSummary | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(LOS_LISTING_PAGE_SIZE);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [filters, setFilters] = useState<ColumnFilters>({});
  const debouncedFilters = useDebouncedValue(filters, 300);
  const requestSeq = useRef(0);
  const canMarkTesting = useCanMarkInternalTesting();
  const canRecheckCibil = useLosPermission(LOS_PERMISSIONS.CIBIL_CHECK);
  const selectedKeys = useMemo(() => new Set<DataTableRowKey>(selectedRows.keys()), [selectedRows]);
  const selectedLeads = useMemo(() => [...selectedRows.values()], [selectedRows]);
  const selectedSoftPullRecheck = useMemo(
    () =>
      selectedLeads.filter((row) =>
        isRecoverableBureauSoftPullRejectionRow({
          leadStatusCode: row.statusCode,
          rejectionReasonCode: row.rejectionReason?.code,
          leadStatusNote: row.leadStatusNote,
        }),
      ),
    [selectedLeads],
  );

  const loadLeads = useCallback(async () => {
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
      const leadsRes = await getNewLeads(token, {
        page,
        pageSize,
        sortBy: sort?.key ?? DEFAULT_SORT.key,
        sortDir: sort?.dir ?? DEFAULT_SORT.dir,
        ...debouncedFilters,
      });
      if (seq !== requestSeq.current) return;
      setLeads(leadsRes.leads);
      setTotal(leadsRes.total);
      setQueueTotal(leadsRes.queueTotal);
      setCreatedToday(leadsRes.createdToday);
      setPanVerified(leadsRes.panVerified);
      setHighCibil(leadsRes.highCibil);
      if (leadsRes.page !== page) setPage(leadsRes.page);
      setSelectedRows((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Map(prev);
        for (const row of leadsRes.leads) {
          if (!next.has(row.uuid)) continue;
          next.set(row.uuid, row);
          changed = true;
        }
        return changed ? next : prev;
      });
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setFetchError(err instanceof Error ? err.message : 'Failed to load leads');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [page, pageSize, sort, debouncedFilters]);

  useEffect(() => {
    if (filters !== debouncedFilters) return;
    void loadLeads();
  }, [loadLeads, filters, debouncedFilters]);

  useEffect(() => {
    const token = getToken();
    if (!token) return;
    void getMasters(token)
      .then((masters) => {
        setStatuses(masters.leadStatuses.filter((s) => s.isActive).map((s) => ({ code: s.code, displayName: s.displayName })));
        setCustomerTypeOptions(masters.customerTypes);
        setRejectionReasonOptions(
          masters.rejectionReasons.map((r) => ({ value: r.name, label: rejectionReasonDisplayLabel(r.name) })),
        );
        setOccupationNames(
          masters.occupations.filter((occupation) => occupation.isActive).map((occupation) => occupation.name.trim()).filter(Boolean),
        );
        setMasterCities(
          masters.cities
            .filter((city) => city.isActive && city.stateIsActive)
            .map((city) => (city.stateCode ? `${city.name}, ${city.stateCode}` : city.name).trim())
            .filter(Boolean),
        );
      })
      .catch(() => {
        // Filter dropdowns stay empty if masters fail; the lead page still loads.
      });
  }, []);

  const markAsInternalTesting = useCallback(async (leadUuid: string) => {
    const token = getToken();
    if (!token) {
      setFetchError('Session expired — please log in again.');
      return;
    }
    setBusyUuid(leadUuid);
    setFetchError(null);
    try {
      await markLeadInternalTesting(token, leadUuid);
      await loadLeads();
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'Failed to mark lead as internal testing');
    } finally {
      setBusyUuid(null);
    }
  }, [loadLeads]);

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
      check: (lead) => checkLeadCibilScore(token, lead.uuid),
      labelOf: (lead) => lead.leadNumber,
    });
    setCibilRecheckProgress(null);
    setCibilRecheckSummary(summary);
    setSelectedRows(new Map());
    await loadLeads();
  }, [selectedSoftPullRecheck, loadLeads]);

  const occupationOptions = useMemo(() => namedOptions(occupationNames), [occupationNames]);
  const cityOptions = useMemo(() => namedOptions(masterCities), [masterCities]);

  const allColumns = useMemo((): DataTableColumn<LosLead>[] => [
    {
      key: 'lead-id',
      label: 'Lead ID',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.leadNumber?.trim() ?? '',
      getSortValue: (row) => (row.leadNumber ?? '').toUpperCase(),
      filter: { type: 'text', placeholder: 'Search…' },
      render: (lead) => (
        <Link
          href={`/leads/${lead.uuid}`}
          className="font-mono text-[0.82rem] font-semibold text-brand-blue no-underline hover:underline whitespace-nowrap"
          title={lead.leadNumber}
        >
          {lead.leadNumber}
        </Link>
      ),
    },
    {
      key: 'mobile',
      label: 'Mobile',
      pinned: true,
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.mobileNumber,
      filter: { type: 'text', placeholder: 'Search mobile…' },
      cellClassName: 'text-brand-text whitespace-nowrap',
      render: (lead) => lead.mobileNumber,
    },
    {
      key: 'customer',
      label: 'Customer',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.fullName?.trim() ?? '',
      getSortValue: (row) => (row.fullName?.trim() ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search name…' },
      render: (lead) => {
        const name = formatPersonName(lead.fullName);
        const inits = getInitials(lead.fullName);
        return (
          <Link href={`/leads/${lead.uuid}`} className="flex items-center gap-2 no-underline group">
            <span className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-md bg-[rgba(20,150,243,0.12)] text-[0.68rem] font-semibold text-brand-navy">
              {inits}
            </span>
            <span className="whitespace-nowrap text-[0.84rem] font-semibold text-brand-navy group-hover:underline">{name}</span>
          </Link>
        );
      },
    },
    {
      key: 'pan-number',
      label: 'PAN',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.panNumber ?? '',
      getSortValue: (row) => (row.panNumber ?? '').toUpperCase(),
      filter: { type: 'text', placeholder: 'Search PAN…' },
      cellClassName: 'font-mono text-[0.82rem] text-brand-text whitespace-nowrap tracking-wide',
      render: (lead) => lead.panNumber ?? '—',
    },
    {
      key: 'occupation',
      label: 'Occupation',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.occupation ?? '',
      getSortValue: (row) => (row.occupation ?? '').toLowerCase(),
      filter: { type: 'select', placeholder: 'Occupation', options: occupationOptions },
      cellClassName: 'text-brand-muted whitespace-nowrap text-[0.82rem]',
      render: (lead) => lead.occupation ?? '—',
    },
    {
      key: 'city',
      label: 'City',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.city ?? '',
      getSortValue: (row) => (row.city ?? '').toLowerCase(),
      filter: { type: 'suggest', placeholder: 'City…', options: cityOptions },
      cellClassName: 'text-brand-muted text-[0.82rem]',
      render: (lead) => <span className="block min-w-[100px]">{lead.city ?? '—'}</span>,
    },
    {
      key: 'cibil',
      label: 'CIBIL',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.cibilScore,
      getSortValue: (row) => row.cibilScore,
      filter: CIBIL_SCORE_RANGE_FILTER,
      cellClassName: 'whitespace-nowrap',
      render: (lead) => {
        if (lead.cibilScore == null) return <span className="text-brand-muted">—</span>;
        const color = isDisplayedNtcCibilScore(lead.cibilScore)
          ? '#4f46e5'
          : lead.cibilScore >= 750
            ? '#059669'
            : lead.cibilScore >= 650
              ? '#d97706'
              : '#dc2626';
        return (
          <span className="font-semibold tabular-nums" style={{ color }}>
            {formatCibilScoreLabel(lead.cibilScore)}
          </span>
        );
      },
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
      render: (lead) => <CustomerTypeBadge label={lead.customerTypeLabel} />,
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
      render: (lead) => lead.nbfcName ?? '—',
    },
    {
      key: 'pan-verified',
      label: 'PAN',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => String(row.panVerified),
      getSortValue: (row) => row.panVerified,
      filter: {
        type: 'multi-select',
        placeholder: 'PAN status',
        options: PAN_VERIFIED_FILTER_OPTIONS,
      },
      render: (lead) => <PanPill lead={lead} />,
    },
    {
      key: 'status',
      label: 'Status',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.statusCode,
      getSortValue: (row) => row.statusLabel.toLowerCase(),
      filter: {
        type: 'multi-select',
        placeholder: 'Statuses',
        options: statuses.map((s) => ({ value: s.code, label: s.displayName })),
      },
      render: (lead) => <StatusPill label={lead.statusLabel} code={lead.statusCode} />,
    },
    {
      key: 'reason',
      label: 'Rejection reason',
      headerClassName: 'min-w-[320px]',
      getFilterValue: (row) => row.rejectionReason?.code ?? '',
      getSortValue: (row) => (row.rejectionReason?.label ?? '').toLowerCase(),
      filter: {
        type: 'multi-select',
        placeholder: 'Reasons',
        options: rejectionReasonOptions,
      },
      render: (lead) => <RejectionReasonCell lead={lead} />,
    },
    {
      key: 'reasonNote',
      label: 'Rejection note',
      headerClassName: 'min-w-[440px]',
      getFilterValue: (row) => row.leadStatusNote?.trim() ?? '',
      getSortValue: (row) => (row.leadStatusNote ?? '').toLowerCase(),
      filter: { type: 'text', placeholder: 'Search note…' },
      render: (lead) => {
        const note = lead.leadStatusNote?.trim();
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
      key: 'source',
      label: 'Owner source',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => sourceLabel(row),
      getSortValue: (row) => sourceLabel(row).toLowerCase(),
      filter: { type: 'text', placeholder: 'Search source…' },
      cellClassName: 'text-brand-muted text-[0.8rem]',
      render: (lead) => (
        <span className="block min-w-[140px]">
          <span className="block font-semibold text-brand-text">{sourceLabel(lead)}</span>
          {lead.latestSource && lead.latestSource !== (lead.ownerSource ?? lead.utmSource) ? (
            <span className="mt-0.5 block text-[0.72rem] text-brand-muted">Latest: {lead.latestSource}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'created',
      label: 'Created',
      headerClassName: 'whitespace-nowrap',
      getFilterValue: (row) => row.createdAt,
      getSortValue: (row) => isoDateTimestamp(row.createdAt),
      filter: { type: 'datetime-range', placeholder: 'Date & time range' },
      cellClassName: 'text-brand-muted text-[0.78rem] whitespace-nowrap',
      render: (lead) => formatDateTime(lead.createdAt),
    },
    {
      key: 'actions',
      label: 'Actions',
      headerClassName: 'whitespace-nowrap',
      sortable: false,
      filter: false,
      render: (lead) => (
        <MarkInternalTestingButton
          busy={busyUuid === lead.uuid}
          onConfirm={() => void markAsInternalTesting(lead.uuid)}
        />
      ),
    },
  ], [statuses, customerTypeOptions, rejectionReasonOptions, occupationOptions, cityOptions, busyUuid, markAsInternalTesting]);

  const columns = canMarkTesting
    ? allColumns
    : allColumns.filter((column) => column.key !== 'actions');

  const filtersActive = hasActiveColumnFilters(debouncedFilters);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col gap-4">
      {queueTotal != null && !fetchError && (
        <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-4">
          <StatCard label="Total Leads" value={queueTotal} color="#4277b8" />
          <StatCard label="Today" value={createdToday} color="#6366f1" sub="" />
          <StatCard label="PAN Verified" value={panVerified} color="#10b981" sub="" />
          <StatCard label="CIBIL ≥ 700" value={highCibil} color="#f59e0b" sub="" />
        </div>
      )}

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
        items={leads}
        columns={columns}
        getRowKey={(lead) => lead.uuid}
        selectedKeys={canRecheckCibil ? selectedKeys : undefined}
        onSelectedKeysChange={
          canRecheckCibil
            ? (keys) => {
                setSelectedRows((prev) => {
                  const next = new Map<string, LosLead>();
                  for (const key of keys) {
                    const id = String(key);
                    const fromPage = leads.find((row) => row.uuid === id);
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
        entityLabel="leads"
        variant="queue"
        tableId="leads"
        loading={loading}
        error={fetchError}
        onRetry={() => void loadLeads()}
        emptyMessage="No leads available right now."
        noResultsMessage="No leads match your filters."
        minWidth="1680px"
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
            {canRecheckCibil && selectedRows.size > 0 ? (
              <span className="whitespace-nowrap text-[0.78rem] font-semibold text-brand-muted">
                {selectedRows.size} selected
                <button
                  type="button"
                  onClick={() => setSelectedRows(new Map())}
                  disabled={cibilRecheckProgress != null}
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
                disabled={cibilRecheckProgress != null}
                title={
                  selectedSoftPullRecheck.length < selectedLeads.length
                    ? `Recheck CIBIL for ${selectedSoftPullRecheck.length} Bureau soft-pull failed ${selectedSoftPullRecheck.length === 1 ? 'lead' : 'leads'}; ${selectedLeads.length - selectedSoftPullRecheck.length} other selected will be skipped`
                    : `Recheck CIBIL and run post-BRE for ${selectedSoftPullRecheck.length} selected ${selectedSoftPullRecheck.length === 1 ? 'lead' : 'leads'}`
                }
                className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(245,158,11,0.4)] bg-[rgba(245,158,11,0.08)] px-3 text-[0.8rem] font-bold text-[#b45309] transition-colors hover:bg-[rgba(245,158,11,0.14)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[rgba(245,158,11,0.08)]"
              >
                {cibilRecheckProgress
                  ? `Rechecking CIBIL ${cibilRecheckProgress.done}/${cibilRecheckProgress.total}…`
                  : `Recheck CIBIL (${selectedSoftPullRecheck.length})`}
              </button>
            ) : null}
            <DownloadDumpButton
              filtersActive={filtersActive}
              loading={loading || filters !== debouncedFilters}
              resultCount={total}
              permission={LOS_PERMISSIONS.LEADS_EXPORT}
              onDownload={(token) => downloadLeadsExport(token, debouncedFilters)}
              onSessionExpired={() => setFetchError('Session expired — please log in again.')}
              onError={(message) => setFetchError(message)}
              className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.06)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            />
            <button
              type="button"
              onClick={() => void loadLeads()}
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
