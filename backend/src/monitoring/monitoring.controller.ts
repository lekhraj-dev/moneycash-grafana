import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { MonitoringService } from './monitoring.service';

@Controller()
export class MonitoringController {
    constructor(private readonly monitoringService: MonitoringService) { }

    @Get('metrics')
    async getMetrics(@Res() response: Response) {
        response.setHeader(
            'Content-Type',
            this.monitoringService.registry.contentType,
        );

        response.end(await this.monitoringService.registry.metrics());
    }
}