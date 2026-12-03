import { Injectable, Logger } from '@nestjs/common';
import { PAN_NSDL_SERVICE_NAME } from '../pan-nsdl-snapshot.util';
import { VendorApiService } from '../vendor-api.service';

export type TenacioPanNsdlInput = {
  panNumber: string;
  fullName: string;
  /** ISO `YYYY-MM-DD`. Sent to Tenacio as `DD-MM-YYYY`. */
  dobIso: string;
  consent?: boolean;
};

export type TenacioPanNsdlCallResult = {
  configured: boolean;
  skipReason: string | null;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
};

type TenacioPanNsdlBody = {
  input: {
    panNumber: string;
    name: string;
    dob: string;
    consent: boolean;
  };
};

/** Convert ISO `YYYY-MM-DD` to Tenacio's `DD-MM-YYYY` body format. */
function formatDobDdMmYyyy(iso: string): string {
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${d}-${m}-${y}`;
}

/**
 * Tenacio PAN NSDL (`POST {VENDOR_HOST}/{TENACIO_PAN_NSDL_SERVICE}`).
 *
 * Env: `VENDOR_HOST`, `TENACIO_CLIENT_ID`, `TENACIO_API_KEY`, `TENACIO_PAN_NSDL_WORKFLOW_ID`,
 * `TENACIO_PAN_NSDL_SERVICE`. Optional `TENACIO_PROVIDER` and `TENACIO_PAN_NSDL_AUDIT_SERVICE`.
 */
@Injectable()
export class TenacioPanNsdlService {
  private readonly logger = new Logger(TenacioPanNsdlService.name);

  constructor(private readonly vendorApi: VendorApiService) {}

  async postPanNsdl(input: TenacioPanNsdlInput, leadId: bigint | null): Promise<TenacioPanNsdlCallResult> {
    const baseUrl = (process.env.VENDOR_HOST ?? '').trim();
    const clientId = (process.env.TENACIO_CLIENT_ID ?? '').trim();
    const apiKey = (process.env.TENACIO_API_KEY ?? '').trim();
    const workflowId = (process.env.TENACIO_PAN_NSDL_WORKFLOW_ID ?? '').trim();
    const servicePath = (process.env.TENACIO_PAN_NSDL_SERVICE ?? '').trim();
    const missing: string[] = [];
    if (!baseUrl) missing.push('VENDOR_HOST');
    if (!clientId) missing.push('TENACIO_CLIENT_ID');
    if (!apiKey) missing.push('TENACIO_API_KEY');
    if (!workflowId) missing.push('TENACIO_PAN_NSDL_WORKFLOW_ID');
    if (!servicePath) missing.push('TENACIO_PAN_NSDL_SERVICE');
    if (missing.length > 0) {
      const skipReason = `Tenacio PAN NSDL is not configured. Set ${missing.join(', ')}.`;
      this.logger.warn(skipReason);
      return { configured: false, skipReason, ok: false, httpStatus: null, vendorBody: null };
    }

    const providerName = (process.env.TENACIO_PROVIDER ?? 'Tenacio').trim() || 'Tenacio';
    const serviceName =
      (process.env.TENACIO_PAN_NSDL_AUDIT_SERVICE ?? PAN_NSDL_SERVICE_NAME).trim() || PAN_NSDL_SERVICE_NAME;

    const result = await this.vendorApi.request<unknown, TenacioPanNsdlBody>({
      providerName,
      serviceName,
      method: 'POST',
      baseUrl,
      path: servicePath,
      headers: {
        'client-id': clientId,
        'x-api-key': apiKey,
        'workflow-id': workflowId,
      },
      sensitiveHeaderNames: ['x-api-key', 'client-id'],
      body: {
        input: {
          panNumber: input.panNumber,
          name: input.fullName.trim().toUpperCase(),
          dob: formatDobDdMmYyyy(input.dobIso),
          consent: input.consent ?? true,
        },
      },
      leadId,
      // Outages stay retryable NOT_CHECKED. A 5xx must not mark the lead INTERNAL_ERROR.
      skipInternalErrorEscalation: true,
    });

    return {
      configured: true,
      skipReason: null,
      ok: result.ok,
      httpStatus: result.httpStatus,
      vendorBody: result.body,
    };
  }
}
