import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { LosAuthGuard } from './auth/los-auth.guard';
import { LosPermissionGuard, RequireLosPermission } from './auth/los-permission.guard';
import { LOS_PERMISSIONS } from './auth/los-permissions.catalog';
import type { LosSessionPayload } from './auth/los-session.service';
import { CreatePostBreSkipMobileDto } from './dto/create-post-bre-skip-mobile.dto';
import { LosPostBreSkipMobileService } from './services/los-post-bre-skip-mobile.service';

type LosRequest = Request & { losUser: LosSessionPayload };

@ApiTags('LOS Post-BRE Skip Mobiles')
@Controller('los/post-bre-skip-mobiles')
@UseGuards(LosAuthGuard, LosPermissionGuard)
@RequireLosPermission(LOS_PERMISSIONS.BRE_MANAGE)
export class LosPostBreSkipMobileController {
  constructor(private readonly skipMobiles: LosPostBreSkipMobileService) {}

  @Get()
  @ApiOperation({ summary: 'List mobiles that skip post-BRE' })
  list() {
    return this.skipMobiles.list();
  }

  @Post()
  @ApiOperation({ summary: 'Add a mobile to the post-BRE skip list (or reactivate)' })
  add(@Req() req: LosRequest, @Body() body: CreatePostBreSkipMobileDto) {
    return this.skipMobiles.add(req.losUser.userId, body);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Soft-remove a mobile from the post-BRE skip list' })
  remove(@Req() req: LosRequest, @Param('id', ParseIntPipe) id: number) {
    return this.skipMobiles.remove(req.losUser.userId, id);
  }
}
