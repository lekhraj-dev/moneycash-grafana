import { Module } from '@nestjs/common';
import { BreModule } from '../../common/bre/bre.module';
import { CibilModule } from '../../common/cibil/cibil.module';
import { EmailModule } from '../../common/email/email.module';
import { LoanDocumentsModule } from '../../common/loan-documents/loan-documents.module';
import { SmsModule } from '../../common/sms/sms.module';
import { StorageModule } from '../../common/storage/storage.module';
import { ContactModule } from '../contact/contact.module';
import { LosAuthController } from './auth/los-auth.controller';
import { LosAuthService } from './auth/los-auth.service';
import { LosAuthGuard } from './auth/los-auth.guard';
import { LosPermissionGuard } from './auth/los-permission.guard';
import { LosPermissionService } from './auth/los-permission.service';
import { LosSessionService } from './auth/los-session.service';
import { TurnstileService } from './auth/turnstile.service';
import { LosDataController } from './los-data.controller';
import { LosLeadService } from './services/los-lead.service';
import { LosApplicationService } from './services/los-application.service';
import { LosPennyDropRecheckService } from './services/los-penny-drop-recheck.service';
import { LosCustomerService } from './services/los-customer.service';
import { LosDashboardService } from './services/los-dashboard.service';
import { LosMasterService } from './services/los-master.service';
import { LosNegativeListService } from './services/los-negative-list.service';
import { LosPostBreSkipMobileService } from './services/los-post-bre-skip-mobile.service';
import { LosMastersController } from './los-masters.controller';
import { LosNegativeListsController } from './los-negative-lists.controller';
import { LosPostBreSkipMobileController } from './los-post-bre-skip-mobile.controller';
import { LosBreController } from './los-bre.controller';
import { LosContactController } from './los-contact.controller';
import { LosDeveloperToolsController } from './los-developer-tools.controller';
import { LosTeamController } from './los-team.controller';
import { LosTeamService } from './los-team.service';
import { LosRejectionService } from './services/los-rejection.service';
import { LosDisbursementService } from './services/los-disbursement.service';
import { LosManualDisbursalExportService } from './services/los-manual-disbursal-export.service';
import { LosManualDisbursalUploadService } from './services/los-manual-disbursal-upload.service';
import { LosLoanService } from './services/los-loan.service';
import { LosEntityNoteService } from './services/los-entity-note.service';
import { LosLoanRepaymentSyncService } from './services/los-loan-repayment-sync.service';
import { LosBureauReportService } from './services/los-bureau-report.service';
import { LosLeadReportService } from './services/los-lead-report.service';
import { LosTransactionReportService } from './services/los-transaction-report.service';
import { LosCicReportService } from './services/los-cic-report.service';
import { LosRepaymentReportService } from './services/los-repayment-report.service';
import { LosCibilPullSummaryService } from './services/los-cibil-pull-summary.service';
import { LosCibilDevToolsService } from './services/los-cibil-dev-tools.service';
import { LosEasebuzzDevToolsService } from './services/los-easebuzz-dev-tools.service';
import { LosFaceLivenessDevToolsService } from './services/los-face-liveness-dev-tools.service';
import { LosKycDevToolsService } from './services/los-kyc-dev-tools.service';
import { LosNameMatchDevToolsService } from './services/los-name-match-dev-tools.service';
import { LosPanDevToolsService } from './services/los-pan-dev-tools.service';
import { LosTenacioFaceDevToolsService } from './services/los-tenacio-face-dev-tools.service';
import { LosVendorApiLogService } from './services/los-vendor-api-log.service';
import { LosCheckCibilService } from './services/los-check-cibil.service';
import { BureauReportRepository } from '../auth/infrastructure/repositories/bureau-report.repository';
import { SettingsRepository } from '../auth/infrastructure/repositories/settings.repository';
import { AutoApproveService } from '../../common/loan/auto-approve.service';
import { KycCompletionService } from '../../common/kyc/kyc-completion.service';
import { LosVendorApiLogStatsService } from './services/los-vendor-api-log-stats.service';

@Module({
  imports: [BreModule, CibilModule, StorageModule, LoanDocumentsModule, SmsModule, ContactModule, EmailModule],
  controllers: [
    LosAuthController,
    LosDataController,
    LosMastersController,
    LosNegativeListsController,
    LosPostBreSkipMobileController,
    LosTeamController,
    LosBreController,
    LosContactController,
    LosDeveloperToolsController,
  ],
  providers: [
    LosAuthService,
    TurnstileService,
    LosSessionService,
    LosAuthGuard,
    LosPermissionService,
    LosPermissionGuard,
    LosTeamService,
    LosLeadService,
    LosApplicationService,
    LosPennyDropRecheckService,
    LosCustomerService,
    LosDashboardService,
    LosMasterService,
    LosNegativeListService,
    LosPostBreSkipMobileService,
    LosRejectionService,
    LosDisbursementService,
    LosManualDisbursalExportService,
    LosManualDisbursalUploadService,
    LosLoanService,
    LosEntityNoteService,
    LosLoanRepaymentSyncService,
    LosBureauReportService,
    LosLeadReportService,
    LosTransactionReportService,
    LosCicReportService,
    LosRepaymentReportService,
    LosCibilPullSummaryService,
    LosCibilDevToolsService,
    LosEasebuzzDevToolsService,
    LosFaceLivenessDevToolsService,
    LosKycDevToolsService,
    LosNameMatchDevToolsService,
    LosPanDevToolsService,
    LosTenacioFaceDevToolsService,
    LosVendorApiLogService,
    BureauReportRepository,
    SettingsRepository,
    AutoApproveService,
    KycCompletionService,
    LosCheckCibilService,
    LosVendorApiLogStatsService,
  ],
  exports: [LosSessionService, LosLoanRepaymentSyncService, LosDisbursementService],
})
export class LosModule {}
