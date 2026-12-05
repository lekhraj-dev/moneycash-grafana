import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request, Response } from 'express';
import { LosAuthGuard } from './auth/los-auth.guard';
import {
  LosPermissionGuard,
  RequireAnyLosPermission,
  RequireLosPermission,
} from './auth/los-permission.guard';
import { LOS_PERMISSIONS } from './auth/los-permissions.catalog';
import type { LosSessionPayload } from './auth/los-session.service';
import { CheckCibilDto } from './dto/check-cibil.dto';
import { RecheckPennyDropDto } from './dto/recheck-penny-drop.dto';
import { RejectWorkspaceRecordDto } from './dto/reject-workspace-record.dto';
import { WaiveLoanChargesDto } from './dto/waive-loan-charges.dto';
import { CreateEntityNoteDto } from './dto/create-entity-note.dto';
import { ManualDisbursalExportDto } from './dto/manual-disbursal-export.dto';
import { RejectedCaseDisbursalDto } from './dto/rejected-case-disbursal.dto';
import { LosLeadService } from './services/los-lead.service';
import { LosApplicationService } from './services/los-application.service';
import { LosPennyDropRecheckService } from './services/los-penny-drop-recheck.service';
import { LosCustomerService } from './services/los-customer.service';
import { LosDashboardService } from './services/los-dashboard.service';
import { LosMasterService } from './services/los-master.service';
import { LosRejectionService } from './services/los-rejection.service';
import { LosDisbursementService } from './services/los-disbursement.service';
import { LosManualDisbursalExportService } from './services/los-manual-disbursal-export.service';
import {
  LosManualDisbursalUploadService,
  MAX_MANUAL_DISBURSAL_FILE_BYTES,
} from './services/los-manual-disbursal-upload.service';
import type { UploadedFileLike } from '../../common/types/uploaded-file';
import { LosLoanService } from './services/los-loan.service';
import { LosEntityNoteService } from './services/los-entity-note.service';
import { LosLoanRepaymentSyncService } from './services/los-loan-repayment-sync.service';
import { LosBureauReportService } from './services/los-bureau-report.service';
import { LosLeadReportService } from './services/los-lead-report.service';
import { LosTransactionReportService } from './services/los-transaction-report.service';
import { LosCicReportService } from './services/los-cic-report.service';
import { LosRepaymentReportService } from './services/los-repayment-report.service';
import {
  REPAYMENT_REPORT_STATUS_FILTER_VALUES,
  type RepaymentReportStatusFilter,
} from '../../common/constants/repayment-report.constants';
import { LosCibilPullSummaryService } from './services/los-cibil-pull-summary.service';
import { LosCheckCibilService } from './services/los-check-cibil.service';
import { AutoApproveService } from '../../common/loan/auto-approve.service';
import {
  buildFilteredExportFilename,
  cleanExportFilterValue,
  cleanExportRangeValue,
  joinExportFilterSummary,
} from '../../common/xlsx/export-filename.util';

type LosRequest = Request & { losUser: LosSessionPayload };

/**
 * Mirrors the LOS Loans table's column filters (same keys as the table's column `key`s) so the
 * export can push the exact same filter the user applied down into the Prisma query — no per-row
 * data (e.g. a UUID list) travels from the browser, which matters at production loan volumes.
 */
export class ExportLoansQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  loan?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  borrower?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  grade?: string;

  /** Comma-separated `NEW`/`RECURRING`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  customerType?: string;

  /** Comma-separated `AASRA`/`ZONEX` (`application_detail.kfs_lender`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  nbfc?: string;

  /** `from|to` date-range value (see `parseExportDatetimeRange`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  repayBy?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  status?: string;

  /** `from|to` date-range value (see `parseExportDatetimeRange`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  disbursed?: string;

  /** Bank UTR of the disbursal payout (substring match). */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  utr?: string;

  /** Only used by the export endpoint (download link can't set an Authorization header); ignored otherwise. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  access_token?: string;
}

/** Paged Loans list. Filter fields match the table column keys and the Excel export. */
export class ListLoansQueryDto extends ExportLoansQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;

  /** Column key from the Loans table. */
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;

  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

/** Builds the "(grade A, status Overdue)" part of the export filename from the applied filters. */
function describeLoansExportFilters(query: ExportLoansQueryDto): string | null {
  return joinExportFilterSummary([
    query.loan ? `loan ${cleanExportFilterValue(query.loan)}` : null,
    query.borrower ? `borrower ${cleanExportFilterValue(query.borrower)}` : null,
    query.mobile ? `phone ${cleanExportFilterValue(query.mobile, 20)}` : null,
    query.grade ? `grade ${cleanExportFilterValue(query.grade, 40)?.toUpperCase()}` : null,
    query.customerType ? `customer type ${cleanExportFilterValue(query.customerType, 40)}` : null,
    query.repayBy ? `repay by ${cleanExportRangeValue(query.repayBy)}` : null,
    query.status ? `status ${cleanExportFilterValue(query.status)}` : null,
    query.disbursed ? `disbursed ${cleanExportRangeValue(query.disbursed)}` : null,
  ]);
}

/**
 * Mirrors the LOS Applications table's own column filters (same keys as the table's column `key`s),
 * including the hyphenated `app-id` key, so the export can push the same filter the user applied
 * down into the Prisma query.
 */
export class ExportApplicationsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  'app-id'?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  email?: string;

  /** `min|max` number range (see `parseExportNumberRange`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  cibil?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  grade?: string;

  /** Comma-separated `NEW`/`RECURRING`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  customerType?: string;

  /** Comma-separated `AASRA`/`ZONEX` (`application_detail.kfs_lender`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  nbfc?: string;

  /** `min|max` number range (see `parseExportNumberRange`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  loan?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  stage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  status?: string;

  /** Comma-separated rejection reason codes. */
  @IsOptional()
  @IsString()
  @MaxLength(600)
  reason?: string;

  /** Free-text rejection note (`lead_status_note`). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reasonNote?: string;

  /** YYYY-MM-DD */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  created?: string;

  /** YYYY-MM-DD */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  modified?: string;

  /** Only used by the export endpoint (download link can't set an Authorization header); ignored otherwise. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  access_token?: string;
}

/** Paged Applications queue. Filter fields match the table column keys and the Excel export. */
export class ListApplicationsQueryDto extends ExportApplicationsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;

  /** Column key from the Applications table. */
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;

  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';

  /** Agent work pile. Omitted returns the full list. */
  @IsOptional() @IsIn(['needs', 'documents', 'ready']) pile?: 'needs' | 'documents' | 'ready';
}

