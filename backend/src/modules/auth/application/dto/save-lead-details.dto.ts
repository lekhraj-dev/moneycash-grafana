import { GENDER_KEYS } from '../../../../common/constants/gender.constants';
import { OCCUPATION_KEYS } from '../../../../common/constants/occupation.constants';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, Min } from 'class-validator';
import {
  PERSON_NAME_PATTERN,
  PERSON_NAME_VALIDATION_MESSAGE,
} from '../../../../common/utils/person-name.util';
import { EMAIL_CORRECT_MESSAGE } from '../../infrastructure/utils/email.util';

export class SaveLeadDetailsDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Defaults to the customer’s active lead when omitted.' })
  @IsOptional()
  @IsUUID()
  leadUuid?: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @Matches(PERSON_NAME_PATTERN, { message: PERSON_NAME_VALIDATION_MESSAGE })
  fullName!: string;

  @ApiProperty({ description: 'Date of birth as YYYY-MM-DD' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dob!: string;

  @ApiProperty({ enum: GENDER_KEYS })
  @IsIn(GENDER_KEYS)
  gender!: (typeof GENDER_KEYS)[number];

  @ApiProperty({ enum: OCCUPATION_KEYS })
  @IsIn(OCCUPATION_KEYS)
  occupation!: (typeof OCCUPATION_KEYS)[number];

  @ApiProperty()
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  addressLine1!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  addressLine2?: string;

  @ApiProperty({
    description:
      'Contact email collected on the address step. Not OTP-verified; may differ from the post-approval email.',
    example: 'borrower@example.com',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail({}, { message: EMAIL_CORRECT_MESSAGE })
  @MaxLength(150, { message: EMAIL_CORRECT_MESSAGE })
  emailId!: string;

  @ApiProperty({
    description: 'City name from lookup, or "City, ST" when editing an existing profile',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  currentCity!: string;

  @ApiPropertyOptional({
    description:
      'When set, must match an active `city.id` from `GET /lookup/cities` (preferred over parsing `currentCity`).',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === '' || value === undefined || value === null) return undefined;
    const n = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
    return Number.isFinite(n) ? n : undefined;
  })
  @IsInt()
  @Min(1)
  currentCityId?: number;

  @ApiProperty()
  @IsString()
  @Matches(/^\d{6}$/)
  pincode!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  monthlyIncome?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  annualTurnover?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  annualProfit?: string;

  @ApiProperty()
  @IsBoolean()
  creditConsentAccepted!: boolean;

  @ApiPropertyOptional({ description: '10-character PAN (optional if already verified earlier).' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/i)
  panNumber?: string;
}
