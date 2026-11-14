import { NextRequest } from 'next/server';
import { proxyCustomerApiRequest } from '@/lib/api-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * Razorpay payment webhook (public customer host):
 *   https://moneycash.in/api/webhooks/razorpay/payment
 *
 * Forwards the raw body to Nest `{API_SERVER_URL}/webhooks/razorpay/payment`.
 * The signature is over those exact bytes, so this proxy does not re-encode the body.
 */
async function handle(request: NextRequest) {
  return proxyCustomerApiRequest(request, ['webhooks', 'razorpay', 'payment'], {
    timeoutMs: 90_000,
  });
}

export const POST = handle;
