import { Controller, Headers, HttpCode, Logger, Post, Req, Res, ServiceUnavailableException } from '@nestjs/common';
import { ApiExcludeController, ApiOperation } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Payments } from 'razorpay/dist/types/payments';
import { RazorpayCollectionService } from '../../../common/razorpay/razorpay-collection.service';
import { RazorpayRepaymentNotificationService } from '../../../common/razorpay/razorpay-repayment-notification.service';
import { RazorpayRepaymentService } from '../../../common/razorpay/razorpay-repayment.service';
import { VendorApiService } from '../../../common/vendor/vendor-api.service';

type RawBodyRequest = Request & { rawBody?: Buffer };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function paymentFromWebhook(body: unknown): Payments.RazorpayPayment | null {
  const root = asRecord(body);
  const payload = asRecord(root?.payload);
  const payment = asRecord(asRecord(payload?.payment)?.entity);
  if (!payment) return null;
  const id = typeof payment.id === 'string' ? payment.id.trim() : '';
  const status = typeof payment.status === 'string' ? payment.status : '';
  if (!id.startsWith('pay_') || !status) return null;
  return payment as unknown as Payments.RazorpayPayment;
}

@ApiExcludeController()
@Controller('webhooks/razorpay')
export class RazorpayRepaymentWebhookController {
  private readonly logger = new Logger(RazorpayRepaymentWebhookController.name);

  constructor(
    private readonly razorpay: RazorpayCollectionService,
    private readonly repayment: RazorpayRepaymentService,
    private readonly notifications: RazorpayRepaymentNotificationService,
    private readonly vendorApi: VendorApiService,
  ) {}

  /**
   * Razorpay server-to-server notify. Configure in the dashboard for
   * `payment.captured`, `payment.authorized`, and `payment.failed`:
   *   https://<customer-host>/api/webhooks/razorpay/payment
   * Customer Next forwards the raw body to Nest. Signature is HMAC-SHA256 of that body.
   */
  @Post('payment')
  @HttpCode(200)
  @ApiOperation({ summary: 'Razorpay payment webhook — settle a captured repayment' })
  async handle(
    @Req() req: RawBodyRequest,
    @Res() res: Response,
    @Headers('x-razorpay-signature') signature: string | undefined,
  ): Promise<void> {
    const requestedAt = new Date();
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : null;
    let httpStatus = 200;
    let body: Record<string, unknown> = { ok: false, result: 'error', code: 'unhandled' };
    let notificationId: bigint | null = null;

    try {
      if (!this.razorpay.webhookSecret()) {
        throw new ServiceUnavailableException('Razorpay webhook secret is not configured.');
      }
      if (!rawBody || !signature?.trim()) {
        httpStatus = 400;
        body = { ok: false, result: 'error', code: 'missing_signature' };
      } else if (!this.razorpay.webhookSignatureMatches(rawBody, signature)) {
        httpStatus = 400;
        body = { ok: false, result: 'error', code: 'signature_mismatch' };
      } else {
        const parsed = JSON.parse(rawBody.toString('utf8')) as unknown;
        notificationId = await this.notifications.begin(parsed);
        const event = asRecord(parsed)?.event;
        const eventName = typeof event === 'string' ? event : '';
        if (
          eventName !== 'payment.captured' &&
          eventName !== 'payment.authorized' &&
          eventName !== 'payment.failed'
        ) {
          body = { ok: true, result: 'ignored', code: eventName || 'ignored' };
        } else {
          const payment = paymentFromWebhook(parsed);
          if (!payment) {
            httpStatus = 400;
            body = { ok: false, result: 'error', code: 'missing_payment' };
          } else {
            const settled = await this.repayment.settleWebhookPayment(payment);
            const paid = settled.outcome === 'settled' || settled.outcome === 'already_settled';
            body = {
              ok: paid || settled.outcome === 'pending' || settled.outcome === 'ignored',
              result: settled.outcome,
              code: settled.outcome,
              paymentId: settled.paymentId,
              loanClosed: settled.loanClosed,
            };
            if (settled.outcome === 'mismatch') {
              this.logger.error(
                `[razorpay-webhook] Not settling payment=${settled.paymentId}: ${settled.message ?? 'mismatch'}`,
              );
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        httpStatus = 503;
        body = { ok: false, result: 'error', code: 'webhook_unconfigured' };
      } else {
        httpStatus = 500;
        body = {
          ok: false,
          result: 'error',
          code: 'webhook_failed',
          message: error instanceof Error ? error.message : 'webhook_failed',
        };
        this.logger.error(
          `[razorpay-webhook] Unhandled error: ${error instanceof Error ? error.message : String(error)}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }

    await this.notifications.finish(notificationId, {
      result: typeof body.result === 'string' ? body.result : 'error',
      code: typeof body.code === 'string' ? body.code : undefined,
    });

    await this.vendorApi.auditOutboundCall({
      providerName: 'Razorpay',
      serviceName: 'razorpay-webhook',
      requestMethod: 'POST',
      requestPath: '/api/webhooks/razorpay/payment',
      requestPayload: rawBody ? { bytes: rawBody.length } : { missingRawBody: true },
      responsePayload: body,
      httpStatus,
      requestedAt,
      respondedAt: new Date(),
    });

    res.status(httpStatus).json(body);
  }
}
