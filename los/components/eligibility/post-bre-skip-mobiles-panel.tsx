'use client';

import {
  ACTIVE_INACTIVE_FILTER_OPTIONS,
  DataTable,
  matchesActiveInactiveFilter,
  isoDateTimestamp,
  type DataTableColumn,
} from '@/components/ui/data-table';
import {
  addPostBreSkipMobile,
  getPostBreSkipMobiles,
  removePostBreSkipMobile,
  type LosPostBreSkipMobile,
} from '@/lib/api';
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import {
  getLosToken,
  IconButton,
  StatusPill,
  SummaryCards,
} from './eligibility-ui';

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

type AuditUser = { fullName: string; email: string } | null;

function formatDateTime(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatUserLabel(user: AuditUser) {
  if (!user) return '—';
  return user.fullName?.trim() || user.email;
}

function buildColumns(
  renderActionCell: (item: LosPostBreSkipMobile) => ReactNode,
): DataTableColumn<LosPostBreSkipMobile>[] {
  return [
    {
      key: 'mobile',
      label: 'Mobile',
      getFilterValue: (item) => `${item.mobileNumber} ${item.reason ?? ''}`.trim(),
      getSortValue: (item) => item.mobileNumber,
      filter: { type: 'text', placeholder: 'Search mobile or reason…' },
      render: (item) => (
        <div>
          <strong className="block text-brand-navy">{item.mobileNumber}</strong>
          {item.reason ? <span className="text-[0.76rem] text-brand-muted">{item.reason}</span> : null}
        </div>
      ),
    },
    {
      key: 'status',
      label: 'Status',
      getFilterValue: (item) => (item.isActive ? 'active' : 'inactive'),
      getSortValue: (item) => (item.isActive ? 0 : 1),
      filter: {
        type: 'select',
        options: [...ACTIVE_INACTIVE_FILTER_OPTIONS],
        matches: (item, value) => matchesActiveInactiveFilter(item.isActive, value),
      },
      render: (item) => <StatusPill isActive={item.isActive} />,
    },
    {
      key: 'added',
      label: 'Added',
      getFilterValue: (item) => item.addedAt,
      getSortValue: (item) => isoDateTimestamp(item.addedAt),
      filter: { type: 'date' },
      cellClassName: 'text-[0.78rem] whitespace-nowrap text-brand-muted',
      render: (item) => formatDateTime(item.addedAt),
    },
    {
      key: 'addedBy',
      label: 'Added by',
      getFilterValue: (item) => formatUserLabel(item.addedBy),
      getSortValue: (item) => formatUserLabel(item.addedBy).toLowerCase(),
      filter: { type: 'text', placeholder: 'Search user…' },
      cellClassName: 'text-[0.78rem] text-brand-navy',
      render: (item) => formatUserLabel(item.addedBy),
    },
    {
      key: 'removed',
      label: 'Removed',
      getFilterValue: (item) => item.removedAt,
      getSortValue: (item) => isoDateTimestamp(item.removedAt),
      filter: { type: 'date' },
      cellClassName: 'text-[0.78rem] whitespace-nowrap text-brand-muted',
      render: (item) => formatDateTime(item.removedAt),
    },
    {
      key: 'removedBy',
      label: 'Removed by',
      getFilterValue: (item) => formatUserLabel(item.removedBy),
      getSortValue: (item) => formatUserLabel(item.removedBy).toLowerCase(),
      filter: { type: 'text', placeholder: 'Search user…' },
      cellClassName: 'text-[0.78rem] text-brand-navy',
      render: (item) => formatUserLabel(item.removedBy),
    },
    {
      key: 'actions',
      label: 'Action',
      sortable: false,
      filter: false,
      headerClassName: 'text-right',
      cellClassName: 'text-right',
      render: (item) => renderActionCell(item),
    },
  ];
}

export function PostBreSkipMobilesPanel() {
  const [items, setItems] = useState<LosPostBreSkipMobile[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [mobileNumber, setMobileNumber] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const token = getLosToken();
    if (!token) {
      setFetchError('Session expired - please log in again.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setFetchError(null);
    try {
      setItems(await getPostBreSkipMobiles(token));
    } catch (error) {
      setFetchError(error instanceof Error ? error.message : 'Failed to load skip mobiles.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const summary = useMemo(() => ({
    total: items.length,
    active: items.filter((item) => item.isActive).length,
    inactive: items.filter((item) => !item.isActive).length,
  }), [items]);

  const columns = useMemo(
    () => buildColumns((item) => {
      if (!item.isActive) return null;
      return (
        <IconButton
          title="Remove from list"
          tone="danger"
          disabled={busyId === item.id}
          onClick={() => void handleRemove(item.id)}
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
            <path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          </svg>
        </IconButton>
      );
    }),
    [busyId],
  );

  async function withToken<T>(action: (token: string) => Promise<T>): Promise<T> {
    const token = getLosToken();
    if (!token) {
      throw new Error('Session expired - please log in again.');
    }
    return action(token);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const normalized = mobileNumber.trim();
    if (!INDIAN_MOBILE.test(normalized)) {
      setFormError('Enter a 10-digit Indian mobile starting with 6–9.');
      return;
    }
    setSaving(true);
    setFormError(null);
    setActionError(null);
    try {
      const saved = await withToken((token) => addPostBreSkipMobile(token, {
        mobileNumber: normalized,
        reason: reason.trim() || undefined,
      }));
      setItems((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      setMobileNumber('');
      setReason('');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to add mobile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove(id: number) {
    setActionError(null);
    setBusyId(id);
    try {
      const saved = await withToken((token) => removePostBreSkipMobile(token, id));
      setItems((current) => current.map((item) => (item.id === saved.id ? saved : item)));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to remove mobile.');
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return (
      <div className="rounded-[14px] border border-[rgba(15,39,72,0.1)] bg-white px-5 py-10 text-center text-[0.9rem] text-brand-muted">
        Loading skip mobiles…
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="rounded-[14px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] px-5 py-6 text-[#8d3434]">
        <p className="m-0">{fetchError}</p>
        <button type="button" className="los-btn-primary mt-3" onClick={() => void loadData()}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {actionError ? (
        <div className="rounded-[10px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] p-[10px_14px] text-[0.86rem] text-[#8d3434]">
          {actionError}
        </div>
      ) : null}

      <section
        className="flex h-full min-h-0 flex-col overflow-hidden rounded-[16px] border border-[rgba(15,39,72,0.1)]"
        style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.98), rgba(240,246,255,0.95))' }}
      >
        <div className="border-b border-[rgba(15,39,72,0.07)] px-4 py-3">
          <h2 className="m-0 text-[1.02rem] font-extrabold tracking-[-0.03em] text-brand-navy">Skip Post BRE</h2>
          <p className="m-0 mt-1 text-[0.8rem] leading-[1.45] text-brand-muted">
            An active mobile skips every post-BRE rule, including score, tradeline, PAN, and bureau phone checks.
          </p>
        </div>

        <div className="border-b border-[rgba(15,39,72,0.07)] px-4 py-3">
          <form className="grid gap-2" onSubmit={handleSubmit}>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <input
                className="los-input"
                placeholder="10-digit mobile"
                value={mobileNumber}
                onChange={(event) => setMobileNumber(event.target.value.replace(/\D/g, '').slice(0, 10))}
                inputMode="numeric"
                maxLength={10}
                required
              />
              <input
                className="los-input"
                placeholder="Reason (optional)"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
              />
              <button type="submit" className="los-btn-primary min-h-[40px]" disabled={saving}>
                {saving ? 'Adding…' : 'Add'}
              </button>
            </div>
            {formError ? <p className="m-0 text-[0.8rem] text-[#8d3434]">{formError}</p> : null}
          </form>
        </div>

        <div className="border-b border-[rgba(15,39,72,0.07)] bg-[rgba(248,250,255,0.72)] px-4 py-3">
          <SummaryCards total={summary.total} active={summary.active} inactive={summary.inactive} />
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <DataTable
            items={items}
            columns={columns}
            getRowKey={(item) => item.id}
            entityLabel="mobiles"
            emptyMessage="No mobiles in this list."
            stickyHeader
            bordered={false}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            minWidth="760px"
          />
        </div>
      </section>
    </div>
  );
}
