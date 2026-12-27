import { AlertTriangle } from 'lucide-react';
import type { StatusCounts } from '../types';

interface StatusBreakdownProps {
  counts: StatusCounts;
  statusCodeCounts?: Record<string, number>;
  totalCompleted: number;
}

const BUCKETS: Array<{
  key: keyof StatusCounts;
  label: string;
  barClass: string;
  textClass: string;
  borderClass: string;
  bgClass: string;
}> = [
  {
    key: '2xx',
    label: '2xx OK',
    barClass: 'bg-emerald-500',
    textClass: 'text-emerald-400',
    borderClass: 'border-emerald-500/20',
    bgClass: 'bg-emerald-500/5',
  },
  {
    key: '3xx',
    label: '3xx Redirect',
    barClass: 'bg-sky-500',
    textClass: 'text-sky-400',
    borderClass: 'border-sky-500/20',
    bgClass: 'bg-sky-500/5',
  },
  {
    key: '4xx',
    label: '4xx Client',
    barClass: 'bg-amber-500',
    textClass: 'text-amber-400',
    borderClass: 'border-amber-500/20',
    bgClass: 'bg-amber-500/5',
  },
  {
    key: '5xx',
    label: '5xx Server',
    barClass: 'bg-rose-500',
    textClass: 'text-rose-400',
    borderClass: 'border-rose-500/20',
    bgClass: 'bg-rose-500/5',
  },
  {
    key: 'timeout',
    label: 'Timeouts',
    barClass: 'bg-violet-500',
    textClass: 'text-violet-400',
    borderClass: 'border-violet-500/20',
    bgClass: 'bg-violet-500/5',
  },
  {
    key: 'networkError',
    label: 'Net Errors',
    barClass: 'bg-zinc-500',
    textClass: 'text-zinc-300',
    borderClass: 'border-zinc-700/50',
    bgClass: 'bg-zinc-800/30',
  },
];

const STATUS_LABELS: Record<string, string> = {
  '200': 'OK',
  '201': 'Created',
  '204': 'No Content',
  '301': 'Moved',
  '302': 'Found',
  '304': 'Not Modified',
  '400': 'Bad Request',
  '401': 'Unauthorized',
  '403': 'Forbidden',
  '404': 'Not Found',
  '408': 'Timeout',
  '429': 'Rate Limit',
  '500': 'Server Error',
  '502': 'Bad Gateway',
  '503': 'Unavailable',
  '504': 'Gateway Timeout',
};

function getCodeStyle(code: string) {
  if (code === '429') {
    return {
      border: 'border-orange-500/60 ring-1 ring-orange-500/25',
      bg: 'bg-orange-500/10',
      badge: 'text-orange-300',
      count: 'text-orange-200',
    };
  }
  if (code.startsWith('2')) {
    return {
      border: 'border-emerald-500/25',
      bg: 'bg-emerald-500/5',
      badge: 'text-emerald-400',
      count: 'text-zinc-100',
    };
  }
  if (code.startsWith('3')) {
    return {
      border: 'border-sky-500/25',
      bg: 'bg-sky-500/5',
      badge: 'text-sky-400',
      count: 'text-zinc-100',
    };
  }
  if (code.startsWith('4')) {
    return {
      border: 'border-amber-500/25',
      bg: 'bg-amber-500/5',
      badge: 'text-amber-400',
      count: 'text-zinc-100',
    };
  }
  return {
    border: 'border-rose-500/30',
    bg: 'bg-rose-500/5',
    badge: 'text-rose-400',
    count: 'text-zinc-100',
  };
}

export function StatusBreakdown({
  counts,
  statusCodeCounts,
  totalCompleted,
}: StatusBreakdownProps) {
  const exactEntries = Object.entries(statusCodeCounts ?? {})
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => Number(a) - Number(b));

  const rateLimitCount = statusCodeCounts?.['429'] ?? 0;

  return (
    <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Status Code Breakdown</h2>
          <p className="text-[11px] text-zinc-500">
            Cumulative distribution across grouped buckets and exact HTTP codes
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {rateLimitCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-orange-500/40 bg-orange-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-orange-300">
              <AlertTriangle className="h-3 w-3" />
              {rateLimitCount.toLocaleString()} × 429 Rate Limited
            </span>
          )}
          <span className="font-mono text-xs text-zinc-400 tabular-nums">
            {totalCompleted.toLocaleString()} completed
          </span>
        </div>
      </div>

      {/* Stacked proportion bar */}
      <div className="mb-4 flex h-2.5 w-full overflow-hidden rounded-full bg-zinc-900">
        {totalCompleted > 0 &&
          BUCKETS.map(({ key, barClass }) => {
            const pct = (counts[key] / totalCompleted) * 100;
            if (pct <= 0) return null;
            return (
              <div
                key={key}
                style={{ width: `${pct}%` }}
                className={`${barClass} transition-all duration-300`}
                title={`${key}: ${counts[key]} (${pct.toFixed(1)}%)`}
              />
            );
          })}
      </div>

      {/* Grouped bucket tiles */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {BUCKETS.map(({ key, label, textClass, borderClass, bgClass }) => {
          const val = counts[key];
          const pct = totalCompleted > 0 ? ((val / totalCompleted) * 100).toFixed(1) : '0.0';
          return (
            <div key={key} className={`rounded-lg border ${borderClass} ${bgClass} px-3 py-2.5`}>
              <div className="text-[11px] font-medium text-zinc-400">{label}</div>
              <div className={`mt-1 font-mono text-lg font-semibold tabular-nums ${textClass}`}>
                {val.toLocaleString()}
              </div>
              <div className="font-mono text-[10px] text-zinc-500 tabular-nums">{pct}%</div>
            </div>
          );
        })}
      </div>

      {/* Exact HTTP status codes */}
      {exactEntries.length > 0 && (
        <div className="mt-4 border-t border-zinc-800/80 pt-3">
          <div className="mb-2 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
            Exact HTTP Status Codes
          </div>
          <div className="flex flex-wrap gap-2">
            {exactEntries.map(([code, count]) => {
              const style = getCodeStyle(code);
              const pct = totalCompleted > 0 ? ((count / totalCompleted) * 100).toFixed(1) : '0.0';
              const label = STATUS_LABELS[code];
              return (
                <div
                  key={code}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 font-mono text-xs ${style.border} ${style.bg}`}
                >
                  <span className={`font-bold ${style.badge}`}>{code}</span>
                  {label && (
                    <span className={`text-[10px] ${code === '429' ? 'text-orange-300/90' : 'text-zinc-500'}`}>
                      {label}
                    </span>
                  )}
                  <span className={`font-semibold tabular-nums ${style.count}`}>
                    {count.toLocaleString()}
                  </span>
                  <span className="text-[10px] text-zinc-500 tabular-nums">({pct}%)</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
