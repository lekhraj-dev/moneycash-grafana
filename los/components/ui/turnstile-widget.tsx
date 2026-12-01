'use client';

import { useEffect, useRef, useState } from 'react';

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ?? '';

let turnstileLoader: Promise<void> | null = null;

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (turnstileLoader) return turnstileLoader;

  turnstileLoader = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-turnstile="explicit"]');
    if (existing && window.turnstile) {
      resolve();
      return;
    }
    const script = existing ?? document.createElement('script');
    const finish = () => {
      if (window.turnstile) resolve();
      else reject(new Error('Turnstile script loaded without an API'));
    };
    script.addEventListener('load', finish, { once: true });
    script.addEventListener('error', () => reject(new Error('Turnstile script failed to load')), { once: true });
    if (!existing) {
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.dataset.turnstile = 'explicit';
      document.head.appendChild(script);
    }
  }).catch((error: unknown) => {
    turnstileLoader = null;
    throw error;
  });

  return turnstileLoader;
}

type TurnstileWidgetProps = {
  resetKey: number;
  onToken: (token: string | null) => void;
};

export function TurnstileWidget({ resetKey, onToken }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!SITE_KEY || !containerRef.current) return;
    let cancelled = false;

    loadTurnstile()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile || widgetIdRef.current) return;
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: SITE_KEY,
          action: 'los-login',
          callback: (token) => {
            setLoadError(null);
            onTokenRef.current(token);
          },
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => {
            onTokenRef.current(null);
            setLoadError('Captcha could not be completed. Refresh the page and try again.');
          },
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError('Captcha could not load. Check that this site is allowed on the Turnstile widget.');
        }
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (resetKey === 0) return;
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
    }
  }, [resetKey]);

  if (!SITE_KEY) {
    return (
      <div className="rounded-[18px] p-[14px_16px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] text-[#8d3434] text-[0.92rem]">
        Captcha is not configured.
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <div ref={containerRef} className="min-h-[65px]" />
      {loadError ? (
        <div className="rounded-[18px] p-[14px_16px] border border-[rgba(231,95,95,0.22)] bg-[rgba(255,241,241,0.92)] text-[#8d3434] text-[0.92rem]">
          {loadError}
        </div>
      ) : null}
    </div>
  );
}
