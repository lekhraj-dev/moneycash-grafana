import { Injectable, Logger } from '@nestjs/common';
import { VendorApiService } from '../vendor-api.service';
import {
  credostackPennyDropToTenacioEnvelope,
  sanitizeCredostackPennyDropName,
} from './credostack-penny-drop-response.util';

type VendorCallResult = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
};

/** Same request body moneyCash already sends to Tenacio. */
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
 * The response is reshaped to the Tenacio envelope so callers need no changes.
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
      this.logger.warn('Penny drop skipped: beneficiary name is empty after sanitization');
      return {
        configured: true,
        ok: false,
        httpStatus: 400,
        vendorBody: {
          status: 'error',
          serviceStatusCode: 400,
          serviceError: {
            message: 'Invalid Input: beneficiary name is missing or has no valid characters',
            code: 'INVALID_BENEFICIARY_NAME',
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
      vendorBody: credostackPennyDropToTenacioEnvelope(result.httpStatus, result.body),
    };
  }
}
