import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';

export class ForgotPasswordDto {
  @ApiProperty({ example: 'agent@moneycash.in' })
  @IsEmail()
  @IsNotEmpty()
  email!: string;
}
