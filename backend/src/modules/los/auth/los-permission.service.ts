import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../../common/redis/redis.service';
import {
  LOS_ALL_PERMISSION_KEYS,
  LOS_PERMISSION_CATALOG,
  type LosPermissionKey,
} from './los-permissions.catalog';
import type { LosSessionPayload } from './los-session.service';

const ROLE_PERMISSIONS_CACHE_PREFIX = 'los:role-permissions:v1:';
const ROLE_PERMISSIONS_CACHE_TTL_SECONDS = 300;

const KNOWN_KEYS = new Set<string>(LOS_ALL_PERMISSION_KEYS);

type RolePermissionSet = { isSystem: boolean; keys: LosPermissionKey[] };

/**
 * Resolves and manages the database-driven permissions of LOS roles. Grants are cached in Redis per
 * role and dropped whenever the Admin edits that role, so changes apply on the next request.
 */
@Injectable()
export class LosPermissionService implements OnModuleInit {
  private readonly logger = new Logger(LosPermissionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.syncCatalog();
    } catch (error) {
      this.logger.warn(
        `Permission catalog sync skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Inserts new catalog keys and refreshes labels; never deletes keys or touches role grants. */
  private async syncCatalog(): Promise<void> {
    const existing = await this.prisma.client.permission.findMany();
    const byKey = new Map(existing.map((p) => [p.key, p]));
    let changed = 0;
    for (const [index, p] of LOS_PERMISSION_CATALOG.entries()) {
      const sortOrder = (index + 1) * 10;
      const row = byKey.get(p.key);
      if (
        row &&
        row.module === p.module &&
        row.label === p.label &&
        row.description === p.description &&
        row.sortOrder === sortOrder
      ) {
        continue;
      }
      await this.prisma.client.permission.upsert({
        where: { key: p.key },
        create: { key: p.key, module: p.module, label: p.label, description: p.description, sortOrder },
        update: { module: p.module, label: p.label, description: p.description, sortOrder },
      });
      changed += 1;
    }
    if (changed > 0) this.logger.log(`Permission catalog synced (${changed} updated).`);
  }

  async getRolePermissions(roleId: number): Promise<RolePermissionSet> {
    const cacheKey = `${ROLE_PERMISSIONS_CACHE_PREFIX}${roleId}`;
    try {
      const cached = await this.redis.client.get(cacheKey);
      if (cached) return JSON.parse(cached) as RolePermissionSet;
    } catch {
      // Redis hiccup — fall through to the database.
    }

    const role = await this.prisma.client.userRole.findUnique({
      where: { id: roleId },
      select: { isSystem: true, permissions: { select: { permission: { select: { key: true } } } } },
    });
    const result: RolePermissionSet = !role
      ? { isSystem: false, keys: [] }
      : role.isSystem
        ? { isSystem: true, keys: [...LOS_ALL_PERMISSION_KEYS] }
        : {
            isSystem: false,
            keys: role.permissions
              .map((rp) => rp.permission.key)
              .filter((key): key is LosPermissionKey => KNOWN_KEYS.has(key)),
          };

    try {
      await this.redis.client.set(cacheKey, JSON.stringify(result), 'EX', ROLE_PERMISSIONS_CACHE_TTL_SECONDS);
    } catch {
      // Cache is best-effort.
    }
    return result;
  }

  async invalidateRole(roleId: number): Promise<void> {
    try {
      await this.redis.client.del(`${ROLE_PERMISSIONS_CACHE_PREFIX}${roleId}`);
    } catch (error) {
      this.logger.warn(
        `Could not clear permission cache for role ${roleId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Catalog grouped by module, in display order. */
  async listCatalog() {
    const rows = await this.prisma.read.permission.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const modules: { module: string; permissions: { key: string; label: string; description: string | null }[] }[] = [];
    for (const row of rows) {
      if (!KNOWN_KEYS.has(row.key)) continue;
      let group = modules.find((m) => m.module === row.module);
      if (!group) {
        group = { module: row.module, permissions: [] };
        modules.push(group);
      }
      group.permissions.push({ key: row.key, label: row.label, description: row.description });
    }
    return { modules };
  }

  async getRolePermissionDetail(roleId: number) {
    const role = await this.prisma.client.userRole.findUnique({
      where: { id: roleId },
      select: { id: true, name: true, isSystem: true },
    });
    if (!role) throw new NotFoundException('Role not found');
    const { keys } = await this.getRolePermissions(roleId);
    return { roleId: role.id, roleName: role.name, isSystem: role.isSystem, permissionKeys: keys };
  }

  /**
   * Replaces a role's grants. Guards against lock-out and privilege escalation: the system role is
   * fixed, nobody edits their own role, and a non-system editor can only grant or revoke
   * permissions they hold themselves.
   */
  async setRolePermissions(roleId: number, requestedKeys: readonly string[], actor: LosSessionPayload) {
    const unknown = requestedKeys.filter((key) => !KNOWN_KEYS.has(key));
    if (unknown.length > 0) {
      throw new BadRequestException(`Unknown permission(s): ${unknown.join(', ')}`);
    }
    const nextKeys = new Set(requestedKeys as LosPermissionKey[]);

    const role = await this.prisma.client.userRole.findUnique({ where: { id: roleId }, select: { id: true, isSystem: true } });
    if (!role) throw new NotFoundException('Role not found');
    if (role.isSystem) {
      throw new BadRequestException('The system ADMIN role always has every permission and cannot be changed.');
    }
    if (actor.roleId === roleId) {
      throw new BadRequestException("You cannot change your own role's permissions.");
    }

    const current = new Set((await this.getRolePermissions(roleId)).keys);
    const added = [...nextKeys].filter((key) => !current.has(key));
    const removed = [...current].filter((key) => !nextKeys.has(key));
    if (added.length === 0 && removed.length === 0) {
      return this.getRolePermissionDetail(roleId);
    }

    const actorPermissions = await this.getRolePermissions(actor.roleId);
    if (!actorPermissions.isSystem) {
      const held = new Set<string>(actorPermissions.keys);
      const beyondActor = [...added, ...removed].filter((key) => !held.has(key));
      if (beyondActor.length > 0) {
        throw new ForbiddenException(
          `You can only grant or revoke permissions you hold yourself: ${beyondActor.join(', ')}`,
        );
      }
    }

    const permissionRows = await this.prisma.client.permission.findMany({
      where: { key: { in: [...added, ...removed] } },
      select: { id: true, key: true },
    });
    const idByKey = new Map(permissionRows.map((p) => [p.key, p.id]));

    await this.prisma.client.$transaction([
      this.prisma.client.userRolePermission.deleteMany({
        where: { roleId, permissionId: { in: removed.map((key) => idByKey.get(key)!).filter(Boolean) } },
      }),
      this.prisma.client.userRolePermission.createMany({
        data: added
          .map((key) => idByKey.get(key))
          .filter((id): id is number => id !== undefined)
          .map((permissionId) => ({ roleId, permissionId })),
        skipDuplicates: true,
      }),
      this.prisma.client.userRolePermissionAudit.create({
        data: { roleId, changedByUserId: BigInt(actor.userId), addedKeys: added, removedKeys: removed },
      }),
    ]);
    await this.invalidateRole(roleId);
    this.logger.log(
      `Role ${roleId} permissions changed by user ${actor.userId}: +[${added.join(', ')}] -[${removed.join(', ')}]`,
    );
    return this.getRolePermissionDetail(roleId);
  }
}
