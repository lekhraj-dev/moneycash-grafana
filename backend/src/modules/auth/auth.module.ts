import { Module } from '@nestjs/common';
import { BreModule } from '../../common/bre/bre.module';
import { CibilModule } from '../../common/cibil/cibil.module';
import { EmailModule } from '../../common/email/email.module';
import { VendorApiModule } from '../../common/vendor/vendor-api.module';
import { LoanDocumentsModule } from '../../common/loan-documents/loan-documents.module';
import { AadhaarXmlOtpStore } from '../../common/kyc/aadhaar-xml-otp.store';
import { DigilockerSessionStore } from '../../common/kyc/digilocker-session.store';
import { AutoApproveService } from '../../common/loan/auto-approve.service';
import { KycCompletionService } from '../../common/kyc/kyc-completion.service';
import { KycDigilockerDownloadFailureService } from '../../common/kyc/kyc-digilocker-download-failure.service';
import { KycIdentityRejectionService } from '../../common/kyc/kyc-identity-rejection.service';
import { RedisIpRateLimitGuard } from '../../common/rate-limit/redis-ip-rate-limit.guard';
import { PrismaModule } from '../../prisma/prisma.module';
import { CheckLoanEligibilityUseCase } from './application/use-cases/check-loan-eligibility.use-case';
import { GetCustomerLeadStatusUseCase } from './application/use-cases/get-customer-lead-status.use-case';
import { GetCustomerSessionUseCase } from './application/use-cases/get-customer-session.use-case';
import { GetCustomerLoansDashboardUseCase } from './application/use-cases/get-customer-loans-dashboard.use-case';
import { GetCustomerPaymentHistoryUseCase } from './application/use-cases/get-customer-payment-history.use-case';
import { LosModule } from '../los/los.module';
import { InitiateCustomerRepaymentUseCase } from './application/use-cases/initiate-customer-repayment.use-case';
import { VerifyRazorpayRepaymentUseCase } from './application/use-cases/verify-razorpay-repayment.use-case';
import { HandleEasebuzzRepaymentCallbackUseCase } from './application/use-cases/handle-easebuzz-repayment-callback.use-case';
import { RefreshCustomerRepaymentUseCase } from './application/use-cases/refresh-customer-repayment.use-case';
import { ServeCustomerNocPdfUseCase } from './application/use-cases/serve-customer-noc-pdf.use-case';
import { LogoutUseCase } from './application/use-cases/logout.use-case';
import { SendOtpUseCase } from './application/use-cases/send-otp.use-case';
import { SaveLeadDetailsUseCase } from './application/use-cases/save-lead-details.use-case';
import { SaveLeadProfileUseCase } from './application/use-cases/save-lead-profile.use-case';
import { SaveLeadReferencesUseCase } from './application/use-cases/save-lead-references.use-case';
import { SaveLoanSelectionUseCase } from './application/use-cases/save-loan-selection.use-case';
import { SubmitProfessionalApplicationUseCase } from './application/use-cases/submit-professional-application.use-case';
import { SyncLeadEmailFromGoogleTokenUseCase } from './application/use-cases/sync-lead-email-from-google-token.use-case';
import { VerifyOtpUseCase } from './application/use-cases/verify-otp.use-case';
import { PostBureauOfferService } from './application/services/post-bureau-offer.service';
import { VerifyPanUseCase } from './application/use-cases/verify-pan.use-case';
import { RejectPanClientValidationUseCase } from './application/use-cases/reject-pan-client-validation.use-case';
import { InitDigilockerUseCase } from './application/use-cases/init-digilocker.use-case';
import { DownloadAadhaarDigilockerUseCase } from './application/use-cases/download-aadhaar-digilocker.use-case';
import { GenerateAadhaarXmlOtpUseCase } from './application/use-cases/generate-aadhaar-xml-otp.use-case';
import { DownloadAadhaarXmlUseCase } from './application/use-cases/download-aadhaar-xml.use-case';
import { GetPendingDigilockerSessionUseCase } from './application/use-cases/get-pending-digilocker-session.use-case';
import { ServeDigilockerAadhaarPhotoUseCase } from './application/use-cases/serve-digilocker-aadhaar-photo.use-case';
import { ServeKycSelfiePhotoUseCase } from './application/use-cases/serve-kyc-selfie-photo.use-case';
import { GetLoanDocumentsUseCase } from './application/use-cases/get-loan-documents.use-case';
import { ServeLoanDocumentPdfUseCase } from './application/use-cases/serve-loan-document-pdf.use-case';
import { ServeLoanDocumentHtmlUseCase } from './application/use-cases/serve-loan-document-html.use-case';
import { SendLoanDocumentsOtpUseCase } from './application/use-cases/send-loan-documents-otp.use-case';
import { AcceptLoanDocumentsUseCase } from './application/use-cases/accept-loan-documents.use-case';
import { AcknowledgeLoanDocumentsUseCase } from './application/use-cases/acknowledge-loan-documents.use-case';
import { SaveKycDocumentsUseCase } from './application/use-cases/save-kyc-documents.use-case';
import { SaveKycSelfieUseCase } from './application/use-cases/save-kyc-selfie.use-case';
import { SaveKycLivenessVideoUseCase } from './application/use-cases/save-kyc-liveness-video.use-case';
import { RunKycLivenessUseCase } from './application/use-cases/run-kyc-liveness.use-case';
import { SaveBankDetailsUseCase } from './application/use-cases/save-bank-details.use-case';
import { LookupIfscUseCase } from './application/use-cases/lookup-ifsc.use-case';
import { SubmitVerifiedBankUseCase } from './application/use-cases/submit-verified-bank.use-case';
import { OtpCodeGenerator } from './infrastructure/crypto/otp-code.generator';
import { CustomerGoogleOauthService } from './infrastructure/google/customer-google-oauth.service';
import { CustomerRepository } from './infrastructure/repositories/customer.repository';
import { BankRepository } from './infrastructure/repositories/bank.repository';
import { IfscCodeRepository } from './infrastructure/repositories/ifsc-code.repository';
import { LeadRepository } from './infrastructure/repositories/lead.repository';
import { ApplicationRepository } from './infrastructure/repositories/application.repository';
import { BureauReportRepository } from './infrastructure/repositories/bureau-report.repository';
import { LeadStatusRepository } from './infrastructure/repositories/lead-status.repository';
import { OtpRequestRepository } from './infrastructure/repositories/otp-request.repository';
import { OtpTypeRepository } from './infrastructure/repositories/otp-type.repository';
import { SettingsRepository } from './infrastructure/repositories/settings.repository';
import { CustomerSessionService } from './infrastructure/session/customer-session.service';
import { AuthController } from './presentation/auth.controller';
import { EasebuzzRepaymentWebhookController } from './presentation/easebuzz-repayment-webhook.controller';
import { RazorpayRepaymentWebhookController } from './presentation/razorpay-repayment-webhook.controller';
import { CustomerLeadsController } from './presentation/customer-leads.controller';
import { ApplicationsController } from './presentation/applications.controller';
import { LoansController } from './presentation/loans.controller';
import { LookupController } from './presentation/lookup.controller';
import { OptionalCustomerSessionGuard } from './presentation/guards/optional-customer-session.guard';
import { RequiredCustomerSessionGuard } from './presentation/guards/required-customer-session.guard';

