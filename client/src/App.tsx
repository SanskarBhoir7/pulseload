import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Gauge,
  Timer,
  AlertCircle,
  Wifi,
  WifiOff,
  X,
  Pin,
  History,
  Trash2,
  Info,
} from 'lucide-react';
import { ConfigPanel } from './components/ConfigPanel';
import { LiveCharts } from './components/LiveCharts';
import { RunSummary } from './components/RunSummary';
import { StatusBreakdown } from './components/StatusBreakdown';
import { useLoadTest } from './hooks/useLoadTest';
import type { BaselineRun, StatusCounts } from './types';

const BASELINE_STORAGE_KEY = 'pulseload:baseline';
const HISTORY_STORAGE_KEY = 'pulseload:history';
const MAX_HISTORY_RUNS = 8;

function loadBaseline(): BaselineRun | null {
  try {
    const raw = window.localStorage.getItem(BASELINE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BaselineRun;
    if (!parsed?.summary?.runId || !Array.isArray(parsed.ticks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function loadHistory(): BaselineRun[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BaselineRun[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r) => r?.summary?.runId && Array.isArray(r.ticks)).slice(0, MAX_HISTORY_RUNS);
  } catch {
    return [];
  }
}

const EMPTY_COUNTS: StatusCounts = {
  '2xx': 0,
  '3xx': 0,
  '4xx': 0,
  '5xx': 0,
  timeout: 0,
  networkError: 0,
};

export default function App() {
  const {
    wsConnected,
    status,
    ticks,
    latestTick,
    summary,
    error,
    isSubmitting,
    startTest,
    stopTest,
    clearError,
  } = useLoadTest();

  const [baseline, setBaseline] = useState<BaselineRun | null>(() => loadBaseline());
  const [history, setHistory] = useState<BaselineRun[]>(() => loadHistory());
  const [serverLimits, setServerLimits] = useState<{ maxVus: number; maxDurationSec: number } | null>(
    null
  );
  const recordedRunIdsRef = useRef<Set<string>>(new Set());

  // Fetch server health once for free-tier/env limits banner
  useEffect(() => {
    const apiBase = import.meta.env.VITE_API_BASE ?? '';
    fetch(`${apiBase}/api/health`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.limits?.maxVus && data?.limits?.maxDurationSec) {
          setServerLimits(data.limits);
        }
      })
      .catch(() => {
        // Ignore transient health fetch failures
      });
  }, []);

  // Automatically persist completed runs to compact localStorage history (last 8 runs)
  useEffect(() => {
    if (!summary) return;
    if (recordedRunIdsRef.current.has(summary.runId)) return;
    recordedRunIdsRef.current.add(summary.runId);

    const entry: BaselineRun = {
      pinnedAt: summary.endedAt,
      summary,
      ticks,
    };

    setHistory((prev) => {
      if (prev.some((r) => r.summary.runId === summary.runId)) return prev;
      const next = [entry, ...prev].slice(0, MAX_HISTORY_RUNS);
      try {
        window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota errors
      }
      return next;
    });
  }, [summary, ticks]);

  const pinRunAsBaseline = (entry: BaselineRun) => {
    setBaseline(entry);
    try {
      window.localStorage.setItem(BASELINE_STORAGE_KEY, JSON.stringify(entry));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handlePinBaseline = () => {
    if (!summary) return;
    pinRunAsBaseline({
      pinnedAt: new Date().toISOString(),
      summary,
      ticks,
    });
  };

  const handleDeleteHistoryItem = (runId: string) => {
    setHistory((prev) => {
      const next = prev.filter((r) => r.summary.runId !== runId);
      try {
        window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleClearBaseline = () => {
    setBaseline(null);
    try {
      window.localStorage.removeItem(BASELINE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  const isRunning = status === 'running';
  const progressPct =
    latestTick && latestTick.durationMs > 0
      ? Math.min(100, (latestTick.elapsedMs / latestTick.durationMs) * 100)
      : 0;

  const errorPct = latestTick ? latestTick.errorRate * 100 : 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#09090b] text-zinc-100">
      {/* Top Bar */}
      <header className="relative flex h-14 shrink-0 items-center justify-between border-b border-zinc-800/90 bg-[#0d0d10] px-4 lg:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10">
            <Activity className="h-4 w-4 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-zinc-100">
              Pulse<span className="text-emerald-400">Load</span>
            </h1>
            <p className="text-[10px] leading-none text-zinc-500">
              Real-time HTTP API Load Tester & Bottleneck Visualizer
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {isRunning && latestTick && (
            <div className="hidden items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/80 px-3 py-1 font-mono text-[11px] text-zinc-300 tabular-nums sm:flex">
              <Timer className="h-3 w-3 text-emerald-400" />
              {(latestTick.elapsedMs / 1000).toFixed(1)}s / {(latestTick.durationMs / 1000).toFixed(0)}s
              <span className="text-zinc-600">·</span>
              <span className="text-emerald-400">{latestTick.activeConcurrency}</span>
              <span className="text-zinc-500">VUs</span>
            </div>
          )}

          <StatusBadge status={status} />

          {baseline && (
            <div className="hidden items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 font-mono text-[10px] text-cyan-300 md:flex">
              <Pin className="h-3 w-3" />
              BASE {baseline.summary.runId.slice(0, 6)}
            </div>
          )}

          <div
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] ${
              wsConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
            }`}
          >
            {wsConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {wsConnected ? 'WS LIVE' : 'WS OFF'}
          </div>
        </div>

        {/* Thin progress line during run */}
        {isRunning && (
          <div className="absolute right-0 bottom-0 left-0 h-[2px] bg-zinc-900">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </header>

      {/* Main Split Layout */}
      <div className="flex flex-1 flex-col lg:flex-row">
        <ConfigPanel
          isRunning={isRunning}
          isSubmitting={isSubmitting}
          onStart={startTest}
          onStop={stopTest}
        />

        <main className="flex-1 overflow-y-auto p-4 lg:p-6">
          <div className="mx-auto flex max-w-[1440px] flex-col gap-4">
            {/* Subtle Demo / Free-Tier Limits Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-3.5 py-2 text-[11px] text-zinc-400">
              <span className="flex items-center gap-2">
                <Info className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
                Built-in <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[10px] text-zinc-200">/api/mock-target</code> is recommended for hosted demos. Single active run at a time.
              </span>
              {serverLimits && (
                <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  Caps: {serverLimits.maxVus} VUs · {serverLimits.maxDurationSec}s max
                </span>
              )}
            </div>

            {error && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={clearError}
                  className="text-rose-300 transition hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* KPI Cards */}
            <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              <KpiCard
                label="Throughput"
                value={latestTick ? latestTick.rps.toFixed(1) : '—'}
                unit="RPS"
                sub={latestTick ? `Avg ${latestTick.avgRps.toFixed(1)} RPS` : 'Awaiting run'}
                accent="text-emerald-400"
                icon={<Gauge className="h-3.5 w-3.5 text-emerald-400/70" />}
              />
              <KpiCard
                label="Latency p50"
                value={latestTick ? latestTick.p50.toFixed(1) : '—'}
                unit="ms"
                sub={latestTick ? `Min ${latestTick.minLatency.toFixed(1)} ms` : 'Median'}
                accent="text-cyan-400"
              />
              <KpiCard
                label="Latency p95"
                value={latestTick ? latestTick.p95.toFixed(1) : '—'}
                unit="ms"
                sub={latestTick ? `Avg ${latestTick.avgLatency.toFixed(1)} ms` : '95th percentile'}
                accent="text-amber-400"
              />
              <KpiCard
                label="Latency p99"
                value={latestTick ? latestTick.p99.toFixed(1) : '—'}
                unit="ms"
                sub={latestTick ? `Max ${latestTick.maxLatency.toFixed(1)} ms` : 'Tail latency'}
                accent="text-rose-400"
              />
              <KpiCard
                label="Error Rate"
                value={latestTick ? errorPct.toFixed(2) : '—'}
                unit="%"
                sub={
                  latestTick
                    ? `${(
                        latestTick.statusCounts['4xx'] +
                        latestTick.statusCounts['5xx'] +
                        latestTick.statusCounts.timeout +
                        latestTick.statusCounts.networkError
                      ).toLocaleString()} failed`
                    : '4xx / 5xx / timeout'
                }
                accent={errorPct >= 5 ? 'text-rose-400' : errorPct > 0 ? 'text-amber-400' : 'text-zinc-200'}
              />
            </section>

            {/* Live Charts */}
            <LiveCharts ticks={ticks} baseline={baseline} />

            {/* Status Code Breakdown */}
            <StatusBreakdown
              counts={latestTick?.statusCounts ?? summary?.statusCounts ?? EMPTY_COUNTS}
              statusCodeCounts={latestTick?.statusCodeCounts ?? summary?.statusCodeCounts}
              totalCompleted={latestTick?.completedRequests ?? summary?.totalRequests ?? 0}
            />

            {/* Post-Run Summary */}
            {summary && (
              <RunSummary
                summary={summary}
                ticks={ticks}
                baseline={baseline}
                onPinBaseline={handlePinBaseline}
                onClearBaseline={handleClearBaseline}
              />
            )}

            {/* Compact Run History Strip (localStorage, last 8 runs) */}
            {history.length > 0 && (
              <section className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                    <History className="h-3.5 w-3.5 text-zinc-400" />
                    Recent Runs ({history.length}/{MAX_HISTORY_RUNS})
                  </div>
                  <span className="font-mono text-[10px] text-zinc-600">Stored in browser</span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {history.map((entry) => {
                    const s = entry.summary;
                    const isPinned = baseline?.summary.runId === s.runId;
                    return (
                      <div
                        key={s.runId}
                        className={`flex flex-col justify-between gap-2 rounded-lg border p-2.5 ${
                          isPinned
                            ? 'border-cyan-500/40 bg-cyan-500/5'
                            : 'border-zinc-800/80 bg-zinc-950/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate font-mono text-[10px] font-semibold text-zinc-200">
                            {s.config.method} · {s.config.profile} · {s.config.concurrency} VUs
                          </span>
                          {isPinned && (
                            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cyan-300">
                              BASE
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400 tabular-nums">
                          <span>{s.avgRps} RPS</span>
                          <span>p95 {s.overallP95}ms</span>
                          <span
                            className={s.errorRate > 0.05 ? 'text-rose-400' : 'text-emerald-400'}
                          >
                            {(s.errorRate * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1.5 pt-0.5">
                          <button
                            type="button"
                            disabled={isPinned}
                            onClick={() => pinRunAsBaseline(entry)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[10px] font-medium text-zinc-300 transition hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-50"
                          >
                            <Pin className="h-2.5 w-2.5" />
                            {isPinned ? 'Pinned' : 'Pin as Baseline'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteHistoryItem(s.runId)}
                            title="Delete run from history"
                            className="inline-flex items-center justify-center rounded border border-zinc-800 bg-zinc-900 p-1 text-zinc-500 transition hover:border-rose-500/40 hover:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    idle: 'border-zinc-700 bg-zinc-900 text-zinc-400',
    running: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    completed: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
    stopped: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider ${
        styles[status] ?? styles.idle
      }`}
    >
      {status === 'running' && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
      )}
      {status}
    </span>
  );
}

function KpiCard({
  label,
  value,
  unit,
  sub,
  accent,
  icon,
}: {
  label: string;
  value: string;
  unit: string;
  sub: string;
  accent: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 transition hover:border-zinc-700/80">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
          {label}
        </span>
        {icon}
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className={`font-mono text-2xl font-bold tracking-tight tabular-nums ${accent}`}>
          {value}
        </span>
        {value !== '—' && <span className="font-mono text-xs text-zinc-500">{unit}</span>}
      </div>
      <div className="mt-1 font-mono text-[11px] text-zinc-500 tabular-nums">{sub}</div>
    </div>
  );
}
