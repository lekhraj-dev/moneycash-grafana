import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsString, Matches, MaxLength } from 'class-validator';

export class RejectedCaseDisbursalDto {
  @ApiProperty({
    type: [String],
    example: ['MCA2026K7M2Q', 'APP2026ABCD12'],
    description: 'Public application numbers of rejected cases. One NBFC, date, and UTR apply to all of them.',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  applicationNumbers!: string[];

  @ApiProperty({ enum: ['AASRA', 'ZONEX'], example: 'ZONEX' })
  @IsIn(['AASRA', 'ZONEX'])
  nbfc!: 'AASRA' | 'ZONEX';

  @ApiProperty({ example: '2026-11-14', description: 'Calendar date the money was disbursed (YYYY-MM-DD). Not in the future.' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  disbursedDate!: string;

  @ApiProperty({ example: 'HDFCN52026111412345678', description: 'UTR of the payout already made. Written on every loan in this request.' })
  @IsString()
  @MaxLength(50)
  @Matches(/^[A-Za-z0-9][A-Za-z0-9/-]{5,49}$/)
  utr!: string;

  @ApiProperty({
    description: 'When true, email the Sanction cum KFS for the selected NBFC. The NBFC is saved either way.',
  })
  @IsBoolean()
  sendSanctionKfs!: boolean;
}
