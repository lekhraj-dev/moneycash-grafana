import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry } from 'prom-client';
import {
  classifyVendorApiMetricOutcome,
  isInboundVendorAuditService,
  isMonitoredVendorProvider,
  normalizeVendorMetricLabel,
} from './vendor-api-metrics.util';

export type VendorApiMetricInput = {
  providerName: string;
  serviceName: string;
  method: string;
  httpStatus: number | null;
  durationSeconds: number;
  error?: Error;
};

@Injectable()
export class MonitoringService {
  readonly registry = new Registry();

  readonly httpRequestDuration: Histogram<string>;
  readonly vendorApiRequests: Counter<string>;
  readonly vendorApiRequestDuration: Histogram<string>;

  constructor() {
    this.httpRequestDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'Duration of HTTP requests in seconds',
      labelNames: ['method', 'route', 'status_code'],
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5],
      registers: [this.registry],
    });

    this.vendorApiRequests = new Counter({
      name: 'vendor_api_requests_total',
      help: 'Outbound KYC, bureau, and payment vendor API calls',
      labelNames: ['provider', 'service', 'method', 'status_code', 'outcome'],
      registers: [this.registry],
    });

    this.vendorApiRequestDuration = new Histogram({
      name: 'vendor_api_request_duration_seconds',
      help: 'Duration of outbound KYC, bureau, and payment vendor API calls in seconds',
      labelNames: ['provider', 'service', 'method'],
      buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 45],
      registers: [this.registry],
    });
  }

  recordVendorApiCall(input: VendorApiMetricInput): void {
    if (!isMonitoredVendorProvider(input.providerName)) return;
    if (isInboundVendorAuditService(input.serviceName)) return;

    const provider = normalizeVendorMetricLabel(input.providerName, 'unknown');
    const service = normalizeVendorMetricLabel(input.serviceName, 'unknown');
    const method = normalizeVendorMetricLabel(input.method.toUpperCase(), 'UNKNOWN');
    const statusCode = input.httpStatus == null ? 'none' : String(input.httpStatus);
    const outcome = classifyVendorApiMetricOutcome(input.httpStatus, input.error);
    const durationSeconds = Number.isFinite(input.durationSeconds)
      ? Math.max(0, input.durationSeconds)
      : 0;

    this.vendorApiRequests.inc({
      provider,
      service,
      method,
      status_code: statusCode,
      outcome,
    });
    this.vendorApiRequestDuration.observe({ provider, service, method }, durationSeconds);
  }
}
