import { Injectable, Logger } from '@nestjs/common';
import { VendorApiService } from '../vendor-api.service';
import {
  credostackPennyDropToVendorEnvelope,
  sanitizeCredostackPennyDropName,
} from './credostack-penny-drop-response.util';

type VendorCallResult = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
};

/** Penny-drop request body. */
export type PennyDropRequestBody = {
  input: {
    mobileNumber: string;
    bankAccountNumber: string;
    ifscNumber: string;
    name: string;
    consent: boolean;
  };
};

const DEFAULT_PENNY_DROP_PATH = 'penny-drop/verify';
/** Penny-drop can sit behind the bank IMPS/name-enquiry hop; 30s is too tight. */
const PENNY_DROP_TIMEOUT_MS = 60_000;

/**
 * Penny-drop bank verification via Credostack `POST {CREDOSTACK_URL}/{CREDOSTACK_PENNY_DROP_PATH}`.
 *
 * Env: `CREDOSTACK_URL` (e.g. `http://localhost:4002` locally), `CREDOSTACK_CLIENT_CODE`
 * (`X-Client-Code`, `moneycash`), `CREDOSTACK_API_KEY` (`X-Api-Key`), optional
 * `CREDOSTACK_PENNY_DROP_PATH` (defaults to `penny-drop/verify`).
 *
 * The response is reshaped to the `{ status, serviceStatusCode, serviceError }` envelope the callers read.
 */
@Injectable()
export class CredostackPennyDropService {
  private readonly logger = new Logger(CredostackPennyDropService.name);

  constructor(private readonly vendorApi: VendorApiService) {}

  async postPennyDrop(body: PennyDropRequestBody, leadId: bigint | null): Promise<VendorCallResult> {
    const baseUrl = (process.env.CREDOSTACK_URL ?? '').trim();
    const clientCode = (process.env.CREDOSTACK_CLIENT_CODE ?? '').trim();
    const apiKey = (process.env.CREDOSTACK_API_KEY ?? '').trim();
    const path = (process.env.CREDOSTACK_PENNY_DROP_PATH ?? '').trim() || DEFAULT_PENNY_DROP_PATH;
    if (!baseUrl || !clientCode || !apiKey) {
      const skipReason =
        'Credostack is not configured. Set CREDOSTACK_URL (base URL), ' +
        'CREDOSTACK_CLIENT_CODE (X-Client-Code) and CREDOSTACK_API_KEY (X-Api-Key).';
      this.logger.warn(skipReason);
      return { configured: false, skipReason, ok: false, httpStatus: null, vendorBody: null };
    }

    const { name: rawName, ...rest } = body.input;
    const name = sanitizeCredostackPennyDropName(rawName);
    if (!name) {
      // Credostack requires a 2–100 char name; don't spend a vendor call on a certain rejection.
      // Retryable (422): the customer can correct the name, and the attempt limit still applies.
      this.logger.warn('Penny drop skipped: beneficiary name is empty after sanitization');
      return {
        configured: true,
        ok: false,
        httpStatus: 422,
        vendorBody: {
          status: 'error',
          serviceStatusCode: 422,
          serviceError: {
            message: 'Enter the account holder name using English letters and numbers only.',
            code: 'INVALID_NAME_CHARACTERS',
          },
        },
      };
    }
    const outbound = { input: { ...rest, name } };

    const result = await this.vendorApi.request<unknown, typeof outbound>({
      providerName: 'Credostack',
      serviceName: 'penny-drop',
      method: 'POST',
      baseUrl,
      path,
      headers: { 'X-Client-Code': clientCode, 'X-Api-Key': apiKey },
      sensitiveHeaderNames: ['x-api-key', 'x-client-code'],
      body: outbound,
      leadId,
      // The bank use case handles retryable failures; an outage must not park the whole lead.
      skipInternalErrorEscalation: true,
      timeoutMs: PENNY_DROP_TIMEOUT_MS,
      redactRequest: (b) => {
        const input = b?.input as Record<string, unknown> | undefined;
        const acct = input?.bankAccountNumber;
        if (!b || typeof acct !== 'string') return b;
        return { ...b, input: { ...input, bankAccountNumber: `[REDACTED:${acct.length} digits]` } };
      },
    });

    return {
      configured: true,
      ok: result.ok,
      httpStatus: result.httpStatus,
      vendorBody: credostackPennyDropToVendorEnvelope(result.httpStatus, result.body),
    };
  }
}
