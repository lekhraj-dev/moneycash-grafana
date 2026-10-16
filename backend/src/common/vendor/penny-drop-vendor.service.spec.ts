import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PennyDropVendorService } from './penny-drop-vendor.service';

type CallResult = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
};

const body = {
  input: {
    mobileNumber: '9876543210',
    bankAccountNumber: '1234567890',
    ifscNumber: 'HDFC0001234',
    name: 'Asha Verma',
    consent: true,
  },
};

const success: CallResult = {
  configured: true,
  ok: true,
  httpStatus: 200,
  vendorBody: { status: 'success', serviceStatusCode: 200, data: {} },
};

function build(opts: {
  rows?: Array<{ vendorName: string; priority: number }>;
  tenacio?: CallResult;
  credostack?: CallResult;
}) {
  const calls: string[] = [];
  const rows = (opts.rows ?? []).map((row, i) => ({
    id: i + 1,
    apiCode: 'penny_drop',
    apiName: 'Penny drop',
    status: 'ACTIVE',
    notes: null,
    isActive: true,
    createdAt: '',
    updatedAt: '',
    ...row,
  }));
  const service = new PennyDropVendorService(
    {
      hasAnyForApi: async () => rows.length > 0,
      listActive: async () => rows,
    } as never,
    {
      postPennyDrop: async () => {
        calls.push('tenacio');
        return opts.tenacio ?? success;
      },
    } as never,
    {
      postPennyDrop: async () => {
        calls.push('credostack');
        return opts.credostack ?? success;
      },
    } as never,
  );
  return { service, calls };
}

const configuredRows = [
  { vendorName: 'Tenacio', priority: 1 },
  { vendorName: 'Credostack', priority: 2 },
];

describe('PennyDropVendorService', () => {
  it('uses the primary vendor when it succeeds', async () => {
    const { service, calls } = build({ rows: configuredRows });
    const out = await service.verify(body, 1n);
    assert.deepEqual(calls, ['tenacio']);
    assert.equal(out.vendorName, 'Tenacio');
    assert.equal(out.businessOk, true);
  });

  it('falls back to the next vendor on a vendor outage', async () => {
    const { service, calls } = build({
      rows: configuredRows,
      tenacio: { configured: true, ok: false, httpStatus: 503, vendorBody: null },
    });
    const out = await service.verify(body, 1n);
    assert.deepEqual(calls, ['tenacio', 'credostack']);
    assert.equal(out.vendorName, 'Credostack');
    assert.equal(out.businessOk, true);
  });

  it('falls back when the primary vendor is not configured', async () => {
    const { service, calls } = build({
      rows: configuredRows,
      tenacio: { configured: false, skipReason: 'missing env', ok: false, httpStatus: null, vendorBody: null },
    });
    const out = await service.verify(body, 1n);
    assert.deepEqual(calls, ['tenacio', 'credostack']);
    assert.equal(out.vendorName, 'Credostack');
  });

  it('does not fall back on a bank-side business failure', async () => {
    const { service, calls } = build({
      rows: configuredRows,
      tenacio: {
        configured: true,
        ok: true,
        httpStatus: 200,
        vendorBody: { status: 'error', serviceStatusCode: 422, serviceError: { message: 'Account not found' } },
      },
    });
    const out = await service.verify(body, 1n);
    assert.deepEqual(calls, ['tenacio']);
    assert.equal(out.vendorName, 'Tenacio');
    assert.equal(out.businessOk, false);
  });

  it('calls only the requested vendor', async () => {
    const { service, calls } = build({
      rows: configuredRows,
      credostack: { configured: true, ok: false, httpStatus: 500, vendorBody: null },
    });
    const out = await service.verify(body, 1n, { vendorName: 'credostack' });
    assert.deepEqual(calls, ['credostack']);
    assert.equal(out.vendorName, 'Credostack');
    assert.equal(out.businessOk, false);
  });

  it('starts at the next priority vendor after a prior attempt', async () => {
    const { service, calls } = build({ rows: configuredRows });
    const out = await service.verify(body, 1n, { startAfterVendorName: 'Tenacio' });
    assert.deepEqual(calls, ['credostack']);
    assert.equal(out.vendorName, 'Credostack');
  });

  it('wraps to the full chain when startAfter is already the last vendor', async () => {
    const { service, calls } = build({ rows: configuredRows });
    const out = await service.verify(body, 1n, { startAfterVendorName: 'Credostack' });
    assert.deepEqual(calls, ['tenacio']);
    assert.equal(out.vendorName, 'Tenacio');
  });

  it('vendorsAfter returns the remaining priority chain', async () => {
    const { service } = build({ rows: configuredRows });
    const after = await service.vendorsAfter('Tenacio');
    assert.deepEqual(
      after.map((v) => v.vendorName),
      ['Credostack'],
    );
    assert.deepEqual(await service.vendorsAfter('Credostack'), []);
    assert.deepEqual(
      (await service.vendorsAfter(null)).map((v) => v.vendorName),
      ['Tenacio', 'Credostack'],
    );
  });

  it('follows vendor config priority order', async () => {
    const { service, calls } = build({
      rows: [
        { vendorName: 'Credostack', priority: 1 },
        { vendorName: 'Tenacio', priority: 2 },
      ],
    });
    await service.verify(body, 1n);
    assert.deepEqual(calls, ['credostack']);
  });

  it('lists unknown configured vendors as unsupported and skips them', async () => {
    const { service, calls } = build({
      rows: [
        { vendorName: 'Digitap', priority: 1 },
        { vendorName: 'Credostack', priority: 2 },
      ],
    });
    const vendors = await service.listVendors();
    assert.deepEqual(
      vendors.map((v) => [v.vendorName, v.supported]),
      [
        ['Digitap', false],
        ['Credostack', true],
      ],
    );
    await service.verify(body, 1n);
    assert.deepEqual(calls, ['credostack']);
  });

  it('defaults to Tenacio then Credostack when vendor config has no penny_drop rows', async () => {
    const { service } = build({});
    const vendors = await service.listVendors();
    assert.deepEqual(
      vendors.map((v) => v.vendorName),
      ['Tenacio', 'Credostack'],
    );
  });
});
