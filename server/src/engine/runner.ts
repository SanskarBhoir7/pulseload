import crypto from 'node:crypto';
import { Agent, request } from 'undici';
import { MetricsCollector } from './metrics.js';
import { LoadProfile, MetricSnapshot, RunSummary, StatusCategory, TestConfig } from './types.js';

function classifyStatus(statusCode: number): StatusCategory {
  if (statusCode >= 200 && statusCode < 300) return '2xx';
  if (statusCode >= 300 && statusCode < 400) return '3xx';
  if (statusCode >= 400 && statusCode < 500) return '4xx';
  return '5xx';
}

export function getTargetConcurrency(
  profile: LoadProfile,
  maxConcurrency: number,
  elapsedMs: number,
  durationMs: number
): number {
  const progress = Math.min(1, Math.max(0, elapsedMs / Math.max(1, durationMs)));

  switch (profile) {
    case 'constant':
      return maxConcurrency;
    case 'ramp-up': {
      // Ramp linearly from 10% to 100% over the first 70%, then hold steady
      const baseline = Math.max(1, Math.floor(maxConcurrency * 0.1));
      if (progress >= 0.7) return maxConcurrency;
      const rampProgress = progress / 0.7;
      return Math.max(1, Math.round(baseline + (maxConcurrency - baseline) * rampProgress));
    }
    case 'spike': {
      // 0-25% baseline (20%), 25-65% sudden spike (100%), 65-100% recovery (20%)
      const baseline = Math.max(1, Math.floor(maxConcurrency * 0.2));
      if (progress >= 0.25 && progress < 0.65) {
        return maxConcurrency;
      }
      return baseline;
    }
  }
}

export interface RunnerCallbacks {
  onTick: (snapshot: MetricSnapshot) => void;
  onComplete: (summary: RunSummary) => void;
}

export class LoadTestRunner {
  public readonly runId: string;
  private readonly config: TestConfig;
  private readonly baseHeaders: Record<string, string>;
  private readonly callbacks: RunnerCallbacks;
  private readonly metrics = new MetricsCollector();
  private readonly abortController = new AbortController();
  private readonly agent: Agent;

  private running = false;
  private stoppedEarly = false;
  private startedAtIso = '';
  private startPerf = 0;
  private activeWorkers = 0;
  private nextWorkerId = 0;
  private workerPromises = new Set<Promise<void>>();
  private tickTimer: NodeJS.Timeout | null = null;
  private controllerTimer: NodeJS.Timeout | null = null;
  private finishPromise: Promise<void> | null = null;
  private finished = false;

