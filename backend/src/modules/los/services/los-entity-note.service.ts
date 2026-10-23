import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EntityNoteType, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

type JourneyIds = {
  leadId: bigint | null;
  applicationIds: bigint[];
  loanAccountIds: bigint[];
  /** UUID map for each resolved entity id so list responses can include entityUuid. */
  uuidByKey: Map<string, string>;
};

type NoteListItem = {
  uuid: string;
  entityType: EntityNoteType;
  entityUuid: string;
  note: string;
  createdAt: string;
  createdBy: { id: string; fullName: string; email: string };
};

@Injectable()
export class LosEntityNoteService {
  constructor(private readonly prisma: PrismaService) {}

  async listForLead(leadUuid: string) {
    const journey = await this.resolveFromLeadUuid(leadUuid);
    return { items: await this.listForJourney(journey) };
  }

  async listForApplication(applicationUuid: string) {
    const journey = await this.resolveFromApplicationUuid(applicationUuid);
    return { items: await this.listForJourney(journey) };
  }

  async listForLoan(loanUuid: string) {
    const journey = await this.resolveFromLoanUuid(loanUuid);
    return { items: await this.listForJourney(journey) };
  }

  async createForLead(leadUuid: string, note: string, userId: string) {
    const lead = await this.prisma.read.lead.findUnique({
      where: { uuid: leadUuid },
      select: { id: true, uuid: true },
    });
    if (!lead) throw new NotFoundException('Lead not found.');
    return this.createNote(EntityNoteType.LEAD, lead.id, lead.uuid, note, userId);
  }

