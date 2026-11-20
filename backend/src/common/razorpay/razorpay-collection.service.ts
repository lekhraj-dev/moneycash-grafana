import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Razorpay from 'razorpay';
import type { Orders } from 'razorpay/dist/types/orders';
import type { Payments } from 'razorpay/dist/types/payments';
import { VendorApiService } from '../vendor/vendor-api.service';
import {
  razorpayCheckoutSignature,
  razorpaySignatureMatches,
  razorpayWebhookSignature,
} from './razorpay-signature.util';

const ORDERS_URL = 'https://api.razorpay.com/v1/orders';
const MIN_AMOUNT_PAISE = 100;

export type RazorpayCheckoutPayload = {
  keyId: string;
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  /** Merchant name shown in Standard Checkout. Zonex loans use the Zonex brand. */
  name: string;
  description: string;
  prefill: {
    name: string;
    email: string;
    contact: string;
  };
};

export type RazorpayOrderResult = {
  id: string;
  amountPaise: number;
  currency: string;
  receipt: string;
};

export function inrToPaise(amountInr: number): number {
  return Math.round(amountInr * 100);
}

function envTrim(config: ConfigService, key: string): string {
  const direct = process.env[key];
  if (direct != null && String(direct).trim().length > 0) return String(direct).trim();
  const fromNest = config.get<string>(key);
  if (fromNest != null && String(fromNest).trim().length > 0) return String(fromNest).trim();
  return '';
}

function failureOf(error: unknown): { statusCode: number | null; description: string } {
  if (error && typeof error === 'object') {
    const row = error as { statusCode?: unknown; error?: { description?: unknown }; message?: unknown };
    const parsed =
      typeof row.statusCode === 'number'
        ? row.statusCode
        : Number.parseInt(String(row.statusCode ?? ''), 10);
    const description =
      typeof row.error?.description === 'string' && row.error.description.trim()
        ? row.error.description.trim()
        : typeof row.message === 'string'
          ? row.message
          : 'Razorpay request failed';
    return { statusCode: Number.isFinite(parsed) ? parsed : null, description };
  }
  return {
    statusCode: null,
    description: error instanceof Error ? error.message : 'Razorpay request failed',
  };
}

