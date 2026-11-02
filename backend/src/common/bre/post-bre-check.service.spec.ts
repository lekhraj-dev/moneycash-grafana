import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REJECTION_REASON } from '../constants/rejection-reason.constants';
import { PostBreCheckService } from './post-bre-check.service';

const MOBILE = '9876543210';

function createHarness(skipActive: boolean) {
  const calls = { bureau: 0, criteria: 0, disbursed: 0 };
  const prisma = {
    client: {
      lead: {
        findUnique: async () => ({
          leadDetail: { panNumber: 'ABCDE1234F', dateOfBirth: new Date('1990-01-01T00:00:00.000Z') },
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
        findUnique: async () => {
          calls.bureau += 1;
          return { bureauReport: { cibilScore: 650, rawPayload: null } };
        },
      },
      eligibilityCriteria: {
        findMany: async () => {
          calls.criteria += 1;
          return [{ key: 'CIBIL_MIN_NEW', label: 'CIBIL min new', description: null, value: '700' }];
        },
      },
      application: {
        findFirst: async () => {
          calls.disbursed += 1;
          return null;
        },
      },
    },
  };

  const service = new PostBreCheckService(prisma as never, {} as never);
  return { service, calls };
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
