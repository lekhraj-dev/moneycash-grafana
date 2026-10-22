import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { LosAuthGuard } from './auth/los-auth.guard';
import { LosPermissionGuard, RequireLosPermission } from './auth/los-permission.guard';
import { LOS_PERMISSIONS } from './auth/los-permissions.catalog';
import { CreateBankMasterDto } from './dto/create-bank-master.dto';
import { CreateLeadSourceMasterDto } from './dto/create-lead-source-master.dto';
import { UpdateLeadSourceMasterDto } from './dto/update-lead-source-master.dto';
import { CreateNamedMasterDto } from './dto/create-named-master.dto';
import { UpdateNamedMasterDto } from './dto/update-named-master.dto';
import { CreateStateMasterDto } from './dto/create-state-master.dto';
import { UpdateStateMasterDto } from './dto/update-state-master.dto';
import { CreateCityMasterDto } from './dto/create-city-master.dto';
import { UpdateCityMasterDto } from './dto/update-city-master.dto';
import { CreateRepaymentDueDateDto } from './dto/create-repayment-due-date.dto';
import { UpdateRepaymentDueDateDto } from './dto/update-repayment-due-date.dto';
import { CreateSourceUtmDto } from './dto/create-source-utm.dto';
import { UpdateSourceUtmDto } from './dto/update-source-utm.dto';
import { UpdateBankMasterDto } from './dto/update-bank-master.dto';
import { UpdateEligibilityCriterionDto } from './dto/update-eligibility-criterion.dto';
import { UpdateCreditLimitTierDto } from './dto/update-credit-limit-tier.dto';
import { UpdateSmsTemplateDto } from './dto/update-sms-template.dto';
import { UpdateSettingDto } from './dto/update-setting.dto';
import { CreateVendorApiConfigDto } from './dto/create-vendor-api-config.dto';
import { UpdateVendorApiConfigDto } from './dto/update-vendor-api-config.dto';
import { LosMasterService } from './services/los-master.service';
import { VendorApiConfigService } from '../../common/vendor/vendor-api-config.service';

@ApiTags('LOS Masters')
@Controller('los/masters')
@UseGuards(LosAuthGuard, LosPermissionGuard)
export class LosMastersController {
  constructor(
    private readonly losMaster: LosMasterService,
    private readonly vendorApiConfig: VendorApiConfigService,
  ) {}

  @Get('eligibility-criteria')
  @ApiOperation({ summary: 'List profile eligibility criteria for LOS' })
  eligibilityCriteriaList() {
    return this.losMaster.getEligibilityCriteriaForLos();
  }

  @Patch('eligibility-criteria/:id')
  @RequireLosPermission(LOS_PERMISSIONS.BRE_MANAGE)
  @ApiOperation({ summary: 'Update eligibility criterion value and/or active flag' })
  eligibilityCriteriaPatch(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateEligibilityCriterionDto) {
    return this.losMaster.updateEligibilityCriterion(id, body);
  }

  @Get('credit-limit-tiers')
  @ApiOperation({ summary: 'List credit limit tiers for LOS' })
  creditLimitTiersList() {
    return this.losMaster.getCreditLimitTiersForLos();
  }

  @Patch('credit-limit-tiers/:id')
  @RequireLosPermission(LOS_PERMISSIONS.BRE_MANAGE)
  @ApiOperation({ summary: 'Update credit limit tier band and/or active flag' })
  creditLimitTierPatch(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateCreditLimitTierDto) {
    return this.losMaster.updateCreditLimitTier(id, body);
  }

  @Post('banks')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create bank master record' })
  createBank(@Body() body: CreateBankMasterDto) {
    const name = body.name.trim();
    if (!name) {
      throw new BadRequestException('Bank name is required.');
    }
    return this.losMaster.createBank(name);
  }

