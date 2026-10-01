import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ListVendorApiLogsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sortBy?: string;

  @IsOptional()
  @IsIn(['asc', 'desc', 'ASC', 'DESC'])
  sortDir?: string;

  /** Comma-separated list of exact provider names (multi-select filter). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  providerName?: string;

  /** Comma-separated list of exact service names (multi-select filter). */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  serviceName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  requestMethod?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  httpStatus?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  leadId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  applicationNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  outcome?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  requestedAt?: string;

  /** @deprecated Legacy open-ended lower bound; kept so older clients/scripts don't 400. Prefer `requestedAt`. Ignored when `requestedAt` is set. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  requestedFrom?: string;

  /** @deprecated Legacy open-ended upper bound; see `requestedFrom`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  requestedTo?: string;

  /** Only used by the export endpoint (download link can't set an Authorization header); ignored by list(). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  access_token?: string;
}
