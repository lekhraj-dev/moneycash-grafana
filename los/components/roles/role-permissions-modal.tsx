'use client';

import {
  getPermissionCatalog,
  getRolePermissions,
  setRolePermissions,
  type LosPermissionCatalog,
  type LosRole,
} from '@/lib/api';
import { getLosStoredSession, getLosToken } from '@/lib/auth';
import { cx } from '@/lib/cx';
import { refreshLosPermissions, useLosPermissionList } from '@/lib/permissions';
import { useEffect, useMemo, useRef, useState } from 'react';

type ModuleGroup = LosPermissionCatalog['modules'][number];

const MODULE_ACCENT: Record<string, { bar: string; soft: string; ink: string }> = {
  Dashboard: { bar: '#1496f3', soft: 'rgba(20,150,243,0.1)', ink: '#0b6cb8' },
  Leads: { bar: '#0d9488', soft: 'rgba(13,148,136,0.1)', ink: '#0f766e' },
  Applications: { bar: '#6366f1', soft: 'rgba(99,102,241,0.1)', ink: '#4f46e5' },
  'Credit Bureau': { bar: '#0284c7', soft: 'rgba(2,132,199,0.1)', ink: '#0369a1' },
  'Leads & Applications': { bar: '#0891b2', soft: 'rgba(8,145,178,0.1)', ink: '#0e7490' },
  Loans: { bar: '#d97706', soft: 'rgba(217,119,6,0.1)', ink: '#b45309' },
  Customers: { bar: '#059669', soft: 'rgba(5,150,105,0.1)', ink: '#047857' },
  Support: { bar: '#0d9488', soft: 'rgba(13,148,136,0.1)', ink: '#0f766e' },
  Reports: { bar: '#2563eb', soft: 'rgba(37,99,235,0.1)', ink: '#1d4ed8' },
  Team: { bar: '#0f766e', soft: 'rgba(15,118,110,0.1)', ink: '#115e59' },
  Configuration: { bar: '#ca8a04', soft: 'rgba(202,138,4,0.12)', ink: '#a16207' },
  BRE: { bar: '#1496f3', soft: 'rgba(20,150,243,0.1)', ink: '#0b6cb8' },
  'Developer Tool': { bar: '#7c3aed', soft: 'rgba(124,58,237,0.1)', ink: '#6d28d9' },
};

