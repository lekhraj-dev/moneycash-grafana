import { authorizedLosRequest, cachedAuthorizedLosGet } from './_shared';

export type LosPostBreSkipUser = {
  id: string;
  fullName: string;
  email: string;
};

export type LosPostBreSkipMobile = {
  id: number;
  mobileNumber: string;
  reason: string | null;
  isActive: boolean;
  addedAt: string;
  removedAt: string | null;
  addedBy: LosPostBreSkipUser | null;
  removedBy: LosPostBreSkipUser | null;
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export async function getPostBreSkipMobiles(token: string): Promise<LosPostBreSkipMobile[]> {
  return cachedAuthorizedLosGet<LosPostBreSkipMobile[]>(
    token,
    '/post-bre-skip-mobiles',
    'Failed to fetch post-BRE skip mobiles',
  );
}

export async function addPostBreSkipMobile(
  token: string,
  data: { mobileNumber: string; reason?: string },
): Promise<LosPostBreSkipMobile> {
  return authorizedLosRequest<LosPostBreSkipMobile>(
    token,
    '/post-bre-skip-mobiles',
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(data) },
    'Failed to add post-BRE skip mobile',
  );
}

export async function removePostBreSkipMobile(token: string, id: number): Promise<LosPostBreSkipMobile> {
  return authorizedLosRequest<LosPostBreSkipMobile>(
    token,
    `/post-bre-skip-mobiles/${id}`,
    { method: 'DELETE' },
    'Failed to remove post-BRE skip mobile',
  );
}
