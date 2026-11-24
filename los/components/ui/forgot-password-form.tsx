'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { requestPasswordReset } from '@/lib/api';

export function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const response = await requestPasswordReset({ email: email.trim() });
      setSentMessage(response.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the reset link. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  if (sentMessage) {
    return (
      <div className="grid gap-4">
        <div>
          <span className="block text-[0.68rem] font-extrabold tracking-[0.16em] uppercase text-brand-blue mb-1">
            Check your inbox
          </span>
          <h1 className="m-0 text-[1.9rem] font-extrabold leading-[1.02] tracking-[-0.05em]">
            Reset link sent
          </h1>
        </div>
        <p className="m-0 text-[0.92rem] leading-[1.6] text-brand-muted">{sentMessage}</p>
        <p className="m-0 text-[0.9rem] leading-[1.6] text-brand-muted">
          The link expires in 30 minutes. Didn&apos;t get it? Check spam, or ask your MoneyCash admin.
        </p>
        <Link href="/login" className="los-btn-primary inline-flex items-center justify-center no-underline">
          Back to login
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
            Forgot password
          </h1>
        </div>
        <p className="m-0 text-[0.92rem] leading-[1.6] text-brand-muted">
          Enter the email you sign in with and we&apos;ll send you a link to set a new password.
        </p>
      </div>

      <form className="grid gap-4" onSubmit={handleSubmit}>
        <div className="grid gap-2">
          <label htmlFor="email" className="text-[0.92rem] font-bold text-brand-text">
            Email
          </label>
          <input
            id="email"
            className="los-input"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />
        </div>

        {error ? (
          <div className="rounded-[18px] p-[14px_16px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] text-[#8d3434] text-[0.92rem]">
            {error}
          </div>
        ) : null}

        <button className="los-btn-primary" type="submit" disabled={loading}>
          {loading ? 'Sending link…' : 'Send reset link'}
        </button>
        <Link href="/login" className="text-center text-[0.88rem] font-bold text-brand-blue no-underline">
          Back to login
        </Link>
      </form>
    </div>
  );
}
