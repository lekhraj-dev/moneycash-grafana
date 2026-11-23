import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { LEAD_INR_AMOUNT_MAX_DIGITS } from '../constants/lead.constants';

/** Parse optional INR amount strings (digits only after stripping separators). */
export function parseOptionalInrAmount(raw: string | undefined | null): Prisma.Decimal | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const digits = raw.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (!digits) {
    return null;
  }
  if (digits.length > LEAD_INR_AMOUNT_MAX_DIGITS) {
    throw new BadRequestException('Amount is too large. Please enter a valid amount.');
  }
  return new Prisma.Decimal(digits);
}
