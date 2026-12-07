import { Global, Module } from '@nestjs/common';
import { EasebuzzRepaymentNotificationService } from '../easebuzz/easebuzz-repayment-notification.service';
import { EasebuzzWireService } from '../easebuzz/easebuzz-wire.service';
import { RazorpayCollectionService } from '../razorpay/razorpay-collection.service';
import { RazorpayRepaymentNotificationService } from '../razorpay/razorpay-repayment-notification.service';
import { BureauFetchService } from './bureau-fetch.service';
import { CredostackDigilockerService } from './credostack/credostack-digilocker.service';
import { CredostackIfscService } from './credostack/credostack-ifsc.service';
import { CredostackPennyDropService } from './credostack/credostack-penny-drop.service';
import { DigilockerFetchService } from './digilocker-fetch.service';
import { AadhaarXmlOtpVendorService } from './aadhaar-xml-otp-vendor.service';
import { DigilockerVendorService } from './digilocker-vendor.service';
import { KycTenacioVendorService } from './kyc-tenacio-vendor.service';
import { LivenessVendorService } from './liveness-vendor.service';
import { PanNsdlCacheRepository } from './pan-nsdl-cache.repository';
import { PanNsdlCacheService } from './pan-nsdl-cache.service';
import { PanVerificationService } from './pan-verification.service';
import { PennyDropVendorService } from './penny-drop-vendor.service';
import { TenacioPanNsdlService } from './tenacio/tenacio-pan-nsdl.service';
import { TenacioPennyDropService } from './tenacio/tenacio-penny-drop.service';
import { Cibil07CibilModule } from './cibil07/cibil07-cibil.module';
import { SurepassCibilModule } from './surepass/surepass-cibil.module';
import { SurepassDigilockerModule } from './surepass/surepass-digilocker.module';
import { SurepassFaceLivenessModule } from './surepass/surepass-face-liveness.module';
import { VendorApiService } from './vendor-api.service';
import { VendorApiConfigService } from './vendor-api-config.service';
import { VendorInternalErrorService } from './vendor-internal-error.service';

/**
 * Generic 3rd-party API caller with audit logging.
 *
 * `@Global()` so any feature module can inject `VendorApiService` and
 * domain-specific vendor services (e.g. `PanVerificationService`) without
 * having to add `VendorApiModule` to its `imports[]` (matches the pattern
 * used by `PrismaModule` and `RedisModule`). Wire it up once in
 * `AppModule.imports`.
 */
@Global()
@Module({
  imports: [
    Cibil07CibilModule,
    SurepassCibilModule,
    SurepassDigilockerModule,
    SurepassFaceLivenessModule,
  ],
  providers: [
    VendorApiService,
    VendorApiConfigService,
    VendorInternalErrorService,
    PanVerificationService,
    PanNsdlCacheRepository,
    PanNsdlCacheService,
    BureauFetchService,
    DigilockerVendorService,
    AadhaarXmlOtpVendorService,
    DigilockerFetchService,
    CredostackDigilockerService,
    CredostackIfscService,
    CredostackPennyDropService,
    TenacioPanNsdlService,
    TenacioPennyDropService,
    PennyDropVendorService,
    LivenessVendorService,
    KycTenacioVendorService,
    EasebuzzWireService,
    EasebuzzRepaymentNotificationService,
    RazorpayCollectionService,
    RazorpayRepaymentNotificationService,
  ],
  exports: [
    VendorApiService,
    VendorApiConfigService,
    VendorInternalErrorService,
    PanVerificationService,
    PanNsdlCacheRepository,
    PanNsdlCacheService,
    BureauFetchService,
    DigilockerVendorService,
    AadhaarXmlOtpVendorService,
    DigilockerFetchService,
    CredostackDigilockerService,
    CredostackIfscService,
    CredostackPennyDropService,
    TenacioPanNsdlService,
    TenacioPennyDropService,
    PennyDropVendorService,
    LivenessVendorService,
    KycTenacioVendorService,
    EasebuzzWireService,
    EasebuzzRepaymentNotificationService,
    RazorpayCollectionService,
    RazorpayRepaymentNotificationService,
    Cibil07CibilModule,
    SurepassCibilModule,
    SurepassDigilockerModule,
    SurepassFaceLivenessModule,
  ],
})
export class VendorApiModule {}
