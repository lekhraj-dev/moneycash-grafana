import { Injectable, NotFoundException } from '@nestjs/common';
import { PAN_VERIFIED } from '../../../common/constants/pan-verification.constants';
import { toRejectionReasonDto } from '../../../common/constants/rejection-reason.constants';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';

function displayName(name: string, custom: string | null): string {
  return (custom?.trim() || name).trim();
}

function panVerifiedStatusLabel(code: number): string {
  switch (code) {
    case PAN_VERIFIED.NOT_CHECKED:
      return 'Not checked';
    case PAN_VERIFIED.VERIFIED:
      return 'Verified';
    case PAN_VERIFIED.NOT_VERIFIED:
      return 'Not verified';
    case PAN_VERIFIED.API_FAILURE:
      return 'API failure';
    case PAN_VERIFIED.API_DISABLED:
      return 'Disabled';
    default:
      return `Unknown (${code})`;
  }
}

function applicationKycStatusLabel(code: number): string {
  switch (code) {
    case 0:
      return 'Not done';
    case 1:
      return 'Completed';
    case 2:
      return 'Failed';
    case 3:
      return 'Technical issue';
    default:
      return `Unknown (${code})`;
  }
}

@Injectable()
export class LosCustomerService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every customer with their latest lead and lead/application counts.
   *
   * Runs as flat queries joined in memory. The previous single `findMany` with a nested
   * latest-lead include and `_count` ran three correlated subqueries per customer
   * (~14 s p50 in production).
   */
  async listCustomers() {
    const [customers, leads, applicationCounts, leadStatuses] = await Promise.all([
      this.prisma.read.customer.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          uuid: true,
          mobileNumber: true,
          isBlacklisted: true,
          kycVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.read.lead.findMany({
        relationLoadStrategy: 'join',
        select: {
          id: true,
          customerId: true,
          createdAt: true,
          leadStatusId: true,
          leadDetail: { select: { fullName: true } },
        },
      }),
      this.prisma.read.application.groupBy({ by: ['customerId'], _count: { _all: true } }),
      this.prisma.read.leadStatus.findMany({ select: { id: true, name: true, displayName: true } }),
    ]);

    const statusById = new Map(leadStatuses.map((status) => [status.id, status]));
    const applicationCountByCustomer = new Map(
      applicationCounts.map((row) => [row.customerId.toString(), row._count._all]),
    );
    const leadCountByCustomer = new Map<string, number>();
    const latestLeadByCustomer = new Map<string, (typeof leads)[number]>();
    for (const lead of leads) {
      const key = lead.customerId.toString();
      leadCountByCustomer.set(key, (leadCountByCustomer.get(key) ?? 0) + 1);
      const current = latestLeadByCustomer.get(key);
      if (
        !current ||
        lead.createdAt > current.createdAt ||
        (lead.createdAt.getTime() === current.createdAt.getTime() && lead.id > current.id)
      ) {
        latestLeadByCustomer.set(key, lead);
      }
    }

    return customers.map((customer) => {
      const key = customer.id.toString();
      const latest = latestLeadByCustomer.get(key) ?? null;
      const latestLead = latest
        ? { leadDetail: latest.leadDetail, leadStatus: statusById.get(latest.leadStatusId)! }
        : null;
      return {
        uuid: customer.uuid,
        mobileNumber: customer.mobileNumber,
        fullName: formatLosPersonName(latestLead?.leadDetail?.fullName),
        isBlacklisted: customer.isBlacklisted,
        kycVerifiedAt: customer.kycVerifiedAt?.toISOString() ?? null,
        leadCount: leadCountByCustomer.get(key) ?? 0,
        applicationCount: applicationCountByCustomer.get(key) ?? 0,
        latestLeadStatusCode: latestLead?.leadStatus.name ?? null,
        latestLeadStatusLabel: latestLead
          ? displayName(latestLead.leadStatus.name, latestLead.leadStatus.displayName)
          : null,
        createdAt: customer.createdAt.toISOString(),
        updatedAt: customer.updatedAt.toISOString(),
      };
    });
  }

  async getCustomerDetails(customerUuid: string) {
    const customer = await this.prisma.read.customer.findUnique({
      where: { uuid: customerUuid },
      include: {
        leads: {
          include: {
            leadStatus: { select: { name: true, displayName: true } },
            rejectionReason: { select: { name: true } },
            source: { select: { name: true, type: true } },
            leadDetail: {
              include: {
                city: { select: { name: true, state: { select: { name: true, code: true } } } },
                gender: { select: { name: true } },
                occupation: { select: { name: true } },
              },
            },
            _count: { select: { applications: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        applications: {
          include: {
            lead: { select: { uuid: true } },
            applicationStatus: { select: { name: true, displayName: true } },
            details: { select: { selectedLoanAmount: true, expectedRepaymentDays: true, emailId: true } },
            kyc: { select: { kycStatus: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    const profileLead = customer.leads.find((lead) => lead.leadDetail != null);
    const detail = profileLead?.leadDetail ?? null;

    return {
      uuid: customer.uuid,
      mobileNumber: customer.mobileNumber,
      isBlacklisted: customer.isBlacklisted,
      kycVerifiedAt: customer.kycVerifiedAt?.toISOString() ?? null,
      createdAt: customer.createdAt.toISOString(),
      updatedAt: customer.updatedAt.toISOString(),
      profile: detail
        ? {
            fullName: formatLosPersonName(detail.fullName),
            dateOfBirth: detail.dateOfBirth ? detail.dateOfBirth.toISOString().slice(0, 10) : null,
            panNumber: detail.panNumber ?? null,
            pincode: detail.pincode,
            addressLine1: detail.addressLine1,
            addressLine2: detail.addressLine2,
            emailId: detail.emailId?.trim() || null,
            city: detail.city?.name ?? null,
            state: detail.city?.state?.name ?? null,
            stateCode: detail.city?.state?.code ?? null,
            gender: detail.gender?.name ?? null,
            occupation: detail.occupation?.name ?? null,
            netMonthlyIncome: detail.netMonthlyIncome?.toString() ?? null,
            annualTurnover: detail.annualTurnover?.toString() ?? null,
            annualProfit: detail.annualProfit?.toString() ?? null,
            cibilConsentAt: detail.cibilConsentAt?.toISOString() ?? null,
          }
        : null,
      leads: customer.leads.map((lead) => ({
        uuid: lead.uuid,
        statusCode: lead.leadStatus.name,
        statusLabel: displayName(lead.leadStatus.name, lead.leadStatus.displayName),
        isActive: lead.isActive,
        rejectionReason: toRejectionReasonDto(lead.rejectionReason),
        leadStatusNote: lead.leadStatusNote?.trim() || null,
        sourceName: lead.source?.name ?? null,
        sourceType: lead.source?.type ?? null,
        panVerified: lead.leadDetail?.panVerified ?? 0,
        panVerifiedLabel: panVerifiedStatusLabel(lead.leadDetail?.panVerified ?? 0),
        bureauFetched: lead.leadDetail?.bureauFetched ?? 0,
        applicationCount: lead._count.applications,
        createdAt: lead.createdAt.toISOString(),
        updatedAt: lead.updatedAt.toISOString(),
      })),
      applications: customer.applications.map((application) => ({
        uuid: application.uuid,
        applicationNumber: application.applicationNumber,
        leadUuid: application.lead.uuid,
        email: application.details?.emailId ?? null,
        statusCode: application.applicationStatus.name,
        statusLabel: displayName(application.applicationStatus.name, application.applicationStatus.displayName),
        loanAmount: application.details?.selectedLoanAmount?.toString() ?? null,
        loanTenure: application.details?.expectedRepaymentDays ?? null,
        kycStatus: application.kyc?.kycStatus ?? 0,
        kycStatusLabel: applicationKycStatusLabel(application.kyc?.kycStatus ?? 0),
        createdAt: application.createdAt.toISOString(),
        updatedAt: application.updatedAt.toISOString(),
      })),
    };
  }
}
