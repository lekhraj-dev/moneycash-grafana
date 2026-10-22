import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { LosAuthGuard } from './auth/los-auth.guard';
import { LosPermissionGuard, RequireAnyLosPermission, RequireLosPermission } from './auth/los-permission.guard';
import { LosPermissionService } from './auth/los-permission.service';
import { LOS_PERMISSIONS } from './auth/los-permissions.catalog';
import type { LosSessionPayload } from './auth/los-session.service';
import { CreateLosRoleDto } from './dto/create-los-role.dto';
import { CreateLosUserDto } from './dto/create-los-user.dto';
import { UpdateLosRoleDto } from './dto/update-los-role.dto';
import { UpdateLosRolePermissionsDto } from './dto/update-los-role-permissions.dto';
import { UpdateLosUserDto } from './dto/update-los-user.dto';
import { LosTeamService } from './los-team.service';

type LosRequest = Request & { losUser: LosSessionPayload };

@ApiTags('LOS Team')
@Controller('los')
@UseGuards(LosAuthGuard, LosPermissionGuard)
export class LosTeamController {
  constructor(
    private readonly team: LosTeamService,
    private readonly permissions: LosPermissionService,
  ) {}

  @Get('users')
  @RequireLosPermission(LOS_PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'List LOS staff users' })
  listUsers() {
    return this.team.listUsers();
  }

  @Post('users')
  @RequireLosPermission(LOS_PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'Invite a new LOS user' })
  createUser(@Body() dto: CreateLosUserDto) {
    return this.team.createUser(dto);
  }

  @Patch('users/:id')
  @RequireLosPermission(LOS_PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'Update LOS user' })
  updateUser(@Param('id') id: string, @Body() dto: UpdateLosUserDto) {
    return this.team.updateUser(id, dto);
  }

  @Patch('users/:id/status')
  @RequireLosPermission(LOS_PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'Toggle LOS user active flag' })
  toggleUserStatus(@Req() req: LosRequest, @Param('id') id: string) {
    if (req.losUser.userId === id) {
      throw new BadRequestException('You cannot change your own account status.');
    }
    return this.team.toggleUserStatus(id);
  }

  @Post('users/:id/resend-invitation')
  @RequireLosPermission(LOS_PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'Regenerate invitation for a pending LOS user' })
  resendInvitation(@Param('id') id: string) {
    return this.team.resendInvitation(id);
  }

  @Get('roles')
  @RequireAnyLosPermission(LOS_PERMISSIONS.ROLES_MANAGE, LOS_PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'List LOS roles' })
  listRoles() {
    return this.team.listRoles();
  }

  @Post('roles')
  @RequireLosPermission(LOS_PERMISSIONS.ROLES_MANAGE)
  @ApiOperation({ summary: 'Create LOS role (starts with no permissions)' })
  createRole(@Body() dto: CreateLosRoleDto) {
    return this.team.createRole(dto);
  }

  @Patch('roles/:id')
  @RequireLosPermission(LOS_PERMISSIONS.ROLES_MANAGE)
  @ApiOperation({ summary: 'Update LOS role' })
  updateRole(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateLosRoleDto) {
    return this.team.updateRole(id, dto);
  }

  @Patch('roles/:id/status')
  @RequireLosPermission(LOS_PERMISSIONS.ROLES_MANAGE)
  @ApiOperation({ summary: 'Toggle LOS role active flag' })
  toggleRoleStatus(@Param('id', ParseIntPipe) id: number) {
    return this.team.toggleRoleStatus(id);
  }

  @Get('permissions')
  @RequireLosPermission(LOS_PERMISSIONS.ROLES_MANAGE_PERMISSIONS)
  @ApiOperation({ summary: 'List the LOS permission catalog, grouped by module' })
  listPermissions() {
    return this.permissions.listCatalog();
  }

  @Get('roles/:id/permissions')
  @RequireLosPermission(LOS_PERMISSIONS.ROLES_MANAGE_PERMISSIONS)
  @ApiOperation({ summary: 'Permissions granted to a LOS role' })
  getRolePermissions(@Param('id', ParseIntPipe) id: number) {
    return this.permissions.getRolePermissionDetail(id);
  }

  @Put('roles/:id/permissions')
  @RequireLosPermission(LOS_PERMISSIONS.ROLES_MANAGE_PERMISSIONS)
  @ApiOperation({ summary: 'Replace the permissions granted to a LOS role (takes effect immediately)' })
  setRolePermissions(
    @Req() req: LosRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLosRolePermissionsDto,
  ) {
    return this.permissions.setRolePermissions(id, dto.permissionKeys, req.losUser);
  }
}
