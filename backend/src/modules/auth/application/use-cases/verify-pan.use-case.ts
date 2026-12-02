import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { PreBreCheckService } from '../../../../common/bre/pre-bre-check.service';
import { PostBureauOfferService } from '../services/post-bureau-offer.service';
import { canReusePriorBureauReport } from '../../../../common/vendor/bureau-report-reuse.util';
import { BUREAU_FETCHED } from '../../../../common/constants/bureau-fetch.constants';
import { LEAD_STATUS } from '../../../../common/constants/lead.constants';
import { PAN_VERIFIED } from '../../../../common/constants/pan-verification.constants';
import { REJECTION_REASON } from '../../../../common/constants/rejection-reason.constants';
import { SettingKey } from '../../../../common/constants/setting.constants';
import { isPanVerifiedFromDb } from '../../../../common/mappers/customer-portal-profile.mapper';
import { parseOptionalInrAmount } from '../../../../common/utils/parse-inr-amount';
import { resolveLeadCityId } from '../../../../common/utils/resolve-lead-city-id.util';
import { resolveGenderOccupationIds } from '../../../../common/utils/resolve-gender-occupation-ids.util';
import {
  assertPincodeMatchesCity,
  throwIfLeadIntakeInvalid,
  validateAddressLine1,
  validateOccupationIncome,
} from '../../../../common/validation/lead-intake.validation';
import { SmsService } from '../../../../common/sms/sms.service';
import {
  isTenacioBureauClientError,
  isTenacioBureauSuccessPayload,
  parseTenacioBureauEnvelope,
  parseTenacioBureauVendorBody,
  tenacioBureauFailureNote,
} from '../../../../common/vendor/tenacio-bureau-payload.mapper';
import { BureauFetchService } from '../../../../common/vendor/bureau-fetch.service';
import type { CibilVendorKind } from '../../../../common/vendor/cibil-vendor.util';
import { PanNsdlCacheService } from '../../../../common/vendor/pan-nsdl-cache.service';
import { PanVerificationService, type PanVerificationResult } from '../../../../common/vendor/pan-verification.service';
import { PrismaService } from '../../../../prisma/prisma.service';
import { BureauReportPdfService } from '../../../../common/cibil/bureau-report-pdf.service';
import { BureauReportRepository } from '../../infrastructure/repositories/bureau-report.repository';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { SettingsRepository } from '../../infrastructure/repositories/settings.repository';
import { recurringLockedIdentityFromPriorDetail } from '../../../../common/lead/recurring-customer-identity.util';
import type { VerifyPanDto } from '../dto/verify-pan.dto';

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/** Last 10 digits so `+91` / leading `0` still compare equal. */
function normalizeIndianMobile(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 10) return null;
  return digits.slice(-10);
}

const BUREAU_THANK_YOU_MESSAGE =
  'Thank you for your interest. Unfortunately, we are unable to proceed with your application at this time.';

type BureauSoftPullOutcome =
  | 'skipped'
  | 'success'
  | 'failed'
  | 'post_bre_failed'
  | 'ntc'
  | 'bureau_identity_failed';

/** `lead_detail` shape after upsert (BRE + response fields). */
const leadDetailUpsertSelect = {
  uuid: true,
  fullName: true,
  dateOfBirth: true,
  pincode: true,
  genderId: true,
  occupationId: true,
  city: { select: { id: true, name: true, stateId: true, state: { select: { code: true } } } },
} as const;

const leadDetailPanSelect = {
  panNumber: true,
  panVerified: true,
  panVerifiedAt: true,
  bureauFetched: true,
} as const;

const bureauSoftPullLeadSelect = {
  uuid: true,
  customerId: true,
  customer: { select: { uuid: true } },
  leadStatus: { select: { name: true } },
  leadDetail: {
    select: {
      cibilConsentAt: true,
      fullName: true,
      bureauFetched: true,
    },
  },
} as const;

type LeadDetailBreRow = Prisma.LeadDetailGetPayload<{ select: typeof leadDetailUpsertSelect }>;

type LeadPanVerificationRow = {
  panNumber: string | null;
  panVerified: number;
  panVerifiedAt: Date | null;
  panValidationAttempts: number;
  bureauFetched: number;
};

type BureauSoftPullLeadRow = {
  customer?: { uuid: string };
  uuid: string;
  customerId: bigint;
  leadStatus: { name: string } | null;
  leadDetail: {
    cibilConsentAt: Date | null;
    fullName: string | null;
    bureauFetched: number;
  } | null;
};

/** Same result as a verified PAN NSDL answer; used when we skip the vendor for an already-verified PAN. */
const VERIFIED_VENDOR_SKIPPED: PanVerificationResult = {
  panVerifiedStatus: PAN_VERIFIED.VERIFIED,
  nameMatch: true,
  dobMatch: true,
  panStatus: 'valid',
  category: 'Individual',
  vendorRequestId: null,
  note: null,
};

