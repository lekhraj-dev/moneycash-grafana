import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import type { VendorApiLogStatsQueryDto } from '../dto/vendor-api-log-stats-query.dto';

const MAX_RANGE_DAYS = 366;

type Row = {
  date: string; // 'YYYY-MM-DD' in IST
  providerName: string;
  serviceName: string;
  httpStatus: number | null;
  count: bigint | number; // MySQL COUNT(*) comes back as BigInt through Prisma
};

type Bucket = {
  total: number;
  success: number;
  failure: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  noResponse: number;
};

const emptyBucket = (): Bucket => ({
  total: 0,
  success: 0,
  failure: 0,
  status2xx: 0,
  status4xx: 0,
  status5xx: 0,
  noResponse: 0,
});

// One place that defines the rules, so cards, status table, service table and day table always agree.
function add(b: Bucket, status: number | null, n: number) {
  b.total += n;
  if (status == null) {
    b.noResponse += n;
    b.failure += n;
  } else if (status >= 200 && status < 300) {
    b.status2xx += n;
    b.success += n;
  } else {
    b.failure += n;
    if (status >= 400 && status < 500) b.status4xx += n;
    else if (status >= 500) b.status5xx += n;
  }
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

@Injectable()
export class LosVendorApiLogStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async getStats(q: VendorApiLogStatsQueryDto) {
    const { provider, service, from, to } = q;

    if (from && to) {
      if (from > to) throw new BadRequestException('from must be on or before to');
      const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
      if (days > MAX_RANGE_DAYS) {
        throw new BadRequestException(`Date range cannot exceed ${MAX_RANGE_DAYS} days`);
      }
    }

    // Day boundaries are India midnight (IST has no DST). Prisma sends these Dates to MySQL as UTC.
    const startUtc = from ? new Date(`${from}T00:00:00+05:30`) : null;
    const endUtcExclusive = to ? new Date(Date.parse(`${to}T00:00:00+05:30`) + 86_400_000) : null;

    const conds: Prisma.Sql[] = [];
    if (provider) conds.push(Prisma.sql`provider_name = ${provider}`);
    if (service) conds.push(Prisma.sql`service_name = ${service}`);
    if (startUtc) conds.push(Prisma.sql`requested_at >= ${startUtc}`);
    if (endUtcExclusive) conds.push(Prisma.sql`requested_at < ${endUtcExclusive}`);
    const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;

    // MySQL. requested_at is stored in UTC, so +330 minutes gives the IST calendar day.
    // Check the real column names via @map in schema.prisma if this errors.
    const rows = await this.prisma.read.$queryRaw<Row[]>(Prisma.sql`
      SELECT DATE_FORMAT(DATE_ADD(requested_at, INTERVAL 330 MINUTE), '%Y-%m-%d') AS date,
             provider_name AS providerName,
             service_name  AS serviceName,
             http_status   AS httpStatus,
             COUNT(*)      AS count
        FROM vendor_api_log
        ${where}
       GROUP BY 1, 2, 3, 4
    `);

    const totals = emptyBucket();
    const byDayMap = new Map<string, Bucket>();
    const byServiceMap = new Map<string, Bucket & { providerName: string; serviceName: string }>();
    const byStatusMap = new Map<string, number>();

    // Pre-fill every day so days with zero calls still show up as a row.
    if (from && to) for (const d of eachDay(from, to)) byDayMap.set(d, emptyBucket());

    for (const r of rows) {
      const n = Number(r.count);
      add(totals, r.httpStatus, n);

      const day = byDayMap.get(r.date) ?? emptyBucket();
      add(day, r.httpStatus, n);
      byDayMap.set(r.date, day);

      const key = `${r.providerName}::${r.serviceName}`;
      const svc = byServiceMap.get(key) ?? { ...emptyBucket(), providerName: r.providerName, serviceName: r.serviceName };
      add(svc, r.httpStatus, n);
      byServiceMap.set(key, svc);

      const sk = r.httpStatus == null ? 'none' : String(r.httpStatus);
      byStatusMap.set(sk, (byStatusMap.get(sk) ?? 0) + n);
    }

    return {
      totals,
      byStatus: [...byStatusMap]
        .map(([httpStatus, count]) => ({ httpStatus, count }))
        .sort((a, b) => b.count - a.count),
      byService: [...byServiceMap.values()]
        .map(({ providerName, serviceName, total, success, failure }) => ({
          providerName,
          serviceName,
          total,
          success,
          failure,
        }))
        .sort((a, b) => b.total - a.total),
      byDay: [...byDayMap]
        .sort(([a], [b]) => (a < b ? -1 : 1)) // oldest first; the panel reverses it
        .map(([date, b]) => ({ date, ...b })),
    };
  }
}
