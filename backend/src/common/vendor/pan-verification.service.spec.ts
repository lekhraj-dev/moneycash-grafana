import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { PAN_VERIFIED } from '../constants/pan-verification.constants';
import { PanVerificationService } from './pan-verification.service';

const input = {
  leadId: 7n,
  panNumber: 'ABCPE1234F',
  fullName: ' Ramesh Verma ',
  dobIso: '1990-05-12',
};

function credostackAnswer(data: Record<string, unknown>) {
  return {
    data: { panNumber: 'ABCPE1234F', category: 'Individual', aadhaarLinked: true, ...data },
    type: 'point',
    status: true,
    requestId: 'cs-req-1',
    serviceStatusCode: 200,
  };
}

function serviceReturning(response: { ok: boolean; httpStatus: number | null; body: unknown }) {
  const calls: Record<string, unknown>[] = [];
  const service = new PanVerificationService({
    request: async (args: Record<string, unknown>) => {
      calls.push(args);
      return response;
    },
  } as never);
  return { service, calls };
}

describe('PanVerificationService (Credostack PAN NSDL)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CREDOSTACK_URL = 'https://api.credsolve.in';
    process.env.CREDOSTACK_CLIENT_CODE = 'money-cash';
    process.env.CREDOSTACK_API_KEY = 'secret-key';
    delete process.env.CREDOSTACK_PAN_NSDL_PATH;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  it('skips the vendor when Credostack env is missing', async () => {
    delete process.env.CREDOSTACK_API_KEY;
    const { service, calls } = serviceReturning({ ok: true, httpStatus: 200, body: null });

    const out = await service.verifyWithVendor(input);

    assert.equal(calls.length, 0);
    assert.equal(out.configured, false);
    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.NOT_CHECKED);
    assert.match(out.skipReason ?? '', /CREDOSTACK_API_KEY/);
  });

  it('POSTs pan-nsdl/verify with an ISO dob and sensitive auth headers', async () => {
    const { service, calls } = serviceReturning({
      ok: true,
      httpStatus: 200,
      body: credostackAnswer({ panStatus: 'valid', nameMatch: true, dobMatch: true }),
    });

    const out = await service.verifyWithVendor(input);

    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.providerName, 'Credostack');
    assert.equal(call.serviceName, 'pan-nsdl');
    assert.equal(call.method, 'POST');
    assert.equal(call.path, 'pan-nsdl/verify');
    assert.deepEqual(call.headers, { 'X-Client-Code': 'money-cash', 'X-Api-Key': 'secret-key' });
    assert.deepEqual(call.sensitiveHeaderNames, ['x-api-key', 'x-client-code']);
    assert.deepEqual(call.body, {
      panNumber: 'ABCPE1234F',
      name: 'RAMESH VERMA',
      dob: '1990-05-12',
      consent: true,
    });
    assert.equal(call.leadId, input.leadId);
    assert.equal(call.skipInternalErrorEscalation, true);
    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.VERIFIED);
    assert.equal(out.vendorRequestId, 'cs-req-1');
    assert.equal(out.note, null);
  });

  it('marks a definitive negative answer NOT_VERIFIED', async () => {
    const { service } = serviceReturning({
      ok: true,
      httpStatus: 200,
      body: credostackAnswer({ panStatus: 'valid', nameMatch: true, dobMatch: false }),
    });

    const out = await service.verifyWithVendor(input);

    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.NOT_VERIFIED);
    assert.equal(out.dobMatch, false);
  });

  it('keeps vendor errors (non-2xx) retryable as NOT_CHECKED', async () => {
    for (const httpStatus of [400, 402, 502, 503, 504]) {
      const { service } = serviceReturning({
        ok: false,
        httpStatus,
        body: {
          data: null,
          type: 'point',
          status: false,
          requestId: 'cs-req-2',
          serviceStatusCode: httpStatus,
          error: { code: 'UPSTREAM_ERROR', message: 'Vendor request timed out' },
        },
      });

      const out = await service.verifyWithVendor(input);

      assert.equal(out.panVerifiedStatus, PAN_VERIFIED.NOT_CHECKED, `HTTP ${httpStatus}`);
      assert.equal(out.httpStatus, httpStatus);
      assert.match(out.note ?? '', /Vendor request timed out/);
    }
  });

  it('keeps the journey moving when NSDL reports Service Disabled without verifying the PAN', async () => {
    const body = {
      data: null,
      type: 'point',
      status: false,
      requestId: 'cs-req-disabled',
      serviceStatusCode: 502,
      error: { code: 'upstream_error', message: ' service disabled ' },
    };
    const { service } = serviceReturning({ ok: false, httpStatus: 502, body });

    const out = await service.verifyWithVendor(input);

    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.API_DISABLED);
    assert.notEqual(out.panVerifiedStatus, PAN_VERIFIED.VERIFIED);
    assert.equal(out.note, 'PAN NSDL service disabled');
    assert.equal(out.httpStatus, 502);
    assert.equal(out.vendorRequestId, 'cs-req-disabled');
  });

  it('maps a 2xx Service Disabled envelope to API_DISABLED', () => {
    const service = new PanVerificationService({} as never);

    const out = service.resultFromVendorBody({
      status: false,
      requestId: 'cs-req-disabled-2xx',
      serviceStatusCode: 502,
      error: { code: 'UPSTREAM_ERROR', message: 'Service Disabled' },
    });

    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.API_DISABLED);
    assert.equal(out.vendorRequestId, 'cs-req-disabled-2xx');
  });

  it('does not call the vendor for names Credostack would reject', async () => {
    const { service, calls } = serviceReturning({ ok: true, httpStatus: 200, body: null });

    const out = await service.verifyWithVendor({ ...input, fullName: 'A'.repeat(86) });

    assert.equal(calls.length, 0);
    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.NOT_CHECKED);
    assert.match(out.note ?? '', /85 characters/);
  });

  it('reads pan_nsdl rows cached from Tenacio (status "success")', () => {
    const service = new PanVerificationService({} as never);

    const out = service.resultFromVendorBody({
      status: 'success',
      success: true,
      requestId: 'tenacio-req-1',
      data: { panStatus: 'valid', nameMatch: true, dobMatch: true, category: 'Individual' },
    });

    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.VERIFIED);
    assert.equal(out.vendorRequestId, 'tenacio-req-1');
  });

  it('treats a 2xx without status=true as API_FAILURE', () => {
    const service = new PanVerificationService({} as never);

    const out = service.resultFromVendorBody({ status: false, error: { message: 'bad' } });

    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.API_FAILURE);
  });
});
