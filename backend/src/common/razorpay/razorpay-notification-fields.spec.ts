import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { razorpayNotificationDetails } from './razorpay-notification-fields';

const qrPayment = {
  event: 'payment.captured',
  entity: 'event',
  payload: {
    payment: {
      entity: {
        id: 'pay_U6Du9dTx9HPDc9',
        fee: 3,
        tax: 0,
        upi: {
          vpa: 'qr.payer@okaxis',
          flow: 'intent',
          payer_account_type: 'bank_account',
        },
        vpa: 'qr.payer@okaxis',
        email: null,
        notes: [],
        amount: 100,
        method: 'upi',
        status: 'captured',
        contact: null,
        currency: 'INR',
        order_id: 'order_U6Dt7N8ymMSKLh',
        description: 'QRv2 Payment',
        acquirer_data: { rrn: '633485247128' },
      },
    },
  },
};

describe('razorpayNotificationDetails', () => {
  it('keeps QR payment details when notes is an empty array', () => {
    const details = razorpayNotificationDetails(qrPayment);
    assert.equal(details.event, 'payment.captured');
    assert.equal(details.paymentId, 'pay_U6Du9dTx9HPDc9');
    assert.equal(details.orderId, 'order_U6Dt7N8ymMSKLh');
    assert.equal(details.status, 'captured');
    assert.equal(details.amount, '100');
    assert.equal(details.currency, 'INR');
    assert.equal(details.method, 'upi');
    assert.equal(details.description, 'QRv2 Payment');
    assert.equal(details.vpa, 'qr.payer@okaxis');
    assert.equal(details.rrn, '633485247128');
    assert.equal(details.fee, '3');
    assert.equal(details.tax, '0');
    assert.equal(details.email, null);
    assert.equal(details.contact, null);
    assert.equal(details.loanUuid, '');
  });

  it('reads the loan from checkout notes and falls back to the UPI vpa', () => {
    const details = razorpayNotificationDetails({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_checkout',
            amount: 10000,
            status: 'captured',
            order_id: 'order_checkout',
            method: 'upi',
            notes: { loan_uuid: '7b7fe57c-26e1-4198-a90e-7fc7b9ac5d5f' },
            upi: { vpa: 'payer@okaxis' },
            acquirer_data: { upi_transaction_id: 'upi-txn-1' },
          },
        },
      },
    });
    assert.equal(details.loanUuid, '7b7fe57c-26e1-4198-a90e-7fc7b9ac5d5f');
    assert.equal(details.vpa, 'payer@okaxis');
    assert.equal(details.rrn, 'upi-txn-1');
  });
});
