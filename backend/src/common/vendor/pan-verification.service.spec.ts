import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { PAN_VERIFIED } from '../constants/pan-verification.constants';
import { PanVerificationService } from './pan-verification.service';
import { TenacioPanNsdlService } from './tenacio/tenacio-pan-nsdl.service';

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

function serviceReturning(
  response: { ok: boolean; httpStatus: number | null; body: unknown },
  activeVendor: { vendorName: string } | null = null,
) {
  const calls: Record<string, unknown>[] = [];
  const vendorApi = {
    request: async (args: Record<string, unknown>) => {
      calls.push(args);
      return response;
    },
  };
  const service = new PanVerificationService(
    vendorApi as never,
    { resolveActive: async () => activeVendor } as never,
    new TenacioPanNsdlService(vendorApi as never),
  );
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

  it('posts the Tenacio PAN body when pan_verify selects Tenacio', async () => {
    process.env.VENDOR_HOST = 'https://testapi.tenacio.io/api/v1/services';
    process.env.TENACIO_CLIENT_ID = 'cid';
    process.env.TENACIO_API_KEY = 'key';
    process.env.TENACIO_PAN_NSDL_WORKFLOW_ID = 'wf-1';
    process.env.TENACIO_PAN_NSDL_SERVICE = 'pan-name-dob';
    delete process.env.TENACIO_PAN_NSDL_AUDIT_SERVICE;
    delete process.env.TENACIO_PROVIDER;

    const { service, calls } = serviceReturning(
      {
        ok: true,
        httpStatus: 200,
        body: {
          status: 'success',
          success: true,
          requestId: 'tenacio-live-1',
          data: { panStatus: 'valid', nameMatch: true, dobMatch: true, category: 'Individual' },
        },
      },
      { vendorName: 'Tenacio' },
    );

    const out = await service.verifyWithVendor(input);

    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.providerName, 'Tenacio');
    assert.equal(call.serviceName, 'pan-nsdl');
    assert.equal(call.path, 'pan-name-dob');
    assert.deepEqual(call.headers, { 'client-id': 'cid', 'x-api-key': 'key', 'workflow-id': 'wf-1' });
    assert.deepEqual(call.body, {
      input: { panNumber: 'ABCPE1234F', name: 'RAMESH VERMA', dob: '12-05-1990', consent: true },
    });
    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.VERIFIED);
    assert.equal(out.vendorRequestId, 'tenacio-live-1');
  });

  it('does not call Credostack when Tenacio is selected but not configured', async () => {
    delete process.env.VENDOR_HOST;
    delete process.env.TENACIO_CLIENT_ID;
    delete process.env.TENACIO_API_KEY;
    delete process.env.TENACIO_PAN_NSDL_WORKFLOW_ID;
    delete process.env.TENACIO_PAN_NSDL_SERVICE;

    const { service, calls } = serviceReturning(
      { ok: true, httpStatus: 200, body: credostackAnswer({ panStatus: 'valid', nameMatch: true, dobMatch: true }) },
      { vendorName: 'Tenacio' },
    );

    const out = await service.verifyWithVendor(input);

    assert.equal(calls.length, 0);
    assert.equal(out.configured, false);
    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.NOT_CHECKED);
    assert.match(out.skipReason ?? '', /TENACIO_PAN_NSDL_SERVICE/);
  });

  it('still calls Tenacio for names longer than the Credostack limit', async () => {
    process.env.VENDOR_HOST = 'https://testapi.tenacio.io/api/v1/services';
    process.env.TENACIO_CLIENT_ID = 'cid';
    process.env.TENACIO_API_KEY = 'key';
    process.env.TENACIO_PAN_NSDL_WORKFLOW_ID = 'wf-1';
    process.env.TENACIO_PAN_NSDL_SERVICE = 'pan-name-dob';

    const { service, calls } = serviceReturning(
      {
        ok: true,
        httpStatus: 200,
        body: {
          status: 'success',
          success: true,
          requestId: 'tenacio-live-2',
          data: { panStatus: 'valid', nameMatch: false, dobMatch: true, category: 'Individual' },
        },
      },
      { vendorName: 'Tenacio' },
    );

    const out = await service.verifyWithVendor({ ...input, fullName: 'A'.repeat(86) });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].providerName, 'Tenacio');
    assert.equal(out.panVerifiedStatus, PAN_VERIFIED.VERIFIED);
  });
});
