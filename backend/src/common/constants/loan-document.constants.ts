/** NBFC entity details — used in sanction letter (Key Fact Statement) header. */
export const NBFC_NAME = 'MoneyCash';
export const NBFC_ADDRESS =
  'Flat No.: E-2748, Gaur Siddhartham, Siddharth Vihar, Ghaziabad, Uttar Pradesh-201009';
export const NBFC_EMAIL = 'info@moneycash.in';
export const NBFC_LOGO_FILE = 'moneycash-logo.png';

/** Lender / LSP details per RBI Digital Lending Guidelines — Sanction Letter KFS fields. */
export const LENDER_NAME = 'Zonex Exim & Fincon Pvt. Ltd.';
export const LENDER_LEGAL_NAME = 'ZONEX EXIM & FINCON PRIVATE LIMITED';
export const LENDER_BRAND_NAME = 'Zonex Fincon';
export const LENDER_EMAIL = 'contact@zonexfincon.com';
export const LENDER_WEBSITE = 'www.zonexfincon.com/';
export const LENDER_LOGO_FILE = 'zonex-fincon-logo.png';
/** NOC letter still issues under Aasra until that template moves to Zonex. */
export const NOC_LENDER_LOGO_FILE = 'asra-fincorp-logo.png';
export const LSP_NAME = 'MoneyCash';
export const LSP_LEGAL_NAME = 'NIMBUS FINTECH PRIVATE LIMITED';
/** Lower-case brand label used in the letterhead and field tooltips. */
export const LSP_BRAND_LABEL = 'moneycash';
export const DLA_NAME = 'MoneyCash (moneycash.in)';
export const RECOVERY_AGENT_NAME = 'MoneyCash';
export const RECOVERY_AGENT_LEGAL_NAME = LSP_LEGAL_NAME;
export const PAYABLE_TO = LENDER_NAME;

/** Grievance / nodal contacts shown on KFS (LSP = NBFC/MoneyCash, RE = Lender). */
export const LSP_GRO_NAME = 'Shyam Sundar Singh';
export const LSP_GRO_PHONE = '+91-7835959448';
export const LSP_GRO_EMAIL = 'Shyam@moneycash.in';
export const LSP_NODAL_NAME = 'Siddharth Tomar';
export const LSP_NODAL_PHONE = '+91-8595582080';
export const LSP_NODAL_EMAIL = 'siddharth@moneycash.in';
// TODO: replace TBD with Zonex officer details before go-live.
export const LENDER_GRO_NAME = 'TBD';
export const LENDER_GRO_PHONE = 'TBD';
export const LENDER_GRO_EMAIL = 'TBD';
export const LENDER_NODAL_NAME = 'TBD';
export const LENDER_NODAL_PHONE = 'TBD';
export const LENDER_NODAL_EMAIL = 'TBD';
export const LENDER_REGISTERED_OFFICE =
  '3rd Floor - Akasa, Trapezoid IT Park - C Block, Phase 2, Industrial Area, Sector 62, Noida, Uttar Pradesh 201309';

/** RBI escalation contact printed under the grievance redressal mechanism. */
export const RBI_ESCALATION_OFFICE = 'The Officer-in-Charge, Consumer Education and Protection Cell,';
export const RBI_ESCALATION_ADDRESS = 'M.G. Road, Kanpur – 208 001';
export const RBI_ESCALATION_PHONE = '0512-2332938';

/** Grievance service levels quoted on the KFS. */
export const GRIEVANCE_CONTACT_HOURS =
  'any time between 10:00 and 19:00 from Monday to Saturday, except on public holidays';
export const GRIEVANCE_RESPONSE_PERIOD = 'fourteen (14) days';

/** Product terms quoted in the Sanction Letter, KFS and Commercial Terms. */
export const LOAN_PRODUCT_NAME = 'Short Term Loan';
export const LOAN_TYPE = 'Bullet Loan / One-Time Repayment';
export const LOAN_DISBURSAL_SCHEDULE = '100% upfront';
export const LOAN_COOLING_OFF_PERIOD = '3 days';
export const LOAN_COOLING_OFF_END_DAY = 'third (3rd)';
export const LOAN_NACH_MANDATE_PERCENT = '250%';
export const LOAN_DATA_RETENTION_PERIOD = 'five (5) to eight (8) years';
/** Seat of arbitration and exclusive court jurisdiction (Commercial Terms clauses 15–16). */
export const LOAN_DISPUTE_CITY = 'New Delhi';

