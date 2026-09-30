-- Merchant txnid (what we sent to Easebuzz) and the gateway's own transaction time on loan_repayment
ALTER TABLE `loan_repayment`
  ADD COLUMN `merchant_txnid` VARCHAR(64) NULL AFTER `vendor_ref`,
  ADD COLUMN `gateway_txn_at` DATETIME(3) NULL AFTER `merchant_txnid`;

CREATE INDEX `loan_repayment_merchant_txnid_idx` ON `loan_repayment`(`merchant_txnid`);

-- Backfill from the stored Easebuzz callback / webhook payloads (easepayid is the usual vendor_ref).
UPDATE `loan_repayment` r
JOIN (
  SELECT n.easepayid, MAX(n.txnid) AS txnid,
         MAX(JSON_UNQUOTE(JSON_EXTRACT(n.payload, '$.addedon'))) AS addedon
  FROM `easebuzz_repayment_notification` n
  WHERE n.easepayid IS NOT NULL AND n.easepayid <> '' AND n.txnid <> ''
  GROUP BY n.easepayid
) src ON src.easepayid = r.vendor_ref
SET r.merchant_txnid = src.txnid,
    r.gateway_txn_at = CASE
      WHEN src.addedon IS NULL OR src.addedon = '' OR src.addedon = 'null' THEN NULL
      ELSE CONVERT_TZ(STR_TO_DATE(LEFT(src.addedon, 19), '%Y-%m-%d %H:%i:%s'), '+05:30', '+00:00')
    END
WHERE r.merchant_txnid IS NULL;

-- Pay Now initiate failures and skipped-vendor rows store the merchant txnid itself in vendor_ref.
UPDATE `loan_repayment`
SET `merchant_txnid` = `vendor_ref`
WHERE `merchant_txnid` IS NULL
  AND `vendor_ref` IS NOT NULL
  AND `vendor_ref` REGEXP '^APP[0-9A-Z]+[0-9]{10,}$';
