import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REJECTION_REASON } from '../constants/rejection-reason.constants';
import { PostBreCheckService } from './post-bre-check.service';

const MOBILE = '9876543210';

function createHarness(skipActive: boolean, opts: { cibilMinNew?: string; bureauReportId?: bigint } = {}) {
  const calls = { bureau: 0, criteria: 0, disbursed: 0, redisGet: 0, redisSet: 0 };
  const state = { cibilMinNew: opts.cibilMinNew ?? '700', bureauReportId: opts.bureauReportId ?? 99n };
  const prisma = {
    client: {
      lead: {
        findUnique: async () => ({
          leadDetail: {
            panNumber: 'ABCDE1234F',
            dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
            bureauReportId: state.bureauReportId,
          },
          customer: { mobileNumber: MOBILE },
        }),
      },
      postBreSkipMobile: {
        findFirst: async (args: { where: { mobileNumber: string; isActive: boolean } }) => {
          if (args.where.mobileNumber === MOBILE && args.where.isActive && skipActive) {
            return { id: 1 };
          }
          return null;
        },
      },
      leadDetail: {
        findUnique: async () => ({ bureauReportId: state.bureauReportId }),
      },
      bureauReport: {
        findUnique: async () => {
          calls.bureau += 1;
          return { cibilScore: 650, rawPayload: null };
        },
      },
      eligibilityCriteria: {
        findMany: async () => {
          calls.criteria += 1;
          return [{ key: 'CIBIL_MIN_NEW', label: 'CIBIL min new', description: null, value: state.cibilMinNew }];
        },
      },
      applicationStatus: {
        findFirst: async () => ({ id: 7 }),
      },
      application: {
        findFirst: async () => {
          calls.disbursed += 1;
          return null;
        },
      },
    },
  };

  const store = new Map<string, string>();
  const redis = {
    client: {
      get: async (key: string) => {
        calls.redisGet += 1;
        return store.get(key) ?? null;
      },
      set: async (key: string, value: string) => {
        calls.redisSet += 1;
        store.set(key, value);
        return 'OK';
      },
    },
  };

  const service = new PostBreCheckService(prisma as never, {} as never, redis as never);
  return { service, calls, state, store };
}

describe('PostBreCheckService.run skip mobiles', () => {
  it('passes an active skip mobile without applying a failing score rule', async () => {
    const { service, calls } = createHarness(true);
    const result = await service.run({ leadId: 11n, customerId: 22n });

    assert.deepEqual(result, {
      passed: true,
      rejectReason: null,
      rejectionReasonCode: null,
      cibilScore: null,
    });
    assert.equal(calls.bureau, 0);
    assert.equal(calls.criteria, 0);
    assert.equal(calls.disbursed, 0);
  });

  it('still fails the score rule when the skip row is inactive', async () => {
    const { service, calls } = createHarness(false);
    const result = await service.run({ leadId: 11n, customerId: 22n });

    assert.equal(result.passed, false);
    assert.equal(result.rejectionReasonCode, REJECTION_REASON.CIBIL_SCORE_LOW);
    assert.equal(result.cibilScore, 650);
    assert.match(result.rejectReason ?? '', /below minimum 700/);
    assert.equal(calls.bureau, 1);
    assert.equal(calls.criteria, 1);
    assert.equal(calls.disbursed, 1);
  });
});

describe('PostBreCheckService.runWithPassCache', () => {
  const input = { leadId: 11n, customerId: 22n };

  it('reuses a pass without reading the bureau report again', async () => {
    const { service, calls } = createHarness(false, { cibilMinNew: '600' });

    const first = await service.runWithPassCache(input);
    assert.equal(first.passed, true);
    assert.equal(first.cibilScore, 650);
    assert.equal(calls.bureau, 1);
    assert.equal(calls.redisSet, 1);

    const second = await service.runWithPassCache(input);
    assert.deepEqual(second, first);
    assert.equal(calls.bureau, 1, 'cache hit must not load the bureau payload');
  });

  it('does not cache a failure', async () => {
    const { service, calls, store } = createHarness(false);

    const result = await service.runWithPassCache(input);
    assert.equal(result.passed, false);
    assert.equal(calls.redisSet, 0);
    assert.equal(store.size, 0);
  });

  it('re-runs when POST_BRE criteria change', async () => {
    const { service, calls, state } = createHarness(false, { cibilMinNew: '600' });

    assert.equal((await service.runWithPassCache(input)).passed, true);
    state.cibilMinNew = '700';
    const after = await service.runWithPassCache(input);

    assert.equal(after.passed, false);
    assert.equal(after.rejectionReasonCode, REJECTION_REASON.CIBIL_SCORE_LOW);
    assert.equal(calls.bureau, 2);
  });

  it('re-runs when the lead points at a new bureau report', async () => {
    const { service, calls, state } = createHarness(false, { cibilMinNew: '600' });

    await service.runWithPassCache(input);
    state.bureauReportId = 100n;
    await service.runWithPassCache(input);

    assert.equal(calls.bureau, 2);
  });

  it('falls back to a full run when Redis fails', async () => {
    const { service, calls } = createHarness(false, { cibilMinNew: '600' });
    (service as unknown as { redis: { client: { get: () => Promise<never> } } }).redis.client.get = async () => {
      throw new Error('redis down');
    };

    const result = await service.runWithPassCache(input);
    assert.equal(result.passed, true);
    assert.equal(calls.bureau, 1);
  });
});
