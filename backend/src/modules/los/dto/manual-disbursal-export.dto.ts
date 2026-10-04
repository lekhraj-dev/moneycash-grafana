import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsString, MaxLength } from 'class-validator';

export class ManualDisbursalExportDto {
  @ApiProperty({
    type: [String],
    example: ['0b7d1c9e-4f7a-4a53-9f4e-2d1a6c8b9e10'],
    description: 'UUIDs of APPROVED or DISBURSAL_FAILED applications to include in the IDFC BLKPAY workbook.',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  applicationUuids!: string[];
}
