export const SettingKey = {
    LEAD_EXPIRE_DAYS: {
        key: 'LEAD_EXPIRE_DAYS',
        default: '90',
        description: 'Days after lead creation before the daily cron rejects stale leads/applications',
    },
    OTP_EXPIRE_DURATION: {
        key: 'OTP_EXPIRE_DURATION',
        default: '120',
        description: 'OTP expiry in seconds',
    },
    OTP_MAX_ATTEMPTS: {
        key: 'OTP_MAX_ATTEMPTS',
        default: '3',
        description: 'Max OTP verification attempts',
    },
    OTP_RESEND_COOLDOWN: {
        key: 'OTP_RESEND_COOLDOWN',
        default: '30',
        description: 'Seconds before OTP can be resent',
    },
    KYC_VALIDITY_DAYS: {
        key: 'KYC_VALIDITY_DAYS',
        default: '180',
        description: 'Days before KYC re-verification required',
    },
    OTP_LENGTH: {
        key: 'OTP_LENGTH',
        default: '6',
        description: 'Length of OTP',
    },
    OTP_RATE_LIMIT_WINDOW_SECONDS: {
        key: 'OTP_RATE_LIMIT_WINDOW_SECONDS',
        default: '300',
        description: 'in seconds',
    },
    CUSTOMER_AUTH_COOKIE_NAME: {
        key: 'CUSTOMER_AUTH_COOKIE_NAME',
        default: 'cs_sid',
        description: 'HttpOnly cookie name for opaque customer session id (server-side session in Redis)',
    },
    CUSTOMER_SESSION_TTL_MS: {
        key: 'CUSTOMER_SESSION_TTL_MS',
        default: '900000',
        description: 'Customer session lifetime in ms (Redis TTL and cookie max-age; e.g. 900000 = 15 minutes)',
    },
    CUSTOMER_SESSION_SLIDING: {
        key: 'CUSTOMER_SESSION_SLIDING',
        default: 'true',
        description: 'When true, extend session TTL on each authenticated request (activity-based)',
    },
    CUSTOMER_SESSION_ROTATE_ON_USE: {
        key: 'CUSTOMER_SESSION_ROTATE_ON_USE',
        default: 'false',
        description: 'When true, issue a new session id on each authenticated request (stronger; more Redis writes)',
    },
    LOAN_TENURE: {
        key: 'LOAN_TENURE',
        default: '30',
        description: 'Loan maturity date'
    },
    ROI_PER_DAY: {
      key: 'ROI_PER_DAY',
      default: '1',
      description: 'Per day interest rate'
    },
    PROCESSING_FEE: {
        key: 'PROCESSING_FEE',
        default: '12',
        description: 'Processing fees on loan amount'
    },
    PROCESSING_FEE_GST: {
        key: 'PROCESSING_FEE_GST',
        default: '18',
        description: 'Gst on Processing fee',
    },
    MIN_LOAN_AMOUNT: {
        key: 'MIN_LOAN_AMOUNT',
        default: '2000',
        description: 'Minimum loan amount that can be offered',
    },
    MAX_LOAN_AMOUNT: {
        key: 'MAX_LOAN_AMOUNT',
        default: '30000',
        description: 'Maximum loan amount that can be offered',
    },
    CAP_AT_AVG_UNSECURED_LOAN: {
        key: 'CAP_AT_AVG_UNSECURED_LOAN',
        default: 'true',
        seedActive: true,
        description:
            'When active, cap the credit limit at the average unsecured tradeline exposure (open and closed, incl. credit cards), rounded down to the nearest 500. If the average or rounded amount is below MIN_LOAN_AMOUNT, do not offer a loan.',
    },
    BUREAU_FETCH_ENABLED: {
        key: 'BUREAU_FETCH_ENABLED',
        default: '1',
        description:
            'Bureau after PAN: 0/false = off; 1/true = live Tenacio bureau; 2 = mock success (no HTTP, fixed payload)',
    },
    BUREAU_FETCH_DAYS_LIMIT: {
        key: 'BUREAU_FETCH_DAYS_LIMIT',
        default: '7',
        description:
            'For recurring customers (loan repaid/CLOSED): reuse the latest bureau_report for this customer if it is younger than this many days; otherwise fetch bureau again. 0 = always fetch.',
    },
    PAN_VERIFICATION_ENABLED: {
        key: 'PAN_VERIFICATION_ENABLED',
        default: '1',
        description: 'Need to check Pan is verified or not',
    },
    REAPPLY_AFTER_REJECTED: {
        key: 'REAPPLY_AFTER_REJECTED',
        default: '90',
        description: 'Days after which lead can be re-applied after rejection',
    },
    BLACKLIST_REJECTION_THRESHOLD: {
        key: 'BLACKLIST_REJECTION_THRESHOLD',
        default: '2',
        description: 'Max consecutive rejection count',
    },
    BLACKLIST_DURATION_DAYS: {
        key: 'BLACKLIST_DURATION_DAYS',
        default: '90',
        description: 'Days after which lead can be re-applied after consecutive rejection',
    },
    MIN_LIVENESS_API_SCORE: {
        key: 'MIN_LIVENESS_API_SCORE',
        default: '0.65',
        description: 'Minimum liveness/face-match score to pass liveness check',
    },
    PAN_VALIDATION_ATTEMPTS: {
        key: 'PAN_VALIDATION_ATTEMPTS',
        default: '2',
        description: 'Number of attempts allowed for PAN validation BEFORE HITTING THE pan nsdl api',
    },
    AADHAAR_XML_OTP_MAX_ATTEMPTS: {
        key: 'AADHAAR_XML_OTP_MAX_ATTEMPTS',
        default: '2',
        description:
            'Max failed Aadhaar XML OTP generate/download attempts before DigiLocker KYC is offered',
    },
    PENNY_DROP_RETRY_COUNT: {
        key: 'PENNY_DROP_RETRY_COUNT',
        default: '2',
        description: 'Maximum penny-drop bank verification attempts per application before further tries are blocked',
    },
    PENNY_DROP_NAME_MATCH_MIN_SCORE: {
        key: 'PENNY_DROP_NAME_MATCH_MIN_SCORE',
        default: '100',
        description:
            'Max fuzzing score (0–100%) required to auto-pass bank account name vs customer name. Below this the application stays In Review at Bank details until credit approves.',
    },
    PENAL_RATE_PERCENT: {
        key: 'PENAL_RATE_PERCENT',
        default: '10',
        description: 'Penal charge rate (%) on principal outstanding when repayment is overdue; also printed on the sanction letter / KFS',
    },
    PENAL_MIN_INR: {
        key: 'PENAL_MIN_INR',
        default: '100',
        description: 'Minimum penal charge in INR applied when repayment is overdue; also printed on the sanction letter / KFS',
    },
    PENAL_MAX_INR: {
        key: 'PENAL_MAX_INR',
        default: '3000',
        description: 'Maximum penal charge in INR applied when repayment is overdue; also printed on the sanction letter / KFS',
    },
    REPAY_COOLING_PERIOD: {
        key: 'REPAY_COOLING_PERIOD',
        default: '7',
        description:
            'Inclusive days from disbursement during which early repayment charges interest only for days used; after this, full contracted tenure interest applies',
    },
    MIN_PAY_AMOUNT: {
        key: 'MIN_PAY_AMOUNT',
        default: '100',
        description:
            'Minimum online partial repayment amount in INR. If outstanding is below this, the customer must pay the remaining balance in full.',
    },
    DISBURSEMENT_PAYMENT_MODE: {
        key: 'DISBURSEMENT_PAYMENT_MODE',
        default: 'IMPS',
        description:
            'Easebuzz payout mode for LOS loan disbursement: IMPS or NEFT. Read on every Disburse click, so a change applies to the next payout.',
    },
    UTM_ATTRIBUTION_LOCK_DAYS: {
        key: 'UTM_ATTRIBUTION_LOCK_DAYS',
        default: '30',
        description:
            'Days a credited owner (UTM or ORGANIC) keeps the customer before a new UTM can replace it',
    },
    UTM_ATTRIBUTION_REPEAT_REOPEN_DAYS: {
        key: 'UTM_ATTRIBUTION_REPEAT_REOPEN_DAYS',
        default: '180',
        description:
            'Days after the last disbursal before a repeat customer returns to the open attribution market',
    },
    AUTO_APPROVE_ENABLED: {
        key: 'AUTO_APPROVE_ENABLED',
        default: 'true',
        description:
            'When true, evaluate auto-approve gates at eSign and set AUTO_APPROVED when all pass; otherwise leave IN_REVIEW',
    },
    AUTO_APPROVE_SELFIE_QUALITY_MIN: {
        key: 'AUTO_APPROVE_SELFIE_QUALITY_MIN',
        default: '0.70',
        description:
            'Minimum selfie face quality score (0–1, from bestComputedConfidence) required for AUTO_APPROVED',
    },
    AUTO_APPROVE_AADHAAR_FACE_MATCH_MIN: {
        key: 'AUTO_APPROVE_AADHAAR_FACE_MATCH_MIN',
        default: '0.60',
        description:
            'Minimum Aadhaar face-match score (0–1) required for AUTO_APPROVED',
    },
    AUTO_APPROVE_ACTIVE_LIVENESS_MIN: {
        key: 'AUTO_APPROVE_ACTIVE_LIVENESS_MIN',
        default: '0.95',
        description:
            'Minimum active liveness (head-movement) score (0–1) required for AUTO_APPROVED',
    },
    AUTO_APPROVE_REQUIRE_NAME_MATCH: {
        key: 'AUTO_APPROVE_REQUIRE_NAME_MATCH',
        default: 'true',
        description:
            'When true, require normalized name equality across Application, PAN, Aadhaar, CIBIL, and Bank for AUTO_APPROVED',
    },
    AUTO_APPROVE_REQUIRE_DOB_MATCH: {
        key: 'AUTO_APPROVE_REQUIRE_DOB_MATCH',
        default: 'true',
        description:
            'When true, require exact DOB equality across Application, PAN, Aadhaar, and CIBIL for AUTO_APPROVED',
    },
} as const;
