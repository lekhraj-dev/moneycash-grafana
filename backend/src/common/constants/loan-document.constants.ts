/** NBFC entity details — used in sanction letter (Key Fact Statement) header. */
export const NBFC_NAME = 'MoneyCash';
export const NBFC_ADDRESS =
  'Flat No.: E-2748, Gaur Siddhartham, Siddharth Vihar, Ghaziabad, Uttar Pradesh-201009';
export const NBFC_EMAIL = 'info@moneycash.in';
export const NBFC_LOGO_FILE = 'moneycash-logo.png';

/** Letterhead locked on an application for Sanction cum KFS and the matching NOC. */
export const KFS_LENDER = {
  AASRA: 'AASRA',
  ZONEX: 'ZONEX',
} as const;

export type KfsLenderCode = (typeof KFS_LENDER)[keyof typeof KFS_LENDER];

export type LenderDocumentProfile = {
  code: KfsLenderCode;
  name: string;
  legalName: string;
  brandName: string;
  email: string;
  website: string;
  logoFile: string;
  registeredOffice: string;
  payableTo: string;
  signingName: string;
  groName: string;
  groPhone: string;
  groEmail: string;
  nodalName: string;
  nodalPhone: string;
  nodalEmail: string;
  /** Short name in the NOC letterhead. */
  nocLetterheadName: string;
  /** Address printed on the NOC letterhead (may differ from the KFS office line). */
  nocAddress: string;
  /** Legal name in the NOC body. */
  nocLegalName: string;
  /** "Name of NBFC" cell on the NOC. */
  nocNbfcName: string;
};

export const AASRA_LENDER_PROFILE: LenderDocumentProfile = {
  code: KFS_LENDER.AASRA,
  name: 'Aasra Fincorp Pvt. Ltd.',
  legalName: 'AASRA FINCORP PRIVATE LIMITED',
  brandName: 'Aasra Fincorp',
  email: 'support@aasrafincorp.com',
  website: 'www.aasrafincorp.com',
  logoFile: 'asra-fincorp-logo.png',
  registeredOffice: '16/3/8B A N Jha Marg George Town Prayagraj-211002 U.P',
  payableTo: 'Aasra Fincorp Pvt. Ltd.',
  signingName: 'Aasra Fincorp Pvt. Ltd.',
  groName: 'Subash Patel',
  groPhone: '+91-7318066022',
  groEmail: 'grievance@aasrafincorp.com',
  nodalName: 'Ashok Kumar',
  nodalPhone: '+91-9935141952',
  nodalEmail: 'grievance.nodal@aasrafincorp.com',
  nocLetterheadName: 'AASRA FINCORP',
  nocAddress: '16/3/8B Amar Nath Jha Marg, George Town, Prayagraj, Uttar Pradesh, India, 221508',
  nocLegalName: 'AASRA FINCORP PRIVATE LIMITED',
  nocNbfcName: 'Aasra Fincorp Private Limited',
};

export const ZONEX_LENDER_PROFILE: LenderDocumentProfile = {
  code: KFS_LENDER.ZONEX,
  name: 'Zonex Exim & Fincon Pvt. Ltd.',
  legalName: 'ZONEX EXIM & FINCON PRIVATE LIMITED',
  brandName: 'Zonex Fincon',
  email: 'contact@zonexfincon.com',
  website: 'www.zonexfincon.com/',
  logoFile: 'zonex-fincon-logo.png',
  registeredOffice:
    '3rd Floor - Akasa, Trapezoid IT Park - C Block, Phase 2, Industrial Area, Sector 62, Noida, Uttar Pradesh 201309',
  payableTo: 'Zonex Exim & Fincon Pvt. Ltd.',
  signingName: 'Zonex Exim & Fincon Pvt. Ltd.',
  groName: 'Anamika',
  groPhone: '+91-7838850106',
  groEmail: 'grievance@zonexfincon.com',
  nodalName: 'Aadesh Sharma',
  nodalPhone: '+91-9312686304',
  nodalEmail: 'nodal.officer@zonexfincon.com',
  nocLetterheadName: 'ZONEX FINCON',
  nocAddress:
    '3rd Floor - Akasa, Trapezoid IT Park - C Block, Phase 2, Industrial Area, Sector 62, Noida, Uttar Pradesh 201309',
  nocLegalName: 'ZONEX EXIM & FINCON PRIVATE LIMITED',
  nocNbfcName: 'Zonex Exim & Fincon Pvt. Ltd.',
};

