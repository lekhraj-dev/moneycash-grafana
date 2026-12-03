import { Injectable, Logger } from '@nestjs/common';
import { PAN_VERIFIED, type PanVerifiedStatus } from '../constants/pan-verification.constants';
import { VENDOR_API_CODE } from '../constants/vendor-api-config.constants';
import { PAN_NSDL_SERVICE_NAME } from './pan-nsdl-snapshot.util';
import { TenacioPanNsdlService } from './tenacio/tenacio-pan-nsdl.service';
import { VendorApiConfigService } from './vendor-api-config.service';
import { VendorApiService } from './vendor-api.service';

const DEFAULT_PAN_NSDL_PATH = 'pan-nsdl/verify';
/** Credostack rejects names outside 2–85 chars with a 400; checked here so it never reaches the vendor. */
const PAN_NSDL_NAME_MAX_LENGTH = 85;

// ── Vendor request / response shapes ─────────────────────────────────────

type CredostackPanNsdlBody = {
  panNumber: string;
  name: string;
  /** ISO `YYYY-MM-DD`. */
  dob: string;
  consent: boolean;
};

type CredostackPanNsdlResponseData = {
  panNumber?: string | null;
  panStatus?: string | null;
  nameMatch?: boolean | null;
  dobMatch?: boolean | null;
  category?: string | null;
  aadhaarLinked?: boolean | null;
};

type CredostackPanNsdlResponse = {
  /** `true` from Credostack; `'success'` on `pan_nsdl` rows cached from Tenacio before the switch. */
  status?: boolean | string;
  /** Only on legacy Tenacio rows. */
  success?: boolean;
  requestId?: string;
  type?: string;
  serviceStatusCode?: number;
  data?: CredostackPanNsdlResponseData | null;
  error?: { code?: string; message?: string };
};

// ── Public result type ───────────────────────────────────────────────────

export type PanVerificationResult = {
  /**
   * SmallInt for `lead_detail.pan_verified`:
   *   0 = NOT_CHECKED (transient failure, safe to retry)
   *   1 = VERIFIED
   *   2 = NOT_VERIFIED (definitive negative from vendor)
   *   3 = API_FAILURE (vendor answered without usable PAN data)
   *   4 = API_DISABLED (setting turned off)
   */
  panVerifiedStatus: PanVerifiedStatus;
  nameMatch: boolean;
  dobMatch: boolean;
  panStatus: string | null;
  category: string | null;
  vendorRequestId: string | null;
  /** Human-readable summary stored on `lead.lead_status_note` after verification. */
  note: string | null;
};

export type PanVerificationInput = {
  leadId: bigint | null;
  panNumber: string;
  fullName: string;
  dobIso: string;
  consent?: boolean;
};

export type PanNsdlVendorCallResult = PanVerificationResult & {
  configured: boolean;
  skipReason: string | null;
  httpStatus: number | null;
  vendorBody: unknown | null;
};

export type PanNsdlVendorKind = 'credostack' | 'tenacio';

export function mapPanNsdlVendorKind(vendorName: string): PanNsdlVendorKind | null {
  const key = vendorName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key.includes('tenacio')) return 'tenacio';
  if (key.includes('credostack')) return 'credostack';
  return null;
}

function vendorFailureMessage(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as { error?: { message?: string }; message?: string };
  return record.error?.message?.trim() || (typeof record.message === 'string' ? record.message.trim() : '');
}

/**
 * Shared PAN verification. The ACTIVE `vendor_api_config` row with `api_code = pan_verify`
 * chooses Credostack or Tenacio. No row defaults to Credostack. A failure does not call the other vendor.
 *
 * Credostack: `POST {CREDOSTACK_URL}/{CREDOSTACK_PAN_NSDL_PATH}` (defaults to `pan-nsdl/verify`).
 * Tenacio: `POST {VENDOR_HOST}/{TENACIO_PAN_NSDL_SERVICE}`.
 */
@Injectable()
export class PanVerificationService {
  private readonly logger = new Logger(PanVerificationService.name);

  constructor(
    private readonly vendorApi: VendorApiService,
    private readonly vendorApiConfig: VendorApiConfigService,
    private readonly tenacioPanNsdl: TenacioPanNsdlService,
  ) {}

  /**
   * Client-side PAN structural check before hitting the vendor:
   * - Must be 10 chars: 5 alpha, 4 numeric, 1 alpha
   * - 4th character must be 'P' (individual PAN)
   */
  validatePanStructure(pan: string, _fullName?: string): { valid: boolean; note: string } {
    const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
    if (!PAN_REGEX.test(pan)) {
      return { valid: false, note: 'Invalid PAN format' };
    }
    if (pan[3] !== 'P') {
      return { valid: false, note: `PAN 4th character must be P (individual PAN), got '${pan[3]}'` };
    }
    return { valid: true, note: '' };
  }

