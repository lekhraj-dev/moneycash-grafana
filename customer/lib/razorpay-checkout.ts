import { verifyCustomerRepayment, type RazorpayCheckoutPayload, type VerifyRazorpayRepaymentResult } from './api/customer-loans';

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

type RazorpaySuccess = {
  razorpay_payment_id?: string;
  razorpay_order_id?: string;
  razorpay_signature?: string;
};

type RazorpayFailure = {
  error?: {
    description?: string;
  };
};

type RazorpayInstance = {
  open: () => void;
  on: (event: 'payment.failed', handler: (response: RazorpayFailure) => void) => void;
};

type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

function loadRazorpayCheckout(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay checkout is only available in the browser.'));
  }
  if (window.Razorpay) return Promise.resolve();

  const existing = document.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SRC}"]`);
  if (existing) {
    return new Promise((resolve, reject) => {
      if (window.Razorpay) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Could not load Razorpay checkout.')), { once: true });
    });
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Could not load Razorpay checkout.'));
    document.body.appendChild(script);
  });
}

/** Opens Razorpay Standard Checkout and verifies the handler payload with our backend. */
export async function openRazorpayCheckout(
  applicationUuid: string,
  checkout: RazorpayCheckoutPayload,
): Promise<VerifyRazorpayRepaymentResult> {
  await loadRazorpayCheckout();
  const Razorpay = window.Razorpay;
  if (!Razorpay) {
    throw new Error('Could not load Razorpay checkout.');
  }
  if (!checkout.keyId || !checkout.orderId || checkout.amountPaise < 100) {
    throw new Error('Payment could not be started. Please try again.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let handlerStarted = false;
    let failedMessage: string | null = null;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      action();
    };

    const instance = new Razorpay({
      key: checkout.keyId,
      amount: checkout.amountPaise,
      currency: checkout.currency,
      name: checkout.name,
      description: checkout.description,
      order_id: checkout.orderId,
      prefill: checkout.prefill,
      theme: { color: '#1496F3' },
      handler: (response: RazorpaySuccess) => {
        handlerStarted = true;
        const paymentId = response.razorpay_payment_id?.trim() ?? '';
        const orderId = response.razorpay_order_id?.trim() ?? '';
        const signature = response.razorpay_signature?.trim() ?? '';
        if (!paymentId || !orderId || !signature) {
          finish(() => reject(new Error('Payment confirmation was incomplete. If money was deducted, contact support.')));
          return;
        }
        void verifyCustomerRepayment(applicationUuid, {
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
        })
          .then((result) => {
            if (!result?.success) {
              finish(() => reject(new Error('Unable to confirm this payment.')));
              return;
            }
            finish(() => resolve(result));
          })
          .catch((error: unknown) => {
            finish(() => reject(error instanceof Error ? error : new Error('Unable to confirm this payment.')));
          });
      },
      modal: {
        ondismiss: () => {
          if (handlerStarted) return;
          finish(() => reject(new Error(failedMessage || 'Payment was cancelled.')));
        },
      },
    });

    instance.on('payment.failed', (response) => {
      failedMessage = response.error?.description?.trim() || 'Payment was unsuccessful. Please try again.';
    });
    instance.open();
  });
}
