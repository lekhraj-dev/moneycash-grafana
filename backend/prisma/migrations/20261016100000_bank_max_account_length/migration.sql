-- Per-bank maximum account-number length, keyed by the 4-letter IFSC prefix.
-- Source: "Bank List_ Maximum Account Number Character Length.xlsx".
--
-- Banks not listed keep NULL and skip the length check. The sheet's "All Other Banks" row is not loaded.

-- 1) Schema. MySQL commits DDL implicitly, so this part cannot be wrapped in a transaction.
ALTER TABLE `bank`
  ADD COLUMN `ifsc_prefix` VARCHAR(4) NULL,
  ADD COLUMN `max_account_length` SMALLINT NULL;

CREATE UNIQUE INDEX `bank_ifsc_prefix_key` ON `bank`(`ifsc_prefix`);

-- 2) Data, all-or-nothing. Idempotent: updates the existing bank row by name, or inserts the bank.
-- Rows whose sheet name differs from the name already in `bank` use that existing name (e.g. BDBL -> "Bandhan Bank").
START TRANSACTION;

INSERT INTO `bank` (`name`, `ifsc_prefix`, `max_account_length`, `is_active`, `created_at`, `updated_at`) VALUES
  ('Airtel Payments Bank', 'AIRP', 10, 1, NOW(3), NOW(3)),
  ('AU Small Finance Bank', 'AUBL', 16, 1, NOW(3), NOW(3)),
  ('Axis Bank', 'UTIB', 15, 1, NOW(3), NOW(3)),
  ('Bandhan Bank', 'BDBL', 14, 1, NOW(3), NOW(3)),
  ('Bank Of Bahrain And Kuwait B.S.C', 'BBKM', 18, 1, NOW(3), NOW(3)),
  ('Bank Of Baroda', 'BARB', 14, 1, NOW(3), NOW(3)),
  ('Bank Of India', 'BKID', 15, 1, NOW(3), NOW(3)),
  ('Bank Of Maharashtra', 'MAHB', 11, 1, NOW(3), NOW(3)),
  ('Bhagini Nivedita Sahakari Bank Ltd Pune', 'BNSB', 13, 1, NOW(3), NOW(3)),
  ('Canara Bank', 'CNRB', 14, 1, NOW(3), NOW(3)),
  ('Central Bank Of India', 'CBIN', 10, 1, NOW(3), NOW(3)),
  ('Citizen Credit Coop Bank Ltd', 'CCBL', 18, 1, NOW(3), NOW(3)),
  ('Citibank India', 'CITI', 10, 1, NOW(3), NOW(3)),
  ('City Union Bank', 'CIUB', 15, 1, NOW(3), NOW(3)),
  ('Cosmos Bank', 'COSB', 14, 1, NOW(3), NOW(3)),
  ('Darussalam Cooperative Urban Bank Ltd', 'DCUB', 18, 1, NOW(3), NOW(3)),
  ('Dattatraya Maharaj Kalambe Jaloli Sahakari Bank Ltd.', 'DMKJ', 15, 1, NOW(3), NOW(3)),
  ('Deogiri Nagari Sahakari Bank Ltd Aurangabad', 'DEOB', 15, 1, NOW(3), NOW(3)),
  ('DBS Bank India', 'DBSS', 16, 1, NOW(3), NOW(3)),
  ('Dhanlaxmi Bank', 'DLXB', 15, 1, NOW(3), NOW(3)),
  ('Dombivli Nagarik Sahakari Bank', 'DNSB', 15, 1, NOW(3), NOW(3)),
  ('Emirates Nbd Bank', 'EBIL', 18, 1, NOW(3), NOW(3)),
  ('Equitas Small Finance Bank', 'ESFB', 12, 1, NOW(3), NOW(3)),
  ('ESAF Small Finance Bank', 'ESMF', 14, 1, NOW(3), NOW(3)),
  ('Federal Bank', 'FDRL', 14, 1, NOW(3), NOW(3)),
  ('Fincare Small Finance Bank', 'FSFB', 14, 1, NOW(3), NOW(3)),
  ('Fino Payments Bank', 'FINO', 18, 1, NOW(3), NOW(3)),
  ('HDFC Bank', 'HDFC', 17, 1, NOW(3), NOW(3)),
  ('HSBC India', 'HSBC', 12, 1, NOW(3), NOW(3)),
  ('ICICI Bank', 'ICIC', 13, 1, NOW(3), NOW(3)),
  ('IDBI Bank', 'IBKL', 16, 1, NOW(3), NOW(3)),
  ('IDFC FIRST Bank', 'IDFB', 16, 1, NOW(3), NOW(3)),
  ('India Post Payments Bank', 'IPOS', 12, 1, NOW(3), NOW(3)),
  ('Indian Bank', 'IDIB', 11, 1, NOW(3), NOW(3)),
  ('Indian Overseas Bank', 'IOBA', 15, 1, NOW(3), NOW(3)),
  ('Indusind Bank', 'INDB', 14, 1, NOW(3), NOW(3)),
  ('Jammu & Kashmir Bank', 'JAKA', 16, 1, NOW(3), NOW(3)),
  ('Jana Small Finance Bank', 'JSFB', 16, 1, NOW(3), NOW(3)),
  ('Janaseva Sahakari Bank Ltd', 'JANA', 11, 1, NOW(3), NOW(3)),
  ('Janata Sahakari Bank', 'JSBP', 15, 1, NOW(3), NOW(3)),
  ('Jio Payments Bank', 'JIOP', 15, 1, NOW(3), NOW(3)),
  ('Karnataka Bank', 'KARB', 16, 1, NOW(3), NOW(3)),
  ('Kerala Gramin Bank', 'KLGB', 14, 1, NOW(3), NOW(3)),
  ('Kotak Mahindra Bank', 'KKBK', 14, 1, NOW(3), NOW(3)),
  ('NKGSB Co-Op Bank Ltd', 'NKGS', 15, 1, NOW(3), NOW(3)),
  ('North East Small Finance Bank', 'NESF', 15, 1, NOW(3), NOW(3)),
  ('NSDL Payments Bank Limited', 'NSPB', 12, 1, NOW(3), NOW(3)),
  ('Paytm Payments Bank', 'PYTM', 12, 1, NOW(3), NOW(3)),
  ('Prime Cooperative Bank Ltd', 'PMEC', 17, 1, NOW(3), NOW(3)),
  ('Punjab & Sind Bank', 'PSIB', 14, 1, NOW(3), NOW(3)),
  ('Punjab National Bank', 'PUNB', 16, 1, NOW(3), NOW(3)),
  ('Rajarambapu Sahakari Bank Ltd Peth', 'RRBP', 18, 1, NOW(3), NOW(3)),
  ('Rajkot Nagarik Sahakari Bank Ltd', 'RNSB', 15, 1, NOW(3), NOW(3)),
  ('RBL Bank', 'RATN', 12, 1, NOW(3), NOW(3)),
  ('Samarth Sahakari Bank Ltd Solapur', 'SBLS', 15, 1, NOW(3), NOW(3)),
  ('Saraswat Co-Operative Bank', 'SRCB', 15, 1, NOW(3), NOW(3)),
  ('SBM Bank (India) Limited', 'STCB', 14, 1, NOW(3), NOW(3)),
  ('Shinhan Bank', 'SHBK', 12, 1, NOW(3), NOW(3)),
  ('South Indian Bank', 'SIBL', 16, 1, NOW(3), NOW(3)),
  ('Standard Chartered Bank', 'SCBL', 13, 1, NOW(3), NOW(3)),
  ('State Bank Of India', 'SBIN', 11, 1, NOW(3), NOW(3)),
  ('Suryoday Small Finance Bank', 'SURY', 12, 1, NOW(3), NOW(3)),
  ('Tamilnad Mercantile Bank', 'TMBL', 15, 1, NOW(3), NOW(3)),
  ('The Gadchiroli District Central Coop Bank Ltd', 'GDCB', 15, 1, NOW(3), NOW(3)),
  ('The Greater Bombay Co-Operative Bank', 'GBCB', 11, 1, NOW(3), NOW(3)),
  ('The Hasti Co-Op. Bank Ltd.', 'HCBL', 15, 1, NOW(3), NOW(3)),
  ('The Jalgaon Janata Sahakari Bank Ltd Jalgaon', 'JJSB', 18, 1, NOW(3), NOW(3)),
  ('The Jalgaon Peoples Coop Bank Ltd', 'JPCB', 14, 1, NOW(3), NOW(3)),
  ('The Kalupur Commercial Co-Op Bank Ltd', 'KCCB', 11, 1, NOW(3), NOW(3)),
  ('The Kanara District Central Cooperative Bank Ltd', 'KSCB', 16, 1, NOW(3), NOW(3)),
  ('The Lakshmi Vilas Bank Ltd', 'LAVB', 18, 1, NOW(3), NOW(3)),
  ('Nainital Bank', 'NTBL', 18, 1, NOW(3), NOW(3)),
  ('The Navnirman Cooperative Bank Ltd', 'NVNM', 15, 1, NOW(3), NOW(3)),
  ('The Shamrao Vithal Cooperative Bank Ltd', 'SVCB', 15, 1, NOW(3), NOW(3)),
  ('The Sutex Co-Operative Bank Ltd', 'SUTB', 15, 1, NOW(3), NOW(3)),
  ('The Tamil Nadu State Apex Cooperative Bank Ltd', 'TNSC', 16, 1, NOW(3), NOW(3)),
  ('The Varachha Co-Op Bank Ltd Surat', 'VARA', 14, 1, NOW(3), NOW(3)),
  ('The Vishweshwar Sahakari Bank Ltd. Pune', 'VSBL', 15, 1, NOW(3), NOW(3)),
  ('The Zoroastrian Co-Operative Bank Ltd', 'ZCBL', 15, 1, NOW(3), NOW(3)),
  ('UCO Bank', 'UCBA', 14, 1, NOW(3), NOW(3)),
  ('Union Bank Of India', 'UBIN', 15, 1, NOW(3), NOW(3)),
  ('Utkarsh Small Finance Bank', 'UTKS', 16, 1, NOW(3), NOW(3)),
  ('Yes Bank', 'YESB', 15, 1, NOW(3), NOW(3))
ON DUPLICATE KEY UPDATE
  `ifsc_prefix` = VALUES(`ifsc_prefix`),
  `max_account_length` = VALUES(`max_account_length`),
  `updated_at` = NOW(3);

COMMIT;
