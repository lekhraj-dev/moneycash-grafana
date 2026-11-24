'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { getPasswordResetPreview, resetPassword, type LosPasswordResetPreview } from '@/lib/api';
import { LOS_COOKIE_NAME, LOS_STORAGE_KEY } from '@/lib/auth';

type ResetPasswordFormProps = {
  token: string;
};

type ResetState = 'loading' | 'ready' | 'expired' | 'success';

const EXPIRED_MESSAGE = 'Password reset link is invalid or has expired.';

function formatExpiry(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: true,
  });
}

/** The reset signs out every session server-side, so drop this browser's stale one too. */
function clearLocalSession() {
  try {
    window.localStorage.removeItem(LOS_STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode); the server session is already gone.
  }
  document.cookie = `${LOS_COOKIE_NAME}=; path=/; max-age=0; samesite=lax`;
}

export function ResetPasswordForm({ token }: ResetPasswordFormProps) {
  const [state, setState] = useState<ResetState>('loading');
  const [preview, setPreview] = useState<LosPasswordResetPreview | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    setState('loading');
    setError(null);

    getPasswordResetPreview(token)
      .then((data) => {
        if (cancelled) return;
        setPreview(data);
        setState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : EXPIRED_MESSAGE);
        setState('expired');
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await resetPassword(token, { password });
      clearLocalSession();
      setSuccessMessage(response.message);
      setState('success');
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : EXPIRED_MESSAGE);
      setState('expired');
    } finally {
      setLoading(false);
    }
  }

  if (state === 'loading') {
    return <p className="m-0 text-[0.92rem] text-brand-muted">Checking your reset link…</p>;
  }

  if (state === 'expired') {
    return (
      <div className="grid gap-4">
        <div>
          <span className="block text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue mb-1">
            Password reset
          </span>
          <h1 className="m-0 text-[1.9rem] font-extrabold leading-[1.02] tracking-[-0.05em]">
            Reset link expired
          </h1>
        </div>
        <p className="m-0 text-[0.92rem] leading-[1.6] text-brand-muted">{error ?? EXPIRED_MESSAGE}</p>
        <p className="m-0 text-[0.9rem] leading-[1.6] text-brand-muted">
          Reset links work once and expire after 30 minutes. Request a new one to continue.
        </p>
        <Link href="/forgot-password" className="los-btn-primary inline-flex items-center justify-center no-underline">
          Request a new link
        </Link>
        <Link href="/login" className="text-center text-[0.88rem] font-bold text-brand-blue no-underline">
          Back to login
        </Link>
      </div>
    );
  }

  if (state === 'success') {
    return (
      <div className="grid gap-4">
        <div>
          <span className="block text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue mb-1">
            Password reset
          </span>
          <h1 className="m-0 text-[1.9rem] font-extrabold leading-[1.02] tracking-[-0.05em]">
            Password updated
          </h1>
        </div>
        <p className="m-0 text-[0.92rem] leading-[1.6] text-brand-muted">
          {successMessage ?? 'Your password has been reset. Sign in with your new password.'}
        </p>
        <p className="m-0 text-[0.9rem] leading-[1.6] text-brand-muted">
          You have been signed out of LOS on all devices.
        </p>
        <Link href="/login" className="los-btn-primary inline-flex items-center justify-center no-underline">
          Go to login
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-5">
      <div className="grid gap-2">
        <div>
          <span className="block text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue mb-1">
            MoneyCash LOS
          </span>
          <h1 className="m-0 text-[1.9rem] font-extrabold leading-[1.02] tracking-[-0.05em]">
            Choose a new password
          </h1>
        </div>
        <p className="m-0 text-[0.92rem] leading-[1.6] text-brand-muted">
          Setting a new password signs you out of LOS on every device.
        </p>
      </div>

      <div className="rounded-[18px] border border-[rgba(23,44,113,0.1)] bg-[rgba(255,255,255,0.78)] p-4">
        <span className="block text-[0.84rem] text-brand-muted">{preview?.email}</span>
        <span className="block mt-2 text-[0.8rem] text-brand-muted">
          Link expires on {preview ? formatExpiry(preview.expiresAt) : '—'}
        </span>
      </div>

      <form className="grid gap-4" onSubmit={handleSubmit}>
        <div className="grid gap-2">
          <label htmlFor="password" className="text-[0.92rem] font-bold text-brand-text">
            New password
          </label>
          <input
            id="password"
            className="los-input"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={6}
            autoComplete="new-password"
            required
          />
        </div>

        <div className="grid gap-2">
          <label htmlFor="confirm-password" className="text-[0.92rem] font-bold text-brand-text">
            Confirm password
          </label>
          <input
            id="confirm-password"
            className="los-input"
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            minLength={6}
            autoComplete="new-password"
            required
          />
        </div>

        {error ? (
          <div className="rounded-[18px] p-[14px_16px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] text-[#8d3434] text-[0.92rem]">
            {error}
          </div>
        ) : null}

        <button className="los-btn-primary" type="submit" disabled={loading}>
          {loading ? 'Saving password…' : 'Reset password'}
        </button>
      </form>
    </div>
  );
}