  async verify(input: PanVerificationInput): Promise<PanVerificationResult> {
    const structCheck = this.validatePanStructure(input.panNumber, input.fullName);
    if (!structCheck.valid) {
      this.logger.warn(
        `PAN structural validation failed (leadId=${input.leadId?.toString() ?? 'n/a'}): ${structCheck.note}`,
      );
      return {
        panVerifiedStatus: PAN_VERIFIED.NOT_VERIFIED,
        nameMatch: false,
        dobMatch: false,
        panStatus: 'invalid',
        category: null,
        vendorRequestId: null,
        note: structCheck.note,
      };
    }

    return this.verifyWithVendor(input);
  }

  /**
   * Calls the ACTIVE `pan_verify` vendor. No row defaults to Credostack.
   * Run `validatePanStructure` first when checks are ordered separately.
   */
  async verifyWithVendor(input: PanVerificationInput): Promise<PanNsdlVendorCallResult> {
    const kind = await this.resolveVendorKind();
    if (kind === 'tenacio') return this.verifyWithTenacio(input);
    if (kind === 'credostack') return this.verifyWithCredostack(input);
    const skipReason = `Active pan_verify vendor "${kind.vendorName}" is not implemented. Use Credostack or Tenacio.`;
    this.logger.warn(skipReason);
    return {
      panVerifiedStatus: PAN_VERIFIED.NOT_CHECKED,
      nameMatch: false,
      dobMatch: false,
      panStatus: null,
      category: null,
      vendorRequestId: null,
      note: 'Vendor credentials not configured',
      configured: false,
      skipReason,
      httpStatus: null,
      vendorBody: null,
    };
  }

  /** Calls Credostack PAN NSDL only. The 85-character name guard is Credostack-specific. */
  private async verifyWithCredostack(input: PanVerificationInput): Promise<PanNsdlVendorCallResult> {
    const notChecked: PanVerificationResult = {
      panVerifiedStatus: PAN_VERIFIED.NOT_CHECKED,
      nameMatch: false,
      dobMatch: false,
      panStatus: null,
      category: null,
      vendorRequestId: null,
      note: null,
    };
    const leadRef = input.leadId?.toString() ?? 'n/a';

    try {
      const baseUrl = (process.env.CREDOSTACK_URL ?? '').trim();
      const clientCode = (process.env.CREDOSTACK_CLIENT_CODE ?? '').trim();
      const apiKey = (process.env.CREDOSTACK_API_KEY ?? '').trim();
      const path = (process.env.CREDOSTACK_PAN_NSDL_PATH ?? '').trim() || DEFAULT_PAN_NSDL_PATH;
      if (!baseUrl || !clientCode || !apiKey) {
        const skipReason =
          'Credostack credentials missing — skipping PAN verification. Set CREDOSTACK_URL, CREDOSTACK_CLIENT_CODE, CREDOSTACK_API_KEY.';
        this.logger.warn(skipReason);
        return {
          ...notChecked,
          note: 'Vendor credentials not configured',
          configured: false,
          skipReason,
          httpStatus: null,
          vendorBody: null,
        };
      }

      const name = input.fullName.trim().toUpperCase();
      if (name.length > PAN_NSDL_NAME_MAX_LENGTH) {
        this.logger.warn(`PAN verification skipped (leadId=${leadRef}): name exceeds ${PAN_NSDL_NAME_MAX_LENGTH} characters`);
        return {
          ...notChecked,
          note: `Name exceeds ${PAN_NSDL_NAME_MAX_LENGTH} characters`,
          configured: true,
          skipReason: null,
          httpStatus: null,
          vendorBody: null,
        };
      }

      const result = await this.vendorApi.request<CredostackPanNsdlResponse, CredostackPanNsdlBody>({
        providerName: 'Credostack',
        serviceName: PAN_NSDL_SERVICE_NAME,
        method: 'POST',
        baseUrl,
        path,
        headers: { 'X-Client-Code': clientCode, 'X-Api-Key': apiKey },
        sensitiveHeaderNames: ['x-api-key', 'x-client-code'],
        body: {
          panNumber: input.panNumber,
          name,
          dob: input.dobIso,
          consent: input.consent ?? true,
        },
        leadId: input.leadId,
        // Outages stay retryable NOT_CHECKED. A 5xx must not mark the lead INTERNAL_ERROR.
        skipInternalErrorEscalation: true,
      });

      if (!result.ok || !result.body) {
        const vendorMsg = result.body?.error?.message?.trim();
        const httpNote = `HTTP ${result.httpStatus ?? 'N/A'} — ${vendorMsg || 'vendor unreachable or returned error'}`;
        this.logger.warn(
          `PAN verification HTTP failure (leadId=${leadRef}, HTTP ${result.httpStatus ?? 'N/A'}). Will retry later.`,
        );
        return {
          ...notChecked,
          note: httpNote.slice(0, 500),
          configured: true,
          skipReason: null,
          httpStatus: result.httpStatus,
          vendorBody: result.body,
        };
      }

      return {
        ...this.resultFromVendorBody(result.body),
        configured: true,
        skipReason: null,
        httpStatus: result.httpStatus,
        vendorBody: result.body,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`PAN verification unexpected error (leadId=${leadRef}): ${message}`);
      return {
        ...notChecked,
        note: `Unexpected error: ${message}`.slice(0, 500),
        configured: true,
        skipReason: null,
        httpStatus: null,
        vendorBody: null,
      };
    }
  }

