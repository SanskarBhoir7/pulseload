import { useState, type FormEvent } from 'react';
import {
  Play,
  Square,
  Zap,
  TrendingUp,
  Activity,
  SlidersHorizontal,
  Code2,
  KeyRound,
  Cookie,
  Sparkles,
  Link2,
  Check,
} from 'lucide-react';
import type { HttpMethod, LoadProfile, TestConfig } from '../types';

const DEFAULT_TARGET_URL =
  typeof window !== 'undefined' && !import.meta.env.DEV
    ? `${window.location.origin}/api/mock-target?latencyMs=50&errorRate=0.05&degradeAt=50`
    : 'http://localhost:4000/api/mock-target?latencyMs=50&errorRate=0.05&degradeAt=50';

function readInitialConfigFromUrl(): {
  url: string;
  method: HttpMethod;
  concurrency: number;
  durationSec: number;
  profile: LoadProfile;
  timeoutMs: number;
} {
  const defaults = {
    url: DEFAULT_TARGET_URL,
    method: 'GET' as HttpMethod,
    concurrency: 80,
    durationSec: 20,
    profile: 'ramp-up' as LoadProfile,
    timeoutMs: 10000,
  };
  if (typeof window === 'undefined') return defaults;
  const params = new URLSearchParams(window.location.search);

  const target = params.get('target');
  const method = params.get('method')?.toUpperCase() as HttpMethod | undefined;
  const vus = Number(params.get('vus'));
  const dur = Number(params.get('dur'));
  const profile = params.get('profile') as LoadProfile | null;
  const timeout = Number(params.get('timeout'));

  return {
    url: target && /^https?:\/\//i.test(target) ? target : defaults.url,
    method: method && METHODS.includes(method) ? method : defaults.method,
    concurrency: Number.isFinite(vus) && vus >= 1 && vus <= 500 ? Math.floor(vus) : defaults.concurrency,
    durationSec: Number.isFinite(dur) && dur >= 1 && dur <= 600 ? Math.floor(dur) : defaults.durationSec,
    profile:
      profile && (profile === 'constant' || profile === 'ramp-up' || profile === 'spike')
        ? profile
        : defaults.profile,
    timeoutMs:
      Number.isFinite(timeout) && timeout >= 500 && timeout <= 60000
        ? Math.floor(timeout)
        : defaults.timeoutMs,
  };
}

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const PROFILES: Array<{
  id: LoadProfile;
  label: string;
  desc: string;
  icon: typeof Activity;
}> = [
  { id: 'constant', label: 'Constant', desc: 'Steady load', icon: Activity },
  { id: 'ramp-up', label: 'Ramp-up', desc: 'Gradual climb', icon: TrendingUp },
  { id: 'spike', label: 'Spike', desc: 'Burst & recover', icon: Zap },
];

interface ConfigPreset {
  id: string;
  label: string;
  url: string;
  method: HttpMethod;
  concurrency: number;
  durationSec: number;
  profile: LoadProfile;
  headers: Record<string, string>;
  body?: string;
  bearerToken?: string;
  cookie?: string;
}

const PRESETS: ConfigPreset[] = [
  {
    id: 'mock-spike',
    label: 'Mock Spike',
    url: 'http://localhost:4000/api/mock-target?latencyMs=50&errorRate=0.05&degradeAt=50',
    method: 'GET',
    concurrency: 120,
    durationSec: 20,
    profile: 'spike',
    headers: { Accept: 'application/json' },
  },
  {
    id: 'local-catalog',
    label: 'Local Catalog GET',
    url: 'http://localhost:4000/api/mock-target?latencyMs=25&errorRate=0.01&degradeAt=80',
    method: 'GET',
    concurrency: 40,
    durationSec: 15,
    profile: 'constant',
    headers: { Accept: 'application/json', 'X-Client': 'pulseload-catalog' },
  },
  {
    id: 'auth-bearer',
    label: 'Auth Bearer Sample',
    url: 'http://localhost:4000/api/mock-target?latencyMs=40&errorRate=0.03&degradeAt=50',
    method: 'POST',
    concurrency: 60,
    durationSec: 20,
    profile: 'ramp-up',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify-session', source: 'pulseload' }, null, 2),
    bearerToken: 'demo-token-replace-me',
  },
];

