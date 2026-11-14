import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addCibilPullHttpStatusCounts,
  addCibilPullSummaryCounts,
  emptyCibilPullSummaryCounts,
  eachIstDate,
  formatIstCalendarDate,
  isFetchedCibilReport,
  isFetchedCibilReportFromProbe,
  probeCibilPullPayload,
} from './cibil-pull-summary.util';

function assertProbeMatches(params: {
  providerName: string;
  serviceName: string;
  responsePayload: unknown;
}) {
  assert.equal(
    isFetchedCibilReportFromProbe(probeCibilPullPayload(params)),
    isFetchedCibilReport(params),
  );
}

describe('addCibilPullHttpStatusCounts', () => {
  it('keeps 400–499, 500+, and other statuses in separate buckets', () => {
    const counts = emptyCibilPullSummaryCounts();
    addCibilPullHttpStatusCounts(counts, 422, 3);
    addCibilPullHttpStatusCounts(counts, 503, 2);
    addCibilPullHttpStatusCounts(counts, 200, 5);
    addCibilPullHttpStatusCounts(counts, null, 1);
    assert.deepEqual(counts, {
      totalHits: 11,
      http4xx: 3,
      http5xx: 2,
      successful: 0,
      unsuccessful: 0,
    });
  });
});

describe('addCibilPullSummaryCounts', () => {
  it('sums every bucket', () => {
    const counts = emptyCibilPullSummaryCounts();
    addCibilPullSummaryCounts(counts, {
      totalHits: 4,
      http4xx: 1,
      http5xx: 1,
      successful: 1,
      unsuccessful: 1,
    });
    assert.equal(counts.totalHits, 4);
    assert.equal(counts.successful, 1);
    assert.equal(counts.unsuccessful, 1);
  });
});

describe('isFetchedCibilReport', () => {
  it('treats an HTTP 200 Tenacio body with cibil data as fetched', () => {
    const params = {
      providerName: 'Tenacio',
      serviceName: 'experian-soft-pull',
      responsePayload: {
        status: 'success',
        serviceStatusCode: 200,
        data: { cibilData: { ok: true } },
      },
    };
    assert.equal(isFetchedCibilReport(params), true);
    assertProbeMatches(params);
  });

  it('treats HTTP 200 with a bureau service error as not fetched', () => {
    const params = {
      providerName: 'Tenacio',
      serviceName: 'experian-soft-pull',
      responsePayload: {
        status: 'error',
        serviceStatusCode: 422,
        serviceError: { message: 'No matching bureau record' },
      },
    };
    assert.equal(isFetchedCibilReport(params), false);
    assertProbeMatches(params);
  });

  it('treats a Surepass HTTP 200 success body as fetched', () => {
    const params = {
      providerName: 'Surepass',
      serviceName: 'credit-report-cibil',
      responsePayload: {
        success: true,
        status_code: 200,
        data: { client_id: 'sp-1', credit_report: [] },
      },
    };
    assert.equal(isFetchedCibilReport(params), true);
    assertProbeMatches(params);
  });

  it('treats a Surepass HTTP 200 failure body as not fetched', () => {
    const params = {
      providerName: 'Surepass',
      serviceName: 'credit-report-cibil',
      responsePayload: { success: false, status_code: 422, message: 'No record' },
    };
    assert.equal(isFetchedCibilReport(params), false);
    assertProbeMatches(params);
  });

  it('treats a CIBIL07 HTTP 200 transport failure as not fetched', () => {
    const params = {
      providerName: 'CIBIL07',
      serviceName: 'cibil-soft-pull',
      responsePayload: { success: false, status: 'VENDOR_ERROR', message: 'upstream down' },
    };
    assert.equal(isFetchedCibilReport(params), false);
    assertProbeMatches(params);
  });

  it('treats a CIBIL07 HTTP 200 body with a score as fetched', () => {
    const params = {
      providerName: 'CIBIL07',
      serviceName: 'cibil-soft-pull',
      responsePayload: {
        success: true,
        status: 'SUCCESS',
        data: { data: { cibil: [{ score: '720' }], loan_type: [] } },
      },
    };
    assert.equal(isFetchedCibilReport(params), true);
    assertProbeMatches(params);
  });

  it('reads a truncated audit wrapper from the inner parsed body', () => {
    const params = {
      providerName: 'Tenacio',
      serviceName: 'experian-soft-pull',
      responsePayload: {
        parsed: {
          status: 'success',
          serviceStatusCode: 200,
          data: { cibilData: { ok: true } },
        },
        _truncated: true,
      },
    };
    assert.equal(isFetchedCibilReport(params), true);
    assertProbeMatches(params);
  });
});

describe('formatIstCalendarDate', () => {
  it('formats the Asia/Kolkata calendar day', () => {
    assert.equal(formatIstCalendarDate(new Date('2026-11-13T18:30:00.000Z')), '2026-11-14');
  });
});

describe('eachIstDate', () => {
  it('lists every calendar day in the range, including the end date', () => {
    assert.deepEqual(eachIstDate('2026-10-01', '2026-10-03'), [
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
    ]);
  });

  it('crosses a month boundary', () => {
    assert.deepEqual(eachIstDate('2026-10-31', '2026-11-02'), [
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ]);
  });
});