/** Builds the export filename's filter summary from the LOS Applications table's applied filters. */
function describeApplicationsExportFilters(query: ExportApplicationsQueryDto): string | null {
  return joinExportFilterSummary([
    query['app-id'] ? `app ${cleanExportFilterValue(query['app-id'])}` : null,
    query.name ? `name ${cleanExportFilterValue(query.name)}` : null,
    query.mobile ? `mobile ${cleanExportFilterValue(query.mobile)}` : null,
    query.email ? `email ${cleanExportFilterValue(query.email)}` : null,
    query.cibil ? `cibil ${cleanExportRangeValue(query.cibil)}` : null,
    query.grade ? `grade ${cleanExportFilterValue(query.grade, 40)?.toUpperCase()}` : null,
    query.customerType ? `customer type ${cleanExportFilterValue(query.customerType, 40)}` : null,
    query.loan ? `loan ${cleanExportRangeValue(query.loan)}` : null,
    query.stage ? `stage ${cleanExportFilterValue(query.stage)}` : null,
    query.status ? `status ${cleanExportFilterValue(query.status)}` : null,
    query.reason ? `reason ${cleanExportFilterValue(query.reason)}` : null,
    query.reasonNote ? `note ${cleanExportFilterValue(query.reasonNote, 60)}` : null,
    query.created ? `created ${cleanExportRangeValue(query.created)}` : null,
    query.modified ? `modified ${cleanExportRangeValue(query.modified)}` : null,
  ]);
}

/**
 * Mirrors the LOS Leads table's own column filters (same keys as the table's column `key`s,
 * including hyphenated keys like `lead-id`).
 */
export class ExportLeadsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  'lead-id'?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  'pan-number'?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  occupation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  /** `min|max` number range (see `parseExportNumberRange`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  cibil?: string;

  /** Comma-separated `NEW`/`RECURRING`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  customerType?: string;

  /** Comma-separated `AASRA`/`ZONEX` (`application_detail.kfs_lender`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  nbfc?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  'pan-verified'?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  status?: string;

  /** Comma-separated rejection reason codes. */
  @IsOptional()
  @IsString()
  @MaxLength(600)
  reason?: string;

  /** Free-text rejection note (`lead_status_note`). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reasonNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  source?: string;

  /** YYYY-MM-DD */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  created?: string;

  /** Only used by the export endpoint (download link can't set an Authorization header); ignored otherwise. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  access_token?: string;
}

/** Paged lead queue. Filter fields match the table column keys and the Excel export. */
export class ListLeadsQueryDto extends ExportLeadsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;

  /** Column key: `lead-id`, `mobile`, `customer`, `pan-number`, `occupation`, `city`, `cibil`, `customerType`, `pan-verified`, `status`, `reason`, `source`, `created`. */
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;

  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

/** Builds the export filename's filter summary from the LOS Leads table's applied filters. */
function describeLeadsExportFilters(query: ExportLeadsQueryDto): string | null {
  return joinExportFilterSummary([
    query['lead-id'] ? `lead ${cleanExportFilterValue(query['lead-id'])}` : null,
    query.customer ? `customer ${cleanExportFilterValue(query.customer)}` : null,
    query['pan-number'] ? `pan ${cleanExportFilterValue(query['pan-number'])}` : null,
    query.mobile ? `mobile ${cleanExportFilterValue(query.mobile)}` : null,
    query.occupation ? `occupation ${cleanExportFilterValue(query.occupation)}` : null,
    query.city ? `city ${cleanExportFilterValue(query.city)}` : null,
    query.cibil ? `cibil ${cleanExportRangeValue(query.cibil)}` : null,
    query.customerType ? `customer type ${cleanExportFilterValue(query.customerType, 40)}` : null,
    query['pan-verified'] ? `pan status ${cleanExportFilterValue(query['pan-verified'], 20)}` : null,
    query.status ? `status ${cleanExportFilterValue(query.status)}` : null,
    query.reason ? `reason ${cleanExportFilterValue(query.reason)}` : null,
    query.reasonNote ? `note ${cleanExportFilterValue(query.reasonNote, 60)}` : null,
    query.source ? `source ${cleanExportFilterValue(query.source)}` : null,
    query.created ? `created ${cleanExportRangeValue(query.created)}` : null,
  ]);
}

/**
 * Mirrors the LOS Bureau Report table's own column filters. `cibil` and `fetched` carry the raw
 * serialized value from the table's `number-range` / `datetime-range` filter controls (a
 * `min|max` pair and an ISO `from|to` pair respectively); `grade` is a comma-separated multi-select.
 * This endpoint is called via an authenticated `fetch` (Bearer header), not a plain download link,
 * so — unlike the other export DTOs — it takes no `access_token` field.
 */
export class ExportBureauReportsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  lead?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  pan?: string;

  /** `min|max`, either side optional. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  cibil?: string;

  /** `min|max` highest DPD (days), either side optional. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  highestDpd?: string;

  /** Comma-separated grades, e.g. `A,B,C`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  grade?: string;

  /** `live` or `dummy`. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  source?: string;

  /** Comma-separated `NEW`/`RECURRING`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  customerType?: string;

  /** `YYYY-MM-DDTHH:mm|YYYY-MM-DDTHH:mm` (IST wall-clock). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  fetched?: string;
}

/** Paged Bureau Report list. Filter fields match the table column keys and the Excel export. */
export class ListBureauReportsQueryDto extends ExportBureauReportsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;

  /** Column key: `fetched`, `cibil`, `highestDpd`, `grade`, `source`, `mobile`, `lead`, `customer`, `pan`, `customerType`. */
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;

  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

/** Builds the export filename's filter summary from the LOS Bureau Report table's applied filters. */
function describeBureauReportsExportFilters(query: ExportBureauReportsQueryDto): string | null {
  return joinExportFilterSummary([
    query.lead ? `lead ${cleanExportFilterValue(query.lead)}` : null,
    query.customer ? `customer ${cleanExportFilterValue(query.customer)}` : null,
    query.mobile ? `mobile ${cleanExportFilterValue(query.mobile)}` : null,
    query.pan ? `pan ${cleanExportFilterValue(query.pan)}` : null,
    query.cibil ? `cibil ${cleanExportFilterValue(query.cibil, 20)}` : null,
    query.highestDpd ? `highest dpd ${cleanExportFilterValue(query.highestDpd, 20)}` : null,
    query.grade ? `grade ${cleanExportFilterValue(query.grade, 20)?.toUpperCase()}` : null,
    query.source ? `source ${cleanExportFilterValue(query.source, 10)}` : null,
    query.customerType ? `customer type ${cleanExportFilterValue(query.customerType, 40)}` : null,
    query.fetched ? `fetched ${cleanExportFilterValue(query.fetched, 40)}` : null,
  ]);
}

/**
 * Mirrors the LOS Lead Report table's own column filters. `city`/`state`/`purpose`/`grade`/
 * `leadStatus`/`applicationStatus`/`loanStatus`/`repaymentStatus` are comma-separated multi-select
 * values (`__none__` selects rows with no value); `offerAmount`/`selectedAmount`/`cibil`/
 * `highestDpd` are `min|max` range values; `created` is an ISO `from|to` datetime range; `dob` is `YYYY-MM-DD`.
 * This endpoint is called via an authenticated `fetch` (Bearer header), so it takes no
 * `access_token` field.
 */