function mergeAuthHeaders(
  baseHeaders: Record<string, string>,
  bearerToken: string,
  cookieHeader: string
): Record<string, string> {
  const merged: Record<string, string> = {};

  // Clone base headers while normalizing exact keys for Authorization/Cookie only if overridden
  const trimmedToken = bearerToken.trim().replace(/^Bearer\s+/i, '');
  const trimmedCookie = cookieHeader.trim();

  for (const [k, v] of Object.entries(baseHeaders)) {
    const lower = k.toLowerCase();
    if (trimmedToken && lower === 'authorization') continue;
    if (trimmedCookie && lower === 'cookie') continue;
    merged[k] = v;
  }

  if (trimmedToken) {
    merged['Authorization'] = `Bearer ${trimmedToken}`;
  }
  if (trimmedCookie) {
    merged['Cookie'] = trimmedCookie;
  }

  return merged;
}

interface ConfigPanelProps {
  isRunning: boolean;
  isSubmitting: boolean;
  onStart: (config: TestConfig) => Promise<void>;
  onStop: () => Promise<void>;
}

export function ConfigPanel({ isRunning, isSubmitting, onStart, onStop }: ConfigPanelProps) {
  const initial = readInitialConfigFromUrl();
  const [url, setUrl] = useState(initial.url);
  const [method, setMethod] = useState<HttpMethod>(initial.method);
  const [concurrency, setConcurrency] = useState(initial.concurrency);
  const [durationSec, setDurationSec] = useState(initial.durationSec);
  const [profile, setProfile] = useState<LoadProfile>(initial.profile);
  const [timeoutMs, setTimeoutMs] = useState(initial.timeoutMs);
  const [copiedLink, setCopiedLink] = useState(false);

  const [bearerToken, setBearerToken] = useState('');
  const [cookieHeader, setCookieHeader] = useState('');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);

  const [payloadTab, setPayloadTab] = useState<'headers' | 'body'>('headers');
  const [headersJson, setHeadersJson] = useState('{\n  "Accept": "application/json"\n}');
  const [bodyJson, setBodyJson] = useState('{\n  "ping": true\n}');
  const [validationError, setValidationError] = useState<string | null>(null);

  const canHaveBody = method !== 'GET' && method !== 'HEAD';

  const applyPreset = (preset: ConfigPreset) => {
    setValidationError(null);
    setActivePresetId(preset.id);
    setUrl(preset.url);
    setMethod(preset.method);
    setConcurrency(preset.concurrency);
    setDurationSec(preset.durationSec);
    setProfile(preset.profile);
    setHeadersJson(JSON.stringify(preset.headers, null, 2));
    if (preset.body !== undefined) {
      setBodyJson(preset.body);
    }
    setBearerToken(preset.bearerToken ?? '');
    setCookieHeader(preset.cookie ?? '');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (isRunning) {
      await onStop();
      return;
    }

    let parsedHeaders: Record<string, string> = {};
    if (headersJson.trim()) {
      try {
        const obj = JSON.parse(headersJson);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          setValidationError('Headers must be a JSON object.');
          return;
        }
        parsedHeaders = Object.fromEntries(
          Object.entries(obj).map(([k, v]) => [k, String(v)])
        );
      } catch {
        setValidationError('Invalid JSON in Headers field.');
        setPayloadTab('headers');
        return;
      }
    }

    const mergedHeaders = mergeAuthHeaders(parsedHeaders, bearerToken, cookieHeader);

    let finalBody: string | undefined;
    if (canHaveBody && bodyJson.trim()) {
      try {
        JSON.parse(bodyJson);
        finalBody = bodyJson.trim();
      } catch {
        setValidationError('Invalid JSON in Body field.');
        setPayloadTab('body');
        return;
      }
    }

    await onStart({
      url: url.trim(),
      method,
      headers: Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined,
      body: finalBody,
      concurrency,
      durationSec,
      profile,
      timeoutMs,
    });
  };

  const handleCopyConfigLink = async () => {
    // Only encode non-secret config parameters — never Bearer tokens, cookies, or body
    const params = new URLSearchParams({
      target: url.trim(),
      method,
      vus: String(concurrency),
      dur: String(durationSec),
      profile,
      timeout: String(timeoutMs),
    });
    const shareUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      window.prompt('Copy non-secret config link:', shareUrl);
    }
  };

  return (
    <aside className="flex w-full flex-col border-b border-zinc-800/90 bg-[#111114] lg:w-[330px] lg:shrink-0 lg:border-b-0 lg:border-r">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-zinc-400 uppercase">
          <SlidersHorizontal className="h-3.5 w-3.5 text-emerald-400" />
          Test Configuration
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleCopyConfigLink()}
            title="Copy shareable link with non-secret params (excludes tokens/cookies)"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-400/90 transition hover:text-cyan-300"
          >
            {copiedLink ? <Check className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
            {copiedLink ? 'Copied' : 'Copy Link'}
          </button>
          <button
            type="button"
            onClick={() => {
              setUrl(DEFAULT_TARGET_URL);
              setActivePresetId(null);
            }}
            disabled={isRunning}
            className="text-[11px] font-medium text-emerald-400/90 transition hover:text-emerald-300 disabled:opacity-40"
          >
            Reset
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        {/* Quick Presets */}
        <div className="space-y-1.5">
          <label className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
            <Sparkles className="h-3 w-3 text-emerald-400" />
            Quick Presets
          </label>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((preset) => {
              const isActive = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isRunning}
                  onClick={() => applyPreset(preset)}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-medium transition disabled:opacity-40 ${
                    isActive
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Target URL */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
            Target URL
          </label>
          <input
            type="url"
            required
            disabled={isRunning}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://localhost:4000/api/mock-target"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 transition focus:border-emerald-500/70 focus:outline-none focus:ring-1 focus:ring-emerald-500/30 disabled:opacity-50"
          />
        </div>

        {/* Method & Timeout */}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
              Method
            </label>
            <select
              disabled={isRunning}
              value={method}
              onChange={(e) => setMethod(e.target.value as HttpMethod)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 font-mono text-xs font-medium text-zinc-100 transition focus:border-emerald-500/70 focus:outline-none disabled:opacity-50"
            >
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
              Timeout (ms)
            </label>
            <input
              type="number"
              min={500}
              max={60000}
              step={500}
              disabled={isRunning}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Math.max(500, Number(e.target.value)))}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 font-mono text-xs text-zinc-100 tabular-nums transition focus:border-emerald-500/70 focus:outline-none disabled:opacity-50"
            />
          </div>
        </div>

        {/* Concurrency */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
              Concurrency
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min={1}
                max={500}
                disabled={isRunning}
                value={concurrency}
                onChange={(e) =>
                  setConcurrency(Math.min(500, Math.max(1, Number(e.target.value) || 1)))
                }
                className="w-16 rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-right font-mono text-xs font-semibold text-emerald-400 tabular-nums focus:border-emerald-500/70 focus:outline-none disabled:opacity-50"
              />
              <span className="text-[11px] text-zinc-500">VUs</span>
            </div>
          </div>
          <input
            type="range"
            min={1}
            max={300}
            disabled={isRunning}
            value={Math.min(300, concurrency)}
            onChange={(e) => setConcurrency(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-emerald-500 disabled:opacity-50"
          />
          <div className="flex justify-between font-mono text-[10px] text-zinc-600">
            <span>1</span>
            <span>50 (degrade)</span>
            <span>150</span>
            <span>300</span>
          </div>
        </div>

        {/* Duration */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
              Duration
            </label>
            <span className="font-mono text-xs font-semibold text-zinc-200 tabular-nums">
              {durationSec}s
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {[10, 20, 30, 60].map((sec) => (
              <button
                key={sec}
                type="button"
                disabled={isRunning}
                onClick={() => setDurationSec(sec)}
                className={`rounded-md border py-1 font-mono text-[11px] transition disabled:opacity-50 ${
                  durationSec === sec
                    ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {sec}s
              </button>
            ))}
          </div>
        </div>

        {/* Load Profile */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
            Load Profile
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            {PROFILES.map(({ id, label, desc, icon: Icon }) => {
              const active = profile === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setProfile(id)}
                  className={`flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition disabled:opacity-50 ${
                    active
                      ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-emerald-400' : 'text-zinc-500'}`} />
                  <span className="text-[11px] font-semibold leading-none">{label}</span>
                  <span className="text-[10px] leading-tight text-zinc-500">{desc}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Auth & Session Quick Inputs */}
        <div className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
            <KeyRound className="h-3 w-3 text-cyan-400" />
            Auth & Session (Merged into Headers)
          </div>
          <div className="space-y-1.5">
            <input
              type="password"
              autoComplete="off"
              disabled={isRunning}
              value={bearerToken}
              onChange={(e) => setBearerToken(e.target.value)}
              placeholder="Bearer token (sets Authorization header)"
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 placeholder-zinc-600 focus:border-cyan-500/60 focus:outline-none disabled:opacity-50"
            />
            <div className="relative">
              <Cookie className="pointer-events-none absolute top-2 left-2.5 h-3 w-3 text-zinc-600" />
              <input
                type="text"
                autoComplete="off"
                disabled={isRunning}
                value={cookieHeader}
                onChange={(e) => setCookieHeader(e.target.value)}
                placeholder="session=abc; theme=dark (Cookie header)"
                className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-1.5 pr-2.5 pl-7 font-mono text-[11px] text-zinc-200 placeholder-zinc-600 focus:border-cyan-500/60 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>
        </div>

        {/* Headers / Body JSON */}
        <div className="flex flex-1 flex-col space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
              <Code2 className="h-3.5 w-3.5" />
              Request Payload
            </span>
            <div className="flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
              <button
                type="button"
                onClick={() => setPayloadTab('headers')}
                className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                  payloadTab === 'headers'
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Headers
              </button>
              <button
                type="button"
                onClick={() => setPayloadTab('body')}
                disabled={!canHaveBody}
                className={`rounded px-2 py-0.5 text-[10px] font-medium transition disabled:opacity-35 ${
                  payloadTab === 'body'
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Body
              </button>
            </div>
          </div>

          {payloadTab === 'headers' ? (
            <textarea
              rows={4}
              disabled={isRunning}
              value={headersJson}
              onChange={(e) => setHeadersJson(e.target.value)}
              spellCheck={false}
              className="w-full flex-1 resize-none rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300 focus:border-emerald-500/70 focus:outline-none disabled:opacity-50"
            />
          ) : (
            <textarea
              rows={4}
              disabled={isRunning || !canHaveBody}
              value={bodyJson}
              onChange={(e) => setBodyJson(e.target.value)}
              spellCheck={false}
              placeholder={canHaveBody ? '{"key": "value"}' : 'Disabled for GET/HEAD requests'}
              className="w-full flex-1 resize-none rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300 focus:border-emerald-500/70 focus:outline-none disabled:opacity-50"
            />
          )}
        </div>

        {validationError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {validationError}
          </div>
        )}

        {/* Primary Action */}
        <button
          type="submit"
          disabled={isSubmitting}
          className={`flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition focus:outline-none disabled:opacity-60 ${
            isRunning
              ? 'bg-rose-600 text-white shadow-lg shadow-rose-950/40 hover:bg-rose-500'
              : 'bg-emerald-500 text-zinc-950 shadow-lg shadow-emerald-950/40 hover:bg-emerald-400'
          }`}
        >
          {isRunning ? (
            <>
              <Square className="h-4 w-4 fill-current" />
              {isSubmitting ? 'Stopping...' : 'Stop Test'}
            </>
          ) : (
            <>
              <Play className="h-4 w-4 fill-current" />
              {isSubmitting ? 'Starting...' : 'Start Load Test'}
            </>
          )}
        </button>
      </form>
    </aside>
  );
}
