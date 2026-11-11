import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../prisma/prisma.service';

@Injectable()
export class BankRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listActiveNames(): Promise<string[]> {
    const rows = await this.prisma.client.$queryRaw<Array<{ name: string }>>`
      SELECT name
      FROM bank
      WHERE is_active = true
      ORDER BY name ASC
    `;

    return rows.map((row) => row.name);
  }

  /** Max account length for the bank owning this IFSC's 4-letter prefix; null when unknown (check skipped). */
  async findMaxAccountLengthByIfsc(ifsc: string): Promise<{ bankName: string; maxLength: number } | null> {
    const prefix = ifsc.trim().toUpperCase().slice(0, 4);
    if (prefix.length < 4) return null;
    const rows = await this.prisma.client.$queryRaw<Array<{ name: string; max_account_length: number }>>`
      SELECT name, max_account_length
      FROM bank
      WHERE ifsc_prefix = ${prefix} AND max_account_length IS NOT NULL
      LIMIT 1
    `;
    const row = rows[0];
    return row ? { bankName: row.name, maxLength: Number(row.max_account_length) } : null;
  }

  async isActiveBankName(name: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRaw<Array<{ id: number }>>`
      SELECT id
      FROM bank
      WHERE name = ${name} AND is_active = true
      LIMIT 1
    `;
    return rows.length > 0;
  }
}
