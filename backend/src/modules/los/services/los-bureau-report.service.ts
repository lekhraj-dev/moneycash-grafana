import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { PrismaService } from '../../../prisma/prisma.service';
import { formatLosPersonName } from '../format-los-person-name';
import {
  buildCibilAssessmentExportRow,
  CIBIL_ASSESSMENT_EXPORT_HEADERS,
} from '../../../common/cibil/cibil-assessment-export';
import { CUSTOMER_TYPE_KEY } from '../../../common/constants/customer-type.constants';
import { CustomerTypeService } from '../../../common/customer-type/customer-type.service';
import { streamXlsxWorkbook, type SimpleXlsxCell } from '../../../common/xlsx/simple-xlsx';
import {
  parseExportDatetimeRange,
  parseExportNumberRange,
  requireAtLeastOneExportFilter,
} from '../../../common/xlsx/export-row-filter.util';
import { CIBIL_GRADE_SET, type CibilGrade } from '../../../common/cibil/cibil-credit-assessment.engine';
import { highestDpdDaysFromBureauPayload } from '../../../common/cibil/cibil-bureau-rules.parser';
import {
  backfilledHighestDpdByUuid,
  startHighestDpdBackfill,
  storeHighestDpd,
} from '../../../common/cibil/highest-dpd';
import type { ExportBureauReportsQueryDto } from '../los-data.controller';

const EXPORT_BATCH_SIZE = 25;

@Injectable()
export class LosBureauReportService implements OnModuleInit {
  private readonly logger = new Logger(LosBureauReportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerTypeService: CustomerTypeService,
  ) {}

  /** Fills highest DPD on bureau reports pulled before the column existed. */
  onModuleInit(): void {
    void startHighestDpdBackfill(this.prisma.client);
  }

