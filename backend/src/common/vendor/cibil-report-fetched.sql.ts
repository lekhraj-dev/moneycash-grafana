import { Prisma } from '@prisma/client';

/**
 * 1 when an HTTP 200 body is a fetched bureau report. Mirrors
 * `isFetchedCibilReportFromProbe`. `body` is the vendor JSON, or `$.parsed`
 * when the audit row was truncated.
 */
const FETCHED = Prisma.raw(`
CASE
  WHEN LOWER(REPLACE(REPLACE(REPLACE(provider_name, ' ', ''), '_', ''), '-', '')) IN ('cibil07', 'mymoneybazaar', 'mmb', 'paymeindia')
    OR service_name LIKE '%cibil-soft-pull%'
  THEN
    CASE
      WHEN IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.success')), '') <> 'true'
        AND UPPER(IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status')), '')) IN ('NOT_CONFIGURED', 'TIMEOUT', 'VENDOR_ERROR')
      THEN 0
      WHEN (
        CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.data.cibil[0].score')))) > 0
        OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.cibil[0].score')))) > 0
        OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.result.cibil[0].score')))) > 0
        OR CHAR_LENGTH(TRIM(JSON_UNQUOTE(JSON_EXTRACT(body, '$.data.payload.cibil[0].score')))) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.data.loan_type')), 0) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.loan_type')), 0) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.result.loan_type')), 0) > 0
        OR IFNULL(JSON_LENGTH(JSON_EXTRACT(body, '$.data.payload.loan_type')), 0) > 0
      ) THEN 1
      WHEN JSON_CONTAINS_PATH(
          body, 'one',
          '$.data.cibilData', '$.cibilData', '$.data.data.cibilData',
          '$.data.GetCustomerAssetsResponse', '$.GetCustomerAssetsResponse'
        )
        AND LOWER(IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status')), '')) NOT IN ('error', 'failed', 'failure')
        AND IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.success')), '') <> 'false'
      THEN 1
      ELSE 0
    END
  WHEN LOWER(REPLACE(REPLACE(REPLACE(provider_name, ' ', ''), '_', ''), '-', '')) = 'surepass'
    OR service_name LIKE '%credit-report-cibil%'
  THEN
    CASE
      WHEN JSON_UNQUOTE(JSON_EXTRACT(body, '$.success')) = 'true'
        AND (
          JSON_EXTRACT(body, '$.status_code') IS NULL
          OR CAST(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status_code')) AS SIGNED) = 200
        )
        AND JSON_TYPE(JSON_EXTRACT(body, '$.data')) = 'OBJECT'
      THEN 1
      ELSE 0
    END
  ELSE
    CASE
      WHEN LOWER(IFNULL(JSON_UNQUOTE(JSON_EXTRACT(body, '$.status')), '')) = 'error' THEN 0
      WHEN JSON_EXTRACT(body, '$.serviceStatusCode') IS NOT NULL
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(body, '$.serviceStatusCode')) AS SIGNED) <> 200
      THEN 0
      WHEN JSON_CONTAINS_PATH(
        body, 'one',
        '$.data.cibilData', '$.cibilData', '$.data.data.cibilData',
        '$.data.GetCustomerAssetsResponse', '$.GetCustomerAssetsResponse'
      ) THEN 1
      ELSE 0
    END
END
`);

/** Provider totals for a small id list. Reads `vendor_api_log` and does not update it. */
export function selectCibilFetchedCountsSql(ids: bigint[]): Prisma.Sql {
  return Prisma.sql`
    SELECT
      provider_name,
      SUM(is_fetched) AS successful,
      SUM(1 - is_fetched) AS unsuccessful
    FROM (
      SELECT
        provider_name,
        ${FETCHED} AS is_fetched
      FROM (
        SELECT
          provider_name,
          service_name,
          IFNULL(JSON_EXTRACT(response_payload, '$.parsed'), response_payload) AS body
        FROM vendor_api_log
        WHERE id IN (${Prisma.join(ids)})
      ) src
    ) classified
    GROUP BY provider_name
  `;
}
