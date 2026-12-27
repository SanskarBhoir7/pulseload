import {
  BottleneckInsight,
  MetricSnapshot,
  RunSummary,
  StatusCategory,
  StatusCounts,
  TestConfig,
} from './types.js';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function computePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return round2(sorted[0]);
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  if (upper >= sorted.length) return round2(sorted[sorted.length - 1]);
  return round2(sorted[lower] * (1 - weight) + sorted[upper] * weight);
}

/**
 * Combines a fixed-size sliding window (for crisp rolling p50/p95/p99)
 * with Algorithm R reservoir sampling (for bounded-memory overall percentiles).
 */
export class MetricsCollector {
  private readonly windowSize: number;
  private readonly reservoirSize: number;

  // Rolling circular buffer for recent request latencies
  private ringBuffer: number[];
  private ringHead = 0;
  private ringCount = 0;

  // Reservoir sampling for full-run overall percentiles
  private reservoir: number[] = [];
  private totalLatencySamples = 0;

  // Overall aggregates
  private totalCompleted = 0;
  private totalStarted = 0;
  private totalLatencySum = 0;
  private minLatency = Infinity;
  private maxLatency = 0;
  private statusCounts: StatusCounts = {
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
    timeout: 0,
    networkError: 0,
  };
  private statusCodeCounts: Record<string, number> = {};

  // Per-interval counters (reset on every snapshot)
  private intervalCompleted = 0;
  private intervalErrors = 0;
  private intervalLatencies: number[] = [];
  private lastTickTime = performance.now();

  // Peak tracking & tick history for insight generation
  private peakRps = 0;
  private tickP95History: Array<{ elapsedMs: number; p95: number; rps: number; errorRate: number }> =
    [];

  constructor(windowSize = 2000, reservoirSize = 10000) {
    this.windowSize = windowSize;
    this.reservoirSize = reservoirSize;
    this.ringBuffer = new Array(windowSize);
  }

  public resetClock(now = performance.now()): void {
    this.lastTickTime = now;
  }

  public recordStart(): void {
    this.totalStarted += 1;
  }

  public recordResult(latencyMs: number, category: StatusCategory, statusCode?: number): void {
    this.totalCompleted += 1;
    this.intervalCompleted += 1;
    this.statusCounts[category] += 1;

    if (typeof statusCode === 'number' && Number.isFinite(statusCode) && statusCode > 0) {
      const key = String(statusCode);
      this.statusCodeCounts[key] = (this.statusCodeCounts[key] ?? 0) + 1;
    }

    const isError = category === '4xx' || category === '5xx' || category === 'timeout' || category === 'networkError';
    if (isError) {
      this.intervalErrors += 1;
    }

    // Track latency for all completed requests (including timeouts so tail latency reflects stalls)
    const safeLatency = Math.max(0, latencyMs);
    this.totalLatencySum += safeLatency;
    if (safeLatency < this.minLatency) this.minLatency = safeLatency;
    if (safeLatency > this.maxLatency) this.maxLatency = safeLatency;

    this.intervalLatencies.push(safeLatency);

    // Push into rolling circular buffer
    this.ringBuffer[this.ringHead] = safeLatency;
    this.ringHead = (this.ringHead + 1) % this.windowSize;
    if (this.ringCount < this.windowSize) {
      this.ringCount += 1;
    }

    // Algorithm R reservoir sampling for full-run distribution
    this.totalLatencySamples += 1;
    if (this.reservoir.length < this.reservoirSize) {
      this.reservoir.push(safeLatency);
    } else {
      const randIdx = Math.floor(Math.random() * this.totalLatencySamples);
      if (randIdx < this.reservoirSize) {
        this.reservoir[randIdx] = safeLatency;
      }
    }
  }

  private getRollingSamples(): number[] {
    if (this.intervalLatencies.length >= 20) {
      return [...this.intervalLatencies];
    }
    const samples: number[] = [];
    for (let i = 0; i < this.ringCount; i++) {
      samples.push(this.ringBuffer[i]);
    }
    return samples;
  }

  private getErrorCount(): number {
    return (
      this.statusCounts['4xx'] +
      this.statusCounts['5xx'] +
      this.statusCounts.timeout +
      this.statusCounts.networkError
    );
  }

