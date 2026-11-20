import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  paymentModeFromRazorpayMethod,
  razorpayCheckoutSignature,
  razorpaySignatureMatches,
  razorpayWebhookSignature,
} from './razorpay-signature.util';

describe('razorpayCheckoutSignature', () => {
  it('matches HMAC-SHA256 of order_id|payment_id', () => {
    const secret = 'test_secret';
    const expected = createHmac('sha256', secret).update('order_1|pay_1').digest('hex');
    assert.equal(razorpayCheckoutSignature('order_1', 'pay_1', secret), expected);
    assert.equal(razorpaySignatureMatches(expected, razorpayCheckoutSignature('order_1', 'pay_1', secret)), true);
    assert.equal(razorpaySignatureMatches('not-the-signature', expected), false);
  });
});

describe('razorpayWebhookSignature', () => {
  it('signs the raw body bytes', () => {
    const body = Buffer.from('{"event":"payment.captured"}');
    const secret = 'whsec_test';
    const expected = createHmac('sha256', secret).update(body).digest('hex');
    assert.equal(razorpayWebhookSignature(body, secret), expected);
  });
});

describe('paymentModeFromRazorpayMethod', () => {
  it('maps card, netbanking, wallet, and upi', () => {
    assert.equal(paymentModeFromRazorpayMethod('card'), 'CARD');
    assert.equal(paymentModeFromRazorpayMethod('netbanking'), 'NETBANKING');
    assert.equal(paymentModeFromRazorpayMethod('wallet'), 'WALLET');
    assert.equal(paymentModeFromRazorpayMethod('upi'), 'UPI');
    assert.equal(paymentModeFromRazorpayMethod('bank_transfer'), 'NEFT');
    assert.equal(paymentModeFromRazorpayMethod('unknown'), 'UPI');
  });
});