export class ExportLeadReportsQueryDto {
  @IsOptional() @IsString() @MaxLength(60) lead?: string;
  @IsOptional() @IsString() @MaxLength(120) customer?: string;
  @IsOptional() @IsString() @MaxLength(20) mobile?: string;
  @IsOptional() @IsString() @MaxLength(20) pan?: string;
  @IsOptional() @IsString() @MaxLength(40) dob?: string;
  @IsOptional() @IsString() @MaxLength(40) cibilDob?: string;
  @IsOptional() @IsString() @MaxLength(300) city?: string;
  @IsOptional() @IsString() @MaxLength(300) state?: string;
  @IsOptional() @IsString() @MaxLength(300) purpose?: string;
  @IsOptional() @IsString() @MaxLength(20) offerAmount?: string;
  @IsOptional() @IsString() @MaxLength(20) selectedAmount?: string;
  @IsOptional() @IsString() @MaxLength(20) cibil?: string;
  @IsOptional() @IsString() @MaxLength(20) highestDpd?: string;
  @IsOptional() @IsString() @MaxLength(40) grade?: string;
  @IsOptional() @IsString() @MaxLength(40) customerType?: string;
  @IsOptional() @IsString() @MaxLength(200) leadStatus?: string;
  @IsOptional() @IsString() @MaxLength(120) reason?: string;
  @IsOptional() @IsString() @MaxLength(200) reasonNote?: string;
  /** Comma-separated `MARKETING`/`ORGANIC`/`REPEAT`. */
  @IsOptional() @IsString() @MaxLength(80) attributionChannel?: string;
  @IsOptional() @IsString() @MaxLength(100) ownerSource?: string;
  @IsOptional() @IsString() @MaxLength(100) utmSource?: string;
  @IsOptional() @IsString() @MaxLength(100) utmMedium?: string;
  @IsOptional() @IsString() @MaxLength(100) utmCampaign?: string;
  @IsOptional() @IsString() @MaxLength(100) utmTerm?: string;
  @IsOptional() @IsString() @MaxLength(100) utmContent?: string;
  @IsOptional() @IsString() @MaxLength(100) latestSource?: string;
  @IsOptional() @IsString() @MaxLength(100) previousOwnerSource?: string;
  /** `YYYY-MM-DDTHH:mm|YYYY-MM-DDTHH:mm` (IST wall-clock). */
  @IsOptional() @IsString() @MaxLength(40) ownerChangedAt?: string;
  @IsOptional() @IsString() @MaxLength(200) applicationStatus?: string;
  @IsOptional() @IsString() @MaxLength(200) loanStatus?: string;
  @IsOptional() @IsString() @MaxLength(200) repaymentStatus?: string;
  @IsOptional() @IsString() @MaxLength(40) created?: string;
}

/** Paged Lead Report list. Filter fields match the table column keys and the Excel export. */
export class ListLeadReportsQueryDto extends ExportLeadReportsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;

  /** Column key from the Lead Report table. */
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;

  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

/** Builds the export filename's filter summary from the LOS Lead Report table's applied filters. */
function describeLeadReportsExportFilters(query: ExportLeadReportsQueryDto): string | null {
  return joinExportFilterSummary(
    Object.entries(query).map(([key, value]) =>
      value ? `${key} ${cleanExportFilterValue(value, 60)}` : null,
    ),
  );
}

/**
 * Mirrors the LOS Transaction Report table's own column filters. `disbursedAt`/`repaymentAt` are
 * ISO `from|to` datetime range values; `dob`/`dueDate` are `YYYY-MM-DD`; the rest are plain
 * text/number filters. This endpoint is called via an authenticated `fetch` (Bearer header), so it
 * takes no `access_token` field.
 */
export class ExportTransactionReportsQueryDto {
  @IsOptional() @IsString() @MaxLength(60) transaction?: string;
  @IsOptional() @IsString() @MaxLength(20) application?: string;
  @IsOptional() @IsString() @MaxLength(120) customer?: string;
  @IsOptional() @IsString() @MaxLength(20) mobile?: string;
  @IsOptional() @IsString() @MaxLength(120) email?: string;
  @IsOptional() @IsString() @MaxLength(40) dob?: string;
  @IsOptional() @IsString() @MaxLength(20) pan?: string;
  @IsOptional() @IsString() @MaxLength(40) disbursedAt?: string;
  @IsOptional() @IsString() @MaxLength(20) disbursedAmount?: string;
  @IsOptional() @IsString() @MaxLength(20) interestReceived?: string;
  @IsOptional() @IsString() @MaxLength(20) interestRate?: string;
  @IsOptional() @IsString() @MaxLength(20) processingFeePercent?: string;
  @IsOptional() @IsString() @MaxLength(20) processingFeeAmount?: string;
  @IsOptional() @IsString() @MaxLength(20) gstOnPfPercent?: string;
  @IsOptional() @IsString() @MaxLength(20) gstAmount?: string;
  @IsOptional() @IsString() @MaxLength(40) dueDate?: string;
  @IsOptional() @IsString() @MaxLength(40) repaymentAt?: string;
  @IsOptional() @IsString() @MaxLength(10) daysExceeded?: string;
  @IsOptional() @IsString() @MaxLength(20) penalCharges?: string;
}

/** Builds the export filename's filter summary from the LOS Transaction Report table's applied filters. */
function describeTransactionReportsExportFilters(query: ExportTransactionReportsQueryDto): string | null {
  return joinExportFilterSummary(
    Object.entries(query).map(([key, value]) =>
      value ? `${key} ${cleanExportFilterValue(value, 60)}` : null,
    ),
  );
}

/**
 * CIC (CIBIL TUDF) report filters. `repayment` is required (ISO `from|to` datetime range) and
 * selects Overdue loans as of range end plus Closed/Settled/Written-off with `closedAt` in range.
 * `collectionDate` (`YYYY-MM-DD`, IST) is the CIC report date (Date Reported): DPD / overdue
 * status and live outstanding (incl. overdue interest / penal) use that day, and only repayments
 * paid on or before it count toward balance / last payment.
 * When omitted, Date Reported and the repayment cutoff both fall back to repayment-range end.
 */
export class ExportCicReportsQueryDto {
  @IsOptional() @IsString() @MaxLength(40) repayment?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'collectionDate must be a YYYY-MM-DD date.' })
  collectionDate?: string;
  @IsOptional() @IsString() @MaxLength(60) loan?: string;
  @IsOptional() @IsString() @MaxLength(120) customer?: string;
  @IsOptional() @IsString() @MaxLength(20) mobile?: string;
  @IsOptional() @IsString() @MaxLength(20) pan?: string;
  @IsOptional() @IsString() @MaxLength(40) status?: string;
}

export class ListCicReportsQueryDto extends ExportCicReportsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

function describeCicReportsExportFilters(query: ExportCicReportsQueryDto): string | null {
  return joinExportFilterSummary(
    Object.entries(query).map(([key, value]) =>
      value ? `${key} ${cleanExportFilterValue(value, 60)}` : null,
    ),
  );
}

/**
 * Repayment report filters (same keys as the LOS table's columns). `repaymentAt` is the required
 * IST `from|to` repayment date range, matched against `loan_repayment.paid_at`; `paymentMode` is a comma-separated multi-select; `status` is
 * COLLECTED (SUCCESS + PARTIAL), SUCCESS, PARTIAL or FAILED, and omitted means every status.
 */