  @Patch('banks/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update bank master (name and/or active state)' })
  updateBank(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateBankMasterDto) {
    return this.losMaster.updateBank(id, body);
  }

  @Delete('banks/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Permanently delete bank master record' })
  deleteBank(@Param('id', ParseIntPipe) id: number) {
    return this.losMaster.deleteBank(id);
  }

  @Post('occupations')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create occupation master record' })
  createOccupation(@Body() body: CreateNamedMasterDto) {
    return this.losMaster.createOccupation(body.name);
  }

  @Patch('occupations/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update occupation master (name and/or active state)' })
  updateOccupation(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateNamedMasterDto) {
    return this.losMaster.updateOccupation(id, body);
  }

  @Post('genders')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create gender master record' })
  createGender(@Body() body: CreateNamedMasterDto) {
    return this.losMaster.createGender(body.name);
  }

  @Patch('genders/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update gender master (name and/or active state)' })
  updateGender(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateNamedMasterDto) {
    return this.losMaster.updateGender(id, body);
  }

  @Post('reasons-for-loan')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create reason-for-loan master record' })
  createReasonForLoan(@Body() body: CreateNamedMasterDto) {
    return this.losMaster.createReasonForLoan(body.name);
  }

  @Patch('reasons-for-loan/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update reason-for-loan master (name and/or active state)' })
  updateReasonForLoan(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateNamedMasterDto) {
    return this.losMaster.updateReasonForLoan(id, body);
  }

  @Post('rejection-reasons')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create rejection-reason master record' })
  createRejectionReason(@Body() body: CreateNamedMasterDto) {
    return this.losMaster.createRejectionReason(body.name, body.isActive ?? true);
  }

  @Patch('rejection-reasons/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update rejection-reason master (name and/or active state)' })
  updateRejectionReason(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateNamedMasterDto) {
    return this.losMaster.updateRejectionReason(id, body);
  }

  @Post('states')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create state master record' })
  createState(@Body() body: CreateStateMasterDto) {
    return this.losMaster.createState({ name: body.name, code: body.code });
  }

  @Patch('states/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update state master (name, code, and/or active state)' })
  updateState(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateStateMasterDto) {
    return this.losMaster.updateState(id, body);
  }

  @Post('cities')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create city master record' })
  createCity(@Body() body: CreateCityMasterDto) {
    return this.losMaster.createCity({ name: body.name, stateId: body.stateId });
  }

  @Patch('cities/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update city master (name, state, and/or active state)' })
  updateCity(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateCityMasterDto) {
    return this.losMaster.updateCity(id, body);
  }

  @Post('due-dates')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create a month-specific repayment due date override' })
  createRepaymentDueDate(@Body() body: CreateRepaymentDueDateDto) {
    return this.losMaster.createRepaymentDueDate({
      year: body.year,
      month: body.month,
      dueDate: body.dueDate,
    });
  }

  @Patch('due-dates/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update repayment due date override (date and/or active state)' })
  updateRepaymentDueDate(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateRepaymentDueDateDto) {
    return this.losMaster.updateRepaymentDueDate(id, body);
  }

  @Post('lead-sources')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create lead source master record' })
  createLeadSource(@Body() body: CreateLeadSourceMasterDto) {
    const name = body.name.trim();
    if (!name) {
      throw new BadRequestException('Lead source name is required.');
    }
    return this.losMaster.createLeadSource({ name, type: body.type });
  }

  @Patch('lead-sources/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update lead source master (name/type/active state)' })
  updateLeadSource(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateLeadSourceMasterDto) {
    return this.losMaster.updateLeadSource(id, body);
  }

  @Post('source-utms')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Create a source UTM record for a lead source' })
  createSourceUtm(@Body() body: CreateSourceUtmDto) {
    return this.losMaster.createSourceUtm(body);
  }

  @Patch('source-utms/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update a source UTM record' })
  updateSourceUtm(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateSourceUtmDto) {
    return this.losMaster.updateSourceUtm(id, body);
  }

  @Get('settings')
  @ApiOperation({ summary: 'List application settings for LOS' })
  settingsList() {
    return this.losMaster.getSettingsForLos();
  }

  @Patch('settings/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update setting value, description, and/or active flag' })
  settingsPatch(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateSettingDto) {
    return this.losMaster.updateSetting(id, body);
  }

  @Get('sms-templates')
  @ApiOperation({ summary: 'List SMS templates for LOS' })
  smsTemplatesList() {
    return this.losMaster.getSmsTemplatesForLos();
  }

  @Patch('sms-templates/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update SMS template fields and/or active flag' })
  smsTemplatePatch(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateSmsTemplateDto) {
    return this.losMaster.updateSmsTemplate(id, body);
  }

  @Get('vendor-api-configs')
  @ApiOperation({ summary: 'List vendor API configs (primary/backup on/off registry)' })
  async vendorApiConfigsList() {
    const vendorApiConfigs = await this.vendorApiConfig.list();
    return { vendorApiConfigs };
  }

  @Post('vendor-api-configs')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Add a vendor API config row' })
  vendorApiConfigsCreate(@Body() body: CreateVendorApiConfigDto) {
    return this.vendorApiConfig.create(body);
  }

  @Patch('vendor-api-configs/:id')
  @RequireLosPermission(LOS_PERMISSIONS.MASTERS_MANAGE)
  @ApiOperation({ summary: 'Update vendor API config (code, name, vendor, priority, status, notes)' })
  vendorApiConfigsPatch(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateVendorApiConfigDto) {
    return this.vendorApiConfig.update(id, body);
  }
}