function parseDobUtc(dob: string): Date {
  const [y, m, d] = dob.split('-').map((p) => Number.parseInt(p, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    throw new BadRequestException('Invalid date of birth.');
  }
  return new Date(Date.UTC(y, m - 1, d));
}

function toIsoDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export type VerifyPanResult =
  | {
      success: true;
      rejected: true;
      message: string;
    }
  | {
      success: true;
      panVerified: boolean;
      panVerifiedStatus: number;
      nameMatch: boolean;
      dobMatch: boolean;
      panStatus: string | null;
      category: string | null;
      leadDetail: {
        uuid: string;
        panNumber: string | null;
        fullName: string | null;
        dateOfBirth: string | null;
        panVerified: boolean;
        panVerifiedAt: string | null;
        /** Mirrors `lead.lead_status_note` (PAN outcome or policy text). */
        leadStatusNote: string | null;
      };
    };

/**
 * Status written to `lead_detail.pan_verified` (SmallInt):
 *   0 = NOT_CHECKED — vendor call failed or was skipped; safe to retry.
 *   1 = VERIFIED    — panStatus=valid, dobMatch, category=Individual (nameMatch is display-only).
 *   2 = NOT_VERIFIED — vendor confirmed the PAN doesn't match.
 */
@Injectable()
export class VerifyPanUseCase {
  private readonly logger = new Logger(VerifyPanUseCase.name);

  constructor(
    private readonly preBreCheck: PreBreCheckService,
    private readonly postBureauOffer: PostBureauOfferService,
    private readonly bureauReports: BureauReportRepository,
    private readonly bureauReportPdf: BureauReportPdfService,
    private readonly bureauFetch: BureauFetchService,
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly prisma: PrismaService,
    private readonly panVerification: PanVerificationService,
    private readonly panNsdlCache: PanNsdlCacheService,
    private readonly settings: SettingsRepository,
    private readonly sms: SmsService,
  ) {}

  async execute(req: Request, dto: VerifyPanDto): Promise<VerifyPanResult> {
    const session = req.customerSession;
    if (!session) {
      throw new UnauthorizedException('Sign in with mobile OTP before continuing.');
    }

    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      throw new UnauthorizedException('Customer not found.');
    }

    const leadRow = dto.leadUuid
      ? await this.leads.findByUuidForCustomer(dto.leadUuid, customer.id)
      : await this.leads.findActiveSummaryForCustomer(customer.id);

    if (!leadRow) {
      throw new NotFoundException('No matching active lead was found.');
    }

    const priorIdentity = recurringLockedIdentityFromPriorDetail(
      await this.leads.findLatestPriorLeadDetailForCustomer(customer.id, leadRow.id),
    );
    const panUpper = priorIdentity?.panNumber ?? dto.panNumber.trim().toUpperCase();

    const priorLeadPan = (await this.prisma.client.leadDetail.findUnique({
      where: { leadId: leadRow.id },
      select: { panNumber: true, panVerified: true },
    })) as { panNumber: string | null; panVerified: number } | null;

    const leadDetailPayload = await this.buildLeadInputRequest(leadRow.id, dto);
    if (priorIdentity) {
      leadDetailPayload.fullName = priorIdentity.fullName;
      leadDetailPayload.dateOfBirth = priorIdentity.dateOfBirth;
      leadDetailPayload.genderId = priorIdentity.genderId;
    }
    const fullNameTrimmed = leadDetailPayload.fullName;

    const [cityRow, breSettings] = await Promise.all([
      this.prisma.client.city.findUnique({
        where: { id: leadDetailPayload.cityId },
        select: { id: true, name: true, stateId: true, state: { select: { code: true } } },
      }),
      this.settings.loadBreSettings(),
    ]);

    const preBreResult = await this.preBreCheck.run(
      {
        dateOfBirth: leadDetailPayload.dateOfBirth,
        genderId: leadDetailPayload.genderId,
        occupationId: leadDetailPayload.occupationId,
        genderDisplay: dto.gender,
        occupationDisplay: dto.occupation,
        pincode: leadDetailPayload.pincode,
        cityId: cityRow?.id ?? null,
        stateId: cityRow?.stateId ?? null,
        cityName: cityRow?.name ?? null,
        stateCode: cityRow?.state?.code ?? null,
      },
      breSettings,
    );

    const detailRaw = await this.leads.upsertLeadDetail({
      where: { leadId: leadRow.id },
      create: { leadId: leadRow.id, panNumber: panUpper, ...leadDetailPayload },
      update: { panNumber: panUpper, ...leadDetailPayload },
      select: { ...leadDetailUpsertSelect, ...leadDetailPanSelect },
    });

    const detail = detailRaw as unknown as LeadDetailBreRow & LeadPanVerificationRow;
    const leadPan = detail;

    if (!preBreResult.passed) {
      this.logger.log(
        `Pre-BRE rejected lead ${leadRow.id.toString()} before PAN verification: ${preBreResult.rejectionReasonCode ?? 'unknown'}`,
      );
      await this.rejectLead(leadRow.id, preBreResult.rejectReason ?? 'BRE check failed', preBreResult.rejectionReasonCode);
      this.fireRejectionSms(customer.mobileNumber, leadRow.id);
      return {
        success: true,
        rejected: true,
        message: BUREAU_THANK_YOU_MESSAGE,
      };
    }

    const panVerificationEnabled = await this.settings.isPanVerificationEnabled();

    if (!panVerificationEnabled) {
      const updatedLeadPan = await this.updatePanStatus(leadRow.id, PAN_VERIFIED.API_DISABLED, 'PAN verification disabled in settings');
      return this.buildResult(detail, updatedLeadPan, {
        panVerifiedStatus: PAN_VERIFIED.API_DISABLED,
        nameMatch: false,
        dobMatch: false,
        panStatus: null,
        category: null,
      });
    }

    const priorPanNorm = (priorLeadPan?.panNumber ?? '').trim().toUpperCase();
    const alreadyVerifiedSamePan =
      priorLeadPan?.panVerified === PAN_VERIFIED.VERIFIED &&
      priorPanNorm.length === 10 &&
      priorPanNorm === panUpper;

    const structCheck = this.panVerification.validatePanStructure(panUpper, fullNameTrimmed);
    if (!structCheck.valid) {
      this.logger.warn(
        `PAN structural validation failed (leadId=${leadRow.id.toString()}) after pre-BRE: ${structCheck.note}`,
      );
      await this.updatePanStatus(leadRow.id, PAN_VERIFIED.NOT_VERIFIED, structCheck.note);
      return this.handlePanVerificationFailure(
        leadRow.id,
        customer.mobileNumber,
        dto,
        {
          panVerifiedStatus: PAN_VERIFIED.NOT_VERIFIED,
          nameMatch: false,
          dobMatch: false,
          panStatus: 'invalid',
          category: null,
          vendorRequestId: null,
          note: structCheck.note,
        },
      );
    }

    // Pre-NSDL: reject when this PAN is already linked to a different (second) phone number.
    const panPhoneConflict = await this.findPanLinkedToOtherPhone(panUpper, customer.id, customer.mobileNumber);
    if (panPhoneConflict) {
      this.logger.warn(
        `PAN linked to second phone (leadId=${leadRow.id.toString()}): pan=******${panUpper.slice(-4)} existing=******${panPhoneConflict.mobileNumber.slice(-4)} source=${panPhoneConflict.source}`,
      );
      await this.rejectLead(
        leadRow.id,
        `PAN already linked to another phone ******${panPhoneConflict.mobileNumber.slice(-4)} (${panPhoneConflict.source}).`.slice(0, 256),
        REJECTION_REASON.PAN_ALREADY_LINKED_TO_PHONE,
      );
      this.fireRejectionSms(customer.mobileNumber, leadRow.id);
      return {
        success: true,
        rejected: true,
        message: BUREAU_THANK_YOU_MESSAGE,
      };
    }

    let verification: PanVerificationResult;
    let panCardName: string | null = null;
    if (alreadyVerifiedSamePan) {
      verification = VERIFIED_VENDOR_SKIPPED;
      this.logger.debug(
        `PAN vendor call skipped (leadId=${leadRow.id.toString()}): already VERIFIED in DB for this PAN.`,
      );
      panCardName = await this.panNsdlCache.linkCustomerIfCached({
        customerId: customer.id,
        panNumber: panUpper,
        fullName: fullNameTrimmed,
        dateOfBirth: leadDetailPayload.dateOfBirth,
      });
    } else {
      const resolved = await this.panNsdlCache.resolveForCustomer({
        customerId: customer.id,
        panNsdlCacheId: customer.panNsdlCacheId,
        isRecurring: priorIdentity != null,
        panNumber: panUpper,
        fullName: fullNameTrimmed,
        dateOfBirth: leadDetailPayload.dateOfBirth,
        leadId: leadRow.id,
      });
      verification = resolved;
      panCardName = resolved.panCardName;
      this.logger.debug(
        `PAN NSDL result (leadId=${leadRow.id.toString()}): source=${resolved.source}, status=${verification.panVerifiedStatus}, panStatus=${verification.panStatus}, nameMatch=${verification.nameMatch}, dobMatch=${verification.dobMatch}`,
      );
    }

    const panStatusWritten =
      !alreadyVerifiedSamePan && verification.panVerifiedStatus !== PAN_VERIFIED.NOT_CHECKED;
    const leadPanState = panStatusWritten
      ? await this.updatePanStatus(leadRow.id, verification.panVerifiedStatus, verification.note, panCardName)
      : leadPan;
    if (panCardName && !panStatusWritten) {
      await this.leads.updateLeadDetail({
        where: { leadId: leadRow.id },
        data: { panCardName },
      });
    }

    const shouldRejectForPan =
      verification.panVerifiedStatus === PAN_VERIFIED.NOT_VERIFIED ||
      verification.panVerifiedStatus === PAN_VERIFIED.API_FAILURE;

    if (shouldRejectForPan) {
      return this.handlePanVerificationFailure(
        leadRow.id,
        customer.mobileNumber,
        dto,
        verification,
      );
    }

    // API_DISABLED (NSDL "Service Disabled") is not a verified PAN. Bureau still
    // runs so the customer can leave the profile step.
    if (
      verification.panVerifiedStatus === PAN_VERIFIED.VERIFIED ||
      verification.panVerifiedStatus === PAN_VERIFIED.API_DISABLED
    ) {
      const bureauSnap = (await this.prisma.client.leadDetail.findUnique({
        where: { leadId: leadRow.id },
        select: { bureauFetched: true },
      })) as { bureauFetched: number } | null;
      const needBureau =
        bureauSnap != null && Number(bureauSnap.bureauFetched) !== BUREAU_FETCHED.SUCCESS;
      if (needBureau) {
        this.logger.debug(
          `Bureau soft-pull starting (leadId=${leadRow.id.toString()}) bureauFetched=${String(bureauSnap.bureauFetched)}`,
        );
        const bureauOutcome = await this.runBureauSoftPull(
          leadRow.id,
          customer.mobileNumber,
          panUpper,
          fullNameTrimmed,
        );
        if (bureauOutcome === 'ntc') {
          await this.rejectLead(
            leadRow.id,
            'New to credit: bureau holds no matching credit record for this customer.',
            REJECTION_REASON.NEW_TO_CREDIT,
          );
          this.fireRejectionSms(customer.mobileNumber, leadRow.id);
          return {
            success: true,
            rejected: true,
            message: BUREAU_THANK_YOU_MESSAGE,
          };
        }
        if (bureauOutcome === 'failed') {
          await this.rejectLead(
            leadRow.id,
            'Bureau soft-pull failed: credit bureau returned a non-200 response.',
            REJECTION_REASON.BUREAU_SOFT_PULL_FAILED,
          );
          this.fireRejectionSms(customer.mobileNumber, leadRow.id);
          return {
            success: true,
            rejected: true,
            message: BUREAU_THANK_YOU_MESSAGE,
          };
        }
        if (bureauOutcome === 'bureau_identity_failed') {
          this.fireRejectionSms(customer.mobileNumber, leadRow.id);
          return {
            success: true,
            rejected: true,
            message: BUREAU_THANK_YOU_MESSAGE,
          };
        }
        if (bureauOutcome === 'post_bre_failed') {
          return {
            success: true,
            rejected: true,
            message: BUREAU_THANK_YOU_MESSAGE,
          };
        }
      } else if (bureauSnap != null && Number(bureauSnap.bureauFetched) === BUREAU_FETCHED.SUCCESS) {
        const postBreRejected = await this.applyPostBureauOffer({
          leadId: leadRow.id,
          customerId: customer.id,
          leadUuid: leadRow.uuid,
        });
        if (postBreRejected) {
          return {
            success: true,
            rejected: true,
            message: BUREAU_THANK_YOU_MESSAGE,
          };
        }
      }
    }

    return this.buildResult(detail, leadPanState, verification);
  }

  private async buildLeadInputRequest(
    leadId: bigint,
    dto: VerifyPanDto,
  ): Promise<{
    fullName: string;
    dateOfBirth: Date;
    genderId: number;
    occupationId: number;
    cityId: number;
    pincode: string;
    addressLine1: string;
    addressLine2: string | null;
    cibilConsentAt: Date | null;
    netMonthlyIncome?: Prisma.Decimal | null;
    annualTurnover?: Prisma.Decimal | null;
    annualProfit?: Prisma.Decimal | null;
  }> {
    const { genderId, occupationId } = await resolveGenderOccupationIds(
      this.prisma.client,
      dto.gender,
      dto.occupation,
    );
    const { netMonthlyIncome, annualTurnover, annualProfit } = this.buildIncomeFields(dto);
    throwIfLeadIntakeInvalid(
      validateOccupationIncome(dto.occupation, {
        monthlyIncome: netMonthlyIncome?.toNumber() ?? null,
        annualTurnover: annualTurnover?.toNumber() ?? null,
        annualProfit: annualProfit?.toNumber() ?? null,
      }),
    );

    const hasAddressInRequest = Boolean(dto.addressLine1?.trim() && dto.pincode?.trim() && dto.currentCity?.trim());

    if (hasAddressInRequest) {
      throwIfLeadIntakeInvalid(validateAddressLine1(dto.addressLine1!));
      const cityId = await resolveLeadCityId(this.prisma.client, {
        currentCityId: dto.currentCityId ?? null,
        currentCity: dto.currentCity!.trim(),
      });
      if (cityId == null) {
        throw new BadRequestException(
          'Could not resolve your city. Pick a city from the suggestions list and try again.',
        );
      }

      await assertPincodeMatchesCity(this.prisma.client, dto.pincode!.trim(), cityId);

      return {
        fullName: dto.fullName.trim(),
        dateOfBirth: parseDobUtc(dto.dob),
        genderId,
        occupationId,
        cityId,
        pincode: dto.pincode!.trim(),
        addressLine1: dto.addressLine1!.trim(),
        addressLine2: dto.addressLine2?.trim() || null,
        cibilConsentAt: dto.creditConsentAccepted ? new Date() : null,
        netMonthlyIncome,
        annualTurnover,
        annualProfit,
      };
    }

    const existing = await this.prisma.client.leadDetail.findUnique({
      where: { leadId },
      select: {
        cityId: true,
        pincode: true,
        addressLine1: true,
        addressLine2: true,
        cibilConsentAt: true,
      },
    });

    if (!existing?.pincode?.trim() || !existing.cityId || !existing.addressLine1?.trim()) {
      throw new BadRequestException(
        'Save your address details before we run eligibility and PAN verification.',
      );
    }

    return {
      fullName: dto.fullName.trim(),
      dateOfBirth: parseDobUtc(dto.dob),
      genderId,
      occupationId,
      cityId: existing.cityId,
      pincode: existing.pincode.trim(),
      addressLine1: existing.addressLine1.trim(),
      addressLine2: existing.addressLine2?.trim() || null,
      cibilConsentAt: dto.creditConsentAccepted ? new Date() : existing.cibilConsentAt,
      netMonthlyIncome,
      annualTurnover,
      annualProfit,
    };
  }

  /**
   * True when another customer already has this PAN on a lead or DigiLocker KYC
   * (and therefore a phone — `customer.mobile_number` is required). Current
   * customer is excluded so same phone+PAN re-apply does not falsely reject.
   */
  /**
   * Before NSDL: if this PAN already exists on another customer with a phone that
   * differs from the current applicant mobile (a "second" phone), reject.
   * Same customer / same phone may continue.
   */
  private async findPanLinkedToOtherPhone(
    panNumber: string,
    currentCustomerId: bigint,
    currentMobile: string,
  ): Promise<{ mobileNumber: string; source: 'lead_detail' | 'customer_kyc' } | null> {
    const currentNorm = normalizeIndianMobile(currentMobile);
    if (!currentNorm) {
      return null;
    }

    const [otherLeads, otherKycs] = await Promise.all([
      this.prisma.client.leadDetail.findMany({
        where: {
          panNumber,
          lead: { customerId: { not: currentCustomerId } },
        },
        select: {
          lead: { select: { customer: { select: { mobileNumber: true } } } },
        },
        take: 25,
      }),
      this.prisma.client.customerKyc.findMany({
        where: {
          panCardNumber: panNumber,
          customerId: { not: currentCustomerId },
        },
        select: {
          customer: { select: { mobileNumber: true } },
        },
        take: 25,
      }),
    ]);

    for (const row of otherLeads) {
      const mobile = row.lead?.customer?.mobileNumber?.trim() ?? '';
      const otherNorm = normalizeIndianMobile(mobile);
      if (otherNorm && otherNorm !== currentNorm) {
        return { mobileNumber: mobile, source: 'lead_detail' };
      }
    }

    for (const row of otherKycs) {
      const mobile = row.customer?.mobileNumber?.trim() ?? '';
      const otherNorm = normalizeIndianMobile(mobile);
      if (otherNorm && otherNorm !== currentNorm) {
        return { mobileNumber: mobile, source: 'customer_kyc' };
      }
    }

    return null;
  }

  private async handlePanVerificationFailure(
    leadId: bigint,
    customerMobile: string,
    dto: VerifyPanDto,
    verification: PanVerificationResult,
  ): Promise<VerifyPanResult> {
    const maxAttempts = await this.loadPanValidationMaxAttempts();
    const panAttemptRows = await this.prisma.client.$queryRaw<Array<{ pan_validation_attempts: number }>>`
      SELECT \`pan_validation_attempts\` FROM \`lead_detail\` WHERE \`lead_id\` = ${leadId} LIMIT 1
    `;
    const attemptsUsed = Number(panAttemptRows[0]?.pan_validation_attempts ?? 0) + 1;

    await this.prisma.client.$executeRaw`
      UPDATE \`lead_detail\` SET \`pan_validation_attempts\` = ${attemptsUsed} WHERE \`lead_id\` = ${leadId}
    `;

    if (attemptsUsed < maxAttempts) {
      this.logger.log(
        `Lead ${leadId.toString()} PAN verification failed (attempt ${attemptsUsed}/${maxAttempts}) — retry allowed.`,
      );
      return {
        success: true,
        rejected: false,
        attemptsUsed,
        attemptsAllowed: maxAttempts,
        message: `PAN verification failed. You have ${maxAttempts - attemptsUsed} attempt(s) remaining.`,
      } as any;
    }

    await this.rejectLead(
      leadId,
      this.buildPanRejectLeadNote(dto, verification),
      REJECTION_REASON.PAN_VERIFICATION_FAILED,
    );
    this.fireRejectionSms(customerMobile, leadId);
    return {
      success: true,
      rejected: true,
      message: BUREAU_THANK_YOU_MESSAGE,
    };
  }

  private fireRejectionSms(mobileNumber: string, leadId?: bigint): void {
    this.sms.sendRejectionSms(mobileNumber, leadId ?? null).catch((err) => {
      this.logger.error('Failed to send rejection SMS', err instanceof Error ? err.stack : err);
    });
  }

  /**
   * Bureau soft-pull after PAN is verified (Tenacio primary; on any Tenacio
   * error the pull automatically falls back to Surepass), when
   * `BUREAU_FETCH_ENABLED` is on, the lead is not terminal-negative, and the
   * customer has bureau consent on `lead_detail`. A prior successful `bureau_report`
   * for this customer is reused when it is still inside `BUREAU_FETCH_DAYS_LIMIT`
   * (repaid recurring or rejected reapply); post-BRE still runs. Outcome is written to
   * `lead_detail.bureau_fetched` / `bureau_fetched_at` / `bureau_fetched_note`.
   * Returns `failed` when the vendor HTTP status is not 200 (caller shows thank-you
   * and rejects the lead).
   */
  private async runBureauSoftPull(
    leadId: bigint,
    customerMobile: string,
    panNumber: string,
    fullName: string,
  ): Promise<BureauSoftPullOutcome> {
    if (!(await this.settings.isBureauFetchEnabled())) {
      this.logger.debug(`Bureau soft-pull skipped (leadId=${leadId}): BUREAU_FETCH_ENABLED is off.`);
      return 'skipped';
    }

    const row = (await this.leads.findUniqueLead({
      where: { id: leadId },
      select: bureauSoftPullLeadSelect,
    })) as BureauSoftPullLeadRow | null;

    if (!row?.leadDetail) {
      this.logger.debug(`Bureau soft-pull skipped (leadId=${leadId}): no lead_detail.`);
      return 'skipped';
    }
    if (row.leadDetail.bureauFetched === BUREAU_FETCHED.SUCCESS) {
      this.logger.debug(`Bureau soft-pull skipped (leadId=${leadId}): bureau already fetched successfully.`);
      return 'skipped';
    }

    const statusName = row.leadStatus?.name;
    if (statusName === LEAD_STATUS.REJECTED || statusName === LEAD_STATUS.BLACKLISTED) {
      this.logger.debug(`Bureau soft-pull skipped (leadId=${leadId}): lead status ${statusName}.`);
      return 'skipped';
    }
    if (!row.leadDetail.cibilConsentAt) {
      this.logger.debug(`Bureau soft-pull skipped (leadId=${leadId}): no bureau consent on file.`);
      return 'skipped';
    }

    const nameForVendor = (row.leadDetail.fullName ?? fullName).trim();
    if (!nameForVendor || panNumber.length !== 10) {
      this.logger.warn(`Bureau soft-pull skipped (leadId=${leadId}): missing name or PAN.`);
      return 'skipped';
    }

    const mobile = customerMobile.trim();
    if (!INDIAN_MOBILE.test(mobile)) {
      this.logger.warn(`Bureau soft-pull skipped (leadId=${leadId}): invalid mobile format.`);
      return 'skipped';
    }

    const reused = await this.tryReusePriorBureauReport({
      leadId,
      customerId: row.customerId,
      customerUuid: row.customer?.uuid,
      leadUuid: row.uuid,
    });
    if (reused != null) {
      return reused;
    }

    const out = await this.bureauFetch.fetchBureauFromTenacio(
      { input: { mobileNumber: mobile, name: nameForVendor, panNumber, consent: true } },
      leadId,
    );

    if (!out.configured) {
      this.logger.debug(`Bureau soft-pull not configured (leadId=${leadId}): ${out.skipReason ?? ''}`);
      return 'skipped';
    }

    const now = new Date();

    // Bureau processed the request but holds no matching credit record for this
    // identity (e.g. serviceStatusCode 422 "Authentication required"). Treat the
    // customer as New-To-Credit; the caller rejects the lead with NEW_TO_CREDIT.
    // Still persist the vendor payload so LOS can open the bureau report on the lead.
    if (out.isNewToCredit) {
      await this.leads.updateLeadDetail({
        where: { leadId },
        data: {
          bureauFetched: BUREAU_FETCHED.FAILED,
          bureauFetchedAt: now,
          bureauFetchedNote: `NTC: ${out.serviceErrorMessage ?? 'bureau has no matching credit record'}`.slice(0, 500),
        },
      });
      if (out.vendorBody != null) {
        await this.persistBureauSnapshot({
          customerId: row.customerId,
          customerUuid: row.customer?.uuid,
          leadId,
          vendorBody: out.vendorBody,
          httpStatus: out.httpStatus,
          dummyFetched: out.dummyPayload,
          vendorKind: out.vendorKind,
        });
      }
      this.logger.warn(
        `Bureau soft-pull NTC (leadId=${leadId}): ${out.serviceErrorMessage ?? 'authentication required / no bureau record'}`,
      );
      return 'ntc';
    }

    const bureauSucceeded =
      out.httpStatus === 200 && out.vendorBody != null && isTenacioBureauSuccessPayload(out.vendorBody);

    if (bureauSucceeded) {
      await this.leads.updateLeadDetail({
        where: { leadId },
        data: {
          bureauFetched: BUREAU_FETCHED.SUCCESS,
          bureauFetchedAt: now,
          bureauFetchedNote: null,
        },
      });
      await this.persistBureauSnapshot({
        customerId: row.customerId,
        customerUuid: row.customer?.uuid,
        leadId,
        vendorBody: out.vendorBody,
        httpStatus: out.httpStatus,
        dummyFetched: out.dummyPayload,
        vendorKind: out.vendorKind,
      });
      const offerResult = await this.postBureauOffer.runAfterSuccessfulBureauFetch({
        leadId,
        customerId: row.customerId,
        leadUuid: row.uuid,
      });
      if (!offerResult.ok) {
        return 'post_bre_failed';
      }
      return 'success';
    }

    const envelopeNote = tenacioBureauFailureNote(out.vendorBody, out.httpStatus);
    if (out.httpStatus === 200 && out.vendorBody != null) {
      const envelope = parseTenacioBureauEnvelope(out.vendorBody);
      if (isTenacioBureauClientError(envelope.serviceStatusCode)) {
        const leadNote = (envelope.serviceErrorMessage ?? 'Bureau identity verification failed').slice(0, 256);
        const bureauNote = envelopeNote.slice(0, 500);
        await this.leads.updateLeadDetail({
          where: { leadId },
          data: {
            bureauFetched: BUREAU_FETCHED.FAILED,
            bureauFetchedAt: now,
            bureauFetchedNote: bureauNote,
          },
        });
        await this.rejectLead(leadId, leadNote, REJECTION_REASON.BUREAU_IDENTITY_MISMATCH);
        this.logger.warn(
          `Bureau soft-pull client error (leadId=${leadId.toString()}): service=${envelope.serviceStatusCode} ${leadNote}`,
        );
        return 'bureau_identity_failed';
      }
    }

    const note = envelopeNote.includes('http=')
      ? envelopeNote
      : `http=${out.httpStatus ?? 'n/a'} err=${out.error?.message ?? 'vendor'}`.slice(0, 500);
    await this.leads.updateLeadDetail({
      where: { leadId },
      data: {
        bureauFetched: BUREAU_FETCHED.FAILED,
        bureauFetchedAt: now,
        bureauFetchedNote: note,
      },
    });
    this.logger.warn(
      `Bureau soft-pull HTTP/vendor issue (leadId=${leadId}): http=${out.httpStatus ?? 'n/a'} transport=${out.error?.message ?? 'none'}`,
    );
    return 'failed';
  }

  /**
   * Attach the latest `bureau_report` for this `customer_id` onto the new lead
   * when it is still inside the days limit (repaid recurring or rejected reapply).
   * Does not insert a new bureau_report row. Then runs post-BRE.
   * Returns null when the vendor must be called (first-time, stale, missing, or attach failed).
   */
  private async tryReusePriorBureauReport(params: {
    leadId: bigint;
    customerId: bigint;
    customerUuid: string | null | undefined;
    leadUuid: string;
  }): Promise<BureauSoftPullOutcome | null> {
    const daysLimit = await this.settings.getBureauFetchDaysLimit();
    const prior = await this.bureauReports.findLatestForCustomer(params.customerId);
    if (
      prior == null ||
      !canReusePriorBureauReport({
        daysLimit,
        priorCreatedAt: prior.createdAt,
        priorPayload: prior.rawPayload,
      })
    ) {
      this.logger.debug(
        `Bureau reuse skipped (leadId=${params.leadId.toString()}): ` +
          `daysLimit=${daysLimit} prior=${prior?.createdAt.toISOString() ?? 'none'}`,
      );
      return null;
    }

    await this.leads.updateLeadDetail({
      where: { leadId: params.leadId },
      data: {
        bureauReportId: prior.id,
        bureauFetched: BUREAU_FETCHED.SUCCESS,
        bureauFetchedAt: new Date(),
        bureauFetchedNote: `Reused prior bureau report (${prior.createdAt.toISOString().slice(0, 10)}; ${daysLimit}d limit)`.slice(
          0,
          500,
        ),
      },
    });
    this.logger.debug(
      `Bureau soft-pull reused prior report (leadId=${params.leadId.toString()} customerId=${params.customerId.toString()} reportId=${prior.id.toString()} fetchedAt=${prior.createdAt.toISOString()} daysLimit=${daysLimit})`,
    );

    const postBreRejected = await this.applyPostBureauOffer({
      leadId: params.leadId,
      customerId: params.customerId,
      leadUuid: params.leadUuid,
    });
    return postBreRejected ? 'post_bre_failed' : 'success';
  }

  private async persistBureauSnapshot(params: {
    customerId: bigint;
    customerUuid: string | null | undefined;
    leadId: bigint;
    vendorBody: unknown;
    httpStatus: number | null;
    dummyFetched: boolean;
    vendorKind?: CibilVendorKind | null;
  }): Promise<boolean> {
    try {
      const parsed = parseTenacioBureauVendorBody(params.vendorBody);
      const created = await this.bureauReports.createFromVendorSnapshot({
        customerId: params.customerId,
        leadId: params.leadId,
        vendorBody: params.vendorBody,
        parsed,
        httpStatus: params.httpStatus,
        dummyFetched: params.dummyFetched,
        vendorKind: params.vendorKind,
      });
      if (params.customerUuid) {
        try {
          await this.bureauReportPdf.generateAndAttachForReport({
            bureauReportId: created.id,
            customerUuid: params.customerUuid,
            bureauReportUuid: created.uuid,
            vendorBody: params.vendorBody,
          });
        } catch (err) {
          this.logger.warn(
            `Bureau report PDF not attached (leadId=${params.leadId.toString()}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      return true;
    } catch (err) {
      this.logger.warn(
        `BureauReport row not saved (leadId=${params.leadId.toString()}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private buildIncomeFields(dto: VerifyPanDto): {
    netMonthlyIncome?: Prisma.Decimal | null;
    annualTurnover?: Prisma.Decimal | null;
    annualProfit?: Prisma.Decimal | null;
  } {
    const fieldMap = {
      monthlyIncome: 'netMonthlyIncome',
      annualTurnover: 'annualTurnover',
      annualProfit: 'annualProfit',
    } as const;

    type IncomeFieldKey = keyof typeof fieldMap;

    const incomeFields = Object.fromEntries(
      (Object.entries(fieldMap) as Array<[IncomeFieldKey, string]>)
        .filter(([dtoKey]) => dto[dtoKey] !== undefined)
        .map(([dtoKey, dbKey]) => [dbKey, parseOptionalInrAmount(dto[dtoKey])]),
    );

    return incomeFields;
  }

  private buildPanRejectLeadNote(dto: VerifyPanDto, verification: PanVerificationResult): string {
    const occ = dto.occupation;
    const gen = dto.gender;
    const category = verification.category ? ` category=${verification.category}` : '';
    return `PAN not verified: panStatus=${verification.panStatus ?? 'n/a'} nameMatch=${verification.nameMatch} dobMatch=${verification.dobMatch}${category} | occ=${occ} | gender=${gen}`.slice(0, 256);
  }

  /** Returns `true` when post-BRE rejects the lead (e.g. new-to-credit). */
  private async applyPostBureauOffer(params: {
    leadId: bigint;
    customerId: bigint;
    leadUuid: string;
  }): Promise<boolean> {
    const offerResult = await this.postBureauOffer.runAfterSuccessfulBureauFetch(params);
    return !offerResult.ok;
  }

  private async rejectLead(leadId: bigint, note: string, rejectionReasonCode?: string | null) {
    const [rejected, reason] = await Promise.all([
      this.prisma.client.leadStatus.findFirst({
        where: { name: LEAD_STATUS.REJECTED, isActive: true },
        select: { id: true },
      }),
      rejectionReasonCode
        ? (this.prisma.client as any).rejectionReason.findFirst({
            where: { name: rejectionReasonCode, isActive: true },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);
    if (!rejected) {
      this.logger.warn('LeadStatus REJECTED not found in DB — skipping lead rejection.');
      return;
    }
    await this.leads.updateLead({
      where: { id: leadId },
      data: {
        leadStatusId: rejected.id,
        leadStatusNote: note.slice(0, 256),
        ...(reason ? { rejectionReasonId: reason.id } : {}),
      },
    });
  }

  private async updatePanStatus(
    leadId: bigint,
    status: number,
    note?: string | null,
    panCardName?: string | null,
  ) {
    const vendorWasContacted =
      status === PAN_VERIFIED.VERIFIED ||
      status === PAN_VERIFIED.NOT_VERIFIED ||
      status === PAN_VERIFIED.API_FAILURE;

    if (vendorWasContacted) {
      await this.leads.updateLead({
        where: { id: leadId },
        data: {
          leadStatusNote:
            status === PAN_VERIFIED.VERIFIED
              ? null
              : note?.trim()
                ? note.trim().slice(0, 256)
                : null,
        },
      });
    }

    const [detailRow, leadRow] = await Promise.all([
      this.leads.updateLeadDetail({
        where: { leadId },
        data: {
          panVerified: status,
          panVerifiedAt: vendorWasContacted ? new Date() : null,
          ...(panCardName ? { panCardName } : {}),
        },
        select: leadDetailPanSelect,
      }),
      this.leads.findUniqueLead({
        where: { id: leadId },
        select: { leadStatusNote: true },
      }),
    ]);

    return {
      ...(detailRow as LeadPanVerificationRow),
      leadStatusNote: (leadRow as { leadStatusNote: string | null } | null)?.leadStatusNote ?? null,
    };
  }

  private buildResult(
    detail: LeadDetailBreRow,
    leadPan: LeadPanVerificationRow & { leadStatusNote?: string | null },
    verification: {
      panVerifiedStatus: number;
      nameMatch: boolean;
      dobMatch: boolean;
      panStatus: string | null;
      category: string | null;
    },
  ): VerifyPanResult {
    return {
      success: true,
      panVerified: isPanVerifiedFromDb(leadPan.panVerified),
      panVerifiedStatus: verification.panVerifiedStatus,
      nameMatch: verification.nameMatch,
      dobMatch: verification.dobMatch,
      panStatus: verification.panStatus,
      category: verification.category,
      leadDetail: {
        uuid: detail.uuid,
        panNumber: leadPan.panNumber,
        fullName: detail.fullName,
        dateOfBirth: detail.dateOfBirth ? toIsoDateOnly(detail.dateOfBirth) : null,
        panVerified: isPanVerifiedFromDb(leadPan.panVerified),
        panVerifiedAt: leadPan.panVerifiedAt?.toISOString() ?? null,
        leadStatusNote: leadPan.leadStatusNote ?? null,
      },
    };
  }

  private async loadPanValidationMaxAttempts(): Promise<number> {
    const row = await this.prisma.client.setting.findFirst({
      where: { key: SettingKey.PAN_VALIDATION_ATTEMPTS.key, isActive: true },
      select: { value: true },
    });
    const n = row ? Number.parseInt(row.value.trim(), 10) : NaN;
    return Number.isFinite(n) && n > 0 ? n : Number.parseInt(SettingKey.PAN_VALIDATION_ATTEMPTS.default, 10);
  }
}
