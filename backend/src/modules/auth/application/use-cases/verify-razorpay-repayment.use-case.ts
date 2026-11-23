import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { RazorpayRepaymentService } from '../../../../common/razorpay/razorpay-repayment.service';
import { PrismaService } from '../../../../prisma/prisma.service';
import { CustomerRepository } from '../../infrastructure/repositories/customer.repository';

@Injectable()
export class VerifyRazorpayRepaymentUseCase {
  constructor(
    private readonly customers: CustomerRepository,
    private readonly prisma: PrismaService,
    private readonly razorpayRepayment: RazorpayRepaymentService,
  ) {}

  async execute(
    req: Request,
    applicationUuid: string,
    body: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
  ): Promise<{
    success: true;
    applicationUuid: string;
    loanClosed: boolean;
    amountInr: string | null;
    repaymentUuid: string | null;
    redirectPath: string;
  }> {
    const session = req.customerSession;
    if (!session) {
      throw new UnauthorizedException('Sign in with mobile OTP before continuing.');
    }
    const customer = await this.customers.findByUuid(undefined, session.sub);
    if (!customer) {
      throw new UnauthorizedException('Customer not found.');
    }

    const application = await this.prisma.client.application.findFirst({
      where: { uuid: applicationUuid, customerId: customer.id },
      select: { uuid: true },
    });
    if (!application) {
      throw new NotFoundException('Application not found.');
    }

    const outcome = await this.razorpayRepayment.confirmCheckout({
      orderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id,
      signature: body.razorpay_signature,
      applicationUuid: application.uuid,
    });
    if (outcome.outcome !== 'settled' && outcome.outcome !== 'already_settled') {
      throw new BadRequestException(outcome.message || 'Payment was not captured.');
    }

    return {
      success: true,
      applicationUuid: application.uuid,
      loanClosed: outcome.loanClosed,
      amountInr: outcome.amountInr,
      repaymentUuid: outcome.repaymentUuid,
      redirectPath: '/my-account',
    };
  }
}
