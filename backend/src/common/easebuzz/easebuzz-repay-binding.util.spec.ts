import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkEasyCollectLoanBinding,
  easebuzzPaymentVendorRef,
  easebuzzRepayLoanLookupKeys,
  isEasyCollectWebhookPayload,
  parseEasebuzzAddedOn,
} from './easebuzz-repay-binding.util';

const LOAN_UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const APP_UUID = '11111111-2222-3333-4444-555555555555';
const LOAN_NUMBER = 'APP20262BRQJ';

const loan = {
  uuid: LOAN_UUID,
  loanNumber: LOAN_NUMBER,
  application: { uuid: APP_UUID },
};

describe('easebuzzRepayLoanLookupKeys', () => {
  it('reads Pay Now udf1 as a loan UUID', () => {
    const keys = easebuzzRepayLoanLookupKeys({ udf1: LOAN_UUID, txnid: `${LOAN_NUMBER}1757311338000` }, null);
    assert.deepEqual(keys.uuids, [LOAN_UUID]);
    assert.deepEqual(keys.publicIds, []);
  });

  it('reads EasyCollect udf1/txnid as the public loan number', () => {
    const loanNumbers = [LOAN_NUMBER, 'MCA2026K7M2Q'];
    for (const loanNumber of loanNumbers) {
      const keys = easebuzzRepayLoanLookupKeys(
        { udf1: loanNumber, txnid: loanNumber, udf2: 'Due 10-09-2026', udf3: '30000' },
        null,
      );
      assert.deepEqual(keys.uuids, []);
      assert.deepEqual(keys.publicIds, [loanNumber]);
    }
  });
});

describe('isEasyCollectWebhookPayload', () => {
  it('detects EasyCollect productinfo and easy_collect surl/furl', () => {
    assert.equal(
      isEasyCollectWebhookPayload({
        txnid: LOAN_NUMBER,
        udf1: LOAN_NUMBER,
        productinfo: 'EasyCollect Payment',
        surl: 'https://pay.easebuzz.in/easy_collect/surl/abc',
        furl: 'https://pay.easebuzz.in/easy_collect/furl/abc',
      }),
      true,
    );
  });

  it('detects a live EasyCollect success webhook that reuses the application number', () => {
    assert.equal(
      isEasyCollectWebhookPayload({
        txnid: 'APP2026AEMXW',
        udf1: 'APP2026AEMXW',
        productinfo: 'EasyCollect Payment',
        surl: 'https://pay.easebuzz.in/easy_collect/surl/a97b522f8e264e79a7c396f202820a78',
        furl: 'https://pay.easebuzz.in/easy_collect/furl/a97b522f8e264e79a7c396f202820a78',
        status: 'success',
        amount: '29250.0',
      }),
      true,
    );
  });

  it('does not treat in-app Pay Now (UUID udf1 + timestamp txnid) as EasyCollect', () => {
    assert.equal(
      isEasyCollectWebhookPayload({
        txnid: `${LOAN_NUMBER}1757311338000`,
        udf1: LOAN_UUID,
        udf2: APP_UUID,
        udf3: LOAN_NUMBER,
        productinfo: `Loan repay ${LOAN_NUMBER}`,
      }),
      false,
    );
  });
});

describe('checkEasyCollectLoanBinding', () => {
  it('accepts EasyCollect UDFs that use the application number and due-date text', () => {
    assert.equal(
      checkEasyCollectLoanBinding(
        {
          udf1: LOAN_NUMBER,
          udf2: 'Due 10-09-2026',
          udf3: '30000',
          udf4: '22D',
          udf5: 'Pending',
          txnid: LOAN_NUMBER,
        },
        loan,
        null,
      ),
      null,
    );
  });

  it('rejects a public id that belongs to a different loan', () => {
    assert.equal(
      checkEasyCollectLoanBinding(
        { udf1: 'APP2026XXXXX', txnid: 'APP2026XXXXX' },
        loan,
        null,
      ),
      'udf_loan_mismatch',
    );
  });
});

describe('parseEasebuzzAddedOn', () => {
  it('parses Easebuzz addedon timestamps', () => {
    const parsed = parseEasebuzzAddedOn('2026-09-08 06:02:18.000000');
    assert.ok(parsed instanceof Date);
    assert.equal(Number.isNaN(parsed.getTime()), false);
  });

  it('treats zone-less addedon as IST', () => {
    assert.equal(
      parseEasebuzzAddedOn('2026-09-30 12:05:12.000000')?.toISOString(),
      '2026-09-30T06:35:12.000Z',
    );
  });

  it('keeps an explicit zone', () => {
    assert.equal(
      parseEasebuzzAddedOn('2026-09-30T06:35:12Z')?.toISOString(),
      '2026-09-30T06:35:12.000Z',
    );
  });
});

describe('easebuzzPaymentVendorRef', () => {
  it('uses easepayid for EasyCollect payloads that reuse the loan number as txnid', () => {
    assert.equal(
      easebuzzPaymentVendorRef({
        txnid: 'APP2026AEMXW',
        udf1: 'APP2026AEMXW',
        easepayid: 'E260909161FWZQ',
        bank_ref_num: '675043113583',
        status: 'success',
        amount: '29250.0',
      }),
      'E260909161FWZQ',
    );
  });
});
