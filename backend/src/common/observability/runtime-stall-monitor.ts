import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { monitorEventLoopDelay, PerformanceObserver, type PerformanceEntry } from 'node:perf_hooks';

/**
 * Finds out whether "Slow DB Query" spans of ~2 s come from this process pausing.
 *
 * Production traces show single queries (even a bare COMMIT on a held connection)
 * taking ~2.2 s while the same query normally takes 2 ms. A stalled event loop or a
 * long GC pause inflates whatever span is in flight, so it would look exactly like
 * that. This monitor records both and reports them with timestamps, so they can be
 * lined up against slow spans in Sentry.
 *
 * - Event-loop stalls: a timer that should fire every `tickMs` and measures how late
 *   it ran. Lateness over the threshold is a stall.
 * - GC pauses: Node `gc` performance entries over the threshold.
 *
 * Each window (default 60 s) with a stall or long GC produces one Sentry warning
 * (grouped into a single issue) and one log line. Quiet windows report nothing.
 *
 * Env:
 * - RUNTIME_STALL_MONITOR=false        turn off
 * - EVENT_LOOP_STALL_THRESHOLD_MS=200  lateness that counts as a stall
 * - GC_PAUSE_THRESHOLD_MS=100          GC duration that counts as long
 * - RUNTIME_STALL_REPORT_INTERVAL_MS=60000
 */

type Stall = { at: number; ms: number };
type GcPause = { at: number; ms: number; kind: string };

const MAX_SAMPLES_PER_WINDOW = 25;

const GC_KINDS: Record<number, string> = {
  1: 'minor',
  2: 'major',
  4: 'incremental',
  8: 'weakcb',
  15: 'all',
};

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export type RuntimeStallMonitorHandle = { stop: () => void };

export function startRuntimeStallMonitor(): RuntimeStallMonitorHandle | null {
  if ((process.env.RUNTIME_STALL_MONITOR ?? '').trim().toLowerCase() === 'false') return null;

  const logger = new Logger('RuntimeStallMonitor');
  const stallThresholdMs = envNumber('EVENT_LOOP_STALL_THRESHOLD_MS', 200);
  const gcThresholdMs = envNumber('GC_PAUSE_THRESHOLD_MS', 100);
  const reportIntervalMs = envNumber('RUNTIME_STALL_REPORT_INTERVAL_MS', 60_000);
  const tickMs = 50;

  let stalls: Stall[] = [];
  let stallCount = 0;
  let maxStallMs = 0;
  let gcPauses: GcPause[] = [];
  let gcLongCount = 0;
  let gcTotalMs = 0;
  let maxGcMs = 0;

  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();

  let expected = performance.now() + tickMs;
  const ticker = setInterval(() => {
    const now = performance.now();
    const lateMs = now - expected;
    expected = now + tickMs;
    if (lateMs < stallThresholdMs) return;
    stallCount += 1;
    maxStallMs = Math.max(maxStallMs, lateMs);
    if (stalls.length < MAX_SAMPLES_PER_WINDOW) {
      // Stall ended now; it started `lateMs` earlier.
      stalls.push({ at: Date.now() - lateMs, ms: Math.round(lateMs) });
    }
  }, tickMs);
  ticker.unref();

  let gcObserver: PerformanceObserver | null = null;
  try {
    gcObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { detail?: { kind?: number } })[]) {
        gcTotalMs += entry.duration;
        if (entry.duration < gcThresholdMs) continue;
        gcLongCount += 1;
        maxGcMs = Math.max(maxGcMs, entry.duration);
        if (gcPauses.length < MAX_SAMPLES_PER_WINDOW) {
          gcPauses.push({
            at: Math.round(performance.timeOrigin + entry.startTime),
            ms: Math.round(entry.duration),
            kind: GC_KINDS[entry.detail?.kind ?? 0] ?? String(entry.detail?.kind ?? 'unknown'),
          });
        }
      }
    });
    gcObserver.observe({ entryTypes: ['gc'] });
  } catch (err) {
    logger.warn(`GC observer unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }

  const reporter = setInterval(() => {
    const window = {
      stallCount,
      maxStallMs: Math.round(maxStallMs),
      gcLongCount,
      maxGcMs: Math.round(maxGcMs),
      gcTotalMs: Math.round(gcTotalMs),
      loopDelayP99Ms: Math.round(delay.percentile(99) / 1e6),
      loopDelayMaxMs: Math.round(delay.max / 1e6),
    };
    const stallSamples = stalls;
    const gcSamples = gcPauses;

    stalls = [];
    stallCount = 0;
    maxStallMs = 0;
    gcPauses = [];
    gcLongCount = 0;
    gcTotalMs = 0;
    maxGcMs = 0;
    delay.reset();

    if (window.stallCount === 0 && window.gcLongCount === 0) return;

    const mem = process.memoryUsage();
    const memory = {
      heapUsedMb: Math.round(mem.heapUsed / 1048576),
      heapTotalMb: Math.round(mem.heapTotal / 1048576),
      rssMb: Math.round(mem.rss / 1048576),
      externalMb: Math.round(mem.external / 1048576),
    };
    const fmt = (s: { at: number; ms: number; kind?: string }) =>
      `${new Date(s.at).toISOString()} ${s.ms}ms${s.kind ? ` ${s.kind}` : ''}`;

    logger.warn(
      `Event loop stalls=${window.stallCount} (max ${window.maxStallMs}ms), long GC=${window.gcLongCount} ` +
        `(max ${window.maxGcMs}ms, total GC ${window.gcTotalMs}ms), heap ${memory.heapUsedMb}/${memory.heapTotalMb}MB ` +
        `rss ${memory.rssMb}MB | stalls: ${stallSamples.map(fmt).join(', ') || '-'} | gc: ${gcSamples.map(fmt).join(', ') || '-'}`,
    );

    Sentry.withScope((scope) => {
      scope.setLevel('warning');
      scope.setFingerprint(['runtime-stall-monitor']);
      scope.setTag('runtime.stall', 'true');
      scope.setTag('runtime.stall_max_bucket', window.maxStallMs >= 1000 ? '>=1s' : '<1s');
      scope.setContext('runtime_stall_window', { ...window, windowMs: reportIntervalMs });
      scope.setContext('runtime_memory', memory);
      scope.setContext('runtime_stall_samples', {
        stalls: stallSamples.map(fmt),
        gcPauses: gcSamples.map(fmt),
      });
      Sentry.captureMessage(
        `Runtime stall: event loop max ${window.maxStallMs}ms, GC max ${window.maxGcMs}ms`,
      );
    });
  }, reportIntervalMs);
  reporter.unref();

  logger.log(
    `Started (stall >= ${stallThresholdMs}ms, GC >= ${gcThresholdMs}ms, report every ${reportIntervalMs}ms)`,
  );

  return {
    stop: () => {
      clearInterval(ticker);
      clearInterval(reporter);
      gcObserver?.disconnect();
      delay.disable();
    },
  };
}
