import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LosLoanRepaymentSyncService } from '../los/services/los-loan-repayment-sync.service';

function isRazorpayRepaymentCronEnabled(): boolean {
  const raw = process.env.RAZORPAY_REPAYMENT_CRON_ENABLED?.trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'no';
}

@Injectable()
export class RazorpayRepaymentStatusCronService implements OnModuleInit {
  private readonly logger = new Logger(RazorpayRepaymentStatusCronService.name);

  constructor(private readonly repaymentSync: LosLoanRepaymentSyncService) {}

  onModuleInit(): void {
    if (!isRazorpayRepaymentCronEnabled()) {
      this.logger.warn(
        'In-app Razorpay repayment cron is disabled (RAZORPAY_REPAYMENT_CRON_ENABLED=false).',
      );
      return;
    }
    this.logger.log(
      'In-app Razorpay repayment cron registered (every 5 minutes, orders at least 30 minutes old).',
    );
    void this.repaymentSync.backfillOpenRazorpayLoans().catch((error: unknown) => {
      this.logger.error(
        `[razorpay-backfill] ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** Fetch Razorpay for created/authorized orders after 30 minutes, and post captured or failed. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleStaleRazorpayOrders(): Promise<void> {
    if (!isRazorpayRepaymentCronEnabled()) return;
    await this.repaymentSync.syncStaleRazorpayOrders();
  }
}
