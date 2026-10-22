'use client';

import {
  getPermissionCatalog,
  getRolePermissions,
  setRolePermissions,
  type LosPermissionCatalog,
  type LosRole,
} from '@/lib/api';
import { getLosStoredSession, getLosToken } from '@/lib/auth';
import { refreshLosPermissions, useLosPermissionList } from '@/lib/permissions';
import { useEffect, useMemo, useState } from 'react';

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
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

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
    function handleKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  /** A non-system editor can only grant or revoke permissions they hold themselves. */
  const canTouch = (key: string) => !readOnly && (myRoleIsSystem || (myPermissions?.includes(key) ?? false));

  const dirty = useMemo(
    () => selected.size !== initialKeys.size || [...selected].some((key) => !initialKeys.has(key)),
    [selected, initialKeys],
  );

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

  async function copyFrom(sourceId: number) {
    const token = getLosToken();
    if (!token) return;
    setError(null);
    try {
      const source = await getRolePermissions(token, sourceId);
      const sourceKeys = new Set(source.permissionKeys);
      setSaved(false);
      // Keys the editor may not touch keep their current state.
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

  const otherRoles = roles.filter((r) => r.id !== role.id);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[rgba(10,28,66,0.4)] backdrop-blur-[4px]"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="dialog"
      aria-modal
      aria-label={`Permissions for ${role.name}`}
    >
      <div
        className="flex w-full max-w-[760px] max-h-[calc(100vh-32px)] flex-col rounded-[20px] border border-[rgba(23,44,113,0.12)] shadow-[0_32px_64px_rgba(23,44,113,0.22)]"
        style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.98), rgba(241,247,255,0.96))' }}
      >
        <div className="flex items-start justify-between gap-4 p-6 pb-4">
          <div className="min-w-0">
            <span className="block text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue mb-1">
              Role permissions
            </span>
            <h2 className="m-0 text-[1.3rem] font-extrabold leading-[1.1] tracking-[-0.04em] truncate">{role.name}</h2>
            <p className="m-0 mt-1 text-[0.82rem] text-brand-muted">
              {role.isSystem
                ? 'System role — always has every permission. It cannot be changed.'
                : isOwnRole
                  ? "This is your own role. Another administrator must change its permissions."
                  : 'Changes apply to every user with this role as soon as you save.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex-shrink-0 w-9 h-9 flex items-center justify-center rounded-[10px] border border-[rgba(23,44,113,0.12)] bg-[rgba(255,255,255,0.9)] text-brand-navy cursor-pointer hover:-translate-y-px transition-transform"
            aria-label="Close"
          >
            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {!readOnly && otherRoles.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 px-6 pb-3">
            <label htmlFor="rp-copy" className="text-[0.82rem] font-bold">Copy from role</label>
            <select
              id="rp-copy"
              className="los-input max-w-[240px]"
              value={copyFromId}
              disabled={loading}
              onChange={(e) => {
                const id = e.target.value ? Number(e.target.value) : '';
                setCopyFromId(id);
                if (id) void copyFrom(id);
              }}
            >
              <option value="">Select a role…</option>
              {otherRoles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto px-6 pb-2">
          {loading ? (
            <p className="text-[0.88rem] text-brand-muted">Loading permissions…</p>
          ) : (
            <div className="grid gap-3">
              {(catalog?.modules ?? []).map((group) => {
                const keys = group.permissions.map((p) => p.key);
                const touchable = keys.filter(canTouch);
                const allOn = keys.every((key) => selected.has(key));
                return (
                  <section
                    key={group.module}
                    className="rounded-[12px] border border-[rgba(23,44,113,0.1)] bg-white/80 p-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="m-0 text-[0.86rem] font-extrabold">{group.module}</h3>
                      {touchable.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => setModule(touchable, !allOn)}
                          className="cursor-pointer border-0 bg-transparent p-0 text-[0.76rem] font-bold text-brand-blue hover:underline"
                        >
                          {allOn ? 'Clear all' : 'Select all'}
                        </button>
                      ) : null}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {group.permissions.map((p) => {
                        const disabled = !canTouch(p.key);
                        return (
                          <label
                            key={p.key}
                            className={`flex items-start gap-2 rounded-[8px] p-1.5 ${disabled ? 'opacity-60' : 'cursor-pointer hover:bg-[rgba(20,150,243,0.05)]'}`}
                            title={!readOnly && disabled ? 'You can only grant permissions your own role holds.' : undefined}
                          >
                            <input
                              type="checkbox"
                              className="mt-[3px]"
                              checked={selected.has(p.key)}
                              disabled={disabled}
                              onChange={() => toggle(p.key)}
                            />
                            <span className="min-w-0">
                              <span className="block text-[0.84rem] font-bold leading-tight">{p.label}</span>
                              {p.description ? (
                                <span className="block text-[0.76rem] leading-snug text-brand-muted">{p.description}</span>
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <div className="grid gap-3 p-6 pt-3">
          {error ? (
            <div className="rounded-[10px] p-[10px_14px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] text-[#8d3434] text-[0.86rem]">
              {error}
            </div>
          ) : saved ? (
            <div className="rounded-[10px] p-[10px_14px] border border-[rgba(34,197,94,0.22)] bg-[rgba(240,253,244,0.92)] text-[#166534] text-[0.86rem]">
              Permissions saved.
            </div>
          ) : null}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[38px] rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent font-bold text-brand-text cursor-pointer hover:bg-[rgba(20,150,243,0.06)] transition-colors"
            >
              {readOnly ? 'Close' : 'Cancel'}
            </button>
            {!readOnly ? (
              <button
                type="button"
                className="flex-1 los-btn-primary"
                disabled={saving || loading || !dirty}
                onClick={() => void handleSave()}
              >
                {saving ? 'Saving…' : `Save (${selected.size} selected)`}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
