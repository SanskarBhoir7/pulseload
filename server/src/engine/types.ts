export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

export type LoadProfile = 'constant' | 'ramp-up' | 'spike';

export type StatusCategory = '2xx' | '3xx' | '4xx' | '5xx' | 'timeout' | 'networkError';

export interface StatusCounts {
  '2xx': number;
  '3xx': number;
  '4xx': number;
  '5xx': number;
  timeout: number;
  networkError: number;
}

export interface TestConfig {
  url: string;
  method: HttpMethod;
  headers?: Record<string, string>;
  body?: string;
  concurrency: number;
  durationSec: number;
  profile: LoadProfile;
  timeoutMs?: number;
}

export interface MetricSnapshot {
  type: 'tick';
  runId: string;
  timestamp: number;
  elapsedMs: number;
  durationMs: number;
  activeConcurrency: number;
  targetConcurrency: number;
  totalRequests: number;
  completedRequests: number;
  /** Instantaneous requests per second in this tick window */
  rps: number;
  /** Cumulative average requests per second */
  avgRps: number;
  /** Rolling latency percentiles in milliseconds */
  p50: number;
  p95: number;
  p99: number;
  avgLatency: number;
  minLatency: number;
  maxLatency: number;
  /** Cumulative error rate as a fraction between 0 and 1 */
  errorRate: number;
  /** Error count during this tick window */
  intervalErrors: number;
  /** Status code counts across the entire run */
  statusCounts: StatusCounts;
  /** Exact HTTP status code counts (e.g., { "200": 412, "429": 8, "500": 3 }) */
  statusCodeCounts?: Record<string, number>;
}

export type InsightSeverity = 'info' | 'warning' | 'critical';

export interface BottleneckInsight {
  severity: InsightSeverity;
  title: string;
  detail: string;
}

export interface RunSummary {
  runId: string;
  config: TestConfig;
  startedAt: string;
  endedAt: string;
  elapsedMs: number;
  stoppedEarly: boolean;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  avgRps: number;
  peakRps: number;
  overallP50: number;
  overallP95: number;
  overallP99: number;
  overallAvgLatency: number;
  overallMinLatency: number;
  overallMaxLatency: number;
  errorRate: number;
  statusCounts: StatusCounts;
  /** Exact HTTP status code counts across the entire run */
  statusCodeCounts?: Record<string, number>;
  insights: BottleneckInsight[];
}

export type TestRunState = 'idle' | 'running' | 'completed' | 'stopped';

export type WsMessage =
  | {
      type: 'status';
      state: TestRunState;
      runId?: string;
      config?: TestConfig;
    }
  | MetricSnapshot
  | {
      type: 'complete';
      summary: RunSummary;
    }
  | {
      type: 'error';
      message: string;
    };