function amountPaiseOf(amount: number | string | undefined): number | null {
  if (typeof amount === 'number' && Number.isFinite(amount)) return Math.round(amount);
  if (typeof amount === 'string' && amount.trim()) {
    const parsed = Number.parseInt(amount, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function razorpayNotes(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const notes: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string' && raw.trim()) notes[key] = raw.trim();
    else if (typeof raw === 'number' && Number.isFinite(raw)) notes[key] = String(raw);
  }
  return notes;
}

@Injectable()
export class RazorpayCollectionService {
  private readonly logger = new Logger(RazorpayCollectionService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly vendorApi: VendorApiService,
  ) {}

  keyId(): string {
    return envTrim(this.config, 'RAZORPAY_KEY_ID');
  }

  webhookSecret(): string {
    return envTrim(this.config, 'RAZORPAY_WEBHOOK_SECRET');
  }

  checkoutSignatureMatches(orderId: string, paymentId: string, signature: string): boolean {
    const secret = this.keySecret();
    if (!secret || !orderId.trim() || !paymentId.trim() || !signature.trim()) return false;
    const expected = razorpayCheckoutSignature(orderId.trim(), paymentId.trim(), secret);
    return razorpaySignatureMatches(signature, expected);
  }

  webhookSignatureMatches(rawBody: Buffer, signature: string): boolean {
    const secret = this.webhookSecret();
    if (!secret || !signature.trim() || rawBody.length === 0) return false;
    const expected = razorpayWebhookSignature(rawBody, secret);
    return razorpaySignatureMatches(signature, expected);
  }

  async createOrder(input: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
    leadId?: bigint | null;
  }): Promise<RazorpayOrderResult> {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise < MIN_AMOUNT_PAISE) {
      throw new BadRequestException('Amount must be at least 100 paise.');
    }
    const receipt = input.receipt.trim().slice(0, 40);
    if (!receipt) throw new BadRequestException('A receipt is required to create a payment order.');

    const body: Orders.RazorpayOrderCreateRequestBody = {
      amount: input.amountPaise,
      currency: 'INR',
      receipt,
      notes: input.notes,
      payment: {
        capture: 'automatic',
        capture_options: {
          automatic_expiry_period: 12,
          manual_expiry_period: 7200,
          refund_speed: 'optimum',
        },
      },
    };

    const order = await this.call<Orders.RazorpayOrder>({
      serviceName: 'razorpay-create-order',
      method: 'POST',
      requestPath: ORDERS_URL,
      requestPayload: body,
      leadId: input.leadId,
      run: (client) => client.orders.create(body),
    });

    const amountPaise = amountPaiseOf(order.amount);
    if (!order.id?.startsWith('order_') || amountPaise == null) {
      throw new InternalServerErrorException('Razorpay did not return a payment order.');
    }
    return {
      id: order.id,
      amountPaise,
      currency: order.currency || 'INR',
      receipt: (order.receipt ?? receipt).slice(0, 40),
    };
  }

  async fetchPayment(paymentId: string, leadId?: bigint | null): Promise<Payments.RazorpayPayment> {
    const id = paymentId.trim();
    return this.call({
      serviceName: 'razorpay-fetch-payment',
      method: 'GET',
      requestPath: `https://api.razorpay.com/v1/payments/${id}`,
      requestPayload: { paymentId: id },
      leadId,
      run: (client) => client.payments.fetch(id),
    });
  }

  async capturePayment(
    paymentId: string,
    amountPaise: number,
    currency: string,
    leadId?: bigint | null,
  ): Promise<Payments.RazorpayPayment> {
    const id = paymentId.trim();
    return this.call({
      serviceName: 'razorpay-capture-payment',
      method: 'POST',
      requestPath: `https://api.razorpay.com/v1/payments/${id}/capture`,
      requestPayload: { paymentId: id, amount: amountPaise, currency },
      leadId,
      run: (client) => client.payments.capture(id, amountPaise, currency),
    });
  }

  async fetchOrderPayments(
    orderId: string,
    leadId?: bigint | null,
  ): Promise<Payments.RazorpayPayment[]> {
    const id = orderId.trim();
    const page = await this.call<{ items?: Payments.RazorpayPayment[] }>({
      serviceName: 'razorpay-order-payments',
      method: 'GET',
      requestPath: `https://api.razorpay.com/v1/orders/${id}/payments`,
      requestPayload: { orderId: id },
      leadId,
      run: (client) => client.orders.fetchPayments(id),
    });
    return Array.isArray(page.items) ? page.items : [];
  }

  private keySecret(): string {
    return envTrim(this.config, 'RAZORPAY_KEY_SECRET');
  }

  private client(): Razorpay {
    const key_id = this.keyId();
    const key_secret = this.keySecret();
    if (!key_id || !key_secret) {
      throw new InternalServerErrorException('Razorpay is not configured.');
    }
    return new Razorpay({ key_id, key_secret });
  }

  private async call<T>(input: {
    serviceName: string;
    method: 'GET' | 'POST';
    requestPath: string;
    requestPayload: unknown;
    leadId?: bigint | null;
    run: (client: Razorpay) => Promise<T>;
  }): Promise<T> {
    const requestedAt = new Date();
    try {
      const result = await input.run(this.client());
      await this.vendorApi.auditOutboundCall({
        providerName: 'Razorpay',
        serviceName: input.serviceName,
        requestMethod: input.method,
        requestPath: input.requestPath,
        leadId: input.leadId,
        requestPayload: input.requestPayload,
        responsePayload: result,
        httpStatus: 200,
        requestedAt,
        respondedAt: new Date(),
      });
      return result;
    } catch (error) {
      const failure = failureOf(error);
      await this.vendorApi.auditOutboundCall({
        providerName: 'Razorpay',
        serviceName: input.serviceName,
        requestMethod: input.method,
        requestPath: input.requestPath,
        leadId: input.leadId,
        requestPayload: input.requestPayload,
        responsePayload: { description: failure.description, statusCode: failure.statusCode },
        httpStatus: failure.statusCode,
        requestedAt,
        respondedAt: new Date(),
      });
      this.logger.error(
        `[razorpay] ${input.serviceName} failed status=${failure.statusCode ?? 'n/a'}: ${failure.description}`,
      );
      if (failure.statusCode === 401) {
        throw new UnauthorizedException('Razorpay rejected the API credentials.');
      }
      throw new InternalServerErrorException('Payment was unsuccessful. Please try again.');
    }
  }
}
