'use client';

import {
  ACTIVE_INACTIVE_FILTER_OPTIONS,
  DataTable,
  DataTableStatusPill,
  LOS_LISTING_PAGE_SIZE,
  matchesActiveInactiveFilter,
  type DataTableColumn,
} from '@/components/ui/data-table';
import { createRejectionReason, getMasters, type LosNamedMaster, updateRejectionReason } from '@/lib/api';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  getLosToken,
  IconButton,
  ModalShell,
  SummaryCards,
} from '@/components/eligibility/eligibility-ui';

function RejectionReasonModal({
  initial,
  onClose,
  onSubmit,
}: {
  initial?: LosNamedMaster;
  onClose: () => void;
  onSubmit: (data: { name: string; isActive: boolean }) => Promise<unknown>;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [isActive, setIsActive] = useState(initial?.isActive ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ name: name.trim(), isActive });
      onClose();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to save rejection reason.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell
      title={initial ? 'Edit Rejection Reason' : 'Add Rejection Reason'}
      subtitle="Configure rejection reason codes used to reject leads and applications in LOS."
      onClose={onClose}
    >
      <form className="grid gap-4" onSubmit={handleSubmit}>
        <label className="grid gap-1.5">
          <span className="text-[0.9rem] font-bold">Reason name</span>
          <input
            className="los-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            minLength={2}
            maxLength={50}
            required
          />
        </label>

        <label className="grid gap-1.5">
          <span className="text-[0.9rem] font-bold">Status</span>
          <select
            className="los-input"
            value={isActive ? 'active' : 'inactive'}
            onChange={(event) => setIsActive(event.target.value === 'active')}
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>

        {error ? (
          <div className="rounded-[10px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] p-[10px_14px] text-[0.86rem] text-[#8d3434]">
            {error}
          </div>
        ) : null}

        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="min-h-[40px] flex-1 cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent font-bold text-brand-text">
            Cancel
          </button>
          <button type="submit" className="los-btn-primary flex-1" disabled={saving}>
            {saving ? 'Saving...' : initial ? 'Save Changes' : 'Add Reason'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function RejectionReasonPanel() {
  const [reasons, setReasons] = useState<LosNamedMaster[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [modal, setModal] = useState<{ item?: LosNamedMaster } | null>(null);

  const loadReasons = useCallback(async (tokenOverride?: string) => {
    const token = tokenOverride ?? getLosToken();
    if (!token) {
      setFetchError('Session expired - please log in again.');
      setLoading(false);
      return;
    }

    try {
      const data = await getMasters(token);
      setReasons(data.rejectionReasons);
      setFetchError(null);
    } catch (error) {
      setFetchError(error instanceof Error ? error.message : 'Failed to load rejection reasons.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReasons();
  }, [loadReasons]);

  async function runAction<T>(key: string, task: (token: string) => Promise<T>) {
    const token = getLosToken();
    if (!token) {
      setActionError('Session expired - please log in again.');
      throw new Error('Session expired - please log in again.');
    }

    setBusyKey(key);
    setActionError(null);

    try {
      const result = await task(token);
      await loadReasons(token);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Action failed.';
      setActionError(message);
      throw error instanceof Error ? error : new Error(message);
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSoftToggle(item: LosNamedMaster, nextActive: boolean) {
    if (!window.confirm(`Mark ${item.name} as ${nextActive ? 'active' : 'inactive'}?`)) return;
    await runAction(`rejection-reason-${item.id}`, (token) => updateRejectionReason(token, item.id, { isActive: nextActive }));
  }

  const summary = useMemo(() => {
    const total = reasons.length;
    const active = reasons.filter((item) => item.isActive).length;
    return { total, active, inactive: total - active };
  }, [reasons]);

  const columns = useMemo((): DataTableColumn<LosNamedMaster>[] => [
    {
      key: 'name',
      label: 'Reason',
      getFilterValue: (item) => item.name,
      getSortValue: (item) => item.name.toLowerCase(),
      filter: { type: 'text', placeholder: 'Search reason…' },
      render: (item) => <strong>{item.name}</strong>,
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
      render: (item) => <DataTableStatusPill isActive={item.isActive} />,
    },
    {
      key: 'actions',
      label: 'Actions',
      sortable: false,
      filter: false,
      render: (item) => (
        <div className="flex items-center gap-2">
          <IconButton
            title="Edit rejection reason"
            onClick={() => setModal({ item })}
            disabled={busyKey === `rejection-reason-${item.id}`}
          >
            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
            </svg>
          </IconButton>
          {item.isActive ? (
            <IconButton
              title="Deactivate rejection reason"
              tone="danger"
              disabled={busyKey === `rejection-reason-${item.id}`}
              onClick={() => void handleSoftToggle(item, false)}
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14H6L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
                <path d="M9 6V4h6v2" />
              </svg>
            </IconButton>
          ) : (
            <IconButton
              title="Activate rejection reason"
              tone="success"
              disabled={busyKey === `rejection-reason-${item.id}`}
              onClick={() => void handleSoftToggle(item, true)}
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </IconButton>
          )}
        </div>
      ),
    },
  ], [busyKey]);

  return (
    <>
      <div className="grid gap-3">
        <SummaryCards total={summary.total} active={summary.active} inactive={summary.inactive} />

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 text-[1.15rem] font-extrabold tracking-[-0.03em]">Rejection Reasons</h2>
            <p className="m-0 mt-1 max-w-[70ch] text-[0.86rem] leading-[1.5] text-brand-muted">
              Manage the rejection reason codes used when LOS rejects a lead or application.
            </p>
          </div>
          <button type="button" onClick={() => setModal({})} className="los-btn-primary whitespace-nowrap">
            + Add Rejection Reason
          </button>
        </div>

        {actionError ? (
          <div className="rounded-[10px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] p-[10px_14px] text-[0.86rem] text-[#8d3434]">
            {actionError}
          </div>
        ) : null}

        <DataTable
          items={reasons}
          columns={columns}
          getRowKey={(item) => item.id}
          entityLabel="rejection reasons"
          loading={loading}
          error={fetchError}
          onRetry={() => void loadReasons()}
          emptyMessage="No rejection reasons available."
          pageSize={LOS_LISTING_PAGE_SIZE}
        />
      </div>

      {modal ? (
        <RejectionReasonModal
          initial={modal.item}
          onClose={() => setModal(null)}
          onSubmit={(data) => {
            const item = modal.item;
            return item
              ? runAction(`rejection-reason-${item.id}`, (token) => updateRejectionReason(token, item.id, data))
              : runAction('rejection-reason-create', (token) => createRejectionReason(token, data));
          }}
        />
      ) : null}
    </>
  );
}