  public snapshot(params: {
    runId: string;
    elapsedMs: number;
    durationMs: number;
    activeConcurrency: number;
    targetConcurrency: number;
  }): MetricSnapshot {
    const now = performance.now();
    const dtSec = Math.max(0.05, (now - this.lastTickTime) / 1000);
    this.lastTickTime = now;

    const rps = round2(this.intervalCompleted / dtSec);
    if (rps > this.peakRps) {
      this.peakRps = rps;
    }

    const elapsedSec = Math.max(0.05, params.elapsedMs / 1000);
    const avgRps = round2(this.totalCompleted / elapsedSec);

    const rolling = this.getRollingSamples().sort((a, b) => a - b);
    const p50 = computePercentile(rolling, 50);
    const p95 = computePercentile(rolling, 95);
    const p99 = computePercentile(rolling, 99);

    const avgLatency =
      this.totalCompleted > 0 ? round2(this.totalLatencySum / this.totalCompleted) : 0;
    const minLatency = this.minLatency === Infinity ? 0 : round2(this.minLatency);
    const maxLatency = round2(this.maxLatency);

    const totalErrors = this.getErrorCount();
    const errorRate = this.totalCompleted > 0 ? round4(totalErrors / this.totalCompleted) : 0;

    const intervalErrors = this.intervalErrors;

    // Reset per-tick accumulators
    this.intervalCompleted = 0;
    this.intervalErrors = 0;
    this.intervalLatencies = [];

    if (this.totalCompleted > 0) {
      this.tickP95History.push({ elapsedMs: params.elapsedMs, p95, rps, errorRate });
    }

    return {
      type: 'tick',
      runId: params.runId,
      timestamp: Date.now(),
      elapsedMs: Math.round(params.elapsedMs),
      durationMs: params.durationMs,
      activeConcurrency: params.activeConcurrency,
      targetConcurrency: params.targetConcurrency,
      totalRequests: this.totalStarted,
      completedRequests: this.totalCompleted,
      rps,
      avgRps,
      p50,
      p95,
      p99,
      avgLatency,
      minLatency,
      maxLatency,
      errorRate,
      intervalErrors,
      statusCounts: { ...this.statusCounts },
      statusCodeCounts: { ...this.statusCodeCounts },
    };
  }

  public buildSummary(params: {
    runId: string;
    config: TestConfig;
    startedAt: string;
    endedAt: string;
    elapsedMs: number;
    stoppedEarly: boolean;
  }): RunSummary {
    const sortedReservoir = [...this.reservoir].sort((a, b) => a - b);
    const overallP50 = computePercentile(sortedReservoir, 50);
    const overallP95 = computePercentile(sortedReservoir, 95);
    const overallP99 = computePercentile(sortedReservoir, 99);
    const overallAvgLatency =
      this.totalCompleted > 0 ? round2(this.totalLatencySum / this.totalCompleted) : 0;
    const overallMinLatency = this.minLatency === Infinity ? 0 : round2(this.minLatency);
    const overallMaxLatency = round2(this.maxLatency);

    const elapsedSec = Math.max(0.05, params.elapsedMs / 1000);
    const avgRps = round2(this.totalCompleted / elapsedSec);
    const peakRps = round2(Math.max(this.peakRps, avgRps));

    const failedRequests = this.getErrorCount();
    const successfulRequests = this.totalCompleted - failedRequests;
    const errorRate = this.totalCompleted > 0 ? round4(failedRequests / this.totalCompleted) : 0;

    const insights = this.generateInsights({
      overallP50,
      overallP95,
      overallP99,
      errorRate,
      avgRps,
      peakRps,
      stoppedEarly: params.stoppedEarly,
      config: params.config,
    });

    return {
      runId: params.runId,
      config: params.config,
      startedAt: params.startedAt,
      endedAt: params.endedAt,
      elapsedMs: Math.round(params.elapsedMs),
      stoppedEarly: params.stoppedEarly,
      totalRequests: this.totalCompleted,
      successfulRequests,
      failedRequests,
      avgRps,
      peakRps,
      overallP50,
      overallP95,
      overallP99,
      overallAvgLatency,
      overallMinLatency,
      overallMaxLatency,
      errorRate,
      statusCounts: { ...this.statusCounts },
      statusCodeCounts: { ...this.statusCodeCounts },
      insights,
    };
  }