  async createForApplication(applicationUuid: string, note: string, userId: string) {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: { id: true, uuid: true },
    });
    if (!application) throw new NotFoundException('Application not found.');
    return this.createNote(EntityNoteType.APPLICATION, application.id, application.uuid, note, userId);
  }

  async createForLoan(loanUuid: string, note: string, userId: string) {
    const loan = await this.prisma.read.loanAccount.findUnique({
      where: { uuid: loanUuid },
      select: { id: true, uuid: true },
    });
    if (!loan) throw new NotFoundException('Loan not found.');
    return this.createNote(EntityNoteType.LOAN, loan.id, loan.uuid, note, userId);
  }

  private async createNote(
    entityType: EntityNoteType,
    entityId: bigint,
    entityUuid: string,
    rawNote: string,
    userId: string,
  ): Promise<NoteListItem> {
    const note = rawNote.trim();
    if (!note) {
      throw new BadRequestException('Note cannot be empty.');
    }
    if (note.length > 2000) {
      throw new BadRequestException('Note cannot exceed 2000 characters.');
    }

    let createdByUserId: bigint;
    try {
      createdByUserId = BigInt(userId);
    } catch {
      throw new BadRequestException('Invalid LOS user.');
    }

    const author = await this.prisma.read.user.findUnique({
      where: { id: createdByUserId },
      select: { id: true, fullName: true, email: true },
    });
    if (!author) throw new BadRequestException('Invalid LOS user.');

    const row = await this.prisma.client.entityNote.create({
      data: {
        entityType,
        entityId,
        note,
        createdByUserId,
      },
      select: {
        uuid: true,
        entityType: true,
        note: true,
        createdAt: true,
      },
    });

    return {
      uuid: row.uuid,
      entityType: row.entityType,
      entityUuid,
      note: row.note,
      createdAt: row.createdAt.toISOString(),
      createdBy: {
        id: author.id.toString(),
        fullName: author.fullName,
        email: author.email,
      },
    };
  }

  private async listForJourney(journey: JourneyIds): Promise<NoteListItem[]> {
    const or: Prisma.EntityNoteWhereInput[] = [];
    if (journey.leadId != null) {
      or.push({ entityType: EntityNoteType.LEAD, entityId: journey.leadId });
    }
    for (const applicationId of journey.applicationIds) {
      or.push({ entityType: EntityNoteType.APPLICATION, entityId: applicationId });
    }
    for (const loanAccountId of journey.loanAccountIds) {
      or.push({ entityType: EntityNoteType.LOAN, entityId: loanAccountId });
    }

    if (or.length === 0) {
      return [];
    }

    const rows = await this.prisma.read.entityNote.findMany({
      where: { OR: or },
      orderBy: { createdAt: 'desc' },
      select: {
        uuid: true,
        entityType: true,
        entityId: true,
        note: true,
        createdAt: true,
        createdBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });

    return rows.map((row) => {
      const entityUuid = journey.uuidByKey.get(`${row.entityType}:${row.entityId.toString()}`) ?? '';
      return {
        uuid: row.uuid,
        entityType: row.entityType,
        entityUuid,
        note: row.note,
        createdAt: row.createdAt.toISOString(),
        createdBy: {
          id: row.createdBy.id.toString(),
          fullName: row.createdBy.fullName,
          email: row.createdBy.email,
        },
      };
    });
  }

  private async resolveFromLeadUuid(leadUuid: string): Promise<JourneyIds> {
    const lead = await this.prisma.read.lead.findUnique({
      where: { uuid: leadUuid },
      select: {
        id: true,
        uuid: true,
        applications: {
          select: {
            id: true,
            uuid: true,
            loanAccount: { select: { id: true, uuid: true } },
          },
        },
      },
    });
    if (!lead) throw new NotFoundException('Lead not found.');

    const uuidByKey = new Map<string, string>();
    uuidByKey.set(`${EntityNoteType.LEAD}:${lead.id.toString()}`, lead.uuid);

    const applicationIds: bigint[] = [];
    const loanAccountIds: bigint[] = [];
    for (const application of lead.applications) {
      applicationIds.push(application.id);
      uuidByKey.set(`${EntityNoteType.APPLICATION}:${application.id.toString()}`, application.uuid);
      if (application.loanAccount) {
        loanAccountIds.push(application.loanAccount.id);
        uuidByKey.set(
          `${EntityNoteType.LOAN}:${application.loanAccount.id.toString()}`,
          application.loanAccount.uuid,
        );
      }
    }

    return { leadId: lead.id, applicationIds, loanAccountIds, uuidByKey };
  }

  private async resolveFromApplicationUuid(applicationUuid: string): Promise<JourneyIds> {
    const application = await this.prisma.read.application.findUnique({
      where: { uuid: applicationUuid },
      select: {
        id: true,
        uuid: true,
        lead: { select: { id: true, uuid: true } },
        loanAccount: { select: { id: true, uuid: true } },
      },
    });
    if (!application) throw new NotFoundException('Application not found.');

    const uuidByKey = new Map<string, string>();
    uuidByKey.set(`${EntityNoteType.LEAD}:${application.lead.id.toString()}`, application.lead.uuid);
    uuidByKey.set(
      `${EntityNoteType.APPLICATION}:${application.id.toString()}`,
      application.uuid,
    );

    const loanAccountIds: bigint[] = [];
    if (application.loanAccount) {
      loanAccountIds.push(application.loanAccount.id);
      uuidByKey.set(
        `${EntityNoteType.LOAN}:${application.loanAccount.id.toString()}`,
        application.loanAccount.uuid,
      );
    }

    return {
      leadId: application.lead.id,
      applicationIds: [application.id],
      loanAccountIds,
      uuidByKey,
    };
  }

  private async resolveFromLoanUuid(loanUuid: string): Promise<JourneyIds> {
    const loan = await this.prisma.read.loanAccount.findUnique({
      where: { uuid: loanUuid },
      select: {
        id: true,
        uuid: true,
        application: {
          select: {
            id: true,
            uuid: true,
            lead: { select: { id: true, uuid: true } },
          },
        },
      },
    });
    if (!loan) throw new NotFoundException('Loan not found.');

    const uuidByKey = new Map<string, string>();
    uuidByKey.set(
      `${EntityNoteType.LEAD}:${loan.application.lead.id.toString()}`,
      loan.application.lead.uuid,
    );
    uuidByKey.set(
      `${EntityNoteType.APPLICATION}:${loan.application.id.toString()}`,
      loan.application.uuid,
    );
    uuidByKey.set(`${EntityNoteType.LOAN}:${loan.id.toString()}`, loan.uuid);

    return {
      leadId: loan.application.lead.id,
      applicationIds: [loan.application.id],
      loanAccountIds: [loan.id],
      uuidByKey,
    };
  }
}
