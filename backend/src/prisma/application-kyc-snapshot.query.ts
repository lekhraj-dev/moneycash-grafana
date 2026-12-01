import { Prisma, type PrismaClient } from '@prisma/client';
import { APPLICATION_KYC_STATUS } from '../common/constants/application.constants';
import { SettingKey } from '../common/constants/setting.constants';
import { kycValidityCutoff, parseKycValidityDays } from '../common/kyc/customer-aadhaar-for-application.util';

export type ApplicationKycSnapshotRow = {
  id: bigint;
  uuid: string;
  email: string | null;
  emailVerificationType: string | null;
  kycStatus: number;
  digilockerAadhaarFormJson: unknown;
  aadhaarPhotoRelativePath: string | null;
  selfieRelativePath: string | null;
  livenessPassed: boolean;
  /** `application_kyc.liveness_vendor_json` — carries the `activeLiveness` head-movement block. */
  livenessVendorJson: unknown;
  /** `application_kyc.is_liveness` — pipeline finished (pass or fail). */
  livenessCheckCompleted: boolean;
  /** `application_kyc.liveness_attempts` — failed pipeline runs so far. */
  livenessAttempts: number;
  loanDocumentsAcceptedAt: Date | null;
  loanDocumentsReviewedAt: Date | null;
};

/** One `customer_kyc` row, without the Aadhaar JSON document. */
export type CustomerKycSnapshotCandidate = {
  id: bigint;
  aadhaarVerifiedAt: Date | null;
  aadhaarPhotoPath: string | null;
  hasData: boolean;
  vendorAttempt: boolean;
  identityMismatch: boolean;
};

const KYC_FAILED = APPLICATION_KYC_STATUS.FAILED;

/**
 * Same predicate as the old `customer_kyc` subquery: newest row that was verified
 * for this application, is still inside the reuse window, or (when KYC failed)
 * still holds an Aadhaar payload.
 */
export function customerKycRowMatchesSnapshot(
  row: CustomerKycSnapshotCandidate,
  params: {
    applicationCreatedAt: Date;
    kycStatus: number;
    reuseCutoff: Date;
  },
): boolean {
  const verifiedAt = row.aadhaarVerifiedAt?.getTime();
  if (verifiedAt != null && !Number.isNaN(verifiedAt) && verifiedAt >= params.applicationCreatedAt.getTime()) {
    return true;
  }
  if (
    verifiedAt != null &&
    !Number.isNaN(verifiedAt) &&
    verifiedAt >= params.reuseCutoff.getTime() &&
    row.hasData &&
    !row.vendorAttempt &&
    !row.identityMismatch
  ) {
    return true;
  }
  if (params.kycStatus !== KYC_FAILED) return false;
  return row.hasData || (row.aadhaarPhotoPath != null && row.aadhaarPhotoPath !== '');
}

async function readKycValidityCutoff(client: PrismaClient): Promise<Date> {
  const row = await client.setting.findFirst({
    where: { key: SettingKey.KYC_VALIDITY_DAYS.key, isActive: true },
    select: { value: true },
  });
  return kycValidityCutoff(new Date(), parseKycValidityDays(row?.value));
}

type ApplicationHeadRow = {
  id: bigint;
  uuid: string;
  customerId: bigint;
  createdAt: Date;
  email: string | null;
  emailVerificationType: string | null;
  kycStatus: number | bigint;
  selfieRelativePath: string | null;
  livenessPassed: boolean | number | bigint;
  livenessVendorJson: unknown;
  livenessCheckCompleted: boolean | number | bigint;
  livenessAttempts: number | bigint | null;
  loanDocumentsAcceptedAt: Date | null;
  loanDocumentsReviewedAt: Date | null;
};

type CustomerKycCandidateRow = {
  id: bigint;
  aadhaarVerifiedAt: Date | null;
  aadhaarPhotoPath: string | null;
  hasData: boolean | number | bigint;
  vendorAttempt: boolean | number | bigint;
  identityMismatch: boolean | number | bigint;
};

function sqlFlag(value: boolean | number | bigint | null | undefined): boolean {
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'boolean') return value;
  return Number(value) !== 0;
}

