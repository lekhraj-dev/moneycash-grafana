import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsString, MaxLength } from 'class-validator';

export class UpdateLosRolePermissionsDto {
  @ApiProperty({ type: [String], example: ['leads.view', 'applications.view'] })
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  permissionKeys!: string[];
}
