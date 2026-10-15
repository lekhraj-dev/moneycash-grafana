import { personNamesMatch } from './aadhaar-lead-identity-match.util';
import { computePersonNameFuzzScore, stripPersonNameHonorifics } from './person-name-fuzz.util';

export { stripPersonNameHonorifics } from './person-name-fuzz.util';

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  return null;
}

const BANK_NAME_KEYS = [
  'name_at_bank',
  'nameAtBank',
  'nameAsPerBank',
  'name_as_per_bank',
  'accountHolderName',
  'account_holder_name',
  'beneficiaryName',
  'beneficiary_name',
  'registeredName',
  'registered_name',
  'accountName',
  'account_name',
  'bankAccountName',
  'bank_account_name',
  'holderName',
  'holder_name',
  'fullName',
  'full_name',
  'name',
] as const;

/** Candidate objects that may hold penny-drop fields, most specific first (e.g. `data.result`). */
function collectPennyDropBags(vendor: Record<string, unknown>): Record<string, unknown>[] {
  const bags: Record<string, unknown>[] = [];
  const add = (v: unknown) => {
    if (isRecord(v)) bags.push(v);
  };
  if (isRecord(vendor.data)) {
    add(vendor.data.result);
    add(vendor.data.output);
    bags.push(vendor.data);
  }
  add(vendor.result);
  add(vendor.output);
  bags.push(vendor);
  return bags;
}

/**
 * Best-effort account-holder name from a penny-drop envelope.
 * Prefers nested `data.result` / `data.output` / `data`, then `result` / `output`, then root.
 */
export function extractPennyDropBankName(vendor: unknown): string | null {
  if (!isRecord(vendor)) return null;

  const bags = collectPennyDropBags(vendor);

  for (const bag of bags) {
    const direct = pickString(bag, [...BANK_NAME_KEYS]);
    if (direct) return direct;

    const nameInfo = bag.name_information ?? bag.nameInformation;
    if (isRecord(nameInfo)) {
      const nested = pickString(nameInfo, [
        'name_at_bank',
        'nameAtBank',
        'name_at_bank_cleaned',
        'nameAtBankCleaned',
        'name',
      ]);
      if (nested) return nested;
    }
  }

  return null;
}

/** Vendor-provided name match flag when present (`nameMatch`, `name_match`, etc.). */
export function extractPennyDropNameMatchFlag(vendor: unknown): boolean | null {
  if (!isRecord(vendor)) return null;

  const bags = collectPennyDropBags(vendor);

  for (const bag of bags) {
    for (const key of ['nameMatch', 'name_match', 'isNameMatch', 'is_name_match', 'nameMatched'] as const) {
      const v = bag[key];
      if (typeof v === 'boolean') return v;
      if (typeof v === 'string') {
        const lower = v.trim().toLowerCase();
        if (['true', 'yes', 'y', '1', 'match', 'matched'].includes(lower)) return true;
        if (['false', 'no', 'n', '0', 'mismatch', 'not_match', 'unmatched'].includes(lower)) return false;
      }
    }
  }
  return null;
}

export type PennyDropNameMatchResult =
  | { matched: true; bankName: string | null; score: number | null }
  | {
      matched: false;
      reason: 'missing_journey_name' | 'missing_bank_name' | 'vendor_name_mismatch' | 'name_mismatch';
      message: string;
      bankName: string | null;
      score: number | null;
    };

/**
 * After a successful penny-drop call, ensure the journey name matches the bank-returned name.
 */
export function compareJourneyNameToPennyDrop(input: {
  journeyFullName: string | null | undefined;
  vendor: unknown;
}): PennyDropNameMatchResult {
  const journeyName = stripPersonNameHonorifics(input.journeyFullName ?? '');
  if (!journeyName) {
    return {
      matched: false,
      reason: 'missing_journey_name',
      message: 'Complete your full name in personal details before submitting bank information.',
      bankName: null,
      score: null,
    };
  }

  const vendorFlag = extractPennyDropNameMatchFlag(input.vendor);
  const bankName = extractPennyDropBankName(input.vendor);
  const score = bankName ? computePersonNameFuzzScore(journeyName, bankName) : null;

  if (vendorFlag === false) {
    return {
      matched: false,
      reason: 'vendor_name_mismatch',
      message:
        'The name on your bank account does not match the name on your loan application. Please use an account in your name.',
      bankName,
      score,
    };
  }

  if (!bankName) {
    // Vendor already affirmed nameMatch — allow when name string is absent.
    if (vendorFlag === true) {
      return { matched: true, bankName: null, score: null };
    }
    return {
      matched: false,
      reason: 'missing_bank_name',
      message:
        'Bank verification did not return the account holder name. Please try again or contact support.',
      bankName: null,
      score: null,
    };
  }

  if (!personNamesMatch(journeyName, stripPersonNameHonorifics(bankName))) {
    return {
      matched: false,
      reason: 'name_mismatch',
      message:
        'The name on your bank account does not match the name on your loan application. Please use an account in your name.',
      bankName,
      score,
    };
  }

  return { matched: true, bankName, score };
}
