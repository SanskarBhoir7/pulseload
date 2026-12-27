import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BaselineRun, MetricSnapshot } from '../types';

interface LiveChartsProps {
  ticks: MetricSnapshot[];
  baseline?: BaselineRun | null;
}

interface ChartPoint {
  secLabel: string;
  p50?: number;
  p95?: number;
  p99?: number;
  baselineP95?: number;
  baselineP99?: number;
  rps: number;
  errors: number;
  concurrency: number;
}

function toHalfSecBucket(elapsedMs: number): number {
  return Math.round(Math.max(0, elapsedMs) / 500) * 0.5;
}

export function LiveCharts({ ticks, baseline }: LiveChartsProps) {
  const baselineByBucket = new Map<number, { p95: number; p99: number }>();
  if (baseline?.ticks) {
    for (const bt of baseline.ticks) {
      baselineByBucket.set(toHalfSecBucket(bt.elapsedMs), {
        p95: bt.p95,
        p99: bt.p99,
      });
    }
  }

  const data: ChartPoint[] = ticks.map((t) => {
    const bucket = toHalfSecBucket(t.elapsedMs);
    const b = baselineByBucket.get(bucket);
    return {
      secLabel: `${bucket.toFixed(1)}s`,
      p50: t.p50,
      p95: t.p95,
      p99: t.p99,
      baselineP95: b ? b.p95 : undefined,
      baselineP99: b ? b.p99 : undefined,
      rps: t.rps,
      errors: t.intervalErrors,
      concurrency: t.activeConcurrency,
    };
  });

  const hasBaseline = baselineByBucket.size > 0;

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {/* Latency Percentiles */}
      <div className="flex flex-col rounded-xl border border-zinc-800/90 bg-[#111114] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Latency Percentiles</h2>
            <p className="text-[11px] text-zinc-500">
              Rolling p50 / p95 / p99 response time (ms)
              {hasBaseline ? ' · Dashed lines = pinned baseline' : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            <span className="flex items-center gap-1.5 text-cyan-400">
              <span className="h-2 w-2 rounded-full bg-cyan-400" />
              p50
            </span>
            <span className="flex items-center gap-1.5 text-amber-400">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              p95
            </span>
            <span className="flex items-center gap-1.5 text-rose-400">
              <span className="h-2 w-2 rounded-full bg-rose-400" />
              p99
            </span>
            {hasBaseline && (
              <>
                <span className="flex items-center gap-1.5 text-amber-400/70">
                  <span className="h-0 w-3 border-t border-dashed border-amber-400/70" />
                  base p95
                </span>
                <span className="flex items-center gap-1.5 text-rose-400/70">
                  <span className="h-0 w-3 border-t border-dashed border-rose-400/70" />
                  base p99
                </span>
              </>
            )}
          </div>
        </div>

        <div className="h-[260px] w-full">
          {data.length === 0 ? (
            <EmptyChartState text="Start a test to stream live latency percentiles" />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="secLabel"
                  stroke="#52525b"
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                  minTickGap={24}
                />
                <YAxis
                  stroke="#52525b"
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                  tickFormatter={(v) => `${v}ms`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#18181b',
                    borderColor: '#3f3f46',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontFamily: 'JetBrains Mono',
                  }}
                  labelStyle={{ color: '#a1a1aa', marginBottom: '4px' }}
                  formatter={(value: number, name: string) => [`${value.toFixed(1)} ms`, name]}
                />
                <Line
                  type="monotone"
                  dataKey="p50"
                  name="p50"
                  stroke="#22d3ee"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="p95"
                  name="p95"
                  stroke="#f59e0b"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="p99"
                  name="p99"
                  stroke="#fb7185"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
                {hasBaseline && (
                  <>
                    <Line
                      type="monotone"
                      dataKey="baselineP95"
                      name="Baseline p95"
                      stroke="#f59e0b"
                      strokeOpacity={0.55}
                      strokeWidth={1.5}
                      strokeDasharray="5 4"
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="baselineP99"
                      name="Baseline p99"
                      stroke="#fb7185"
                      strokeOpacity={0.55}
                      strokeWidth={1.5}
                      strokeDasharray="5 4"
                      dot={false}
                      isAnimationActive={false}
                      connectNulls
                    />
                  </>
                )}
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Throughput & Errors */}
      <div className="flex flex-col rounded-xl border border-zinc-800/90 bg-[#111114] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Throughput & Errors</h2>
            <p className="text-[11px] text-zinc-500">Live RPS (area) with interval errors (bars)</p>
          </div>
          <div className="flex items-center gap-3 font-mono text-[11px]">
            <span className="flex items-center gap-1.5 text-emerald-400">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              RPS
            </span>
            <span className="flex items-center gap-1.5 text-rose-400">
              <span className="h-2 w-2 rounded-sm bg-rose-500" />
              Errors
            </span>
          </div>
        </div>

        <div className="h-[260px] w-full">
          {data.length === 0 ? (
            <EmptyChartState text="Start a test to stream RPS and error spikes" />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="rpsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="secLabel"
                  stroke="#52525b"
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                  minTickGap={24}
                />
                <YAxis
                  yAxisId="left"
                  stroke="#52525b"
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  stroke="#52525b"
                  allowDecimals={false}
                  tick={{ fill: '#f43f5e', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#18181b',
                    borderColor: '#3f3f46',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontFamily: 'JetBrains Mono',
                  }}
                  labelStyle={{ color: '#a1a1aa', marginBottom: '4px' }}
                />
                <Area
                  yAxisId="left"
                  type="monotone"
                  dataKey="rps"
                  name="RPS"
                  stroke="#10b981"
                  strokeWidth={2}
                  fill="url(#rpsFill)"
                  isAnimationActive={false}
                />
                <Bar
                  yAxisId="right"
                  dataKey="errors"
                  name="Errors"
                  fill="#f43f5e"
                  opacity={0.75}
                  barSize={8}
                  radius={[2, 2, 0, 0]}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyChartState({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-zinc-800/80 bg-zinc-950/40">
      <p className="text-xs text-zinc-500">{text}</p>
    </div>
  );
}
