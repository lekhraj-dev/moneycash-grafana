import { Injectable, Logger } from '@nestjs/common';
import { VendorApiService } from '../vendor-api.service';
import {
  credostackDigilockerToVendorEnvelope,
  mapCredostackDigilockerDetailsToFormEnvelope,
  mapCredostackDigilockerInitToSessionFields,
} from './credostack-digilocker-response.util';

export type CredostackDigilockerCallResult = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
  /** Digitap `transactionId` — used as the DigiLocker session token downstream. */
  transactionId?: string | null;
  digilockerLoginUrl?: string | null;
};

const DEFAULT_GENERATE_URL_PATH = 'digilocker/generate-url';
const DEFAULT_DETAILS_PATH = 'digilocker/details';

/**
 * DigiLocker via Credostack (`generate-url` → customer consent → `details`).
 *
 * Env: `CREDOSTACK_URL`, `CREDOSTACK_CLIENT_CODE` (`X-Client-Code`), `CREDOSTACK_API_KEY`
 * (`X-Api-Key`) — shared with the other Credostack integrations. Optional path overrides:
 * `CREDOSTACK_DIGILOCKER_GENERATE_URL_PATH`, `CREDOSTACK_DIGILOCKER_DETAILS_PATH`.
 *
 * Responses are reshaped to the `{ status: "success" | "error", ... }` envelope the shared
 * Aadhaar parsers read. PAN is not fetched.
 */
@Injectable()
export class CredostackDigilockerService {
  private readonly logger = new Logger(CredostackDigilockerService.name);

  constructor(private readonly vendorApi: VendorApiService) {}

  async initialize(redirectUrl: string, leadId: bigint | null): Promise<CredostackDigilockerCallResult> {
    const cfg = this.resolveConfig();
    if (!cfg.ok) return cfg.result;

    const result = await this.vendorApi.request<unknown, Record<string, unknown>>({
      providerName: 'Credostack',
      serviceName: 'credostack-digilocker-generate-url',
      method: 'POST',
      baseUrl: cfg.baseUrl,
      path: (process.env.CREDOSTACK_DIGILOCKER_GENERATE_URL_PATH ?? '').trim() || DEFAULT_GENERATE_URL_PATH,
      headers: cfg.headers,
      sensitiveHeaderNames: ['x-api-key', 'x-client-code'],
      body: { redirectionUrl: redirectUrl, isHideExplanationScreen: true },
      leadId,
      // Init falls back to the next DigiLocker vendor; a Credostack outage must not park the lead.
      skipInternalErrorEscalation: true,
    });

    const vendorBody = credostackDigilockerToVendorEnvelope(result.httpStatus, result.body);
    const fields = mapCredostackDigilockerInitToSessionFields(vendorBody);
    return {
      configured: true,
      ok: result.ok,
      httpStatus: result.httpStatus,
      vendorBody,
      transactionId: fields.transactionId,
      digilockerLoginUrl: fields.url,
    };
  }

  async downloadAadhaar(transactionId: string, leadId: bigint | null): Promise<CredostackDigilockerCallResult> {
    const cfg = this.resolveConfig();
    if (!cfg.ok) return cfg.result;

    const id = transactionId.trim();
    if (!id) {
      const skipReason = 'Credostack DigiLocker details requires a transactionId (session token).';
      this.logger.warn(skipReason);
      return { configured: false, skipReason, ok: false, httpStatus: null, vendorBody: null };
    }

    const result = await this.vendorApi.request<unknown, { transactionId: string }>({
      providerName: 'Credostack',
      serviceName: 'credostack-digilocker-details',
      method: 'POST',
      baseUrl: cfg.baseUrl,
      path: (process.env.CREDOSTACK_DIGILOCKER_DETAILS_PATH ?? '').trim() || DEFAULT_DETAILS_PATH,
      headers: cfg.headers,
      sensitiveHeaderNames: ['x-api-key', 'x-client-code'],
      body: { transactionId: id },
      leadId,
    });

    const vendorBody = mapCredostackDigilockerDetailsToFormEnvelope(
      credostackDigilockerToVendorEnvelope(result.httpStatus, result.body),
    );
    return {
      configured: true,
      ok: result.ok,
      httpStatus: result.httpStatus,
      vendorBody,
      transactionId: id,
    };
  }

  private resolveConfig():
    | { ok: true; baseUrl: string; headers: Record<string, string> }
    | { ok: false; result: CredostackDigilockerCallResult } {
    const baseUrl = (process.env.CREDOSTACK_URL ?? '').trim();
    const clientCode = (process.env.CREDOSTACK_CLIENT_CODE ?? '').trim();
    const apiKey = (process.env.CREDOSTACK_API_KEY ?? '').trim();
    if (!baseUrl || !clientCode || !apiKey) {
      const skipReason =
        'Credostack is not configured. Set CREDOSTACK_URL (base URL), ' +
        'CREDOSTACK_CLIENT_CODE (X-Client-Code) and CREDOSTACK_API_KEY (X-Api-Key).';
      this.logger.warn(skipReason);
      return {
        ok: false,
        result: { configured: false, skipReason, ok: false, httpStatus: null, vendorBody: null },
      };
    }
    return { ok: true, baseUrl, headers: { 'X-Client-Code': clientCode, 'X-Api-Key': apiKey } };
  }
}
