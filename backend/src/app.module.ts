import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { SentryGlobalFilter, SentryModule } from '@sentry/nestjs/setup';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { StorageModule } from './common/storage/storage.module';
import { RedisModule } from './common/redis/redis.module';
import { CustomerTypeModule } from './common/customer-type/customer-type.module';
import { IpReputationModule } from './common/ip-reputation/ip-reputation.module';
import { WafModule } from './common/waf/waf.module';
import { SmsModule } from './common/sms/sms.module';
import { VendorApiModule } from './common/vendor/vendor-api.module';
import { AuthModule } from './modules/auth/auth.module';
import { BureauModule } from './modules/bureau/bureau.module';
import { ContactModule } from './modules/contact/contact.module';
import { LosModule } from './modules/los/los.module';
import { CronModule } from './modules/cron/cron.module';
import { PrismaModule } from './prisma/prisma.module';
import { MonitoringModule } from './monitoring/monitoring.module';

@Module({
  imports: [
    SentryModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        join(process.cwd(), '.env'),
        join(process.cwd(), 'backend', '.env'),
        // Same file `load-env.ts` resolves when cwd is not `backend/` (Nest compiled lives in `build/src/`).
        join(__dirname, '..', '..', '.env'),
      ].filter((p) => existsSync(p)),
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    StorageModule,
    RedisModule,
    CustomerTypeModule,
    IpReputationModule,
    WafModule,
    SmsModule,
    VendorApiModule,
    AuthModule,
    BureauModule,
    ContactModule,
    LosModule,
    CronModule,
    MonitoringModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_FILTER,
      useClass: SentryGlobalFilter,
    },
    AppService,
  ],
})
export class AppModule { }
