import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Optional vendor for an LOS penny-drop recheck. Omit to use the primary configured vendor. */
export class RecheckPennyDropDto {
  @ApiPropertyOptional({
    description:
      'vendor_name of an ACTIVE `penny_drop` row in vendor API config. Omit to use the primary vendor.',
    example: 'Credostack',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vendor?: string;
}