  constructor(config: TestConfig, callbacks: RunnerCallbacks) {
    this.runId = crypto.randomUUID();
    const clonedHeaders: Record<string, string> = {};
    if (config.headers) {
      for (const [key, value] of Object.entries(config.headers)) {
        const trimmedKey = key.trim();
        if (!trimmedKey) continue;
        // Preserve standard casing for auth/session headers across keep-alive calls
        const lower = trimmedKey.toLowerCase();
        if (lower === 'authorization') {
          clonedHeaders['Authorization'] = String(value);
        } else if (lower === 'cookie') {
          clonedHeaders['Cookie'] = String(value);
        } else {
          clonedHeaders[trimmedKey] = String(value);
        }
      }
    }

    const hasBody =
      config.body !== undefined &&
      config.body.length > 0 &&
      config.method !== 'GET' &&
      config.method !== 'HEAD';
    if (hasBody && !Object.keys(clonedHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      clonedHeaders['content-type'] = 'application/json';
    }

    this.baseHeaders = clonedHeaders;
    this.config = {
      ...config,
      headers: { ...clonedHeaders },
      timeoutMs: config.timeoutMs ?? 10000,
    };
    this.callbacks = callbacks;

    const poolSize = Math.max(10, Math.min(config.concurrency + 20, 1024));
    this.agent = new Agent({
      connections: poolSize,
      pipelining: 1,
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 60_000,
      bodyTimeout: this.config.timeoutMs,
      headersTimeout: this.config.timeoutMs,
    });
  }

  public isRunning(): boolean {
    return this.running;
  }

  public start(): Promise<void> {
    if (this.running) {
      throw new Error('Runner already started');
    }
    this.running = true;
    this.startedAtIso = new Date().toISOString();
    this.startPerf = performance.now();
    this.metrics.resetClock(this.startPerf);

    const durationMs = this.config.durationSec * 1000;

    // Emit initial tick interval every 500ms
    this.tickTimer = setInterval(() => {
      if (!this.running) return;
      const elapsedMs = performance.now() - this.startPerf;
      const target = getTargetConcurrency(
        this.config.profile,
        this.config.concurrency,
        elapsedMs,
        durationMs
      );
      this.callbacks.onTick(
        this.metrics.snapshot({
          runId: this.runId,
          elapsedMs,
          durationMs,
          activeConcurrency: this.activeWorkers,
          targetConcurrency: target,
        })
      );
    }, 500);

    // Worker scaling loop every 100ms
    this.scaleWorkers(durationMs);
    this.controllerTimer = setInterval(() => {
      if (!this.running) return;
      const elapsedMs = performance.now() - this.startPerf;
      if (elapsedMs >= durationMs) {
        void this.finish(false);
        return;
      }
      this.scaleWorkers(durationMs);
    }, 100);

    this.finishPromise = new Promise<void>((resolve) => {
      this.abortController.signal.addEventListener('abort', () => resolve(), { once: true });
    });

    return this.finishPromise;
  }

  public async stop(): Promise<void> {
    if (!this.running && this.finished) return;
    await this.finish(true);
  }

  private scaleWorkers(durationMs: number): void {
    const elapsedMs = performance.now() - this.startPerf;
    const target = getTargetConcurrency(
      this.config.profile,
      this.config.concurrency,
      elapsedMs,
      durationMs
    );

    while (this.activeWorkers < target && !this.abortController.signal.aborted) {
      const workerId = this.nextWorkerId++;
      this.activeWorkers += 1;
      const promise = this.runWorker(workerId, durationMs).finally(() => {
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
        this.workerPromises.delete(promise);
      });
      this.workerPromises.add(promise);
    }
  }

  private async runWorker(workerId: number, durationMs: number): Promise<void> {
    const hasBody =
      this.config.body !== undefined &&
      this.config.body.length > 0 &&
      this.config.method !== 'GET' &&
      this.config.method !== 'HEAD';

    while (!this.abortController.signal.aborted) {
      const elapsedMs = performance.now() - this.startPerf;
      if (elapsedMs >= durationMs) break;

      const target = getTargetConcurrency(
        this.config.profile,
        this.config.concurrency,
        elapsedMs,
        durationMs
      );

      // Excess workers gracefully retire when concurrency drops (e.g., spike recovery)
      if (this.activeWorkers > target && workerId % 2 === 0) {
        break;
      }

      this.metrics.recordStart();
      const reqStart = performance.now();

      try {
        const timeoutMs = this.config.timeoutMs ?? 10000;
        const signal = AbortSignal.any([
          this.abortController.signal,
          AbortSignal.timeout(timeoutMs),
        ]);

        // Pass a fresh shallow clone per request so Authorization/Cookie headers
        // are always preserved across undici keep-alive connection reuse.
        const requestHeaders: Record<string, string> = { ...this.baseHeaders };

        const response = await request(this.config.url, {
          method: this.config.method,
          headers: requestHeaders,
          body: hasBody ? this.config.body : undefined,
          dispatcher: this.agent,
          signal,
        });

        // Drain body so undici can cleanly reuse keep-alive connections
        await response.body.dump();
        const latencyMs = performance.now() - reqStart;
        this.metrics.recordResult(
          latencyMs,
          classifyStatus(response.statusCode),
          response.statusCode
        );
      } catch (err: unknown) {
        // Ignore master stop cancellations so aborted in-flight calls don't pollute error metrics
        if (this.abortController.signal.aborted) {
          break;
        }
        const latencyMs = performance.now() - reqStart;
        const isTimeout =
          err instanceof Error &&
          (err.name === 'TimeoutError' ||
            err.name === 'HeadersTimeoutError' ||
            err.name === 'BodyTimeoutError' ||
            (err as { code?: string }).code === 'UND_ERR_HEADERS_TIMEOUT' ||
            (err as { code?: string }).code === 'UND_ERR_BODY_TIMEOUT');

        this.metrics.recordResult(latencyMs, isTimeout ? 'timeout' : 'networkError');
      }
    }
  }

  private async finish(stoppedEarly: boolean): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.stoppedEarly = stoppedEarly;
    this.running = false;

    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.controllerTimer) {
      clearInterval(this.controllerTimer);
      this.controllerTimer = null;
    }

    this.abortController.abort();

    // Give workers a brief moment to settle
    await Promise.race([
      Promise.allSettled([...this.workerPromises]),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);

    const elapsedMs = performance.now() - this.startPerf;
    const durationMs = this.config.durationSec * 1000;

    // Emit one final tick snapshot so charts include the tail state
    this.callbacks.onTick(
      this.metrics.snapshot({
        runId: this.runId,
        elapsedMs,
        durationMs,
        activeConcurrency: 0,
        targetConcurrency: 0,
      })
    );

    const summary = this.metrics.buildSummary({
      runId: this.runId,
      config: this.config,
      startedAt: this.startedAtIso,
      endedAt: new Date().toISOString(),
      elapsedMs,
      stoppedEarly: this.stoppedEarly,
    });

    this.callbacks.onComplete(summary);

    try {
      await this.agent.close();
    } catch {
      // Ignore close errors during shutdown
    }
  }
}
