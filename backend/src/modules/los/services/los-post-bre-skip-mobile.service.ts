import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import type { CreatePostBreSkipMobileDto } from '../dto/create-post-bre-skip-mobile.dto';

type LosAuditUser = { id: string; fullName: string; email: string } | null;

const skipMobileUserSelect = {
  id: true,
  fullName: true,
  email: true,
} as const;

const skipMobileInclude = {
  addedBy: { select: skipMobileUserSelect },
  removedBy: { select: skipMobileUserSelect },
} as const;

@Injectable()
export class LosPostBreSkipMobileService {
  constructor(private readonly prisma: PrismaService) {}

  private mapAuditUser(
    user: { id: bigint; fullName: string; email: string } | null | undefined,
  ): LosAuditUser {
    if (!user) return null;
    return {
      id: user.id.toString(),
      fullName: user.fullName,
      email: user.email,
    };
  }

  private mapRow(row: {
    id: number;
    mobileNumber: string;
    reason: string | null;
    isActive: boolean;
    addedAt: Date;
    removedAt: Date | null;
    addedBy: { id: bigint; fullName: string; email: string } | null;
    removedBy: { id: bigint; fullName: string; email: string } | null;
  }) {
    return {
      id: row.id,
      mobileNumber: row.mobileNumber,
      reason: row.reason,
      isActive: row.isActive,
      addedAt: row.addedAt.toISOString(),
      removedAt: row.removedAt?.toISOString() ?? null,
      addedBy: this.mapAuditUser(row.addedBy),
      removedBy: this.mapAuditUser(row.removedBy),
    };
  }

  private parseLosUserId(userId: string): bigint {
    try {
      return BigInt(userId);
    } catch {
      throw new BadRequestException('Invalid LOS user session.');
    }
  }

  async list() {
    const rows = await this.prisma.read.postBreSkipMobile.findMany({
      include: skipMobileInclude,
      orderBy: [{ isActive: 'desc' }, { addedAt: 'desc' }],
    });
    return rows.map((row) => this.mapRow(row));
  }

  async add(userId: string, dto: CreatePostBreSkipMobileDto) {
    const mobileNumber = dto.mobileNumber.trim();
    const addedByUserId = this.parseLosUserId(userId);
    const reason = dto.reason?.trim() || null;

    const existing = await this.prisma.client.postBreSkipMobile.findUnique({
      where: { mobileNumber },
      include: skipMobileInclude,
    });

    if (existing?.isActive) {
      throw new ConflictException('This mobile number is already on the skip list.');
    }

    const row = existing
      ? await this.prisma.client.postBreSkipMobile.update({
          where: { id: existing.id },
          data: {
            reason,
            isActive: true,
            addedByUserId,
            addedAt: new Date(),
            removedByUserId: null,
            removedAt: null,
          },
          include: skipMobileInclude,
        })
      : await this.prisma.client.postBreSkipMobile.create({
          data: {
            mobileNumber,
            reason,
            isActive: true,
            addedByUserId,
            addedAt: new Date(),
          },
          include: skipMobileInclude,
        });

    return this.mapRow(row);
  }

  async remove(userId: string, id: number) {
    const removedByUserId = this.parseLosUserId(userId);
    const existing = await this.prisma.client.postBreSkipMobile.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Mobile number not found.');
    }
    if (!existing.isActive) {
      throw new BadRequestException('This mobile number is not on the skip list.');
    }

    const row = await this.prisma.client.postBreSkipMobile.update({
      where: { id },
      data: {
        isActive: false,
        removedByUserId,
        removedAt: new Date(),
      },
      include: skipMobileInclude,
    });
    return this.mapRow(row);
  }
}