export async function fetchLatestApplicationKycSnapshot(
  client: PrismaClient,
  params: { leadId: bigint; customerId?: bigint },
): Promise<ApplicationKycSnapshotRow | null> {
  const { leadId, customerId } = params;
  const reuseCutoff = await readKycValidityCutoff(client);
  const customerFilter =
    customerId !== undefined ? Prisma.sql`AND a.customer_id = ${customerId}` : Prisma.empty;

  // Application, detail, and application KYC are unique lookups on lead_id.
  // The Aadhaar row is chosen afterwards so MySQL can use customer_kyc (customer_id, created_at)
  // instead of re-running a JSON subquery against the whole table.
  const applications = await client.$queryRaw<ApplicationHeadRow[]>`
    SELECT
      a.id AS id,
      a.uuid AS uuid,
      a.customer_id AS customerId,
      a.created_at AS createdAt,
      ad.email_id AS email,
      ad.email_verification_type AS emailVerificationType,
      COALESCE(ak.kyc_status, 0) AS kycStatus,
      ak.liveness_selfie_path AS selfieRelativePath,
      COALESCE(ak.liveness_passed, false) AS livenessPassed,
      ak.liveness_vendor_json AS livenessVendorJson,
      COALESCE(ak.is_liveness, false) AS livenessCheckCompleted,
      COALESCE(ak.liveness_attempts, 0) AS livenessAttempts,
      ad.loan_documents_accepted_at AS loanDocumentsAcceptedAt,
      ad.loan_documents_reviewed_at AS loanDocumentsReviewedAt
    FROM application a
    LEFT JOIN application_detail ad ON ad.application_id = a.id
    LEFT JOIN application_kyc ak ON ak.application_id = a.id
    WHERE a.lead_id = ${leadId}
      ${customerFilter}
    ORDER BY a.created_at DESC
    LIMIT 1
  `;

  const application = applications[0];
  if (!application) return null;

  const kycStatus = Number(application.kycStatus);
  const candidates = await client.$queryRaw<CustomerKycCandidateRow[]>`
    SELECT
      ck.id AS id,
      ck.aadhaar_verified_at AS aadhaarVerifiedAt,
      ck.aadhaar_photo_path AS aadhaarPhotoPath,
      (ck.aadhaar_data IS NOT NULL) AS hasData,
      IFNULL(JSON_CONTAINS(ck.aadhaar_data, 'true', '$._vendorAttempt'), 0) AS vendorAttempt,
      IFNULL(JSON_CONTAINS(ck.aadhaar_data, 'true', '$._identityMismatch'), 0) AS identityMismatch
    FROM customer_kyc ck
    WHERE ck.customer_id = ${application.customerId}
    ORDER BY ck.created_at DESC, ck.id DESC
  `;

  const matchParams = {
    applicationCreatedAt: application.createdAt,
    kycStatus,
    reuseCutoff,
  };
  const match = candidates.find((row) =>
    customerKycRowMatchesSnapshot(
      {
        id: row.id,
        aadhaarVerifiedAt: row.aadhaarVerifiedAt,
        aadhaarPhotoPath: row.aadhaarPhotoPath,
        hasData: sqlFlag(row.hasData),
        vendorAttempt: sqlFlag(row.vendorAttempt),
        identityMismatch: sqlFlag(row.identityMismatch),
      },
      matchParams,
    ),
  );

  const aadhaar =
    match == null
      ? null
      : await client.customerKyc.findUnique({
          where: { id: match.id },
          select: { aadhaarData: true },
        });

  return {
    id: application.id,
    uuid: application.uuid,
    email: application.email,
    emailVerificationType: application.emailVerificationType,
    kycStatus,
    digilockerAadhaarFormJson: aadhaar?.aadhaarData ?? null,
    aadhaarPhotoRelativePath: match?.aadhaarPhotoPath ?? null,
    selfieRelativePath: application.selfieRelativePath,
    livenessPassed: sqlFlag(application.livenessPassed),
    livenessVendorJson: application.livenessVendorJson,
    livenessCheckCompleted: sqlFlag(application.livenessCheckCompleted),
    livenessAttempts: Number(application.livenessAttempts ?? 0),
    loanDocumentsAcceptedAt: application.loanDocumentsAcceptedAt,
    loanDocumentsReviewedAt: application.loanDocumentsReviewedAt,
  };
}
