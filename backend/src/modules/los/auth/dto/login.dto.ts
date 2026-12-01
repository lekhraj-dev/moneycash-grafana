import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class LosLoginDto {
  @ApiProperty({ example: 'admin@moneycash.in' })
  @IsEmail()
  @IsNotEmpty()
  email!: string;

  @ApiProperty({ example: 'Secret123!' })
  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  password!: string;

  @ApiProperty({ description: 'Cloudflare Turnstile token from the LOS login widget' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  captchaToken!: string;
}
