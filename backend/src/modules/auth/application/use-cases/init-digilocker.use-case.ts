import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { resolveDigilockerRedirectUrl } from '../../../../common/vendor/digilocker-redirect.util';
import {
  extractDigilockerLoginUrl,
  extractDigilockerSessionToken,
} from '../../../../common/vendor/digilocker-response.util';
import {
  DigilockerSessionStore,
  type DigilockerStoredSession,
  type DigilockerVendorKind,
} from '../../../../common/kyc/digilocker-session.store';
import { DigilockerFetchService } from '../../../../common/vendor/digilocker-fetch.service';
import { KycDigilockerDownloadFailureService } from '../../../../common/kyc/kyc-digilocker-download-failure.service';
import { assertApplicationKycNotCompleted } from '../../../../common/kyc/application-kyc-guard.util';
import { assertActiveApplicationLoanDocumentsAccepted } from '../../../../common/loan-documents/application-loan-documents-guard.util';
import { PrismaService } from '../../../../prisma/prisma.service';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';
import { LeadRepository } from '../../infrastructure/repositories/lead.repository';
import { ApplicationRepository } from '../../infrastructure/repositories/application.repository';
import type { InitDigilockerDto } from '../dto/init-digilocker.dto';

export type InitDigilockerResult = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendor: unknown;
  /** Parsed from vendor JSON when present — send the user here to complete DigiLocker login. */
  digilockerLoginUrl: string | null;
  /** Parsed from vendor JSON when present — use with POST /auth/digilocker/download-aadhaar. */
  sessionToken: string | null;
  /** Active DigiLocker vendor (`Surepass` | `Tenacio`) from `vendor_api_config`. */
  vendorName?: string | null;
  /** True when a still-live session was returned and no vendor call (or charge) was made. */
  reused?: boolean;
};

/** Vendor sessions are short-lived; stay under Digitap's default URL expiry. */
export const DIGILOCKER_SESSION_REUSE_MAX_AGE_MS = 10 * 60 * 1000;

function vendorDisplayName(kind: DigilockerVendorKind | null | undefined): string | null {
  if (!kind) return null;
  return kind === 'surepass' ? 'Surepass' : kind === 'credostack' ? 'Credostack' : 'Tenacio';
}

function isReusableSession(session: DigilockerStoredSession, redirectUrl: string): boolean {
  if (!session.token || !session.loginUrl || !session.vendor) return false;
  if (session.redirectUrl !== redirectUrl) return false;
  if (typeof session.createdAt !== 'number') return false;
  return Date.now() - session.createdAt <= DIGILOCKER_SESSION_REUSE_MAX_AGE_MS;
}

@Injectable()
export class InitDigilockerUseCase {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly leads: LeadRepository,
    private readonly applications: ApplicationRepository,
    private readonly digilockerFetch: DigilockerFetchService,
    private readonly digilockerSession: DigilockerSessionStore,
    private readonly kycDigilockerDownloadFailure: KycDigilockerDownloadFailureService,
    private readonly prisma: PrismaService,
  ) {}

  async execute(req: Request, dto: InitDigilockerDto): Promise<InitDigilockerResult> {
    const session = req.customerSession;
    if (!session) {
      throw new UnauthorizedException('Sign in with mobile OTP before continuing.');
    }

    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      throw new UnauthorizedException('Customer not found.');
    }

    const lead = await this.leads.findActiveIdByCustomerId(customer.id);
    if (!lead) {
      throw new BadRequestException('No active loan application was found for your account.');
    }

    const application = await this.applications.ensureDraftApplicationForLead({
      leadId: lead.id,
      customerId: customer.id,
    });
    const appKyc = await this.prisma.client.applicationKyc.findUnique({
      where: { applicationId: application.id },
      select: { kycStatus: true },
    });
    assertApplicationKycNotCompleted(appKyc?.kycStatus);
    await assertActiveApplicationLoanDocumentsAccepted(this.prisma.client, {
      leadId: lead.id,
      customerId: customer.id,
    });

    const storedSession = await this.digilockerSession.readSession(application.uuid);
    const eligible = await this.kycDigilockerDownloadFailure.isDigilockerFallbackEligible(application.id);
    if (!eligible && !storedSession?.token) {
      throw new BadRequestException(
        'DigiLocker KYC is available only after Aadhaar OTP download fails. Enter your Aadhaar number first.',
      );
    }

    const redirectUrl = resolveDigilockerRedirectUrl(dto.redirectUrl);

    // A live session for this application already holds a paid vendor transaction: hand it
    // back instead of buying another one on every retry / double tap.
    if (!dto.forceNew && storedSession && isReusableSession(storedSession, redirectUrl)) {
      return {
        configured: true,
        ok: true,
        httpStatus: 200,
        vendor: null,
        digilockerLoginUrl: storedSession.loginUrl ?? null,
        sessionToken: storedSession.token,
        vendorName: vendorDisplayName(storedSession.vendor),
        reused: true,
      };
    }

    const out = await this.digilockerFetch.initialize(redirectUrl, lead.id);

    const vendor = out.vendorBody ?? null;
    const sessionToken =
      out.sessionToken ?? extractDigilockerSessionToken(vendor);
    const digilockerLoginUrl = out.digilockerLoginUrl ?? extractDigilockerLoginUrl(vendor);
    if (out.ok && sessionToken) {
      await this.digilockerSession.save(application.uuid, sessionToken, out.vendorKind, {
        loginUrl: digilockerLoginUrl,
        redirectUrl,
      });
    }

    return {
      configured: out.configured,
      skipReason: out.skipReason,
      ok: out.ok,
      httpStatus: out.httpStatus,
      vendor,
      digilockerLoginUrl,
      sessionToken,
      vendorName: vendorDisplayName(out.vendorKind),
    };
  }
}