  private async verifyWithTenacio(input: PanVerificationInput): Promise<PanNsdlVendorCallResult> {
    const notChecked: PanVerificationResult = {
      panVerifiedStatus: PAN_VERIFIED.NOT_CHECKED,
      nameMatch: false,
      dobMatch: false,
      panStatus: null,
      category: null,
      vendorRequestId: null,
      note: null,
    };
    const leadRef = input.leadId?.toString() ?? 'n/a';
    const out = await this.tenacioPanNsdl.postPanNsdl(input, input.leadId);
    if (!out.configured) {
      return {
        ...notChecked,
        note: 'Vendor credentials not configured',
        configured: false,
        skipReason: out.skipReason,
        httpStatus: null,
        vendorBody: null,
      };
    }
    if (!out.ok || out.vendorBody == null) {
      const httpNote = `HTTP ${out.httpStatus ?? 'N/A'} — ${vendorFailureMessage(out.vendorBody) || 'vendor unreachable or returned error'}`;
      this.logger.warn(
        `PAN verification HTTP failure (leadId=${leadRef}, HTTP ${out.httpStatus ?? 'N/A'}). Will retry later.`,
      );
      return {
        ...notChecked,
        note: httpNote.slice(0, 500),
        configured: true,
        skipReason: null,
        httpStatus: out.httpStatus,
        vendorBody: out.vendorBody,
      };
    }
    return {
      ...this.resultFromVendorBody(out.vendorBody),
      configured: true,
      skipReason: null,
      httpStatus: out.httpStatus,
      vendorBody: out.vendorBody,
    };
  }

  /** Lowest-priority ACTIVE `pan_verify` row. Missing config stays on Credostack. */
  private async resolveVendorKind(): Promise<PanNsdlVendorKind | { vendorName: string }> {
    const row = await this.vendorApiConfig.resolveActive(VENDOR_API_CODE.PAN_VERIFY);
    if (!row) return 'credostack';
    return mapPanNsdlVendorKind(row.vendorName) ?? { vendorName: row.vendorName };
  }

  /**
   * Maps a Credostack PAN NSDL envelope (live or cached `nsdl_response`, including
   * rows cached from Tenacio before the switch) onto journey status. VERIFIED still requires pan valid + dobMatch + category Individual.
   */
  resultFromVendorBody(body: unknown): PanVerificationResult {
    if (!body || typeof body !== 'object') {
      return {
        panVerifiedStatus: PAN_VERIFIED.API_FAILURE,
        nameMatch: false,
        dobMatch: false,
        panStatus: null,
        category: null,
        vendorRequestId: null,
        note: 'Cached NSDL payload was empty',
      };
    }
    return this.parseVendorResponse(body as CredostackPanNsdlResponse);
  }

  /**
   * Determines the `pan_verified` SmallInt value from a successful Credostack
   * response. At this point the HTTP call was 2xx; we inspect the payload
   * to distinguish VERIFIED (1) from NOT_VERIFIED (2).
   */
  private parseVendorResponse(body: CredostackPanNsdlResponse): PanVerificationResult {
    const data = body.data ?? null;
    const vendorRequestId = body.requestId ?? null;

    // Credostack only sends `status: false` with a non-2xx; guard anyway so a
    // malformed 2xx is persisted as API_FAILURE (3), not mistaken for an answer.
    // Cached Tenacio rows say `status: 'success'` (with `success: false` on rejection).
    const succeeded = body.status === true || (body.status === 'success' && body.success !== false);
    if (!succeeded) {
      const vendorMsg = body.error?.message ?? 'Unknown vendor error';
      this.logger.warn(`Credostack returned non-success envelope: message=${vendorMsg}`);
      return {
        panVerifiedStatus: PAN_VERIFIED.API_FAILURE,
        nameMatch: false,
        dobMatch: false,
        panStatus: data?.panStatus ?? null,
        category: data?.category ?? null,
        vendorRequestId,
        note: `API failure: ${vendorMsg}`.slice(0, 500),
      };
    }

    if (!data) {
      return {
        panVerifiedStatus: PAN_VERIFIED.API_FAILURE,
        nameMatch: false,
        dobMatch: false,
        panStatus: null,
        category: null,
        vendorRequestId,
        note: 'API returned success but data was empty',
      };
    }

    const panStatus = data.panStatus ?? null;
    const nameMatch = data.nameMatch === true;
    const dobMatch = data.dobMatch === true;
    const category = data.category ?? null;

    // NSDL `nameMatch` does not block verification; LOS reads it from vendor_api_log.
    const isVerified =
      panStatus === 'valid' &&
      dobMatch &&
      category === 'Individual';

    const note = isVerified
      ? null
      : `panStatus=${panStatus}, nameMatch=${nameMatch}, dobMatch=${dobMatch}, category=${category}`;

    return {
      panVerifiedStatus: isVerified ? PAN_VERIFIED.VERIFIED : PAN_VERIFIED.NOT_VERIFIED,
      nameMatch,
      dobMatch,
      panStatus,
      category,
      vendorRequestId,
      note,
    };
  }
}