export class ExportRepaymentReportsQueryDto {
  @IsOptional() @IsString() @MaxLength(40) repaymentAt?: string;
  @IsOptional() @IsString() @MaxLength(60) loan?: string;
  @IsOptional() @IsString() @MaxLength(120) customer?: string;
  @IsOptional() @IsString() @MaxLength(20) mobile?: string;
  @IsOptional() @IsString() @MaxLength(120) email?: string;
  @IsOptional() @IsString() @MaxLength(50) utr?: string;
  @IsOptional() @IsString() @MaxLength(64) merchantTxnid?: string;
  @IsOptional() @IsString() @MaxLength(64) transactionId?: string;
  @IsOptional() @IsString() @MaxLength(120) paymentMode?: string;
  @IsOptional() @IsIn(REPAYMENT_REPORT_STATUS_FILTER_VALUES) status?: RepaymentReportStatusFilter;
}

export class ListRepaymentReportsQueryDto extends ExportRepaymentReportsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

function describeRepaymentReportsExportFilters(query: ExportRepaymentReportsQueryDto): string | null {
  return joinExportFilterSummary(
    Object.entries(query).map(([key, value]) => {
      if (!value) return null;
      if (key === 'repaymentAt') return `repaid ${cleanExportRangeValue(value)}`;
      return `${key} ${cleanExportFilterValue(value, 60)}`;
    }),
  );
}

/**
 * CIBIL pull summary. `pulledAt` is a required ISO `from|to` datetime range (IST).
 * `provider` narrows the vendor name. Each row is one provider's hit totals.
 */
export class ExportCibilPullSummaryQueryDto {
  @IsOptional() @IsString() @MaxLength(40) pulledAt?: string;
  @IsOptional() @IsString() @MaxLength(100) provider?: string;
}

export class ListCibilPullSummaryQueryDto extends ExportCibilPullSummaryQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;
  @IsOptional() @IsString() @MaxLength(40) sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

function describeCibilPullSummaryExportFilters(query: ExportCibilPullSummaryQueryDto): string | null {
  return joinExportFilterSummary(
    Object.entries(query).map(([key, value]) =>
      value ? `${key} ${cleanExportFilterValue(value, 60)}` : null,
    ),
  );
}

@ApiTags('LOS Data')
@Controller('los')
@UseGuards(LosAuthGuard, LosPermissionGuard)
export class LosDataController {
  constructor(
    private readonly losLead: LosLeadService,
    private readonly losApplication: LosApplicationService,
    private readonly losPennyDropRecheck: LosPennyDropRecheckService,
    private readonly losCustomer: LosCustomerService,
    private readonly losDashboard: LosDashboardService,
    private readonly losMaster: LosMasterService,
    private readonly losRejection: LosRejectionService,
    private readonly losDisbursement: LosDisbursementService,
    private readonly losManualDisbursalExport: LosManualDisbursalExportService,
    private readonly losManualDisbursalUpload: LosManualDisbursalUploadService,
    private readonly losLoan: LosLoanService,
    private readonly losEntityNote: LosEntityNoteService,
    private readonly losLoanRepaymentSync: LosLoanRepaymentSyncService,
    private readonly losBureauReport: LosBureauReportService,
    private readonly losLeadReport: LosLeadReportService,
    private readonly losTransactionReport: LosTransactionReportService,
    private readonly losCicReport: LosCicReportService,
    private readonly losRepaymentReport: LosRepaymentReportService,
    private readonly losCibilPullSummary: LosCibilPullSummaryService,
    private readonly losCheckCibil: LosCheckCibilService,
    private readonly autoApprove: AutoApproveService,
  ) {}

  @Get('dashboard/crm')
  @RequireLosPermission(LOS_PERMISSIONS.DASHBOARD_VIEW)
  @ApiOperation({ summary: 'LOS CRM dashboard aggregates (live counts from the book)' })
  dashboardCrm() {
    return this.losDashboard.getDashboardCrm();
  }

  @Get('bureau-reports')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({
    summary: 'List stored CIBIL bureau reports for LOS Reports',
    description:
      'One page of rows. Filters, sort, and page are applied in the database. `total` is the filtered count; `summary` is the unfiltered book.',
  })
  bureauReports(@Query() query: ListBureauReportsQueryDto) {
    return this.losBureauReport.listBureauReports(query);
  }

