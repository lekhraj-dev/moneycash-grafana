import { Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { Prisma, type EmailVerificationType } from '@prisma/client';
import { APPLICATION_KYC_STATUS, APPLICATION_STATUS } from '../../../../common/constants/application.constants';
import { shouldStartNewCustomerKycBundle } from '../../../../common/kyc/customer-aadhaar-for-application.util';
import { generateLeadNumber } from '../../../../common/loan/application-number.util';
import {
  LEAD_NUMBER_CREATE_ATTEMPTS,
  isLeadNumberUniqueConflict,
  isPrismaUniqueConflict,
  withLeadNumberConflictRetry,
} from '../../../../common/loan/lead-number-conflict.util';
import { PrismaService } from '../../../../prisma/prisma.service';
import type { DbClient } from './db.client';

@Injectable()
export class ApplicationRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: DbClient) {
    return tx ?? this.prisma.client;
  }

  /**
   * Creates an application whose public number is the lead's `lead_id`.
   * Lead, application, and loan then share one unique journey ID.
   */
  async createDraftApplication(
    params: { leadId: bigint; customerId: bigint; applicationStatusId: number },
    tx?: DbClient,
  ) {
    const journeyNumber = await this.resolveLeadJourneyNumber(params.leadId, tx);
    try {
      return await this.db(tx).application.create({
        data: {
          customerId: params.customerId,
          leadId: params.leadId,
          applicationStatusId: params.applicationStatusId,
          applicationNumber: journeyNumber,
        },
      });
    } catch (err) {
      if (isPrismaUniqueConflict(err)) {
        const target =
          err && typeof err === 'object' && 'meta' in err
            ? (err as { meta?: { target?: unknown } }).meta?.target
            : undefined;
        const targets = Array.isArray(target)
          ? target.map(String)
          : target != null
            ? [String(target)]
            : [];
        const message = err instanceof Error ? err.message : String(err ?? '');
        if (
          targets.some((t) => /application_number|applicationNumber/i.test(t))
          || /application_number/i.test(message)
        ) {
          throw new InternalServerErrorException(
            `Application id ${journeyNumber} is already in use.`,
          );
        }
      }
      throw err;
    }
  }

  private async resolveLeadJourneyNumber(leadId: bigint, tx?: DbClient): Promise<string> {
    const lead = await this.db(tx).lead.findUnique({
      where: { id: leadId },
      select: { id: true, leadNumber: true },
    });
    if (!lead) {
      throw new NotFoundException('Lead not found.');
    }
    if (lead.leadNumber) {
      return lead.leadNumber;
    }

    const assignOnce = async () => {
      const leadNumber = generateLeadNumber();
      await this.db(tx).lead.update({
        where: { id: lead.id },
        data: { leadNumber },
      });
      return leadNumber;
    };

    // Same rule as lead create: only retry outside an interactive transaction.
    if (tx) {
      return assignOnce();
    }

    try {
      return await withLeadNumberConflictRetry(assignOnce, LEAD_NUMBER_CREATE_ATTEMPTS);
    } catch (err) {
      if (isLeadNumberUniqueConflict(err)) {
        throw err instanceof Error
          ? err
          : new InternalServerErrorException('Failed to allocate a unique lead id.');
      }
      throw err;
    }
  }

  async ensureDraftApplicationForLead(
    params: { leadId: bigint; customerId: bigint },
    tx?: DbClient,
  ) {
    const existing = await this.db(tx).application.findFirst({
      where: { leadId: params.leadId, customerId: params.customerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, uuid: true },
    });
    if (existing) return existing;

    const draftStatus = await this.db(tx).applicationStatus.findFirst({
      where: { name: APPLICATION_STATUS.DRAFT, isActive: true },
      select: { id: true },
    });
    if (!draftStatus) {
      throw new InternalServerErrorException('Application status DRAFT is missing. Run database seeds.');
    }
    return this.createDraftApplication(
      {
        customerId: params.customerId,
        leadId: params.leadId,
        applicationStatusId: draftStatus.id,
      },
      tx,
    );
  }

  private async ensureApplicationDetails(applicationId: bigint, tx?: DbClient) {
    return this.db(tx).applicationDetail.upsert({
      where: { applicationId },
      create: { applicationId },
      update: {},
    });
  }

  private async ensureApplicationKyc(applicationId: bigint, tx?: DbClient) {
    return this.db(tx).applicationKyc.upsert({
      where: { applicationId },
      create: { applicationId },
      update: {},
    });
  }

  async updateEmailWithVerification(
    params: {
      leadId: bigint;
      customerId: bigint;
      email: string;
      verificationType: EmailVerificationType;
    },
    tx?: DbClient,
  ) {
    const application = await this.ensureDraftApplicationForLead(
      { leadId: params.leadId, customerId: params.customerId },
      tx,
    );
    const verifiedAt = new Date();
    await this.ensureApplicationDetails(application.id, tx);
    return this.db(tx).applicationDetail.update({
      where: { applicationId: application.id },
      data: {
        emailId: params.email,
        emailVerificationType: params.verificationType,
        emailVerifiedAt: verifiedAt,
      },
    });
  }

  async updateDigilockerAadhaarArtifacts(
    params: {
      applicationId: bigint;
      customerId: bigint;
      digilockerAadhaarFormJson: Prisma.InputJsonValue;
      aadhaarPhotoRelativePath: string | null;
      aadhaarKycType?: number | null;
    },
    tx?: DbClient,
  ) {
    const application = await this.db(tx).application.findUnique({
      where: { id: params.applicationId },
      select: { createdAt: true, kyc: { select: { kycStatus: true } } },
    });
    let customerKyc = await this.db(tx).customerKyc.findFirst({
      where: { customerId: params.customerId },
      orderBy: { createdAt: 'desc' },
    });
    if (
      shouldStartNewCustomerKycBundle(customerKyc, {
        applicationCreatedAt: application?.createdAt ?? new Date(0),
        applicationKycStatus: application?.kyc?.kycStatus,
      })
    ) {
      customerKyc = await this.db(tx).customerKyc.create({
        data: { customerId: params.customerId },
      });
    } else if (!customerKyc) {
      customerKyc = await this.db(tx).customerKyc.create({
        data: { customerId: params.customerId },
      });
    }
    return this.db(tx).customerKyc.update({
      where: { id: customerKyc.id },
      data: {
        aadhaarData: params.digilockerAadhaarFormJson,
        aadhaarPhotoPath: params.aadhaarPhotoRelativePath,
        ...(params.aadhaarKycType != null
          ? { aadhaarKycType: params.aadhaarKycType }
          : {}),
      },
    });
  }

  async updateSelfiePath(
    params: { applicationId: bigint; selfieRelativePath: string },
    tx?: DbClient,
  ) {
    await this.ensureApplicationKyc(params.applicationId, tx);
    return this.db(tx).applicationKyc.update({
      where: { applicationId: params.applicationId },
      data: {
        livenessSelfiePath: params.selfieRelativePath,
        selfieFaceValidationJson: Prisma.JsonNull,
        selfieFaceValidationPassed: false,
        faceMatchCheckedAt: null,
        livenessPassed: false,
        isLiveness: false,
        livenessDoneAt: null,
        livenessCheckedAt: null,
        livenessVendorJson: Prisma.JsonNull,
        livenessVideoPath: null,
        kycStatus: APPLICATION_KYC_STATUS.NOT_DONE,
      },
    });
  }

  async updateSelfieFaceValidation(
    params: {
      applicationId: bigint;
      selfieFaceValidationJson: Prisma.InputJsonValue;
      passed: boolean;
      checkedAt: Date;
    },
    tx?: DbClient,
  ) {
    await this.ensureApplicationKyc(params.applicationId, tx);
    return this.db(tx).applicationKyc.update({
      where: { applicationId: params.applicationId },
      data: {
        selfieFaceValidationJson: params.selfieFaceValidationJson,
        selfieFaceValidationPassed: params.passed,
        faceMatchCheckedAt: params.checkedAt,
      },
    });
  }

  /** Atomically bumps the failed-liveness counter and returns the new total. */
  async incrementLivenessAttempts(applicationId: bigint, tx?: DbClient): Promise<number> {
    await this.ensureApplicationKyc(applicationId, tx);
    const updated = await this.db(tx).applicationKyc.update({
      where: { applicationId },
      data: { livenessAttempts: { increment: 1 } },
      select: { livenessAttempts: true },
    });
    return updated.livenessAttempts;
  }

  /** Reopens the face pipeline when ops granted a retry or attempts remain. */
  async reopenLivenessPipeline(applicationId: bigint, tx?: DbClient) {
    await this.ensureApplicationKyc(applicationId, tx);
    return this.db(tx).applicationKyc.update({
      where: { applicationId },
      data: {
        isLiveness: false,
        livenessDoneAt: null,
        livenessPassed: false,
      },
    });
  }

  async updateLivenessResult(
    params: {
      applicationId: bigint;
      livenessVendorJson: Prisma.InputJsonValue;
      passed: boolean;
      checkedAt: Date;
      done?: boolean;
      doneAt?: Date | null;
    },
    tx?: DbClient,
  ) {
    await this.ensureApplicationKyc(params.applicationId, tx);
    return this.db(tx).applicationKyc.update({
      where: { applicationId: params.applicationId },
      data: {
        livenessVendorJson: params.livenessVendorJson,
        livenessPassed: params.passed,
        livenessCheckedAt: params.checkedAt,
        ...(params.done !== undefined ? { isLiveness: params.done } : {}),
        ...(params.doneAt !== undefined ? { livenessDoneAt: params.doneAt } : {}),
      },
    });
  }

  /** Current `liveness_vendor_json.activeLiveness` block, or null when the pipeline has not stored one. */
  async findActiveLivenessBlock(
    applicationId: bigint,
    tx?: DbClient,
  ): Promise<Prisma.JsonObject | null> {
    const row = await this.db(tx).applicationKyc.findUnique({
      where: { applicationId },
      select: { livenessVendorJson: true },
    });
    const vendor = row?.livenessVendorJson;
    if (!vendor || typeof vendor !== 'object' || Array.isArray(vendor)) return null;
    const block = (vendor as Prisma.JsonObject).activeLiveness;
    if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
    return block as Prisma.JsonObject;
  }

  /**
   * Merges the MoneyCash active-liveness (head movement) result into `liveness_vendor_json`
   * without disturbing vendor or local-check keys already written by the liveness pipeline.
   */
  async updateActiveLivenessBlock(
    params: {
      applicationId: bigint;
      activeLiveness: Prisma.InputJsonObject;
      livenessVideoPath?: string;
    },
    tx?: DbClient,
  ) {
    await this.ensureApplicationKyc(params.applicationId, tx);
    const row = await this.db(tx).applicationKyc.findUnique({
      where: { applicationId: params.applicationId },
      select: { livenessVendorJson: true },
    });
    const current = row?.livenessVendorJson;
    const base =
      current && typeof current === 'object' && !Array.isArray(current)
        ? (current as Prisma.JsonObject)
        : {};

    return this.db(tx).applicationKyc.update({
      where: { applicationId: params.applicationId },
      data: {
        livenessVendorJson: {
          ...base,
          activeLiveness: params.activeLiveness,
        } as Prisma.InputJsonObject,
        ...(params.livenessVideoPath ? { livenessVideoPath: params.livenessVideoPath } : {}),
      },
    });
  }

  /** Stores the S3/Spaces object key for the captured active-liveness video. */
  async updateLivenessVideoPath(
    params: { applicationId: bigint; livenessVideoPath: string },
    tx?: DbClient,
  ) {
    await this.ensureApplicationKyc(params.applicationId, tx);
    const data: Prisma.ApplicationKycUpdateInput = {};
    (data as Record<string, unknown>).livenessVideoPath = params.livenessVideoPath;
    return this.db(tx).applicationKyc.update({
      where: { applicationId: params.applicationId },
      data,
    });
  }
}