function accentFor(module: string) {
  return MODULE_ACCENT[module] ?? { bar: '#1496f3', soft: 'rgba(20,150,243,0.1)', ink: '#0b6cb8' };
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

/**
 * Admin editor for the permissions of one LOS role. The backend re-validates every rule shown here
 * (system role is fixed, nobody edits their own role, editors only grant what they hold).
 */
export function RolePermissionsModal({
  role,
  roles,
  onClose,
}: {
  role: LosRole;
  roles: LosRole[];
  onClose: () => void;
}) {
  const myPermissions = useLosPermissionList();
  const myRoleId = getLosStoredSession()?.user?.roleId ?? null;
  const myRoleIsSystem = roles.find((r) => r.id === myRoleId)?.isSystem === true;
  const isOwnRole = myRoleId === role.id;
  const readOnly = role.isSystem === true || isOwnRole;

  const [catalog, setCatalog] = useState<LosPermissionCatalog | null>(null);
  const [initialKeys, setInitialKeys] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [copyFromId, setCopyFromId] = useState<number | ''>('');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activeModule, setActiveModule] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const token = getLosToken();
    if (!token) {
      setError('Session expired — please log in again.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [nextCatalog, grants] = await Promise.all([getPermissionCatalog(token), getRolePermissions(token, role.id)]);
        if (cancelled) return;
        setCatalog(nextCatalog);
        setInitialKeys(new Set(grants.permissionKeys));
        setSelected(new Set(grants.permissionKeys));
        setActiveModule(nextCatalog.modules[0]?.module ?? null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load permissions');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [role.id]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  useEffect(() => {
    if (!loading) {
      const t = window.setTimeout(() => searchRef.current?.focus(), 80);
      return () => window.clearTimeout(t);
    }
  }, [loading]);

  /** A non-system editor can only grant or revoke permissions they hold themselves. */
  const canTouch = (key: string) => !readOnly && (myRoleIsSystem || (myPermissions?.includes(key) ?? false));

  const dirty = useMemo(
    () => selected.size !== initialKeys.size || [...selected].some((key) => !initialKeys.has(key)),
    [selected, initialKeys],
  );
  const changeCount = useMemo(() => {
    let n = 0;
    for (const key of selected) if (!initialKeys.has(key)) n += 1;
    for (const key of initialKeys) if (!selected.has(key)) n += 1;
    return n;
  }, [selected, initialKeys]);

  const totalCount = useMemo(
    () => (catalog?.modules ?? []).reduce((n, g) => n + g.permissions.length, 0),
    [catalog],
  );
  const grantedCount = selected.size;
  const grantedPct = totalCount > 0 ? Math.round((grantedCount / totalCount) * 100) : 0;

  const filteredModules = useMemo(() => {
    const q = query.trim().toLowerCase();
    const modules = catalog?.modules ?? [];
    if (!q) return modules;
    return modules
      .map((group) => ({
        ...group,
        permissions: group.permissions.filter(
          (p) =>
            p.label.toLowerCase().includes(q)
            || p.key.toLowerCase().includes(q)
            || (p.description?.toLowerCase().includes(q) ?? false)
            || group.module.toLowerCase().includes(q),
        ),
      }))
      .filter((group) => group.permissions.length > 0);
  }, [catalog, query]);

  function toggle(key: string) {
    if (!canTouch(key)) return;
    setSaved(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function setModule(keys: string[], on: boolean) {
    setSaved(false);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (!canTouch(key)) continue;
        if (on) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  const allTouchableKeys = (catalog?.modules ?? [])
    .flatMap((group) => group.permissions.map((p) => p.key))
    .filter((key) => canTouch(key));
  const allTouchableOn =
    allTouchableKeys.length > 0 && allTouchableKeys.every((key) => selected.has(key));

  async function copyFrom(sourceId: number) {
    const token = getLosToken();
    if (!token) return;
    setError(null);
    try {
      const source = await getRolePermissions(token, sourceId);
      const sourceKeys = new Set(source.permissionKeys);
      setSaved(false);
      setSelected((prev) => {
        const next = new Set<string>();
        for (const group of catalog?.modules ?? []) {
          for (const p of group.permissions) {
            const on = canTouch(p.key) ? sourceKeys.has(p.key) : prev.has(p.key);
            if (on) next.add(p.key);
          }
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to copy permissions');
    }
  }

  async function handleSave() {
    const token = getLosToken();
    if (!token) { setError('Session expired — please log in again.'); return; }
    setSaving(true);
    setError(null);
    try {
      const result = await setRolePermissions(token, role.id, [...selected]);
      const keys = new Set(result.permissionKeys);
      setInitialKeys(keys);
      setSelected(new Set(keys));
      setSaved(true);
      void refreshLosPermissions({ force: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save permissions');
    } finally {
      setSaving(false);
    }
  }

  function scrollToModule(module: string) {
    setActiveModule(module);
    setCollapsed((prev) => ({ ...prev, [module]: false }));
    const el = listRef.current?.querySelector(`[data-module="${CSS.escape(module)}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const otherRoles = roles.filter((r) => r.id !== role.id);
  const statusLabel = role.isSystem
    ? 'System role — always has every permission'
    : isOwnRole
      ? 'Your own role — another admin must edit it'
      : dirty
        ? 'Unsaved changes — apply to all users with this role'
        : 'Changes apply to every user with this role when you save';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[rgba(8,22,52,0.48)] backdrop-blur-[6px] animate-[fadeIn_160ms_ease-out]"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="dialog"
      aria-modal
      aria-label={`Permissions for ${role.name}`}
    >
      <div
        className="flex w-full max-w-[920px] max-h-[calc(100vh-28px)] flex-col overflow-hidden rounded-[22px] border border-[rgba(23,44,113,0.12)] shadow-[0_40px_80px_rgba(12,28,70,0.28)] animate-[slideUp_200ms_ease-out]"
        style={{ background: 'linear-gradient(165deg, #ffffff 0%, #f4f8ff 55%, #eef4ff 100%)' }}
      >
        {/* Header */}
        <div className="relative overflow-hidden border-b border-[rgba(23,44,113,0.08)] px-5 pt-5 pb-4 sm:px-6">
          <div
            className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full opacity-60"
            style={{ background: 'radial-gradient(circle, rgba(20,150,243,0.18), transparent 70%)' }}
            aria-hidden
          />
          <div className="relative flex items-start gap-4">
            <div
              className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-[14px] text-white shadow-[0_10px_24px_rgba(20,150,243,0.28)]"
              style={{ background: 'linear-gradient(145deg, #1496f3, #0b6cb8)' }}
            >
              <ShieldIcon />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue">
                  Edit permissions
                </span>
                {role.isSystem ? (
                  <span className="rounded-full bg-[rgba(20,150,243,0.12)] px-2 py-0.5 text-[0.68rem] font-extrabold uppercase tracking-[0.06em] text-brand-blue">
                    System
                  </span>
                ) : null}
                {isOwnRole && !role.isSystem ? (
                  <span className="rounded-full bg-[rgba(217,119,6,0.12)] px-2 py-0.5 text-[0.68rem] font-extrabold uppercase tracking-[0.06em] text-[#b45309]">
                    Read only
                  </span>
                ) : null}
                {dirty ? (
                  <span className="rounded-full bg-[rgba(234,179,8,0.16)] px-2 py-0.5 text-[0.68rem] font-extrabold uppercase tracking-[0.06em] text-[#a16207]">
                    Unsaved
                  </span>
                ) : null}
              </div>
              <h2 className="m-0 mt-1 text-[1.45rem] font-extrabold leading-[1.1] tracking-[-0.04em] text-brand-navy truncate">
                {role.name}
              </h2>
              <p className="m-0 mt-1.5 text-[0.82rem] leading-snug text-brand-muted">{statusLabel}</p>
            </div>

            <div className="hidden sm:flex flex-shrink-0 flex-col items-end gap-1 pt-0.5">
              <div className="flex items-baseline gap-1">
                <strong className="text-[1.55rem] font-extrabold tracking-[-0.04em] text-brand-navy leading-none">
                  {loading ? '—' : grantedCount}
                </strong>
                <span className="text-[0.8rem] font-bold text-brand-muted">/ {loading ? '—' : totalCount}</span>
              </div>
              <span className="text-[0.72rem] font-bold text-brand-muted">permissions on</span>
              <div className="mt-1 h-1.5 w-[88px] overflow-hidden rounded-full bg-[rgba(23,44,113,0.08)]">
                <div
                  className="h-full rounded-full bg-brand-blue transition-[width] duration-300 ease-out"
                  style={{ width: `${loading ? 0 : grantedPct}%` }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-[10px] border border-[rgba(23,44,113,0.12)] bg-white/90 text-brand-navy cursor-pointer transition-transform hover:-translate-y-px"
              aria-label="Close"
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {/* Mobile stats */}
          <div className="relative mt-3 flex items-center gap-3 sm:hidden">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[rgba(23,44,113,0.08)]">
              <div
                className="h-full rounded-full bg-brand-blue transition-[width] duration-300 ease-out"
                style={{ width: `${loading ? 0 : grantedPct}%` }}
              />
            </div>
            <span className="text-[0.78rem] font-extrabold text-brand-navy whitespace-nowrap">
              {loading ? '—' : `${grantedCount}/${totalCount}`}
            </span>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-col gap-3 border-b border-[rgba(23,44,113,0.08)] bg-white/55 px-5 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-[200px] flex-1">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-brand-muted">
                <SearchIcon />
              </span>
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search permissions…"
                disabled={loading}
                className="los-input w-full !pl-9 !pr-14"
                aria-label="Search permissions"
              />
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-[5px] border border-[rgba(23,44,113,0.12)] bg-[rgba(241,247,255,0.95)] px-1.5 py-0.5 text-[0.65rem] font-bold text-brand-muted sm:inline">
                ⌘K
              </kbd>
            </label>

            {!readOnly && otherRoles.length > 0 ? (
              <select
                id="rp-copy"
                className="los-input max-w-[200px]"
                value={copyFromId}
                disabled={loading}
                aria-label="Copy permissions from role"
                onChange={(e) => {
                  const id = e.target.value ? Number(e.target.value) : '';
                  setCopyFromId(id);
                  if (id) void copyFrom(id);
                }}
              >
                <option value="">Copy from role…</option>
                {otherRoles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            ) : null}

            {!readOnly && allTouchableKeys.length > 0 ? (
              <button
                type="button"
                disabled={loading}
                onClick={() => setModule(allTouchableKeys, !allTouchableOn)}
                className="h-[38px] cursor-pointer whitespace-nowrap rounded-[10px] border border-[rgba(20,150,243,0.28)] bg-[rgba(20,150,243,0.08)] px-3.5 text-[0.78rem] font-extrabold text-brand-blue transition-colors hover:bg-[rgba(20,150,243,0.14)] disabled:opacity-50"
              >
                {allTouchableOn ? 'Clear all' : 'Select all'}
              </button>
            ) : null}
          </div>

          {!loading && (catalog?.modules.length ?? 0) > 0 ? (
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(catalog?.modules ?? []).map((group) => {
                const on = group.permissions.filter((p) => selected.has(p.key)).length;
                const total = group.permissions.length;
                const accent = accentFor(group.module);
                const active = activeModule === group.module;
                return (
                  <button
                    key={group.module}
                    type="button"
                    onClick={() => scrollToModule(group.module)}
                    className={cx(
                      'flex flex-shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[0.74rem] font-extrabold transition-all cursor-pointer',
                      active
                        ? 'border-transparent text-white shadow-[0_6px_14px_rgba(20,150,243,0.25)]'
                        : 'border-[rgba(23,44,113,0.1)] bg-white/80 text-brand-navy hover:border-[rgba(20,150,243,0.28)]',
                    )}
                    style={active ? { background: `linear-gradient(135deg, ${accent.bar}, ${accent.ink})` } : undefined}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ background: active ? '#fff' : accent.bar }}
                      aria-hidden
                    />
                    {group.module}
                    <span className={cx('tabular-nums', active ? 'text-white/85' : 'text-brand-muted')}>
                      {on}/{total}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* Body */}
        <div ref={listRef} className="min-h-0 flex-1 overflow-auto px-5 py-4 sm:px-6">
          {loading ? (
            <div className="grid gap-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="animate-pulse rounded-[16px] border border-[rgba(23,44,113,0.08)] bg-white/70 p-4">
                  <div className="mb-3 h-4 w-28 rounded bg-[rgba(23,44,113,0.08)]" />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="h-16 rounded-[12px] bg-[rgba(23,44,113,0.05)]" />
                    <div className="h-16 rounded-[12px] bg-[rgba(23,44,113,0.05)]" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredModules.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-[16px] border border-dashed border-[rgba(23,44,113,0.14)] bg-white/60 px-6 py-14 text-center">
              <p className="m-0 text-[0.95rem] font-extrabold text-brand-navy">No permissions match</p>
              <p className="m-0 text-[0.82rem] text-brand-muted">Try another search term, or clear the filter.</p>
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="mt-2 cursor-pointer border-0 bg-transparent p-0 text-[0.82rem] font-extrabold text-brand-blue hover:underline"
                >
                  Clear search
                </button>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-3">
              {filteredModules.map((group) => (
                <ModuleSection
                  key={group.module}
                  group={group}
                  selected={selected}
                  collapsed={collapsed[group.module] === true}
                  readOnly={readOnly}
                  canTouch={canTouch}
                  onToggleCollapse={() =>
                    setCollapsed((prev) => ({ ...prev, [group.module]: !prev[group.module] }))
                  }
                  onToggle={toggle}
                  onSetModule={setModule}
                  onActivate={() => setActiveModule(group.module)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-[rgba(23,44,113,0.08)] bg-white/75 px-5 py-4 sm:px-6 backdrop-blur-sm">
          {error ? (
            <div className="mb-3 rounded-[10px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.95)] px-3.5 py-2.5 text-[0.86rem] text-[#8d3434]">
              {error}
            </div>
          ) : saved ? (
            <div className="mb-3 flex items-center gap-2 rounded-[10px] border border-[rgba(34,197,94,0.22)] bg-[rgba(240,253,244,0.95)] px-3.5 py-2.5 text-[0.86rem] text-[#166534]">
              <CheckIcon />
              Permissions saved — users with this role pick up changes on their next refresh.
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <p className="m-0 mr-auto hidden text-[0.78rem] text-brand-muted md:block">
              {readOnly
                ? 'Viewing only — this role cannot be edited here.'
                : dirty
                  ? `${changeCount} change${changeCount === 1 ? '' : 's'} pending`
                  : 'No changes yet'}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[110px] flex-1 sm:flex-none rounded-[10px] border border-[rgba(23,44,113,0.14)] bg-white px-4 font-bold text-brand-text cursor-pointer transition-colors hover:bg-[rgba(20,150,243,0.06)]"
            >
              {readOnly ? 'Close' : 'Cancel'}
            </button>
            {!readOnly ? (
              <button
                type="button"
                className="los-btn-primary min-h-[40px] min-w-[160px] flex-1 sm:flex-none"
                disabled={saving || loading || !dirty}
                onClick={() => void handleSave()}
              >
                {saving ? 'Saving…' : `Save ${grantedCount} permission${grantedCount === 1 ? '' : 's'}`}
              </button>
            ) : null}
          </div>
        </div>
      </div>

    </div>
  );
}

function ModuleSection({
  group,
  selected,
  collapsed,
  readOnly,
  canTouch,
  onToggleCollapse,
  onToggle,
  onSetModule,
  onActivate,
}: {
  group: ModuleGroup;
  selected: Set<string>;
  collapsed: boolean;
  readOnly: boolean;
  canTouch: (key: string) => boolean;
  onToggleCollapse: () => void;
  onToggle: (key: string) => void;
  onSetModule: (keys: string[], on: boolean) => void;
  onActivate: () => void;
}) {
  const keys = group.permissions.map((p) => p.key);
  const touchable = keys.filter(canTouch);
  const onCount = keys.filter((key) => selected.has(key)).length;
  const allOn = keys.length > 0 && onCount === keys.length;
  const accent = accentFor(group.module);
  const pct = keys.length > 0 ? Math.round((onCount / keys.length) * 100) : 0;

  return (
    <section
      data-module={group.module}
      className="overflow-hidden rounded-[16px] border border-[rgba(23,44,113,0.1)] bg-white/90 shadow-[0_1px_0_rgba(23,44,113,0.03)]"
      onMouseEnter={onActivate}
    >
      <div
        className="flex items-center gap-3 px-3.5 py-3"
        style={{ background: `linear-gradient(90deg, ${accent.soft}, transparent 55%)` }}
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex min-w-0 flex-1 items-center gap-3 border-0 bg-transparent p-0 text-left cursor-pointer"
          aria-expanded={!collapsed}
        >
          <span
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[10px] text-[0.72rem] font-extrabold text-white"
            style={{ background: accent.bar }}
          >
            {onCount}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[0.92rem] font-extrabold tracking-[-0.02em] text-brand-navy">
              {group.module}
            </span>
            <span className="block text-[0.74rem] font-bold text-brand-muted">
              {onCount} of {keys.length} enabled
            </span>
          </span>
          <span className="ml-auto mr-1 hidden h-1.5 w-16 overflow-hidden rounded-full bg-[rgba(23,44,113,0.08)] sm:block">
            <span className="block h-full rounded-full transition-[width] duration-200" style={{ width: `${pct}%`, background: accent.bar }} />
          </span>
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            className={cx('flex-shrink-0 text-brand-muted transition-transform duration-200', collapsed ? '-rotate-90' : 'rotate-0')}
            aria-hidden
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>

        {touchable.length > 0 ? (
          <button
            type="button"
            onClick={() => onSetModule(touchable, !allOn)}
            className="flex-shrink-0 cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.1)] bg-white px-2.5 py-1 text-[0.72rem] font-extrabold text-brand-blue transition-colors hover:border-[rgba(20,150,243,0.3)] hover:bg-[rgba(20,150,243,0.06)]"
          >
            {allOn ? 'Clear' : 'All'}
          </button>
        ) : null}
      </div>

      {!collapsed ? (
        <div className="grid gap-2 border-t border-[rgba(23,44,113,0.06)] p-3 sm:grid-cols-2">
          {group.permissions.map((p) => {
            const on = selected.has(p.key);
            const disabled = !canTouch(p.key);
            return (
              <label
                key={p.key}
                className={cx(
                  'group relative flex items-start gap-3 rounded-[12px] border p-3 transition-all',
                  on
                    ? 'border-[rgba(20,150,243,0.28)] bg-[rgba(20,150,243,0.06)] shadow-[inset_0_0_0_1px_rgba(20,150,243,0.06)]'
                    : 'border-[rgba(23,44,113,0.08)] bg-[rgba(248,250,253,0.9)]',
                  disabled
                    ? 'cursor-default opacity-70'
                    : 'cursor-pointer hover:-translate-y-px hover:border-[rgba(20,150,243,0.32)] hover:shadow-[0_8px_18px_rgba(23,44,113,0.06)]',
                )}
                title={!readOnly && disabled ? 'You can only grant permissions your own role holds.' : undefined}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  disabled={disabled}
                  onChange={() => onToggle(p.key)}
                />
                <span
                  className={cx(
                    'mt-0.5 flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-[6px] border transition-all',
                    on
                      ? 'border-brand-blue bg-brand-blue text-white'
                      : 'border-[rgba(23,44,113,0.22)] bg-white text-transparent group-hover:border-[rgba(20,150,243,0.45)]',
                  )}
                  aria-hidden
                >
                  <CheckIcon />
                </span>
                <span className="min-w-0">
                  <span className="block text-[0.86rem] font-extrabold leading-tight tracking-[-0.01em] text-brand-navy">
                    {p.label}
                  </span>
                  {p.description ? (
                    <span className="mt-0.5 block text-[0.76rem] leading-snug text-brand-muted">
                      {p.description}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
