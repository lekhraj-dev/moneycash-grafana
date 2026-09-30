import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateNamedMasterDto {
  @ApiProperty({ example: 'Salaried', maxLength: 50 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(50)
  name!: string;

  @ApiPropertyOptional({ description: 'Whether the record is active on creation (defaults to true)' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
