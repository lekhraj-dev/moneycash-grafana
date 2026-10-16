import { Injectable, Logger } from '@nestjs/common';
import type { PennyDropRequestBody } from '../credostack/credostack-penny-drop.service';
import { VendorApiService } from '../vendor-api.service';

type VendorCallResult = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
};

type UrlResolved = { absoluteUrl: string } | { baseUrl: string; path: string };

/** Penny-drop can sit behind the bank IMPS/name-enquiry hop; 30s is too tight. */
const PENNY_DROP_TIMEOUT_MS = 60_000;

/**
 * Tenacio penny-drop bank verification.
 *
 * Env: `TENACIO_CLIENT_ID`, `TENACIO_API_KEY`, `TENACIO_PENNY_DROP_WORKFLOW_ID`, and either
 * `TENACIO_PENNY_DROP_URL` (full https URL) or `VENDOR_HOST` + `TENACIO_PENNY_DROP_SERVICE`.
 * Optional `TENACIO_PENNY_DROP_AUDIT_SERVICE` (defaults to `penny-drop`).
 *
 * The Tenacio response already uses the `{ status, serviceStatusCode, serviceError }` envelope.
 */
@Injectable()
export class TenacioPennyDropService {
  private readonly logger = new Logger(TenacioPennyDropService.name);

  constructor(private readonly vendorApi: VendorApiService) {}

  async postPennyDrop(body: PennyDropRequestBody, leadId: bigint | null): Promise<VendorCallResult> {
    const clientId = (process.env.TENACIO_CLIENT_ID ?? '').trim();
    const apiKey = (process.env.TENACIO_API_KEY ?? '').trim();
    if (!clientId || !apiKey) {
      return this.notConfigured('Tenacio penny drop is not configured. Set TENACIO_CLIENT_ID and TENACIO_API_KEY.');
    }
    const workflowId = (process.env.TENACIO_PENNY_DROP_WORKFLOW_ID ?? '').trim();
    if (!workflowId) {
      return this.notConfigured('Set TENACIO_PENNY_DROP_WORKFLOW_ID for Tenacio penny drop.');
    }

    const target = this.resolveTarget();
    if ('skipReason' in target) return this.notConfigured(target.skipReason);

    const result = await this.vendorApi.request<unknown, PennyDropRequestBody>({
      providerName: (process.env.TENACIO_PROVIDER ?? 'Tenacio').trim(),
      serviceName: (process.env.TENACIO_PENNY_DROP_AUDIT_SERVICE ?? 'penny-drop').trim().slice(0, 120),
      method: 'POST',
      ...target,
      headers: { 'client-id': clientId, 'x-api-key': apiKey, 'workflow-id': workflowId },
      sensitiveHeaderNames: ['x-api-key', 'client-id'],
      body,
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
      vendorBody: result.body,
    };
  }

  private resolveTarget(): UrlResolved | { skipReason: string } {
    const full = (process.env.TENACIO_PENNY_DROP_URL ?? '').trim();
    const baseUrl = (process.env.VENDOR_HOST ?? '').trim();
    const serviceSlug = (process.env.TENACIO_PENNY_DROP_SERVICE ?? '').trim();
    if (full) {
      // A relative value would make fetch() throw "Failed to parse URL"; join it under VENDOR_HOST instead.
      if (/^https?:\/\//i.test(full)) return { absoluteUrl: full };
      if (baseUrl) return { baseUrl, path: full.replace(/^\/+/, '') };
      return {
        skipReason:
          `TENACIO_PENNY_DROP_URL is "${full}" (relative path) but VENDOR_HOST is empty. ` +
          'Set a full https://… URL, or set VENDOR_HOST and put the path in TENACIO_PENNY_DROP_SERVICE.',
      };
    }
    if (baseUrl && serviceSlug) return { baseUrl, path: serviceSlug };
    return {
      skipReason:
        'Set TENACIO_PENNY_DROP_URL to the full POST URL (https://…), or set VENDOR_HOST and TENACIO_PENNY_DROP_SERVICE.',
    };
  }

  private notConfigured(skipReason: string): VendorCallResult {
    this.logger.warn(skipReason);
    return { configured: false, skipReason, ok: false, httpStatus: null, vendorBody: null };
  }
}