/** PKCS#7 / Adobe signature panel metadata for the NBFC (RE) digital signature. */
export const LENDER_SIGNING_NAME = LENDER_NAME;
export const LENDER_SIGNING_LOCATION = 'New Delhi, IN';
export const LENDER_SIGNING_CONTACT = NBFC_EMAIL;
export const LOAN_DOCUMENT_SIGNING_REASON = 'Loan Sanction Letter cum Key Fact Statement';

/** Stored acceptance label shown in LOS when loan documents are OTP-accepted. */
export const LOAN_DOCUMENT_ACCEPTANCE_NAME = 'Loan Sanction letter cum Key Fact Statement';

/** Default placeholder size for PKCS#7 signature (hex chars in /Contents). */
export const LOAN_DOCUMENT_SIGNATURE_PLACEHOLDER_LENGTH = 8192;

export const LOAN_DOCUMENT_HTML_TEMPLATE = 'MoneyCash_Loan_Document.html';

/** Fixed text for the HTML template: each key fills its `__KEY__` token (HTML-escaped on render). */
export const LOAN_DOCUMENT_TEMPLATE_TEXT = {
  LENDER_NAME,
  LENDER_LEGAL_NAME,
  LENDER_BRAND_NAME,
  LENDER_EMAIL,
  LENDER_WEBSITE,
  LENDER_REGISTERED_OFFICE,
  LSP_NAME,
  LSP_LEGAL_NAME,
  LSP_BRAND_LABEL,
  DLA_NAME,
  RECOVERY_AGENT_LEGAL_NAME,
  PAYABLE_TO,
  RBI_ESCALATION_OFFICE,
  RBI_ESCALATION_ADDRESS,
  RBI_ESCALATION_PHONE,
  GRIEVANCE_CONTACT_HOURS,
  GRIEVANCE_RESPONSE_PERIOD,
  LOAN_PRODUCT_NAME,
  LOAN_TYPE,
  LOAN_DISBURSAL_SCHEDULE,
  LOAN_COOLING_OFF_PERIOD,
  LOAN_COOLING_OFF_END_DAY,
  LOAN_NACH_MANDATE_PERCENT,
  LOAN_DATA_RETENTION_PERIOD,
  LOAN_DISPUTE_CITY,
} as const;

export const LOAN_DOCUMENT_TYPE = {
  KEY_FACT: 'key-fact',
  /** Revised sanction letter + commercial terms generated at disbursement (separate from customer acceptance copy). */
  KEY_FACT_DISBURSEMENT: 'key-fact-disbursement',
  LOAN_AGREEMENT: 'loan-agreement',
} as const;

export type LoanDocumentType = (typeof LOAN_DOCUMENT_TYPE)[keyof typeof LOAN_DOCUMENT_TYPE];

/** Source Word files (dev-only; see assets/loan-documents/README.md). */
export const LOAN_DOCUMENT_TEMPLATE_DOCX_FILES: Record<LoanDocumentType, string> = {
  [LOAN_DOCUMENT_TYPE.KEY_FACT]: 'key-fact-statement.docx',
  [LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT]: 'key-fact-statement.docx',
  [LOAN_DOCUMENT_TYPE.LOAN_AGREEMENT]: 'loan-agreement.docx',
};

export const LOAN_DOCUMENT_TEMPLATE_PDF_FILES: Record<LoanDocumentType, string> = {
  [LOAN_DOCUMENT_TYPE.KEY_FACT]: 'key-fact-statement.template.pdf',
  [LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT]: 'key-fact-statement.template.pdf',
  [LOAN_DOCUMENT_TYPE.LOAN_AGREEMENT]: 'loan-agreement.template.pdf',
};

export const LOAN_DOCUMENT_PDF_FILES: Record<LoanDocumentType, string> = {
  [LOAN_DOCUMENT_TYPE.KEY_FACT]: 'key-fact-statement.pdf',
  [LOAN_DOCUMENT_TYPE.KEY_FACT_DISBURSEMENT]: 'key-fact-statement-disbursement.pdf',
  [LOAN_DOCUMENT_TYPE.LOAN_AGREEMENT]: 'loan-agreement.pdf',
};

/** Loan cum Commercial Terms — emailed alongside the post-acceptance sanction letter only. At disbursement it is merged into the KFS PDF. */
export const LOAN_COMMERCIAL_TERMS_PDF_FILENAME = 'loan-cum-commercial-terms.pdf';
