'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LOS_COOKIE_NAME, LOS_STORAGE_KEY } from '@/lib/auth';
import { getLosClientApiBase } from '@/lib/api-env';
import { useNavigationProgress } from '@/components/ui/navigation-progress-provider';
import { TurnstileWidget } from '@/components/ui/turnstile-widget';

const API_URL = getLosClientApiBase();
const LOCALHOST_CAPTCHA_TOKEN = 'localhost-bypass';

function isLocalhostHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

type LoginResponse = {
  token?: string;
  user?: {
    id?: string;
    fullName?: string;
    email?: string;
    role?: string | null;
    roleName?: string | null;
    hierarchyLevel?: number | null;
  };
  message?: string;
};

export function LoginForm() {
  const router = useRouter();
  const { startNavigation } = useNavigationProgress();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaGate, setCaptchaGate] = useState<'pending' | 'bypass' | 'required'>('pending');
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const captchaBypassed = captchaGate === 'bypass';

  useEffect(() => {
    if (isLocalhostHostname(window.location.hostname)) {
      setCaptchaToken(LOCALHOST_CAPTCHA_TOKEN);
      setCaptchaGate('bypass');
      return;
    }
    setCaptchaGate('required');
  }, []);

  function rejectLogin(message: string) {
    setError(message);
    setCaptchaToken(captchaBypassed ? LOCALHOST_CAPTCHA_TOKEN : null);
    if (!captchaBypassed) setCaptchaResetKey((key) => key + 1);
    setLoading(false);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const token = captchaBypassed ? LOCALHOST_CAPTCHA_TOKEN : captchaToken;
    if (!token) {
      setError('Complete the captcha check before signing in.');
      return;
    }
    setLoading(true);

    try {
      const response = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, captchaToken: token })
      });

      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        rejectLogin(
          response.status === 404
            ? 'LOS API proxy returned 404. Recreate the los container (docker compose up -d --force-recreate los) and hard-refresh.'
            : `Unable to reach the backend (HTTP ${response.status}).`,
        );
        return;
      }

      const data = await response.json() as LoginResponse;

      if (!response.ok) {
        rejectLogin(data.message ?? 'Login failed');
        return;
      }

      const roleName = data.user?.roleName ?? data.user?.role ?? null;
      if (!roleName) {
        rejectLogin('This account does not have CRM access.');
        return;
      }

      window.localStorage.setItem(
        LOS_STORAGE_KEY,
        JSON.stringify({
          ...data,
          user: data.user ? { ...data.user, role: roleName, roleName } : data.user
        })
      );
      document.cookie = `${LOS_COOKIE_NAME}=1; path=/; max-age=86400; samesite=lax`;
      startNavigation({ href: '/dashboard', label: 'LOS Dashboard' });
      router.push('/dashboard');
      router.refresh();
    } catch {
      rejectLogin('Unable to reach the backend.');
    }
  }

  return (
    <form className="grid gap-4" onSubmit={onSubmit} autoComplete="off">
      <div className="grid gap-2">
        <label htmlFor="email" className="text-[0.92rem] font-bold text-brand-text">
          Email
        </label>
        <input
          id="email"
          name="los-email"
          className="los-input"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="off"
          required
        />
      </div>
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="password" className="text-[0.92rem] font-bold text-brand-text">
            Password
          </label>
          <Link href="/forgot-password" className="text-[0.84rem] font-bold text-brand-blue no-underline">
            Forgot password?
          </Link>
        </div>
        <input
          id="password"
          name="los-password"
          className="los-input"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
        />
      </div>
      {captchaGate === 'required' ? (
        <TurnstileWidget resetKey={captchaResetKey} onToken={setCaptchaToken} />
      ) : null}
      {error ? (
        <div className="rounded-[18px] p-[14px_16px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] text-[#8d3434] text-[0.92rem]">
          {error}
        </div>
      ) : null}
      <button
        className="los-btn-primary"
        type="submit"
        disabled={loading || captchaGate === 'pending' || (captchaGate === 'required' && !captchaToken)}
      >
        {loading ? 'Signing in...' : 'Sign In'}
      </button>
    </form>
  );
}