/** Unknown or missing lender codes render as Zonex (new and not-yet-accepted applications). */
export function lenderProfileFor(code: string | null | undefined): LenderDocumentProfile {
  return code === KFS_LENDER.AASRA ? AASRA_LENDER_PROFILE : ZONEX_LENDER_PROFILE;
}

/** Brand shown in LOS. Null when the record has no sanction-letter lender yet. */
export function nbfcPartnerFromCode(code: string | null | undefined): {
  kfsLender: KfsLenderCode | null;
  nbfcName: string | null;
} {
  if (code !== KFS_LENDER.AASRA && code !== KFS_LENDER.ZONEX) {
    return { kfsLender: null, nbfcName: null };
  }
  return { kfsLender: code, nbfcName: lenderProfileFor(code).brandName };
}

/** Comma-separated `AASRA` / `ZONEX` from the LOS NBFC column filter. Unknown tokens are dropped. */
export function kfsLenderCodesFromFilter(raw: string | undefined): KfsLenderCode[] | null {
  const parts = (raw ?? '')
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part.length > 0);
  const codes = parts.filter(
    (part): part is KfsLenderCode => part === KFS_LENDER.AASRA || part === KFS_LENDER.ZONEX,
  );
  return codes.length > 0 ? codes : null;
}

/** Lender / LSP details per RBI Digital Lending Guidelines — Sanction Letter KFS fields. Defaults are Zonex. */
export const LENDER_NAME = ZONEX_LENDER_PROFILE.name;
export const LENDER_LEGAL_NAME = ZONEX_LENDER_PROFILE.legalName;
export const LENDER_BRAND_NAME = ZONEX_LENDER_PROFILE.brandName;
export const LENDER_EMAIL = ZONEX_LENDER_PROFILE.email;
export const LENDER_WEBSITE = ZONEX_LENDER_PROFILE.website;
export const LENDER_LOGO_FILE = ZONEX_LENDER_PROFILE.logoFile;
/** Aasra NOC logo. Zonex NOCs use the Zonex profile logo. */
export const NOC_LENDER_LOGO_FILE = AASRA_LENDER_PROFILE.logoFile;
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
export const LENDER_GRO_NAME = ZONEX_LENDER_PROFILE.groName;
export const LENDER_GRO_PHONE = ZONEX_LENDER_PROFILE.groPhone;
export const LENDER_GRO_EMAIL = ZONEX_LENDER_PROFILE.groEmail;
export const LENDER_NODAL_NAME = ZONEX_LENDER_PROFILE.nodalName;
export const LENDER_NODAL_PHONE = ZONEX_LENDER_PROFILE.nodalPhone;
export const LENDER_NODAL_EMAIL = ZONEX_LENDER_PROFILE.nodalEmail;
export const LENDER_REGISTERED_OFFICE = ZONEX_LENDER_PROFILE.registeredOffice;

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
export function loanDocumentTemplateText(profile: LenderDocumentProfile = ZONEX_LENDER_PROFILE) {
  return {
    LENDER_NAME: profile.name,
    LENDER_LEGAL_NAME: profile.legalName,
    LENDER_BRAND_NAME: profile.brandName,
    LENDER_EMAIL: profile.email,
    LENDER_WEBSITE: profile.website,
    LENDER_REGISTERED_OFFICE: profile.registeredOffice,
    LSP_NAME,
    LSP_LEGAL_NAME,
    LSP_BRAND_LABEL,
    DLA_NAME,
    RECOVERY_AGENT_LEGAL_NAME,
    PAYABLE_TO: profile.payableTo,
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
  };
}

/** Zonex letterhead. Per-application renders should call `loanDocumentTemplateText(profile)`. */
export const LOAN_DOCUMENT_TEMPLATE_TEXT = loanDocumentTemplateText(ZONEX_LENDER_PROFILE);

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
