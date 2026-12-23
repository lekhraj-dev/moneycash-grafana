import {
    CallHandler,
    ExecutionContext,
    Injectable,
    NestInterceptor,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { MonitoringService } from '../monitoring.service';
import { finalize } from 'rxjs';

@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
    constructor(private readonly monitoringService: MonitoringService) { }

    intercept(
        context: ExecutionContext,
        next: CallHandler,
    ): Observable<unknown> {
        const http = context.switchToHttp();
        const request = http.getRequest<Request>();
        const response = http.getResponse<Response>();

        const startTime = process.hrtime.bigint();
        return next.handle().pipe(
            finalize(() => {
                const duration =
                    Number(process.hrtime.bigint() - startTime) / 1e9;

                const route = request.route?.path ?? 'unknown';

                this.monitoringService.httpRequestDuration.observe(
                    {
                        method: request.method,
                        route: String(route),
                        status_code: String(response.statusCode),
                    },
                    duration,
                );
            }),
        );
    }
}