  async listBureauReports() {
    void startHighestDpdBackfill(this.prisma.client);
    const filled = backfilledHighestDpdByUuid();
    const reports = await this.prisma.read.bureauReport.findMany({
      orderBy: { createdAt: 'desc' },
      // Uncapped listing: select only list columns (never `include` the parent row —
      // Prisma would pull `raw_payload` / full CIBIL JSON and stall this endpoint).
      select: {
        uuid: true,
        cibilScore: true,
        highestDpd: true,
        dummyFetched: true,
        createdAt: true,
        customer: { select: { uuid: true, mobileNumber: true } },
        leadDetails: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            fullName: true,
            panNumber: true,
            lead: {
              select: {
                uuid: true,
                leadNumber: true,
                customerType: { select: { customerTypeKey: true, displayName: true } },
                applications: {
                  orderBy: { createdAt: 'desc' },
                  take: 1,
                  select: { uuid: true, applicationNumber: true },
                },
              },
            },
          },
        },
        cibilCreditAssessment: { select: { category: true } },
      },
    });

    return reports.map((row) => {
      const attached = row.leadDetails[0] ?? null;
      const lead = attached?.lead ?? null;
      const customerType = lead?.customerType?.customerTypeKey ?? CUSTOMER_TYPE_KEY.NEW;
      const customerTypeLabel = lead?.customerType?.displayName ?? '';
      return {
        uuid: row.uuid,
        leadUuid: lead?.uuid ?? null,
        leadNumber: lead?.leadNumber ?? null,
        customerUuid: row.customer.uuid,
        applicationUuid: lead?.applications[0]?.uuid ?? null,
        applicationNumber: lead?.applications[0]?.applicationNumber ?? null,
        fullName: formatLosPersonName(attached?.fullName),
        mobileNumber: row.customer.mobileNumber,
        panNumber: attached?.panNumber?.trim().toUpperCase() || null,
        cibilScore: row.cibilScore,
        highestDpd: row.highestDpd ?? filled.get(row.uuid) ?? null,
        cibilCreditAssessmentCategory: row.cibilCreditAssessment?.category ?? null,
        customerType,
        customerTypeLabel: customerTypeLabel,
        dummyFetched: Boolean(row.dummyFetched),
        fetchedAt: row.createdAt.toISOString(),
      };
    });
  }

  /**
   * Builds the "Credit Assessment data" workbook (raw per-report feature columns) for LOS Reports
   * → Bureau Report. Mirrors the LOS Bureau Report table's own column filters (same field names as
   * the table's column keys) as a Prisma `where`, pushed into the same batched cursor query used to
   * avoid loading every `raw_payload` CIBIL JSON at once — streamed straight to `res` as each batch
   * comes back, rather than buffered into one in-memory workbook. Requires at least one filter,
   * same as the download button staying disabled until a filter matches at least one report.
   */
  async exportBureauReportsWorkbook(query: ExportBureauReportsQueryDto, res: Response): Promise<void> {
    requireAtLeastOneExportFilter(
      Object.values(query),
      'Apply at least one filter before downloading the bureau report dump.',
    );
    const where = await this.buildExportWhere(query);

    await streamXlsxWorkbook(res, {
      sheetName: 'Sheet1',
      headers: ['Lead ID', 'Customer type', 'Highest DPD', ...CIBIL_ASSESSMENT_EXPORT_HEADERS],
      rows: this.streamRowsForExport(where),
    });
  }

  // Batch so we never load every `raw_payload` CIBIL JSON into memory at once
  // (that query stalls, OOMs, and 500s the Next proxy after ~30s).
  private async *streamRowsForExport(
    where: Prisma.BureauReportWhereInput,
  ): AsyncGenerator<SimpleXlsxCell[]> {
    let cursorId: bigint | undefined;
    let index = 0;

    for (;;) {
      const batch = await this.prisma.read.bureauReport.findMany({
        take: EXPORT_BATCH_SIZE,
        ...(cursorId != null ? { skip: 1, cursor: { id: cursorId } } : {}),
        where,
        orderBy: { id: 'desc' },
        select: {
          id: true,
          rawPayload: true,
          cibilScore: true,
          highestDpd: true,
          customer: { select: { mobileNumber: true } },
          leadDetails: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { lead: { select: { leadNumber: true, customerType: true } } },
          },
        },
      });
      if (batch.length === 0) return;

      const missing = batch.filter((report) => report.highestDpd == null);
      const stored =
        missing.length > 0
          ? await storeHighestDpd(
              this.prisma.client,
              missing.map((report) => ({ id: report.id, rawPayload: report.rawPayload })),
            )
          : new Map<string, number>();

      for (const report of batch) {
        const lead = report.leadDetails[0]?.lead ?? null;
        const customerTypeLabel = lead?.customerType?.displayName ?? '';
        const highestDpd =
          report.highestDpd ??
          stored.get(report.id.toString()) ??
          highestDpdDaysFromBureauPayload(report.rawPayload);

        index += 1;
        let featureCells: SimpleXlsxCell[];
        try {
          featureCells = buildCibilAssessmentExportRow(report.rawPayload, index, report.cibilScore);
        } catch (err) {
          this.logger.warn(
            `Skipping malformed bureau payload in export (lead=${lead?.leadNumber ?? 'n/a'}): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          featureCells = CIBIL_ASSESSMENT_EXPORT_HEADERS.map(() => null);
        }
        yield [lead?.leadNumber ?? '', customerTypeLabel, highestDpd, ...featureCells];
      }

      cursorId = batch[batch.length - 1]!.id;
      if (batch.length < EXPORT_BATCH_SIZE) return;
    }
  }

  /** Builds the export's Prisma `where` from the LOS Bureau Report table's own filters. Throws when none are set. */
  private async buildExportWhere(query: ExportBureauReportsQueryDto): Promise<Prisma.BureauReportWhereInput> {
    const and: Prisma.BureauReportWhereInput[] = [];

    const customerTypes = await this.customerTypeService.parseFilterOrThrow(query.customerType);
    if (customerTypes) {
      and.push({ leadDetails: { some: { lead: { customerType: { customerTypeKey: { in: customerTypes } } } } } });
    }

    const leadText = query.lead?.trim();
    if (leadText) {
      and.push({ leadDetails: { some: { lead: { leadNumber: { contains: leadText } } } } });
    }

    const customerText = query.customer?.trim();
    if (customerText) {
      and.push({ leadDetails: { some: { fullName: { contains: customerText } } } });
    }

    const mobileText = query.mobile?.trim();
    if (mobileText) {
      and.push({ customer: { mobileNumber: { contains: mobileText } } });
    }

    const panText = query.pan?.trim();
    if (panText) {
      and.push({ leadDetails: { some: { panNumber: { contains: panText } } } });
    }

    const cibilRange = parseExportNumberRange(query.cibil, 'cibil');
    if (cibilRange) {
      and.push({
        cibilScore: {
          ...(cibilRange.min != null ? { gte: cibilRange.min } : {}),
          ...(cibilRange.max != null ? { lte: cibilRange.max } : {}),
        },
      });
    }

    const highestDpdRange = parseExportNumberRange(query.highestDpd, 'highestDpd');
    if (highestDpdRange) {
      and.push({
        highestDpd: {
          ...(highestDpdRange.min != null ? { gte: highestDpdRange.min } : {}),
          ...(highestDpdRange.max != null ? { lte: highestDpdRange.max } : {}),
        },
      });
    }

    const gradeText = query.grade?.trim();
    if (gradeText) {
      const grades = [...new Set(gradeText.split(',').map((g) => g.trim().toUpperCase()).filter(Boolean))];
      for (const grade of grades) {
        if (!CIBIL_GRADE_SET.has(grade as CibilGrade)) {
          throw new BadRequestException('grade must be a comma-separated list of A-H.');
        }
      }
      if (grades.length > 0) {
        and.push({ cibilCreditAssessment: { category: { in: grades } } });
      }
    }

    const sourceText = query.source?.trim().toLowerCase();
    if (sourceText) {
      if (sourceText !== 'live' && sourceText !== 'dummy') {
        throw new BadRequestException('source must be "live" or "dummy".');
      }
      and.push({ dummyFetched: sourceText === 'dummy' });
    }

    const fetchedRange = parseExportDatetimeRange(query.fetched, 'fetched');
    if (fetchedRange) {
      and.push({ createdAt: { gte: fetchedRange.start, lte: fetchedRange.end } });
    }

    return { AND: and };
  }
}
