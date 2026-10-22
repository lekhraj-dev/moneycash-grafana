import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { LosPermissionService } from './los-permission.service';
import type { LosPermissionKey } from './los-permissions.catalog';
import type { LosSessionPayload } from './los-session.service';

type RequestWithLosUser = Request & { losUser?: LosSessionPayload };

const LOS_REQUIRED_PERMISSIONS = 'los:required-permissions';

/**
 * Requires every listed permission on the signed-in LOS user's role. Usable on a controller and/or
 * a handler (requirements merge). Enforced by {@link LosPermissionGuard}, which must run after
 * `LosAuthGuard`.
 */
export const RequireLosPermission = (...keys: LosPermissionKey[]) => SetMetadata(LOS_REQUIRED_PERMISSIONS, keys);

const LOS_ANY_OF_PERMISSIONS = 'los:any-of-permissions';

/** Requires at least one of the listed permissions (checked in addition to {@link RequireLosPermission}). */
export const RequireAnyLosPermission = (...keys: LosPermissionKey[]) => SetMetadata(LOS_ANY_OF_PERMISSIONS, keys);

@Injectable()
export class LosPermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissions: LosPermissionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const required = this.reflector.getAllAndMerge<LosPermissionKey[]>(LOS_REQUIRED_PERMISSIONS, targets) ?? [];
    const anyOf = this.reflector.getAllAndOverride<LosPermissionKey[] | undefined>(LOS_ANY_OF_PERMISSIONS, targets) ?? [];
    if (required.length === 0 && anyOf.length === 0) return true;

    const req = context.switchToHttp().getRequest<RequestWithLosUser>();
    if (!req.losUser) throw new UnauthorizedException('Missing LOS session');

    const { keys } = await this.permissions.getRolePermissions(req.losUser.roleId);
    const granted = new Set<string>(keys);
    const allowed =
      required.every((key) => granted.has(key)) && (anyOf.length === 0 || anyOf.some((key) => granted.has(key)));
    if (!allowed) {
      throw new ForbiddenException('You do not have permission to perform this action.');
    }
    return true;
  }
}
