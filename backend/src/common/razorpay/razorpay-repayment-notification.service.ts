import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { razorpayNotificationDetails } from './razorpay-notification-fields';

function jsonText(value: unknown): string {
  return JSON.stringify(value ?? null);
}

@Injectable()
export class RazorpayRepaymentNotificationService {
  private readonly logger = new Logger(RazorpayRepaymentNotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Persist the exact inbound Razorpay webhook before we process it. */
  async begin(body: unknown): Promise<bigint | null> {
    try {
      const details = razorpayNotificationDetails(body);
      const now = new Date();
      const uuid = randomUUID();
      await this.prisma.client.$executeRaw`
        INSERT INTO razorpay_repayment_notification (
          uuid,
          event,
          payment_id,
          order_id,
          status,
          amount,
          currency,
          method,
          description,
          vpa,
          rrn,
          fee,
          tax,
          email,
          contact,
          payload,
          created_at,
          updated_at
        ) VALUES (
          ${uuid},
          ${details.event},
          ${details.paymentId},
          ${details.orderId},
          ${details.status},
          ${details.amount},
          ${details.currency},
          ${details.method},
          ${details.description},
          ${details.vpa},
          ${details.rrn},
          ${details.fee},
          ${details.tax},
          ${details.email},
          ${details.contact},
          ${jsonText(body)},
          ${now},
          ${now}
        )
      `;
      const rows = await this.prisma.client.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM razorpay_repayment_notification
        WHERE uuid = ${uuid}
        LIMIT 1
      `;
      const id = rows[0]?.id ?? null;
      const loanUuid = details.loanUuid || (await this.loanUuidForOrder(details.orderId));
      if (id != null && loanUuid) await this.attachLoan(id, loanUuid);
      return id;
    } catch (error) {
      this.logger.warn(
        `[razorpay-notify] Could not persist webhook: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  async finish(id: bigint | null, outcome: { result: string; code?: string }): Promise<void> {
    if (id == null) return;
    try {
      await this.prisma.client.$executeRaw`
        UPDATE razorpay_repayment_notification
        SET
          process_result = ${outcome.result.slice(0, 20)},
          process_code = ${outcome.code?.slice(0, 64) ?? null},
          updated_at = ${new Date()}
        WHERE id = ${id}
      `;
    } catch (error) {
      this.logger.warn(
        `[razorpay-notify] Could not finish id=${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** Checkout orders store loan_uuid on the create-order request. QR payments do not. */
  private async loanUuidForOrder(orderId: string): Promise<string> {
    if (!orderId.startsWith('order_')) return '';
    try {
      const rows = await this.prisma.client.$queryRaw<Array<{ loan_uuid: string | null }>>`
        SELECT JSON_UNQUOTE(JSON_EXTRACT(request_payload, '$.notes.loan_uuid')) AS loan_uuid
        FROM vendor_api_log
        WHERE service_name = 'razorpay-create-order'
          AND http_status = 200
          AND JSON_UNQUOTE(JSON_EXTRACT(response_payload, '$.id')) = ${orderId}
        ORDER BY id DESC
        LIMIT 1
      `;
      const loanUuid = rows[0]?.loan_uuid?.trim() ?? '';
      return loanUuid && loanUuid !== 'null' ? loanUuid : '';
    } catch (error) {
      this.logger.warn(
        `[razorpay-notify] Could not resolve order=${orderId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return '';
    }
  }

  private async attachLoan(id: bigint, loanUuid: string): Promise<void> {
    try {
      const loans = await this.prisma.client.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM loan_account WHERE uuid = ${loanUuid} LIMIT 1
      `;
      const loanAccountId = loans[0]?.id;
      if (loanAccountId == null) return;
      await this.prisma.client.$executeRaw`
        UPDATE razorpay_repayment_notification
        SET loan_account_id = ${loanAccountId}, updated_at = ${new Date()}
        WHERE id = ${id}
      `;
    } catch (error) {
      this.logger.warn(
        `[razorpay-notify] Could not attach loan id=${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
