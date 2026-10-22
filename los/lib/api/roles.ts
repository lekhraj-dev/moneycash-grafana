import {
  authorizedLosRequest,
  cachedAuthorizedLosGet,
  clientApiUrl,
  fetchWithTimeout,
  invalidateClientReadCache,
} from './_shared';

export type LosRole = {
  id: number;
  name: string;
  hierarchyLevel: number;
  isActive: boolean;
  /** System ADMIN role: always holds every permission; cannot be renamed, deactivated or re-permissioned. */
  isSystem?: boolean;
};

export async function getRoles(token: string): Promise<LosRole[]> {
  return cachedAuthorizedLosGet<LosRole[]>(token, '/roles', 'Failed to fetch roles');
}

export async function createRole(token: string, data: { name: string; hierarchyLevel: number }): Promise<LosRole> {
  const response = await fetchWithTimeout(`${clientApiUrl()}/roles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error((body['message'] as string) ?? 'Failed to create role');
  invalidateClientReadCache();
  return body as unknown as LosRole;
}

export async function updateRole(
  token: string,
  id: number,
  data: { name?: string; hierarchyLevel?: number }
): Promise<LosRole> {
  const response = await fetchWithTimeout(`${clientApiUrl()}/roles/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error((body['message'] as string) ?? 'Failed to update role');
  invalidateClientReadCache();
  return body as unknown as LosRole;
}

export async function toggleRoleStatus(token: string, id: number): Promise<LosRole> {
  const response = await fetchWithTimeout(`${clientApiUrl()}/roles/${id}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error((body['message'] as string) ?? 'Failed to update role status');
  invalidateClientReadCache();
  return body as unknown as LosRole;
}

export type LosPermissionCatalog = {
  modules: { module: string; permissions: { key: string; label: string; description: string | null }[] }[];
};

export type LosRolePermissions = {
  roleId: number;
  roleName: string;
  isSystem: boolean;
  permissionKeys: string[];
};

export async function getPermissionCatalog(token: string): Promise<LosPermissionCatalog> {
  return cachedAuthorizedLosGet<LosPermissionCatalog>(token, '/permissions', 'Failed to fetch permissions');
}

export async function getRolePermissions(token: string, roleId: number): Promise<LosRolePermissions> {
  return authorizedLosRequest<LosRolePermissions>(
    token,
    `/roles/${roleId}/permissions`,
    { method: 'GET', cache: 'no-store' },
    'Failed to fetch role permissions',
  );
}

export async function setRolePermissions(
  token: string,
  roleId: number,
  permissionKeys: string[],
): Promise<LosRolePermissions> {
  return authorizedLosRequest<LosRolePermissions>(
    token,
    `/roles/${roleId}/permissions`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissionKeys }),
    },
    'Failed to save role permissions',
  );
}

/** Signed-in user's current role permissions (picks up Admin changes without a re-login). */
export async function getLosMe(token: string): Promise<{ user: { permissions: string[] } }> {
  return authorizedLosRequest<{ user: { permissions: string[] } }>(
    token,
    '/auth/me',
    { method: 'GET', cache: 'no-store' },
    'Failed to refresh session',
  );
}