@Module({
  imports: [
    BreModule,
    CibilModule,
    EmailModule,
    LoanDocumentsModule,
    PrismaModule,
    VendorApiModule,
    LosModule,
  ],
  controllers: [
    AuthController,
    ApplicationsController,
    CustomerLeadsController,
    LoansController,
    LookupController,
    EasebuzzRepaymentWebhookController,
    RazorpayRepaymentWebhookController,
  ],
  providers: [
    RedisIpRateLimitGuard,
    OtpCodeGenerator,
    CustomerSessionService,
    OtpTypeRepository,
    OtpRequestRepository,
    CustomerRepository,
    BankRepository,
    IfscCodeRepository,
    LeadRepository,
    ApplicationRepository,
    SettingsRepository,
    BureauReportRepository,
    LeadStatusRepository,
    OptionalCustomerSessionGuard,
    RequiredCustomerSessionGuard,
    CustomerGoogleOauthService,
    SyncLeadEmailFromGoogleTokenUseCase,
    SaveLeadDetailsUseCase,
    SaveLeadProfileUseCase,
    SaveLeadReferencesUseCase,
    GetCustomerLeadStatusUseCase,
    CheckLoanEligibilityUseCase,
    PostBureauOfferService,
    SubmitProfessionalApplicationUseCase,
    SaveLoanSelectionUseCase,
    SaveKycDocumentsUseCase,
    SaveKycSelfieUseCase,
    SaveKycLivenessVideoUseCase,
    RunKycLivenessUseCase,
    SaveBankDetailsUseCase,
    LookupIfscUseCase,
    SubmitVerifiedBankUseCase,
    SendOtpUseCase,
    VerifyOtpUseCase,
    VerifyPanUseCase,
    RejectPanClientValidationUseCase,
    InitDigilockerUseCase,
    DownloadAadhaarDigilockerUseCase,
    GenerateAadhaarXmlOtpUseCase,
    DownloadAadhaarXmlUseCase,
    GetPendingDigilockerSessionUseCase,
    DigilockerSessionStore,
    AadhaarXmlOtpStore,
    KycIdentityRejectionService,
    KycDigilockerDownloadFailureService,
    KycCompletionService,
    AutoApproveService,
    ServeDigilockerAadhaarPhotoUseCase,
    ServeKycSelfiePhotoUseCase,
    GetLoanDocumentsUseCase,
    ServeLoanDocumentPdfUseCase,
    ServeLoanDocumentHtmlUseCase,
    SendLoanDocumentsOtpUseCase,
    AcceptLoanDocumentsUseCase,
    AcknowledgeLoanDocumentsUseCase,
    GetCustomerSessionUseCase,
    GetCustomerLoansDashboardUseCase,
    GetCustomerPaymentHistoryUseCase,
    InitiateCustomerRepaymentUseCase,
    VerifyRazorpayRepaymentUseCase,
    HandleEasebuzzRepaymentCallbackUseCase,
    RefreshCustomerRepaymentUseCase,
    ServeCustomerNocPdfUseCase,
    LogoutUseCase,
  ],
  exports: [CustomerSessionService, BureauReportRepository],
})
export class AuthModule {}
