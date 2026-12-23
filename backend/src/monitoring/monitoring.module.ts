import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { MonitoringController } from './monitoring.controller';
import { MonitoringService } from './monitoring.service';
import { HttpMetricsInterceptor } from './metrics/http-metrics.interceptor';

@Global()
@Module({
  controllers: [MonitoringController],
  providers: [
    MonitoringService,
    {
      provide: APP_INTERCEPTOR,
      useClass: HttpMetricsInterceptor,
    },
  ],
  exports: [MonitoringService],
})
export class MonitoringModule {}
