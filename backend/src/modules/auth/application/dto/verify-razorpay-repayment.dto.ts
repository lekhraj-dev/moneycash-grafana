import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class VerifyRazorpayRepaymentDto {
  @ApiProperty({ description: 'Razorpay order id from the checkout handler.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  razorpay_order_id!: string;

  @ApiProperty({ description: 'Razorpay payment id from the checkout handler.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  razorpay_payment_id!: string;

  @ApiProperty({ description: 'HMAC signature from the checkout handler.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  razorpay_signature!: string;
}