  @Get('bureau-reports/export')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_EXPORT)
  @ApiOperation({
    summary: 'Download filtered stored CIBIL bureau reports as a Credit Assessment data workbook (.xlsx)',
    description:
      'Requires at least one filter (lead, customer, mobile, PAN, CIBIL range, highest DPD, grade, source, or a fetched date/time range) to avoid an unbounded dump — the button stays disabled until a filter matches at least one report.',
  })
  async bureauReportsExport(
    @Query() query: ExportBureauReportsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'Credit Assessment data',
      describeBureauReportsExportFilters(query),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losBureauReport.exportBureauReportsWorkbook(query, res);
  }

  @Get('lead-reports')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({
    summary: 'List leads with application, loan, and repayment status for LOS Reports',
    description:
      'One page of rows. Filters and sort run in the database. `total` is the filtered count; `summary` is the unfiltered book.',
  })
  leadReports(@Query() query: ListLeadReportsQueryDto) {
    return this.losLeadReport.listLeadReports(query);
  }

  @Get('lead-reports/export')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_EXPORT)
  @ApiOperation({
    summary: 'Download the filtered lead report as an Excel workbook (.xlsx)',
    description:
      'Requires at least one filter to avoid an unbounded dump — the button stays disabled until a filter matches at least one row.',
  })
  async leadReportsExport(
    @Query() query: ExportLeadReportsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'Lead report',
      describeLeadReportsExportFilters(query),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losLeadReport.exportLeadReportsWorkbook(query, res);
  }

  @Get('lead-reports/:leadUuid')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({ summary: 'Lead report detail: profile, offer, loan, and repayment status' })
  leadReportByUuid(@Param('leadUuid') leadUuid: string) {
    return this.losLeadReport.getLeadReportDetails(leadUuid);
  }

  @Get('transaction-reports')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({
    summary: 'List disbursed-loan transactions with fees, repayment, and penal charges for LOS Reports',
  })
  transactionReports() {
    return this.losTransactionReport.listTransactionReports();
  }

  @Get('transaction-reports/export')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_EXPORT)
  @ApiOperation({
    summary: 'Download the filtered transaction report as an Excel workbook (.xlsx)',
    description:
      'Requires at least one filter to avoid an unbounded dump — the button stays disabled until a filter matches at least one row.',
  })
  async transactionReportsExport(
    @Query() query: ExportTransactionReportsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'Transaction report',
      describeTransactionReportsExportFilters(query),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losTransactionReport.exportTransactionReportsWorkbook(query, res);
  }

  @Get('cic-reports')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({
    summary: 'List CIC (CIBIL TUDF) report rows for LOS Reports',
    description:
      'Requires a repayment date range. Includes Overdue loans as of range end and Closed/Settled/Written-off loans closed in range.',
  })
  cicReports(@Query() query: ListCicReportsQueryDto) {
    return this.losCicReport.listCicReports(query);
  }

  @Get('cic-reports/export')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_EXPORT)
  @ApiOperation({
    summary: 'Download the CIC (CIBIL TUDF) report as an Excel workbook (.xlsx)',
    description:
      'Requires a repayment date range. Rows match the CIC Reporting template columns.',
  })
  async cicReportsExport(
    @Query() query: ExportCicReportsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'CIC report',
      describeCicReportsExportFilters(query),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losCicReport.exportCicReportsWorkbook(query, res);
  }

  @Get('repayment-reports')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({
    summary: 'List loan repayment transactions in a repayment date range for LOS Reports',
    description:
      'One row per repayment transaction. Requires a repaymentAt range (IST), matched against loan_repayment.paid_at; returns no rows without it. Internal-testing leads are excluded. summary totals the whole filtered set.',
  })
  repaymentReports(@Query() query: ListRepaymentReportsQueryDto) {
    return this.losRepaymentReport.listRepaymentReports(query);
  }

  @Get('repayment-reports/export')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_EXPORT)
  @ApiOperation({
    summary: 'Download the filtered repayment report as an Excel workbook (.xlsx)',
    description: 'Requires a repaymentAt range (IST). Rows and filters match the LOS table.',
  })
  async repaymentReportsExport(
    @Query() query: ExportRepaymentReportsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'Repayment report',
      describeRepaymentReportsExportFilters(query),
    );
    await this.losRepaymentReport.exportRepaymentReportsWorkbook(query, res, filename);
  }

  @Get('cibil-pull-summary')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_VIEW)
  @ApiOperation({
    summary: 'CIBIL pull summary by day and provider for a date range',
    description:
      'One row per Asia/Kolkata calendar day in the range, for each provider. Days with no pulls are included as zeros. The range must end by yesterday. HTTP 400–499 and HTTP 500+ are separate. Successful is HTTP 200 with a fetched bureau report. Unsuccessful is HTTP 200 without a fetched report. A closed day is stored once. pendingClassification is how many HTTP 200 rows in missing days are not saved yet.',
  })
  cibilPullSummary(@Query() query: ListCibilPullSummaryQueryDto) {
    return this.losCibilPullSummary.listCibilPullSummary(query);
  }

  @Get('cibil-pull-summary/export')
  @RequireLosPermission(LOS_PERMISSIONS.REPORTS_EXPORT)
  @ApiOperation({
    summary: 'Download the CIBIL pull summary as an Excel workbook (.xlsx)',
    description: 'Requires a pulled-at date range. One row per day and provider, including days with no pulls.',
  })
  async cibilPullSummaryExport(
    @Query() query: ExportCibilPullSummaryQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'CIBIL pull summary',
      describeCibilPullSummaryExportFilters(query),
    );
    await this.losCibilPullSummary.exportCibilPullSummaryWorkbook(query, res, filename);
  }

  @Get('leads/new')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({
    summary: 'List one page of open leads for LOS lead management',
    description:
      'Queue rows exclude CONVERTED leads that already have an application. `total` counts rows matching the column filters. `queueTotal`, `createdToday`, `panVerified`, and `highCibil` describe the whole queue. createdToday counts every active lead created today in Asia/Kolkata, including converted leads.',
  })
  leads(@Query() query: ListLeadsQueryDto) {
    return this.losLead.listLeads(query);
  }

  @Get('leads/export')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_EXPORT)
  @ApiOperation({
    summary: 'Download filtered LOS leads as an Excel dump workbook (.xlsx)',
    description:
      'Requires at least one filter (lead id, customer, PAN, mobile, occupation, city, CIBIL, PAN status, status, rejection reason, source, or a created date) to avoid an unbounded dump — the button stays disabled until a filter matches at least one lead.',
  })
  async leadsExport(@Query() query: ExportLeadsQueryDto, @Res() res: Response): Promise<void> {
    const filename = buildFilteredExportFilename('Leads dump', describeLeadsExportFilters(query));
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losLead.exportLeadsWorkbook(query, res);
  }

  @Get('applications')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({
    summary: 'List applications for LOS application management',
    description:
      'One page of the queue. Needs is status-id indexed (no KYC JSON scan). Aadhaar flags are JSON_EXTRACT’d only for the page rows. `piles.documents` is a cached candidate count, or null while that count is still running — load `GET /applications/piles` for the badge. Exact stage filter runs when pile=documents.',
  })
  applications(@Query() query: ListApplicationsQueryDto) {
    return this.losApplication.listApplications(query);
  }

  @Get('applications/piles')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({
    summary: 'Application queue badge counts',
    description:
      'Needs, Documents-candidate, and Ready counts for the same filters as the list. Documents is the slower count, so the list does not wait for it.',
  })
  applicationPiles(@Query() query: ListApplicationsQueryDto) {
    return this.losApplication.applicationPileCounts(query);
  }

  @Get('applications/export')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_EXPORT)
  @ApiOperation({
    summary: 'Download filtered LOS applications as an Excel dump workbook (.xlsx)',
    description:
      'Requires at least one filter (app id, name, mobile, email, CIBIL, grade, loan amount, stage, status, rejection reason, or a created/modified date) to avoid an unbounded dump — the button stays disabled until a filter matches at least one application.',
  })
  async applicationsExport(
    @Query() query: ExportApplicationsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const filename = buildFilteredExportFilename(
      'Applications dump',
      describeApplicationsExportFilters(query),
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losApplication.exportApplicationsWorkbook(query, res);
  }

  @Post('applications/manual-disbursal-export')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_BULK_DISBURSALS)
  @ApiOperation({
    summary: 'Download selected APPROVED / DISBURSAL_FAILED applications as an IDFC FIRST Bank bulk payment (BLKPAY) workbook',
    description:
      'Admin role only. Builds the BLKPAY_YYYYMMDD_<n>.xlsx upload for manual NEFT payouts: bank-verified beneficiary name, account, IFSC, today\'s date, and the net disbursal amount the Disburse action would send today. Rejects the whole request if any application is not APPROVED or DISBURSAL_FAILED, already has a loan account, or is missing bank/amount details.',
  })
  async applicationsManualDisbursalExport(
    @Body() body: ManualDisbursalExportDto,
    @Res() res: Response,
  ): Promise<void> {
    await this.losManualDisbursalExport.streamManualDisbursalWorkbook(body.applicationUuids, res);
  }

  @Post('applications/manual-disbursal-upload')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_BULK_DISBURSALS)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MANUAL_DISBURSAL_FILE_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Mark manually paid applications DISBURSED from the IDFC bank return sheet',
    description:
      'Admin role only. Multipart field `file` (.xlsx, IDFC BLKPAY return layout with Status, UTR Number, and Custom Header – 1). For each row whose Status is SUCCESS (or an equivalent paid status), creates the loan account dated to the row\'s Transaction Date, stores the UTR, and sets the application DISBURSED without sending an Easebuzz payout. Only APPROVED / DISBURSAL_FAILED applications are accepted; amount, account and IFSC must match the application. Dry run (default) only validates; pass dryRun=false to apply.',
  })
  uploadManualDisbursal(
    @Req() req: LosRequest,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Query('dryRun') dryRun?: string,
  ) {
    return this.losManualDisbursalUpload.processUpload({
      file,
      dryRun: dryRun !== 'false',
      uploadedByEmail: req.losUser.email,
    });
  }

  @Post('applications/rejected-disbursal')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_BULK_DISBURSALS)
  @ApiOperation({
    summary: 'Mark rejected applications disbursed from a payout already made',
    description:
      'Creates a loan account for each rejected application number using its selected amount, interest, and bank details. No Easebuzz payout is sent. The same NBFC, disbursed date, and UTR are stored on every loan. The lead is set to CONVERTED so the application list shows Disbursed. When sendSanctionKfs is true, the Sanction cum KFS for that NBFC is emailed; a mail failure is reported on the row and does not undo the loan.',
  })
  rejectedCaseDisbursal(@Req() req: LosRequest, @Body() body: RejectedCaseDisbursalDto) {
    return this.losDisbursement.disburseRejectedApplications({
      applicationNumbers: body.applicationNumbers,
      nbfc: body.nbfc,
      disbursedDate: body.disbursedDate,
      utr: body.utr,
      sendSanctionKfs: body.sendSanctionKfs,
      recordedByEmail: req.losUser.email,
    });
  }

  @Get('loans')
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_VIEW)
  @ApiOperation({
    summary: 'List disbursed loans for LOS loan management',
    description:
      'One page of the loan book. The Easebuzz transfer JSON is not loaded. `summary` is the unfiltered book (total, active, overdue, net disbursed).',
  })
  loans(@Query() query: ListLoansQueryDto) {
    return this.losLoan.listLoans(query);
  }

  @Get('loans/export')
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_EXPORT)
  @ApiOperation({
    summary: 'Download filtered LOS loans as an Excel dump workbook (.xlsx)',
    description:
      'Requires at least one filter (loan/application number, borrower, phone, grade, status, or a repay-by/disbursed date) to avoid an unbounded dump — the button stays disabled until a filter matches at least one loan.',
  })
  async loansExport(@Query() query: ExportLoansQueryDto, @Res() res: Response): Promise<void> {
    const filename = buildFilteredExportFilename('Loans dump', describeLoansExportFilters(query));
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    await this.losLoan.exportLoansWorkbook(query, res);
  }

  @Get('loans/:loanUuid')
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_VIEW)
  @ApiOperation({ summary: 'Get loan details by loan uuid' })
  loanByUuid(@Param('loanUuid') loanUuid: string) {
    return this.losLoan.getLoanDetails(loanUuid);
  }

  @Get('loans/:loanUuid/notes')
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_VIEW)
  @ApiOperation({
    summary: 'List journey notes for a loan (lead + application + loan)',
    description:
      'Returns agent notes across the journey chain, newest first. Loaded separately from loan details.',
  })
  loanNotes(@Param('loanUuid') loanUuid: string) {
    return this.losEntityNote.listForLoan(loanUuid);
  }

  @Post('loans/:loanUuid/notes')
  @HttpCode(HttpStatus.CREATED)
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_VIEW)
  @ApiOperation({ summary: 'Add an agent note scoped to this loan' })
  createLoanNote(
    @Req() req: LosRequest,
    @Param('loanUuid') loanUuid: string,
    @Body() body: CreateEntityNoteDto,
  ) {
    return this.losEntityNote.createForLoan(loanUuid, body.note, req.losUser.userId);
  }

  @Post('loans/:loanUuid/refresh-payment')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_REFRESH_PAYMENT)
  @ApiOperation({
    summary: 'Refresh Easebuzz repayment status for an open loan',
    description:
      'Retrieves Easebuzz Transaction V2.1 status for Pay Now and EasyCollect txnids (including the loan/application number) and records a successful repayment (closes the loan when remaining is zero).',
  })
  refreshLoanPayment(@Param('loanUuid') loanUuid: string) {
    return this.losLoanRepaymentSync.refreshPayment(loanUuid);
  }

  @Get('loans/:loanUuid/noc')
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_VIEW)
  @ApiOperation({ summary: 'Stream the sent NOC / loan-closure PDF for a loan (LOS auth)' })
  async loanNocPdf(@Param('loanUuid') loanUuid: string, @Res() res: Response): Promise<void> {
    await this.losLoan.serveNocPdf(loanUuid, res);
  }

  @Post('loans/:loanUuid/noc/send')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_SEND_NOC)
  @ApiOperation({
    summary: 'Generate and email the NOC / closure letter for a fully repaid loan',
    description:
      'Admin role only. Allowed when the loan is CLOSED or SETTLED and NOC has not been sent yet. Idempotent if already sent.',
  })
  sendLoanNoc(@Param('loanUuid') loanUuid: string) {
    return this.losLoan.sendNocLetter(loanUuid);
  }

  @Post('loans/:loanUuid/waive-charges')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.LOANS_WAIVE_CHARGES)
  @ApiOperation({
    summary: 'Waive part or all of penal + overdue-days interest on an open loan',
    description:
      'Stores the waived amount, the LOS user who waived it, and the timestamp. Pay Now then collects principal + tenure interest + any remaining negotiable charges. Admin role only.',
  })
  waiveLoanCharges(
    @Req() req: LosRequest,
    @Param('loanUuid') loanUuid: string,
    @Body() body: WaiveLoanChargesDto,
  ) {
    return this.losLoan.waiveCharges(loanUuid, body.waivedAmountInr, req.losUser.userId);
  }

  @Get('applications/:applicationUuid')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Get application details by application uuid' })
  applicationByUuid(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.getApplicationDetails(applicationUuid);
  }

  @Get('applications/:applicationUuid/auto-approve-metrics')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({
    summary: 'Live auto-approve gate matrix for an application',
    description:
      'Read-only. Lists each auto-approve parameter with the observed value, the required threshold, and whether it passed or failed. Does not change application status. Loaded separately from application details.',
  })
  applicationAutoApproveMetrics(@Param('applicationUuid') applicationUuid: string) {
    return this.autoApprove.explainByUuid(applicationUuid);
  }

  @Get('applications/:applicationUuid/notes')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({
    summary: 'List journey notes for an application (lead + application + loan)',
    description:
      'Returns agent notes across the journey chain, newest first. Loaded separately from application details.',
  })
  applicationNotes(@Param('applicationUuid') applicationUuid: string) {
    return this.losEntityNote.listForApplication(applicationUuid);
  }

  @Post('applications/:applicationUuid/notes')
  @HttpCode(HttpStatus.CREATED)
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Add an agent note scoped to this application' })
  createApplicationNote(
    @Req() req: LosRequest,
    @Param('applicationUuid') applicationUuid: string,
    @Body() body: CreateEntityNoteDto,
  ) {
    return this.losEntityNote.createForApplication(applicationUuid, body.note, req.losUser.userId);
  }

  @Post('applications/:applicationUuid/reject')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_DECIDE)
  @ApiOperation({ summary: 'Reject an application with reason and ops note (LOS auth)' })
  rejectApplication(@Param('applicationUuid') applicationUuid: string, @Body() body: RejectWorkspaceRecordDto) {
    return this.losRejection.rejectApplication(applicationUuid, body);
  }

  @Post('applications/:applicationUuid/restart-journey')
  @RequireLosPermission(LOS_PERMISSIONS.JOURNEYS_RESTART)
  @ApiOperation({
    summary:
      'Admin: start a new customer journey from a rejected application’s lead, copying profile/PAN where possible',
  })
  restartApplicationJourney(@Param('applicationUuid') applicationUuid: string) {
    return this.losLead.restartRejectedJourneyFromApplication(applicationUuid);
  }

  @Post('applications/:applicationUuid/mark-internal-testing')
  @RequireLosPermission(LOS_PERMISSIONS.RECORDS_MARK_INTERNAL_TESTING)
  @ApiOperation({
    summary: 'Hide an application (and its lead) from LOS listings and data dumps as internal testing',
  })
  markApplicationInternalTesting(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.markInternalTesting(applicationUuid);
  }

  @Post('applications/:applicationUuid/send-customer-message')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send the promotional resume-application SMS to this application’s customer',
  })
  sendApplicationCustomerMessage(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.sendCustomerMessage(applicationUuid);
  }

  @Post('applications/:applicationUuid/bank/approve-name-match')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_DECIDE)
  @ApiOperation({
    summary:
      'Credit: accept a penny-drop bank account whose name did not auto-pass the fuzzing score. Application stays In Review; the customer can continue to the next step.',
  })
  approveBankNameMatch(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.approveBankNameMatch(applicationUuid);
  }

  @Post('applications/:applicationUuid/kyc/approve-aadhaar-name-match')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_DECIDE)
  @ApiOperation({
    summary:
      'Credit: accept DigiLocker Aadhaar whose name did not match the application. Customer journey stays open; application can be approved after remaining steps.',
  })
  approveAadhaarNameMatch(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.approveAadhaarNameMatch(applicationUuid);
  }

  @Post('applications/:applicationUuid/approve')
  @RequireAnyLosPermission(
    LOS_PERMISSIONS.APPLICATIONS_DECIDE,
    LOS_PERMISSIONS.APPLICATIONS_APPROVE_AUTO_APPROVED,
  )
  @ApiOperation({
    summary:
      'Approve an application after the customer journey is complete (status → APPROVED). AUTO_APPROVED requires applications.approve_auto_approved; review cases require applications.decide.',
  })
  approveApplication(
    @Req() req: LosRequest,
    @Param('applicationUuid') applicationUuid: string,
  ) {
    return this.losDisbursement.approveApplication(applicationUuid, {
      roleId: req.losUser.roleId,
    });
  }

  @Post('applications/:applicationUuid/disburse')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_DECIDE)
  @ApiOperation({
    summary:
      'TEMPORARILY DISABLED. Easebuzz payout from LOS is off — use manual disbursal instead. (Normally: one Easebuzz payout for an APPROVED application; loan is created only when Easebuzz reports Success.)',
  })
  disburseApplication(@Param('applicationUuid') applicationUuid: string) {
    return this.losDisbursement.disburseApplication(applicationUuid);
  }

  @Post('applications/:applicationUuid/check-disbursement-status')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_DECIDE)
  @ApiOperation({
    summary:
      'Poll Easebuzz GET /transfers/{unique_request_number}/ for an application in any status and update it: Success disburses the loan (or restores DISBURSED when a loan exists), in-flight sets DISBURSAL_INPROCESS, and Reversed, Cancelled, Failure, and Rejected set DISBURSAL_FAILED (an existing loan account is kept for manual cleanup). Returns outcome no_transfer when no payout exists.',
  })
  checkApplicationDisbursementStatus(@Param('applicationUuid') applicationUuid: string) {
    return this.losDisbursement.checkDisbursementStatus(applicationUuid);
  }

  @Post('applications/:applicationUuid/kyc/enable-re-kyc')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_RETRY_STEPS)
  @ApiOperation({
    summary:
      'Enable re-KYC selfie: reset selfie / liveness so the customer can retake the face step (DigiLocker Aadhaar is kept if already captured)',
  })
  enableReKyc(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.enableReKyc(applicationUuid);
  }

  @Post('applications/:applicationUuid/kyc/enable-aadhaar-reattempt')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_RETRY_STEPS)
  @ApiOperation({
    summary:
      'Reset Aadhaar OTP / DigiLocker attempts so the customer can start Aadhaar OTP KYC again',
  })
  enableAadhaarReattempt(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.enableAadhaarReattempt(applicationUuid);
  }

  @Post('applications/:applicationUuid/bank/grant-penny-drop-attempt')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_RETRY_STEPS)
  @ApiOperation({
    summary:
      'Grant one more penny-drop attempt when the customer has used the configured maximum. Their next try starts on the next priority vendor after the last attempt.',
  })
  grantPennyDropAttempt(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.grantPennyDropAttempt(applicationUuid);
  }

  @Get('applications/:applicationUuid/bank/penny-drop-vendors')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_RECHECK_BANK)
  @ApiOperation({
    summary: 'List ACTIVE penny-drop vendors from vendor API config for the LOS recheck menu',
  })
  pennyDropVendors() {
    return this.losPennyDropRecheck.listVendors();
  }

  @Post('applications/:applicationUuid/bank/recheck-penny-drop')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_RECHECK_BANK)
  @ApiOperation({
    summary:
      'Re-run penny drop on the last submitted bank account. Does not use a customer attempt.',
  })
  recheckPennyDrop(
    @Param('applicationUuid') applicationUuid: string,
    @Body() body: RecheckPennyDropDto,
  ) {
    return this.losPennyDropRecheck.recheck(applicationUuid, body?.vendor);
  }

  @Get('applications/:applicationUuid/kyc/selfie-photo')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Stream customer selfie for an application (LOS auth)' })
  async applicationSelfiePhoto(
    @Param('applicationUuid') applicationUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.losApplication.serveApplicationSelfiePhoto(applicationUuid, res);
  }

  @Get('applications/:applicationUuid/kyc/aadhaar-photo')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Stream DigiLocker Aadhaar photo for an application (LOS auth)' })
  async applicationAadhaarPhoto(
    @Param('applicationUuid') applicationUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.losApplication.serveApplicationAadhaarPhoto(applicationUuid, res);
  }

  @Get('applications/:applicationUuid/kyc/liveness-video')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Stream customer active-liveness short video for an application (LOS auth)' })
  async applicationLivenessVideo(
    @Param('applicationUuid') applicationUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.losApplication.serveApplicationLivenessVideo(applicationUuid, res);
  }

  @Get('applications/:applicationUuid/cibil-report/pdf')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Stream CIBIL summary PDF for an application (LOS auth)' })
  async applicationCibilReportPdf(
    @Param('applicationUuid') applicationUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.losApplication.serveApplicationCibilReportPdf(applicationUuid, res);
  }

  @Get('applications/:applicationUuid/cibil-report')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({
    summary: 'Structured CIBIL report view for an application (from latest bureau pull)',
  })
  applicationCibilReport(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.getApplicationCibilReport(applicationUuid);
  }

  @Get('customers')
  @RequireLosPermission(LOS_PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'List customers for LOS customer management' })
  customers() {
    return this.losCustomer.listCustomers();
  }

  @Get('customers/:customerUuid')
  @RequireLosPermission(LOS_PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Get customer details with leads and applications' })
  customerByUuid(@Param('customerUuid') customerUuid: string) {
    return this.losCustomer.getCustomerDetails(customerUuid);
  }

  @Get('leads/:leadUuid/cibil-report/pdf')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({ summary: 'Stream CIBIL summary PDF for a lead (LOS auth)' })
  async leadCibilReportPdf(
    @Param('leadUuid') leadUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.losLead.serveLeadCibilReportPdf(leadUuid, res);
  }

  @Get('leads/:leadUuid/cibil-report')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({ summary: 'Structured CIBIL report view for a lead (from latest bureau pull)' })
  leadCibilReport(@Param('leadUuid') leadUuid: string) {
    return this.losLead.getLeadCibilReport(leadUuid);
  }

  @Get('leads/:leadUuid/cibil-hits/:kind/:sourceUuid/pdf')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({ summary: 'Stream the CIBIL summary PDF for one bureau pull on a lead' })
  async leadCibilHitPdf(
    @Param('leadUuid') leadUuid: string,
    @Param('kind') kind: string,
    @Param('sourceUuid') sourceUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    const pdf = await this.losCheckCibil.pdfForLeadHit(leadUuid, `${kind}:${sourceUuid}`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="cibil-summary-report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(pdf);
  }

  @Get('leads/:leadUuid/cibil-hits')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({ summary: 'CIBIL / bureau hit log for a lead (vendor pulls and stored reports)' })
  leadCibilHits(@Param('leadUuid') leadUuid: string) {
    return this.losCheckCibil.listHitsForLeadUuid(leadUuid);
  }

  @Post('leads/:leadUuid/check-cibil')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.CIBIL_CHECK)
  @ApiOperation({
    summary: 'Pull CIBIL, run post-BRE, and reject the lead when any post-BRE rule fails',
  })
  checkLeadCibil(@Param('leadUuid') leadUuid: string, @Body() body: CheckCibilDto) {
    return this.losCheckCibil.checkForLead(leadUuid, body?.vendor);
  }

  @Get('applications/:applicationUuid/cibil-hits/:kind/:sourceUuid/pdf')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Stream the CIBIL summary PDF for one bureau pull on an application' })
  async applicationCibilHitPdf(
    @Param('applicationUuid') applicationUuid: string,
    @Param('kind') kind: string,
    @Param('sourceUuid') sourceUuid: string,
    @Res() res: Response,
  ): Promise<void> {
    const pdf = await this.losCheckCibil.pdfForApplicationHit(applicationUuid, `${kind}:${sourceUuid}`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="cibil-summary-report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.send(pdf);
  }

  @Get('applications/:applicationUuid/cibil-hits')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'CIBIL / bureau hit log for an application lead' })
  applicationCibilHits(@Param('applicationUuid') applicationUuid: string) {
    return this.losCheckCibil.listHitsForApplication(applicationUuid);
  }

  @Post('applications/:applicationUuid/check-cibil')
  @HttpCode(HttpStatus.OK)
  @RequireLosPermission(LOS_PERMISSIONS.CIBIL_CHECK)
  @ApiOperation({
    summary: 'Pull CIBIL for the application lead, run post-BRE, and reject when post-BRE fails',
  })
  checkApplicationCibil(
    @Param('applicationUuid') applicationUuid: string,
    @Body() body: CheckCibilDto,
  ) {
    return this.losCheckCibil.checkForApplication(applicationUuid, body?.vendor);
  }

  @Get('leads/:leadUuid')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({ summary: 'Get lead details by lead uuid' })
  leadByUuid(@Param('leadUuid') leadUuid: string) {
    return this.losLead.getLeadDetails(leadUuid);
  }

  @Get('leads/:leadUuid/notes')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({
    summary: 'List journey notes for a lead (lead + applications + loans)',
    description:
      'Returns agent notes across the journey chain, newest first. Loaded separately from lead details.',
  })
  leadNotes(@Param('leadUuid') leadUuid: string) {
    return this.losEntityNote.listForLead(leadUuid);
  }

  @Post('leads/:leadUuid/notes')
  @HttpCode(HttpStatus.CREATED)
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_VIEW)
  @ApiOperation({ summary: 'Add an agent note scoped to this lead' })
  createLeadNote(
    @Req() req: LosRequest,
    @Param('leadUuid') leadUuid: string,
    @Body() body: CreateEntityNoteDto,
  ) {
    return this.losEntityNote.createForLead(leadUuid, body.note, req.losUser.userId);
  }

  @Post('leads/:leadUuid/reject')
  @RequireLosPermission(LOS_PERMISSIONS.LEADS_REJECT)
  @ApiOperation({ summary: 'Reject a lead with reason and ops note (LOS auth)' })
  rejectLead(@Param('leadUuid') leadUuid: string, @Body() body: RejectWorkspaceRecordDto) {
    return this.losRejection.rejectLead(leadUuid, body);
  }

  @Post('leads/:leadUuid/restart-journey')
  @RequireLosPermission(LOS_PERMISSIONS.JOURNEYS_RESTART)
  @ApiOperation({
    summary: 'Admin: start a new customer journey from a rejected lead, copying profile/PAN where possible',
  })
  restartLeadJourney(@Param('leadUuid') leadUuid: string) {
    return this.losLead.restartRejectedJourney(leadUuid);
  }

  @Post('leads/:leadUuid/mark-internal-testing')
  @RequireLosPermission(LOS_PERMISSIONS.RECORDS_MARK_INTERNAL_TESTING)
  @ApiOperation({ summary: 'Hide a lead from LOS listings and data dumps as internal testing' })
  markLeadInternalTesting(@Param('leadUuid') leadUuid: string) {
    return this.losLead.markInternalTesting(leadUuid);
  }

  @Get('masters')
  @ApiOperation({ summary: 'Fetch LOS masters for filters/lookups' })
  masters() {
    return this.losMaster.getMasters();
  }

  @Get('applications/:applicationUuid/loan-documents/:docType')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_VIEW)
  @ApiOperation({ summary: 'Stream a generated loan document PDF (LOS auth)' })
  async applicationLoanDocument(
    @Param('applicationUuid') applicationUuid: string,
    @Param('docType') docType: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.losApplication.serveApplicationLoanDocument(applicationUuid, docType, res);
  }

  @Post('applications/:applicationUuid/loan-documents/generate')
  @RequireLosPermission(LOS_PERMISSIONS.APPLICATIONS_GENERATE_LOAN_DOCUMENTS)
  @ApiOperation({ summary: 'Generate (or regenerate) loan document PDFs for an application (LOS auth)' })
  generateLoanDocuments(@Param('applicationUuid') applicationUuid: string) {
    return this.losApplication.generateLoanDocuments(applicationUuid);
  }
}
