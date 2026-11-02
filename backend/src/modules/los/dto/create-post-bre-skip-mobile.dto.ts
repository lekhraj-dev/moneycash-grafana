import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

export class CreatePostBreSkipMobileDto {
  @ApiProperty({ example: '9876543210' })
  @IsString()
  @Matches(INDIAN_MOBILE, { message: 'mobileNumber must be a 10-digit Indian mobile starting with 6–9.' })
  mobileNumber!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
