import { authorizedLosRequest } from './_shared';

export type RecheckPennyDropResult = {
  success: true;
  applicationUuid: string;
  pennyDropOk: boolean;
  nameMatchScore: number | null;
  nameMatchPendingReview: boolean;
  applicationStatus: string;
  vendorName: string;
  message: string;
};

/** ACTIVE `penny_drop` vendor from vendor API config. */
export type PennyDropRecheckVendor = {
  vendorName: string;
  apiName: string;
  priority: number;
  /** False when configured but not integrated on the backend yet. */
  supported: boolean;
};

export async function getPennyDropVendors(
  token: string,
  applicationUuid: string,
): Promise<PennyDropRecheckVendor[]> {
  const response = await authorizedLosRequest<{ vendors: PennyDropRecheckVendor[] }>(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/bank/penny-drop-vendors`,
    { method: 'GET', cache: 'no-store' },
    'Failed to load penny-drop vendors.',
  );
  return response.vendors;
}

/** Re-run penny drop on the last submitted bank account via the chosen vendor. */
export async function recheckPennyDrop(
  token: string,
  applicationUuid: string,
  vendor?: string,
): Promise<RecheckPennyDropResult> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/bank/recheck-penny-drop`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(vendor ? { vendor } : {}),
    },
    'Failed to recheck penny drop.',
  );
}