  private generateInsights(ctx: {
    overallP50: number;
    overallP95: number;
    overallP99: number;
    errorRate: number;
    avgRps: number;
    peakRps: number;
    stoppedEarly: boolean;
    config: TestConfig;
  }): BottleneckInsight[] {
    const insights: BottleneckInsight[] = [];

    if (this.totalCompleted === 0) {
      insights.push({
        severity: 'warning',
        title: 'No completed requests',
        detail: 'The run ended before any HTTP responses were recorded.',
      });
      return insights;
    }

    // 1. Tail latency divergence (p99 vs p50)
    if (ctx.overallP50 > 0) {
      const ratio = ctx.overallP99 / ctx.overallP50;
      if (ratio >= 4) {
        insights.push({
          severity: 'critical',
          title: `Severe tail latency (${ratio.toFixed(1)}× p99/p50 spread)`,
          detail: `p99 reached ${ctx.overallP99}ms while median stayed at ${ctx.overallP50}ms. This usually signals queueing saturation, GC pauses, or lock contention under ${ctx.config.concurrency} concurrent workers.`,
        });
      } else if (ratio >= 2.2) {
        insights.push({
          severity: 'warning',
          title: `Elevated tail latency (${ratio.toFixed(1)}× p99/p50 spread)`,
          detail: `p99 (${ctx.overallP99}ms) diverged noticeably from p50 (${ctx.overallP50}ms). Consider profiling slow paths before raising concurrency.`,
        });
      } else {
        insights.push({
          severity: 'info',
          title: 'Consistent latency distribution',
          detail: `p99 (${ctx.overallP99}ms) remained within ${ratio.toFixed(1)}× of p50 (${ctx.overallP50}ms), indicating smooth response times across requests.`,
        });
      }
    }

    // 2. Error rate check
    const errorPct = (ctx.errorRate * 100).toFixed(2);
    if (ctx.errorRate >= 0.1) {
      insights.push({
        severity: 'critical',
        title: `High failure rate (${errorPct}%)`,
        detail: `${this.getErrorCount().toLocaleString()} of ${this.totalCompleted.toLocaleString()} requests failed (${this.statusCounts['5xx']} 5xx, ${this.statusCounts['4xx']} 4xx, ${this.statusCounts.timeout} timeouts).`,
      });
    } else if (ctx.errorRate >= 0.02) {
      insights.push({
        severity: 'warning',
        title: `Moderate error rate (${errorPct}%)`,
        detail: `Errors exceeded 2% under load. Check server logs for transient 5xx responses or rate limiting (429).`,
      });
    } else if (ctx.errorRate === 0) {
      insights.push({
        severity: 'info',
        title: 'Zero errors recorded',
        detail: `All ${this.totalCompleted.toLocaleString()} completed requests returned non-error responses.`,
      });
    }

    // 3. Timeout pressure
    if (this.statusCounts.timeout > 0) {
      insights.push({
        severity: this.statusCounts.timeout > 10 ? 'critical' : 'warning',
        title: `${this.statusCounts.timeout.toLocaleString()} request timeout(s)`,
        detail: `Requests exceeded the configured ${ctx.config.timeoutMs ?? 10000}ms timeout, indicating upstream stalls or exhausted connection pools.`,
      });
    }

    // 4. Latency degradation trend (compare first quarter vs peak quarter)
    if (this.tickP95History.length >= 6) {
      const slice = Math.max(2, Math.floor(this.tickP95History.length * 0.25));
      const earlyAvg =
        this.tickP95History.slice(0, slice).reduce((s, t) => s + t.p95, 0) / slice;
      const peakTick = this.tickP95History.reduce((best, t) => (t.p95 > best.p95 ? t : best));
      if (earlyAvg > 0 && peakTick.p95 > earlyAvg * 1.8) {
        insights.push({
          severity: peakTick.p95 > earlyAvg * 3 ? 'critical' : 'warning',
          title: 'Latency degradation detected under load',
          detail: `Rolling p95 climbed from ~${round2(earlyAvg)}ms early in the test to a peak of ${peakTick.p95}ms at ${(peakTick.elapsedMs / 1000).toFixed(1)}s (${peakTick.rps} RPS).`,
        });
      }
    }

    // 5. Profile summary
    if (ctx.stoppedEarly) {
      insights.push({
        severity: 'info',
        title: 'Run stopped early by user',
        detail: `Metrics reflect the portion of the test completed before cancellation.`,
      });
    } else {
      insights.push({
        severity: 'info',
        title: `Throughput summary (${ctx.config.profile} profile)`,
        detail: `Sustained ${ctx.avgRps.toLocaleString()} avg RPS with a peak of ${ctx.peakRps.toLocaleString()} RPS at up to ${ctx.config.concurrency} concurrent workers.`,
      });
    }

    return insights;
  }
}
