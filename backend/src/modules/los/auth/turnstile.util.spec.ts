import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TURNSTILE_SITEVERIFY_URL,
  isTurnstileLocalhostBypass,
  turnstileRemoteIp,
  verifyTurnstileToken,
} from './turnstile.util.ts';

function jsonFetch(body: unknown, expectedRemoteIp?: string): typeof fetch {
  return (async (url, init) => {
    assert.equal(url, TURNSTILE_SITEVERIFY_URL);
    assert.equal(init?.method, 'POST');
    const params = new URLSearchParams(String(init?.body));
    assert.equal(params.get('secret'), 'test-secret');
    assert.equal(params.get('response'), 'widget-token');
    assert.equal(params.get('remoteip'), expectedRemoteIp ?? null);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
}

describe('isTurnstileLocalhostBypass', () => {
  it('accepts only explicit true flags', () => {
    assert.equal(isTurnstileLocalhostBypass('true'), true);
    assert.equal(isTurnstileLocalhostBypass(' TRUE '), true);
    assert.equal(isTurnstileLocalhostBypass('1'), true);
    assert.equal(isTurnstileLocalhostBypass('yes'), true);
    assert.equal(isTurnstileLocalhostBypass('false'), false);
    assert.equal(isTurnstileLocalhostBypass(undefined), false);
  });
});

describe('turnstileRemoteIp', () => {
  it('keeps a public address and drops proxy-only addresses', () => {
    assert.equal(turnstileRemoteIp('203.0.113.8'), '203.0.113.8');
    assert.equal(turnstileRemoteIp('172.18.0.4'), undefined);
    assert.equal(turnstileRemoteIp('127.0.0.1'), undefined);
    assert.equal(turnstileRemoteIp(undefined), undefined);
  });
});

describe('verifyTurnstileToken', () => {
  it('rejects when the secret is missing', async () => {
    const result = await verifyTurnstileToken({ secret: '  ', token: 'widget-token' });
    assert.deepEqual(result, { ok: false, reason: 'not-configured', errorCodes: [] });
  });

  it('accepts a successful siteverify response', async () => {
    const result = await verifyTurnstileToken({
      secret: 'test-secret',
      token: 'widget-token',
      remoteIp: '203.0.113.8',
      fetchImpl: jsonFetch({ success: true }, '203.0.113.8'),
    });
    assert.deepEqual(result, { ok: true });
  });

  it('rejects an invalid or reused token and omits a private proxy address', async () => {
    const result = await verifyTurnstileToken({
      secret: 'test-secret',
      token: 'widget-token',
      remoteIp: '172.18.0.4',
      fetchImpl: jsonFetch({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
    });
    assert.deepEqual(result, {
      ok: false,
      reason: 'rejected',
      errorCodes: ['timeout-or-duplicate'],
    });
  });

  it('treats a Cloudflare internal error as unavailable', async () => {
    const result = await verifyTurnstileToken({
      secret: 'test-secret',
      token: 'widget-token',
      fetchImpl: jsonFetch({ success: false, 'error-codes': ['internal-error'] }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
  });

  it('treats a network failure as unavailable', async () => {
    const fetchImpl = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    const result = await verifyTurnstileToken({
      secret: 'test-secret',
      token: 'widget-token',
      fetchImpl,
    });
    assert.deepEqual(result, { ok: false, reason: 'unavailable', errorCodes: [] });
  });
});
