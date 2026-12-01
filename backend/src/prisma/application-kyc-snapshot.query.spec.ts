import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APPLICATION_KYC_STATUS } from '../common/constants/application.constants';
import { customerKycRowMatchesSnapshot } from './application-kyc-snapshot.query';

const applicationCreatedAt = new Date('2026-09-17T00:00:00.000Z');
const reuseCutoff = new Date('2026-06-19T00:00:00.000Z');

function row(overrides: Partial<Parameters<typeof customerKycRowMatchesSnapshot>[0]> = {}) {
  return {
    id: 1n,
    aadhaarVerifiedAt: null as Date | null,
    aadhaarPhotoPath: null as string | null,
    hasData: false,
    vendorAttempt: false,
    identityMismatch: false,
    ...overrides,
  };
}

describe('customerKycRowMatchesSnapshot', () => {
  it('accepts Aadhaar verified on or after the application was created', () => {
    assert.equal(
      customerKycRowMatchesSnapshot(
        row({ aadhaarVerifiedAt: applicationCreatedAt, vendorAttempt: true }),
        { applicationCreatedAt, kycStatus: APPLICATION_KYC_STATUS.NOT_DONE, reuseCutoff },
      ),
      true,
    );
  });

  it('rejects a capture older than the reuse window when KYC has not failed', () => {
    assert.equal(
      customerKycRowMatchesSnapshot(
        row({
          aadhaarVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
          hasData: true,
        }),
        { applicationCreatedAt, kycStatus: APPLICATION_KYC_STATUS.NOT_DONE, reuseCutoff },
      ),
      false,
    );
  });

  it('reuses a capture inside the validity window when it is not a vendor or identity failure', () => {
    assert.equal(
      customerKycRowMatchesSnapshot(
        row({
          aadhaarVerifiedAt: new Date('2026-08-01T00:00:00.000Z'),
          hasData: true,
        }),
        { applicationCreatedAt, kycStatus: APPLICATION_KYC_STATUS.NOT_DONE, reuseCutoff },
      ),
      true,
    );
  });

  it('does not reuse a vendor-attempt or identity-mismatch payload', () => {
    const prior = {
      aadhaarVerifiedAt: new Date('2026-08-01T00:00:00.000Z'),
      hasData: true,
    };
    const params = { applicationCreatedAt, kycStatus: APPLICATION_KYC_STATUS.NOT_DONE, reuseCutoff };
    assert.equal(customerKycRowMatchesSnapshot(row({ ...prior, vendorAttempt: true }), params), false);
    assert.equal(customerKycRowMatchesSnapshot(row({ ...prior, identityMismatch: true }), params), false);
  });

  it('keeps a failed KYC payload that has data or a photo even without a verification time', () => {
    const params = { applicationCreatedAt, kycStatus: APPLICATION_KYC_STATUS.FAILED, reuseCutoff };
    assert.equal(customerKycRowMatchesSnapshot(row({ hasData: true }), params), true);
    assert.equal(customerKycRowMatchesSnapshot(row({ aadhaarPhotoPath: 'kyc/photo.jpg' }), params), true);
    assert.equal(customerKycRowMatchesSnapshot(row({ aadhaarPhotoPath: '' }), params), false);
  });
});
