import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InitDigilockerUseCase } from './init-digilocker.use-case';

function makeUseCase(opts: {
  eligible?: boolean;
  storedToken?: string | null;
  storedSession?: Record<string, unknown> | null;
}) {
  const initializeCalls: unknown[] = [];
  const saveCalls: unknown[][] = [];
  const useCase = new InitDigilockerUseCase(
    { findByUuid: async () => ({ id: 1n, uuid: 'cust', mobileNumber: '9999999999' }) } as never,
    { findActiveIdByCustomerId: async () => ({ id: 2n }) } as never,
    { ensureDraftApplicationForLead: async () => ({ id: 9n, uuid: 'app-uuid' }) } as never,
    {
      initialize: async (...args: unknown[]) => {
        initializeCalls.push(args);
        return {
          configured: true,
          ok: true,
          httpStatus: 200,
          vendorBody: { redirectUrl: 'https://digilocker.example/login' },
          sessionToken: 'sess',
          digilockerLoginUrl: 'https://digilocker.example/login',
          vendorKind: 'tenacio',
        };
      },
    } as never,
    {
      readSession: async () =>
        opts.storedSession ?? (opts.storedToken ? { token: opts.storedToken, vendor: 'tenacio' } : null),
      save: async (...args: unknown[]) => {
        saveCalls.push(args);
      },
    } as never,
    {
      isDigilockerFallbackEligible: async () => opts.eligible ?? false,
    } as never,
    {
      client: {
        applicationKyc: {
          findUnique: async () => ({ kycStatus: 0 }),
        },
        application: { findFirst: async () => ({ id: 9n }) },
        $queryRaw: async () => [{ loanDocumentsReviewedAt: new Date() }],
      },
    } as never,
  );
  return { useCase, initializeCalls, saveCalls };
}

const REDIRECT = 'https://customer.example/kyc/digilocker-callback';
function liveSession(over: Record<string, unknown> = {}) {
  return {
    token: '48213',
    vendor: 'credostack',
    loginUrl: 'https://smler.in/DIGTAP/x',
    redirectUrl: REDIRECT,
    createdAt: Date.now() - 60_000,
    ...over,
  };
}

const req = { customerSession: { sub: 'cust' } } as never;

describe('InitDigilockerUseCase', () => {
  it('rejects DigiLocker init until OTP fallback has unlocked it', async () => {
    const { useCase, initializeCalls } = makeUseCase({ eligible: false });
    await assert.rejects(
      () => useCase.execute(req, {}),
      /only after Aadhaar OTP download fails/,
    );
    assert.equal(initializeCalls.length, 0);
  });

  it('starts DigiLocker after OTP attempts unlock the fallback', async () => {
    process.env.CUSTOMER_PORTAL_BASE_URL = 'https://customer.example';
    const { useCase, initializeCalls } = makeUseCase({ eligible: true });
    const out = await useCase.execute(req, { redirectUrl: 'https://customer.example/kyc/digilocker-callback' });
    assert.equal(out.ok, true);
    assert.equal(out.sessionToken, 'sess');
    assert.equal(initializeCalls.length, 1);
  });

  it('reuses a live session instead of calling the vendor again', async () => {
    process.env.CUSTOMER_PORTAL_BASE_URL = 'https://customer.example';
    const { useCase, initializeCalls } = makeUseCase({ eligible: true, storedSession: liveSession() });
    const out = await useCase.execute(req, { redirectUrl: REDIRECT });
    assert.equal(initializeCalls.length, 0);
    assert.equal(out.reused, true);
    assert.equal(out.sessionToken, '48213');
    assert.equal(out.digilockerLoginUrl, 'https://smler.in/DIGTAP/x');
    assert.equal(out.vendorName, 'Credostack');
  });

  it('issues a new session when forceNew, redirect changed, expired or login url missing', async () => {
    process.env.CUSTOMER_PORTAL_BASE_URL = 'https://customer.example';
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [liveSession(), { forceNew: true }],
      [liveSession({ redirectUrl: 'https://customer.example/other' }), {}],
      [liveSession({ createdAt: Date.now() - 11 * 60_000 }), {}],
      [liveSession({ loginUrl: null }), {}],
    ];
    for (const [storedSession, extra] of cases) {
      const { useCase, initializeCalls, saveCalls } = makeUseCase({ eligible: true, storedSession });
      const out = await useCase.execute(req, { redirectUrl: REDIRECT, ...extra });
      assert.equal(initializeCalls.length, 1);
      assert.equal(out.reused, undefined);
      assert.deepEqual(saveCalls[0][3], {
        loginUrl: 'https://digilocker.example/login',
        redirectUrl: REDIRECT,
      });
    }
  });
});
