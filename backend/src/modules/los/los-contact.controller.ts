import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { ContactService } from '../contact/contact.service';
import { LosAuthGuard } from './auth/los-auth.guard';
import { LosPermissionGuard, RequireLosPermission } from './auth/los-permission.guard';
import { LOS_PERMISSIONS } from './auth/los-permissions.catalog';

class UpdateContactReadDto {
  @IsBoolean()
  isRead!: boolean;
}

@ApiTags('LOS Contact Submissions')
@Controller('los/contact-submissions')
@UseGuards(LosAuthGuard, LosPermissionGuard)
export class LosContactController {
  constructor(private readonly contact: ContactService) {}

  @Get()
  @RequireLosPermission(LOS_PERMISSIONS.CONTACT_SUBMISSIONS_VIEW)
  @ApiOperation({ summary: 'List Contact Us form submissions for LOS' })
  list() {
    return this.contact.listForLos();
  }

  @Patch(':uuid/read')
  @RequireLosPermission(LOS_PERMISSIONS.CONTACT_SUBMISSIONS_UPDATE)
  @ApiOperation({ summary: 'Mark a contact submission as read/unread' })
  markRead(@Param('uuid') uuid: string, @Body() body: UpdateContactReadDto) {
    return this.contact.markRead(uuid, body.isRead);
  }
}
