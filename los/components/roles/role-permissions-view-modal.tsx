'use client';

import {
  getPermissionCatalog,
  getRolePermissions,
  type LosPermissionCatalog,
  type LosRole,
} from '@/lib/api';
import { getLosToken } from '@/lib/auth';
import { useEffect, useMemo, useState } from 'react';

const MODULE_ACCENT: Record<string, string> = {
  Dashboard: '#1496f3',
  Leads: '#0d9488',
  Applications: '#6366f1',
  'Credit Bureau': '#0284c7',
  'Leads & Applications': '#0891b2',
  Loans: '#d97706',
  Customers: '#059669',
  Support: '#0d9488',
  Reports: '#2563eb',
  Team: '#0f766e',
  Configuration: '#ca8a04',
  BRE: '#1496f3',
  'Developer Tool': '#7c3aed',
};

/**
 * Read-only popup that defines which permissions a role currently holds.
 * Editing uses {@link RolePermissionsModal} — this view is intentionally different.
 */
export function RolePermissionsViewModal({
  role,
  onClose,
  onEdit,
}: {
  role: LosRole;
  onClose: () => void;
  /** When set, shows an "Edit permissions" CTA (hidden for system / non-editable roles). */
  onEdit?: () => void;
}) {
  const [catalog, setCatalog] = useState<LosPermissionCatalog | null>(null);
  const [grantedKeys, setGrantedKeys] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
        const [nextCatalog, grants] = await Promise.all([
          getPermissionCatalog(token),
          getRolePermissions(token, role.id),
        ]);
        if (cancelled) return;
        setCatalog(nextCatalog);
        setGrantedKeys(new Set(grants.permissionKeys));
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
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const modules = useMemo(() => {
    const granted = catalog?.modules
      .map((group) => ({
        module: group.module,
        permissions: group.permissions.filter((p) => grantedKeys.has(p.key)),
      }))
      .filter((group) => group.permissions.length > 0) ?? [];
    return granted;
  }, [catalog, grantedKeys]);

  const totalGranted = grantedKeys.size;
  const totalCatalog = catalog?.modules.reduce((n, g) => n + g.permissions.length, 0) ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[rgba(8,22,52,0.48)] backdrop-blur-[6px] animate-[fadeIn_160ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal
      aria-label={`Permission definition for ${role.name}`}
    >
      <div
        className="flex w-full max-w-[640px] max-h-[calc(100vh-28px)] flex-col overflow-hidden rounded-[22px] border border-[rgba(23,44,113,0.12)] shadow-[0_40px_80px_rgba(12,28,70,0.28)] animate-[slideUp_200ms_ease-out]"
        style={{ background: 'linear-gradient(180deg, #ffffff 0%, #f5f8ff 100%)' }}
      >
        <div className="relative border-b border-[rgba(23,44,113,0.08)] px-5 pt-5 pb-4 sm:px-6">
          <div
            className="pointer-events-none absolute -right-10 -top-14 h-36 w-36 rounded-full opacity-50"
            style={{ background: 'radial-gradient(circle, rgba(20,150,243,0.16), transparent 70%)' }}
            aria-hidden
          />
          <div className="relative flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <span className="block text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue">
                Permission definition
              </span>
              <h2 className="m-0 mt-1 text-[1.35rem] font-extrabold leading-tight tracking-[-0.04em] text-brand-navy truncate">
                {role.name}
              </h2>
              <p className="m-0 mt-1.5 text-[0.82rem] leading-snug text-brand-muted">
                {role.isSystem
                  ? 'System role — holds every permission in the catalog.'
                  : 'Read-only summary of access granted to this role.'}
              </p>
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

          <div className="relative mt-4 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-[10px] border border-[rgba(20,150,243,0.2)] bg-[rgba(20,150,243,0.08)] px-3 py-1.5 text-[0.78rem] font-extrabold text-brand-blue">
              <span className="tabular-nums text-[1rem] leading-none">{loading ? '—' : totalGranted}</span>
              permissions granted
            </span>
            {!loading && totalCatalog > 0 ? (
              <span className="text-[0.76rem] font-bold text-brand-muted">
                of {totalCatalog} in catalog
                {role.isSystem ? ' · full access' : ''}
              </span>
            ) : null}
            <span className="inline-flex items-center rounded-full bg-[rgba(23,44,113,0.06)] px-2.5 py-1 text-[0.68rem] font-extrabold uppercase tracking-[0.06em] text-brand-navy">
              Level {role.hierarchyLevel}
            </span>
            {role.isSystem ? (
              <span className="inline-flex items-center rounded-full bg-[rgba(20,150,243,0.12)] px-2.5 py-1 text-[0.68rem] font-extrabold uppercase tracking-[0.06em] text-brand-blue">
                System
              </span>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 py-4 sm:px-6">
          {loading ? (
            <div className="grid gap-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="animate-pulse rounded-[14px] border border-[rgba(23,44,113,0.08)] bg-white/80 p-4">
                  <div className="mb-3 h-3.5 w-24 rounded bg-[rgba(23,44,113,0.08)]" />
                  <div className="space-y-2">
                    <div className="h-10 rounded-[10px] bg-[rgba(23,44,113,0.05)]" />
                    <div className="h-10 rounded-[10px] bg-[rgba(23,44,113,0.05)]" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="rounded-[12px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.95)] px-4 py-3 text-[0.86rem] text-[#8d3434]">
              {error}
            </div>
          ) : modules.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-[16px] border border-dashed border-[rgba(23,44,113,0.16)] bg-white/70 px-6 py-14 text-center">
              <p className="m-0 text-[0.95rem] font-extrabold text-brand-navy">No permissions granted</p>
              <p className="m-0 max-w-sm text-[0.82rem] text-brand-muted">
                This role cannot access any LOS modules until permissions are assigned.
              </p>
            </div>
          ) : (
            <div className="grid gap-3">
              {modules.map((group) => {
                const accent = MODULE_ACCENT[group.module] ?? '#1496f3';
                return (
                  <section
                    key={group.module}
                    className="overflow-hidden rounded-[14px] border border-[rgba(23,44,113,0.1)] bg-white"
                  >
                    <div
                      className="flex items-center justify-between gap-2 border-b border-[rgba(23,44,113,0.06)] px-3.5 py-2.5"
                      style={{ background: `linear-gradient(90deg, ${accent}14, transparent 70%)` }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="h-2 w-2 flex-shrink-0 rounded-full"
                          style={{ background: accent }}
                          aria-hidden
                        />
                        <h3 className="m-0 truncate text-[0.9rem] font-extrabold tracking-[-0.02em] text-brand-navy">
                          {group.module}
                        </h3>
                      </div>
                      <span className="flex-shrink-0 text-[0.72rem] font-extrabold tabular-nums text-brand-muted">
                        {group.permissions.length}
                      </span>
                    </div>
                    <ul className="m-0 list-none divide-y divide-[rgba(23,44,113,0.06)] p-0">
                      {group.permissions.map((p) => (
                        <li key={p.key} className="flex items-start gap-3 px-3.5 py-2.5">
                          <span
                            className="mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full"
                            style={{ background: accent }}
                            aria-hidden
                          />
                          <span className="min-w-0">
                            <span className="block text-[0.86rem] font-extrabold leading-tight text-brand-navy">
                              {p.label}
                            </span>
                            {p.description ? (
                              <span className="mt-0.5 block text-[0.76rem] leading-snug text-brand-muted">
                                {p.description}
                              </span>
                            ) : null}
                            <span className="mt-1 block font-mono text-[0.68rem] text-[rgba(23,44,113,0.45)]">
                              {p.key}
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[rgba(23,44,113,0.08)] bg-white/80 px-5 py-4 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[110px] flex-1 sm:flex-none rounded-[10px] border border-[rgba(23,44,113,0.14)] bg-white px-4 font-bold text-brand-text cursor-pointer transition-colors hover:bg-[rgba(20,150,243,0.06)]"
          >
            Close
          </button>
          {onEdit ? (
            <button
              type="button"
              onClick={onEdit}
              className="los-btn-primary min-h-[40px] min-w-[160px] flex-1 sm:flex-none"
            >
              Edit permissions
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
