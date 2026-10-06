import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { highestDpdDaysFromBureauPayload } from './cibil-bureau-rules.parser';

function bureauWithTradelines(tradelines: Record<string, unknown>[]) {
  return {
    data: {
      cibilData: {
        GetCustomerAssetsResponse: {
          GetCustomerAssetsSuccess: {
            Asset: {
              TrueLinkCreditReport: {
                TradeLinePartition: [
                  {
                    accountTypeSymbol: '05',
                    Tradeline: tradelines,
                  },
                ],
              },
            },
          },
        },
      },
    },
  };
}

describe('highestDpdDaysFromBureauPayload', () => {
  it('returns the highest numeric DPD across tradeline payment history', () => {
    const days = highestDpdDaysFromBureauPayload(
      bureauWithTradelines([
        {
          creditorName: 'HDFC',
          PayStatusHistory: {
            MonthlyPayStatus: [
              { date: '2026-01-01', status: '000' },
              { date: '2025-12-01', status: '30' },
            ],
          },
        },
        {
          creditorName: 'SBI',
          PayStatusHistory: {
            MonthlyPayStatus: [
              { date: '2026-01-01', status: '120' },
              { date: '2025-11-01', status: '60' },
            ],
          },
        },
      ]),
    );
    assert.equal(days, 120);
  });

  it('treats adverse asset-classification statuses as 90 DPD', () => {
    const days = highestDpdDaysFromBureauPayload(
      bureauWithTradelines([
        {
          creditorName: 'ICICI',
          PayStatusHistory: {
            MonthlyPayStatus: [
              { date: '2026-01-01', status: 'STD' },
              { date: '2025-12-01', status: 'SUB' },
            ],
          },
        },
      ]),
    );
    assert.equal(days, 90);
  });

  it('returns 0 when history is current or missing', () => {
    assert.equal(highestDpdDaysFromBureauPayload(null), 0);
    assert.equal(
      highestDpdDaysFromBureauPayload(
        bureauWithTradelines([
          {
            creditorName: 'HDFC',
            PayStatusHistory: {
              MonthlyPayStatus: [{ date: '2026-01-01', status: '000' }],
            },
          },
        ]),
      ),
      0,
    );
    assert.equal(highestDpdDaysFromBureauPayload(bureauWithTradelines([{ creditorName: 'HDFC' }])), 0);
  });
});
