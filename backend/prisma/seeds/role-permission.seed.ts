import type { Prisma } from '@prisma/client';
import {
  LOS_PERMISSION_CATALOG,
  type LosDefaultGrant,
} from '../../src/modules/los/auth/los-permissions.catalog';

/** Default grants for the seeded roles (ids from `user-role.seed.ts`); ADMIN is the system role. */
const DEFAULT_ROLE_GRANTS: Record<number, readonly LosDefaultGrant[]> = {
  2: ['agent', 'team_lead'],
  3: ['agent'],
};

/**
 * Upserts the permission catalog, marks ADMIN as the system role, and gives the seeded Team Lead /
 * Agent roles their default grants — but only for a role that has never been permissioned (no grants
 * and no audit history), so re-running the seed never undoes what the Admin configured.
 */
export async function seedRolePermission(prisma: Prisma.TransactionClient) {
  for (const [index, p] of LOS_PERMISSION_CATALOG.entries()) {
    await prisma.permission.upsert({
      where: { key: p.key },
      create: { key: p.key, module: p.module, label: p.label, description: p.description, sortOrder: (index + 1) * 10 },
      update: { module: p.module, label: p.label, description: p.description, sortOrder: (index + 1) * 10 },
    });
  }

  await prisma.userRole.updateMany({ where: { name: 'ADMIN' }, data: { isSystem: true } });

  const permissions = await prisma.permission.findMany({ select: { id: true, key: true } });
  const idByKey = new Map(permissions.map((p) => [p.key, p.id]));

  for (const [roleIdText, grants] of Object.entries(DEFAULT_ROLE_GRANTS)) {
    const roleId = Number(roleIdText);
    const role = await prisma.userRole.findUnique({ where: { id: roleId }, select: { id: true } });
    if (!role) continue;
    const [grantCount, auditCount] = await Promise.all([
      prisma.userRolePermission.count({ where: { roleId } }),
      prisma.userRolePermissionAudit.count({ where: { roleId } }),
    ]);
    if (grantCount > 0 || auditCount > 0) continue;

    const data = LOS_PERMISSION_CATALOG.filter((p) => grants.includes(p.defaultGrant))
      .map((p) => idByKey.get(p.key))
      .filter((id): id is number => id !== undefined)
      .map((permissionId) => ({ roleId, permissionId }));
    await prisma.userRolePermission.createMany({ data, skipDuplicates: true });
  }

  console.log('RolePermission seeded');
}
