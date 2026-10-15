import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/** Optional vendor for an LOS CIBIL recheck. Omit to use the configured fallback chain. */
export class CheckCibilDto {
  @ApiPropertyOptional({
    enum: ['tenacio', 'cibil07'],
    description: 'Pull CIBIL from this vendor only. Omit to follow the configured cibil_fetch chain.',
  })
  @IsOptional()
  @IsIn(['tenacio', 'cibil07'])
  vendor?: 'tenacio' | 'cibil07';
}
