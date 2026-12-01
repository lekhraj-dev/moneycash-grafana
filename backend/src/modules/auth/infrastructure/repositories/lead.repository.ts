import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { LEAD_STATUS } from '../../../../common/constants/lead.constants';
import { REPAID_LOAN_ACCOUNT_WHERE } from '../../../../common/constants/loan.constants';
import { generateLeadNumber } from '../../../../common/loan/application-number.util';
import {
  LEAD_NUMBER_CREATE_ATTEMPTS,
  isLeadNumberUniqueConflict,
  withLeadNumberConflictRetry,
} from '../../../../common/loan/lead-number-conflict.util';
import { resolveCustomerTypeForNewLead } from '../../../../common/loan/customer-recurring-status.util';
import { CustomerTypeService } from '../../../../common/customer-type/customer-type.service';
import { PrismaService } from '../../../../prisma/prisma.service';
import type { DbClient } from './db.client';

@Injectable()
export class LeadRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
  ) {}

  private db(tx?: DbClient) {
    return tx ?? this.prisma.client;
  }

  /** Prisma `lead_detail.upsert` — caller supplies full args (no business logic here). */
  upsertLeadDetail(args: any, tx?: DbClient) {
    return this.db(tx).leadDetail.upsert(args);
  }

  /** Prisma `lead_detail.update` — caller supplies full args. */
  updateLeadDetail(args: any, tx?: DbClient) {
    return this.db(tx).leadDetail.update(args);
  }

  /** Prisma `lead.update` — caller supplies full args. */
  updateLead(args: any, tx?: DbClient) {
    return (this.db(tx) as any).lead.update(args);
  }

  /** Prisma `lead.findUnique` — caller supplies full args. */
  findUniqueLead(args: any, tx?: DbClient) {
    return (this.db(tx) as any).lead.findUnique(args);
  }

  /**
   * Active lead for `/me` and the customer journey.
   * Default MySQL includes compile to correlated `JSON_OBJECT` subqueries with `LIMIT ?`.
   * The optimizer will not use `lead_detail.lead_id` for that shape and scans the table
   * on every session load. `join` keeps the same result and uses the unique index.
   */
  findActiveByCustomerId(customerId: bigint, tx?: DbClient) {
    return this.db(tx).lead.findFirst({
      where: { customerId, isActive: true },
      orderBy: { createdAt: 'desc' },
      relationLoadStrategy: 'join',
      include: {
        leadStatus: { select: { name: true } },
        leadDetail: {
          include: {
            gender: { select: { key: true, name: true } },
            occupation: { select: { key: true, name: true } },
            city: { select: { name: true, state: { select: { code: true } } } },
          },
        },
      },
    });
  }

  /**
   * Status-only active lead for OTP verify. The login transaction only needs
   * id, uuid, updatedAt, and status — not the lead-detail graph `/me` loads.
   */
  findActiveSummaryByCustomerId(customerId: bigint, tx?: DbClient) {
    return this.db(tx).lead.findFirst({
      where: { customerId, isActive: true },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        uuid: true,
        updatedAt: true,
        leadStatus: { select: { name: true } },
      },
    });
  }

  /**
   * Active lead id only. Aadhaar XML download and DigiLocker only need the id;
   * the full include compiles to a correlated `lead_detail` subquery that scans.
   */
  findActiveIdByCustomerId(customerId: bigint, tx?: DbClient) {
    return this.db(tx).lead.findFirst({
      where: { customerId, isActive: true },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
  }

  /**
   * Name, date of birth, and gender for Aadhaar OTP matching.
   * Two indexed lookups, so Prisma never builds the full `lead_detail` JSON subquery.
   */
  async findActiveAadhaarMatchByCustomerId(customerId: bigint, tx?: DbClient) {
    const lead = await this.findActiveIdByCustomerId(customerId, tx);
    if (!lead) return null;
    const leadDetail = await this.db(tx).leadDetail.findUnique({
      where: { leadId: lead.id },
      select: {
        fullName: true,
        dateOfBirth: true,
        gender: { select: { key: true, name: true } },
      },
    });
    return { id: lead.id, leadDetail };
  }

  async createForCustomer(
    params: { customerId: bigint; leadStatusId: number },
    tx?: DbClient
  ) {
    const customerTypeId = await this.customerTypeService.getIdByKey(
      await resolveCustomerTypeForNewLead(this.db(tx), params.customerId),
    );
    const createOnce = () =>
      this.db(tx).lead.create({
        data: {
          customerId: params.customerId,
          customerTypeId,
          leadStatusId: params.leadStatusId,
          leadNumber: generateLeadNumber(),
        },
        // Login runs this inside a 5s transaction. Including leadDetail compiles to the
        // correlated subquery that scans `lead_detail` and expires that transaction.
        select: {
          id: true,
          uuid: true,
          updatedAt: true,
          leadStatus: { select: { name: true } },
        },
      });

    // Inside an interactive transaction a failed create poisons `tx`, so callers
    // must retry the whole `$transaction`. Outside a tx we can retry here.
    if (tx) {
      return createOnce();
    }

    try {
      return await withLeadNumberConflictRetry(createOnce, LEAD_NUMBER_CREATE_ATTEMPTS);
    } catch (err) {
      if (isLeadNumberUniqueConflict(err)) {
        throw err instanceof Error
          ? err
          : new InternalServerErrorException('Failed to allocate a unique lead id.');
      }
      throw err;
    }
  }

  /**
   * After verified email is persisted (OTP or Google), set lead to IN_PROGRESS.
   * No-op when the lead is already CONVERTED.
   */
  async applyInProgressAfterEmailVerified(
    lead: { id: bigint; leadStatus: { name: string } },
    tx?: DbClient
  ) {
    if (lead.leadStatus.name === LEAD_STATUS.CONVERTED) {
      return;
    }
    const inProgress = await this.db(tx).leadStatus.findFirst({
      where: { name: LEAD_STATUS.IN_PROGRESS, isActive: true },
    });
    if (!inProgress) {
      throw new InternalServerErrorException('Lead status IN_PROGRESS is missing. Run database seeds.');
    }
    return this.db(tx).lead.update({
      where: { id: lead.id },
      data: { leadStatusId: inProgress.id },
    });
  }

  /**
   * Count REJECTED or BLACKLISTED leads (active or not) for this customer
   * whose updatedAt falls within the given lookback window.
   */
  countRecentRejections(customerId: bigint, sinceDate: Date, tx?: DbClient) {
    return this.db(tx).lead.count({
      where: {
        customerId,
        leadStatus: { name: { in: [LEAD_STATUS.REJECTED, LEAD_STATUS.BLACKLISTED] } },
        updatedAt: { gte: sinceDate },
      },
    });
  }

  async shouldBlackListCustomer(
    customerId: bigint,
    blacklistRejectionThreshold: number,
    tx?: DbClient,
  ): Promise<boolean> {
    const recentLeads = await this.db(tx).lead.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: blacklistRejectionThreshold,
      include: { leadStatus: { select: { name: true } } },
    });

    if (recentLeads.length < blacklistRejectionThreshold) return false;

    return recentLeads.every(l => l.leadStatus.name === LEAD_STATUS.REJECTED);
  }

  deactivate(leadId: bigint, tx?: DbClient) {
    return this.db(tx).lead.update({
      where: { id: leadId },
      data: { isActive: false },
    });
  }

  reactivate(leadId: bigint, tx?: DbClient) {
    return this.db(tx).lead.update({
      where: { id: leadId },
      data: { isActive: true },
    });
  }

  findActiveSummaryForCustomer(customerId: bigint, tx?: DbClient) {
    return this.db(tx).lead.findFirst({
      where: { customerId, isActive: true },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        uuid: true,
        leadDetail: { select: { panNumber: true, fullName: true } },
      },
    });
  }

  /**
   * Prior lead_detail for a recurring customer only: a loan was disbursed and
   * repaid successfully (CLOSED or SETTLED). Written-off, rejected, or unfinished apps do not count.
   *
   * The loan row and the detail are separate lookups. Nesting `leadDetail` on the loan
   * query compiles to a `JSON_OBJECT` subquery over `lead_detail`, and `POST /api/auth/verify-pan`
   * was spending about 1.7s on that scan.
   */
  async findLatestPriorLeadDetailForCustomer(customerId: bigint, excludeLeadId: bigint, tx?: DbClient) {
    const include = {
      gender: { select: { key: true, name: true } },
      occupation: { select: { key: true, name: true } },
      city: { select: { name: true, state: { select: { code: true } } } },
    } as const;

    const repaid = await this.db(tx).loanAccount.findFirst({
      where: {
        customerId,
        ...REPAID_LOAN_ACCOUNT_WHERE,
        application: { leadId: { not: excludeLeadId } },
      },
      orderBy: { closedAt: 'desc' },
      select: { application: { select: { leadId: true } } },
    });

    const priorLeadId = repaid?.application?.leadId;
    if (priorLeadId == null) return null;

    const detail = await this.db(tx).leadDetail.findUnique({
      where: { leadId: priorLeadId },
      relationLoadStrategy: 'join',
      include,
    });
    return detail?.fullName?.trim() ? detail : null;
  }

  findByUuidForCustomer(uuid: string, customerId: bigint, tx?: DbClient) {
    return this.db(tx).lead.findFirst({
      where: { uuid, customerId, isActive: true },
      select: {
        id: true,
        uuid: true,
        leadDetail: { select: { panNumber: true, fullName: true } },
      },
    });
  }

}
