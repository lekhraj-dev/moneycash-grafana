import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class CreateEntityNoteDto {
  @ApiProperty({
    example: 'Customer confirmed salary credit date as the 1st of every month.',
    minLength: 1,
    maxLength: 2000,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  note!: string;
}
