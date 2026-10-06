import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { LOOKUP_CACHE_TTL_SECONDS } from '../constants/app.constants';
import type { CustomerTypeKey } from '../constants/customer-type.constants';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../../prisma/prisma.service';

export type CustomerTypeRow = {
  id: number;
  customerTypeKey: string;
  displayName: string;
  isActive: boolean;
};

const REDIS_KEY = 'master:customer_types';

/** `customer_type` master: read from the replica, cached in Redis. */
@Injectable()
export class CustomerTypeService {
  private readonly logger = new Logger(CustomerTypeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getAll(): Promise<CustomerTypeRow[]> {
    try {
      const cached = await this.redis.client.get(REDIS_KEY);
      if (cached) return JSON.parse(cached) as CustomerTypeRow[];
    } catch (err) {
      this.logger.warn(`Redis read failed for ${REDIS_KEY} (falling back to DB): ${(err as Error).message}`);
    }
    const rows: CustomerTypeRow[] = await this.prisma.read.customerType.findMany({
      select: { id: true, customerTypeKey: true, displayName: true, isActive: true },
      orderBy: { id: 'asc' },
    });
    try {
      await this.redis.client.set(REDIS_KEY, JSON.stringify(rows), 'EX', LOOKUP_CACHE_TTL_SECONDS);
    } catch (err) {
      this.logger.warn(`Redis write failed for ${REDIS_KEY}: ${(err as Error).message}`);
    }
    return rows;
  }

  async invalidate(): Promise<void> {
    try {
      await this.redis.client.del(REDIS_KEY);
    } catch (err) {
      this.logger.warn(`Redis delete failed for ${REDIS_KEY}: ${(err as Error).message}`);
    }
  }

  async getIdByKey(key: CustomerTypeKey): Promise<number> {
    const row = (await this.getAll()).find((r) => r.customerTypeKey === key);
    if (!row) throw new Error(`customer_type '${key}' is not configured`);
    return row.id;
  }

  /**
   * Parses a comma-separated multi-select filter (`NEW,RECURRING`) into customer_type keys for a DB `where`.
   * Returns null when no filter is set; throws 400 when none of the values is a known customer type.
   */
  async parseFilterOrThrow(filter: string | null | undefined): Promise<string[] | null> {
    const selected = [...new Set((filter ?? '').split(',').map((v) => v.trim().toUpperCase()).filter(Boolean))];
    if (selected.length === 0) return null;
    const known = new Set((await this.getAll()).map((r) => r.customerTypeKey));
    const valid = selected.filter((v) => known.has(v));
    if (valid.length === 0) {
      throw new BadRequestException(`customerType must be one or more of ${[...known].join(', ')}.`);
    }
    return valid;
  }
}

