import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { VENDOR_API_CODE } from '../constants/vendor-api-config.constants';
import { isTenacioVendorBusinessSuccess } from '../kyc/aadhaar-vendor-parse.util';
import { isPennyDropBusinessSuccess } from './credostack/credostack-penny-drop-response.util';
import {
  CredostackPennyDropService,
  type PennyDropRequestBody,
} from './credostack/credostack-penny-drop.service';
import { TenacioPennyDropService } from './tenacio/tenacio-penny-drop.service';
import { VendorApiConfigService } from './vendor-api-config.service';

export type PennyDropVendorKind = 'tenacio' | 'credostack';

/** ACTIVE `penny_drop` row from vendor API config. */
export type PennyDropVendorOption = {
  vendorName: string;
  apiName: string;
  priority: number;
  /** False when configured but there is no backend integration for it. */
  supported: boolean;
};

export type PennyDropVendorOutcome = {
  configured: boolean;
  skipReason?: string;
  ok: boolean;
  httpStatus: number | null;
  vendorBody: unknown | null;
  /** HTTP 2xx and the vendor envelope reports success. */
  businessOk: boolean;
  vendorName: string;
};

/** Used when vendor API config has no `penny_drop` rows. */
const DEFAULT_PENNY_DROP_VENDORS: PennyDropVendorOption[] = [
  { vendorName: 'Tenacio', apiName: 'Penny drop', priority: 1, supported: true },
  { vendorName: 'Credostack', apiName: 'Penny drop', priority: 2, supported: true },
];

export function mapPennyDropVendorKind(vendorName: string): PennyDropVendorKind | null {
  const key = vendorName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key.includes('tenacio')) return 'tenacio';
  if (key.includes('credostack')) return 'credostack';
  return null;
}

function serviceStatusCode(vendorBody: unknown): number | null {
  if (!vendorBody || typeof vendorBody !== 'object') return null;
  const raw = (vendorBody as Record<string, unknown>).serviceStatusCode;
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/**
 * Vendor outage rather than a bank answer — worth trying the next vendor.
 * Business failures (invalid account, name enquiry failed, …) are final.
 */
function isTechnicalFailure(outcome: PennyDropVendorOutcome): boolean {
  if (!outcome.configured) return true;
  if (outcome.businessOk) return false;
  const http = outcome.httpStatus;
  if (http == null || http >= 500 || http === 408 || http === 429) return true;
  const service = serviceStatusCode(outcome.vendorBody);
  return service != null && service >= 500;
}

/**
 * Penny-drop across the vendors in `vendor_api_config` (`api_code = penny_drop`), primary first.
 */
@Injectable()
export class PennyDropVendorService {
  private readonly logger = new Logger(PennyDropVendorService.name);

  constructor(
    private readonly vendorApiConfig: VendorApiConfigService,
    private readonly tenacio: TenacioPennyDropService,
    private readonly credostack: CredostackPennyDropService,
  ) {}

  async listVendors(): Promise<PennyDropVendorOption[]> {
    const hasConfig = await this.vendorApiConfig.hasAnyForApi(VENDOR_API_CODE.PENNY_DROP);
    if (!hasConfig) return DEFAULT_PENNY_DROP_VENDORS;

    const rows = await this.vendorApiConfig.listActive(VENDOR_API_CODE.PENNY_DROP);
    return rows.map((row) => ({
      vendorName: row.vendorName,
      apiName: row.apiName,
      priority: row.priority,
      supported: mapPennyDropVendorKind(row.vendorName) !== null,
    }));
  }

  /**
   * Supported vendors after `vendorName` in priority order.
   * Empty when `vendorName` is unknown or already last — callers may fall back to the full chain.
   */
  async vendorsAfter(vendorName: string | null | undefined): Promise<PennyDropVendorOption[]> {
    const chain = (await this.listVendors()).filter((v) => v.supported);
    if (!vendorName?.trim()) return chain;
    const wanted = vendorName.trim().toLowerCase();
    const idx = chain.findIndex((v) => v.vendorName.toLowerCase() === wanted);
    if (idx < 0 || idx >= chain.length - 1) return [];
    return chain.slice(idx + 1);
  }

  /**
   * Verify via `vendorName` only when given; otherwise walk the ACTIVE vendors by
   * priority, falling back to the next one only on a technical failure.
   *
   * When `startAfterVendorName` is set (customer reattempt after a prior vendor answer),
   * start at the next priority vendor after that name. If there is no next vendor,
   * walk the full chain from the primary again.
   */
  async verify(
    body: PennyDropRequestBody,
    leadId: bigint | null,
    opts: { vendorName?: string; startAfterVendorName?: string } = {},
  ): Promise<PennyDropVendorOutcome> {
    const vendors = await this.listVendors();

    if (opts.vendorName?.trim()) {
      const wanted = opts.vendorName.trim().toLowerCase();
      const vendor = vendors.find((v) => v.vendorName.toLowerCase() === wanted);
      if (!vendor) {
        throw new BadRequestException(`Penny-drop vendor "${opts.vendorName}" is not active in vendor API config.`);
      }
      if (!vendor.supported) {
        throw new BadRequestException(`Penny-drop vendor "${vendor.vendorName}" is not integrated yet.`);
      }
      return this.callVendor(vendor.vendorName, body, leadId);
    }

    const fullChain = vendors.filter((v) => v.supported);
    if (fullChain.length === 0) {
      return {
        configured: false,
        skipReason: 'No active penny-drop vendor is configured in vendor API config.',
        ok: false,
        httpStatus: null,
        vendorBody: null,
        businessOk: false,
        vendorName: '',
      };
    }

    let chain = fullChain;
    if (opts.startAfterVendorName?.trim()) {
      const after = await this.vendorsAfter(opts.startAfterVendorName);
      if (after.length > 0) {
        chain = after;
        this.logger.log(
          `Penny drop reattempt starts at ${chain[0].vendorName} ` +
            `(after ${opts.startAfterVendorName.trim()}, leadId=${leadId?.toString() ?? 'n/a'}).`,
        );
      }
    }

    let fallbackResult: PennyDropVendorOutcome | null = null;
    for (let i = 0; i < chain.length; i += 1) {
      const outcome = await this.callVendor(chain[i].vendorName, body, leadId);
      if (!isTechnicalFailure(outcome)) return outcome;

      // A configured vendor's failure is more useful to the caller than a later "not configured".
      if (!fallbackResult || (!fallbackResult.configured && outcome.configured)) fallbackResult = outcome;
      const next = chain[i + 1];
      if (next) {
        this.logger.warn(
          `Penny drop via ${outcome.vendorName} failed (leadId=${leadId?.toString() ?? 'n/a'} ` +
            `configured=${outcome.configured} http=${outcome.httpStatus ?? 'n/a'}) — falling back to ${next.vendorName}.`,
        );
      }
    }
    return fallbackResult as PennyDropVendorOutcome;
  }

  private async callVendor(
    vendorName: string,
    body: PennyDropRequestBody,
    leadId: bigint | null,
  ): Promise<PennyDropVendorOutcome> {
    const kind = mapPennyDropVendorKind(vendorName);
    if (kind === 'tenacio') {
      const result = await this.tenacio.postPennyDrop(body, leadId);
      return {
        ...result,
        businessOk: result.ok && isTenacioVendorBusinessSuccess(result.vendorBody),
        vendorName,
      };
    }
    const result = await this.credostack.postPennyDrop(body, leadId);
    return {
      ...result,
      businessOk: result.ok && isPennyDropBusinessSuccess(result.vendorBody),
      vendorName,
    };
  }
}
