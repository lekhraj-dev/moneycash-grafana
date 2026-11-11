/**
 * CIBIL / CIC TUDF submission helpers for short-term bullet personal loans.
 * State codes follow the CIC 2-digit list; gender uses 01=Female, 02=Male.
 */

export const CIC_ACCOUNT_TYPE_SHORT_TERM_PERSONAL_LOAN = '69';
export const CIC_PAYMENT_FREQUENCY_BULLET = '05';
export const CIC_OWNERSHIP_INDIVIDUAL = 'Individual';
export const CIC_ADDRESS_CATEGORY_PERMANENT = '01';
export const CIC_ADDRESS_CATEGORY_RESIDENCE = '02';

/** Alphabetic State.code (and common aliases) → CIC 2-digit state code. */
const STATE_ALPHA_TO_CIC: Record<string, string> = {
  JK: '01',
  HP: '02',
  PB: '03',
  CH: '04',
  UK: '05',
  UA: '05',
  HR: '06',
  DL: '07',
  RJ: '08',
  UP: '09',
  BR: '10',
  SK: '11',
  AR: '12',
  NL: '13',
  MN: '14',
  MZ: '15',
  TR: '16',
  ML: '17',
  AS: '18',
  WB: '19',
  JH: '20',
  OD: '21',
  OR: '21',
  CG: '22',
  CT: '22',
  MP: '23',
  GJ: '24',
  DH: '25',
  DN: '25',
  DD: '25',
  MH: '27',
  AP: '28',
  KA: '29',
  GA: '30',
  LD: '31',
  KL: '32',
  TN: '33',
  PY: '34',
  AN: '35',
  TS: '36',
  TG: '36',
  LA: '37',
};

const STATE_NAME_TO_CIC: Record<string, string> = {
  'JAMMU AND KASHMIR': '01',
  'JAMMU & KASHMIR': '01',
  'HIMACHAL PRADESH': '02',
  PUNJAB: '03',
  CHANDIGARH: '04',
  UTTARAKHAND: '05',
  UTTARANCHAL: '05',
  HARYANA: '06',
  DELHI: '07',
  'NCT OF DELHI': '07',
  RAJASTHAN: '08',
  'UTTAR PRADESH': '09',
  BIHAR: '10',
  SIKKIM: '11',
  'ARUNACHAL PRADESH': '12',
  NAGALAND: '13',
  MANIPUR: '14',
  MIZORAM: '15',
  TRIPURA: '16',
  MEGHALAYA: '17',
  ASSAM: '18',
  'WEST BENGAL': '19',
  JHARKHAND: '20',
  ODISHA: '21',
  ORISSA: '21',
  CHHATTISGARH: '22',
  'MADHYA PRADESH': '23',
  GUJARAT: '24',
  'DADRA AND NAGAR HAVELI AND DAMAN AND DIU': '25',
  'DADRA AND NAGAR HAVELI': '25',
  'DAMAN AND DIU': '25',
  MAHARASHTRA: '27',
  'ANDHRA PRADESH': '28',
  KARNATAKA: '29',
  GOA: '30',
  LAKSHADWEEP: '31',
  KERALA: '32',
  'TAMIL NADU': '33',
  PUDUCHERRY: '34',
  PONDICHERRY: '34',
  'ANDAMAN AND NICOBAR': '35',
  'ANDAMAN AND NICOBAR ISLANDS': '35',
  TELANGANA: '36',
  LADAKH: '37',
};

/** Format a Date / ISO string as CIC `DDMMYYYY`. */
export function formatCicDateDdMmYyyy(value: Date | string | null | undefined): string {
  if (value == null || value === '') return '';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
  // Use UTC Y/M/D for `@db.Date` and ISO date-only values; for DateTimes prefer IST calendar day.
  const hasTime =
    typeof value === 'string'
      ? /T\d{2}:/.test(value) || value.length > 10
      : d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0;
  if (!hasTime && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    const [y, m, day] = value.slice(0, 10).split('-');
    return `${day}${m}${y}`;
  }
  if (!hasTime) {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${day}${m}${y}`;
  }
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${day}${m}${y}`;
}

/** Map Gender master key → CIC code (`01` Female, `02` Male). */
export function mapGenderKeyToCicCode(key: string | null | undefined): string {
  const k = (key ?? '').trim().toUpperCase();
  if (k === 'FEMALE') return '01';
  if (k === 'MALE') return '02';
  return '';
}

/** Resolve CIC state code from alphabetic `State.code` and/or state name. Unknown → `99`. */
export function mapStateToCicCode(params: {
  code?: string | null;
  name?: string | null;
}): string {
  const alpha = (params.code ?? '').trim().toUpperCase();
  if (alpha && STATE_ALPHA_TO_CIC[alpha]) return STATE_ALPHA_TO_CIC[alpha];
  if (/^\d{1,2}$/.test(alpha)) return alpha.padStart(2, '0');
  const name = (params.name ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (name && STATE_NAME_TO_CIC[name]) return STATE_NAME_TO_CIC[name];
  return '99';
}

export function cicMemberCode(): string {
  return (process.env.CIC_MEMBER_CODE ?? '').trim();
}

export function cicMemberShortName(): string {
  return (process.env.CIC_MEMBER_SHORT_NAME ?? '').trim();
}
