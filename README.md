# PulseLoad

A real-time HTTP API load tester and bottleneck visualizer built with **Node.js**, **TypeScript**, **`undici`**, **WebSockets (`ws`)**, **React**, **Vite**, **Tailwind CSS**, and **Recharts**.

---

## Live Demo

- **URL:** https://pulseload.onrender.com

> **Note:** The hosted demo runs on Render's **free Docker tier** and may take **~1 minute to wake up** after a period of inactivity. Public demo limits are enforced (`MAX_VUS=50`, `MAX_DURATION_SEC=20s`, and `ALLOW_LOCAL_TARGETS=false`).

---

## Architecture

```text
pulseload/
├── server/
│   ├── src/
│   │   ├── index.ts              # HTTP control API + WebSocket stream (port 4000)
│   │   ├── ssrfGuard.ts          # SSRF protection behind ALLOW_LOCAL_TARGETS
│   │   ├── mockTarget.ts         # Built-in target simulating jitter, degradation & errors
│   │   └── engine/
│   │       ├── runner.ts         # undici keep-alive worker pool & load profiles
│   │       ├── metrics.ts        # Circular sliding window + Algorithm R reservoir
│   │       └── types.ts          # Shared config, tick, summary & WS payload types
│   └── package.json
└── client/
    ├── src/
    │   ├── components/
    │   │   ├── ConfigPanel.tsx   # URL, auth/cookie inputs, presets, JSON editors
    │   │   ├── LiveCharts.tsx    # Latency percentiles + RPS/errors + baseline overlay
    │   │   ├── StatusBreakdown.tsx # Grouped buckets + exact HTTP codes (429 highlight)
    │   │   └── RunSummary.tsx    # Bottleneck insights, baseline delta table, exports
    │   ├── hooks/useLoadTest.ts  # Auto-reconnecting WS stream & start/stop actions
    │   └── App.tsx
    └── package.json
```

### Key Engineering Decisions

- **High-concurrency engine (`undici` keep-alive pool):** Executes `constant`, `ramp-up`, and `spike` load profiles using a tuned `undici.Agent` pool with `performance.now()` timing, response body draining for clean socket reuse, per-request `AbortSignal.timeout`, and clean `AbortController` cancellation.
- **Header preservation & immutability:** User `config` and `headers` are deep-cloned once per run; `Authorization` and `Cookie` headers are normalized and passed as a fresh shallow clone on every `undici.request()` call so session/auth headers survive keep-alive reuse without mutating caller state.
- **Streaming observability (500ms WebSocket ticks):** Broadcasts `status`, `tick`, and `complete` payloads over `ws://localhost:4000/ws`, keeping the dashboard responsive without HTTP polling.
- **Hybrid percentile estimator:** Combines a fixed circular buffer (rolling `p50`/`p95`/`p99` for live charts) with **Algorithm R reservoir sampling** (`10,000` samples) for bounded-memory, full-run summary percentiles.
- **Exact HTTP status & `429` tracking:** Tracks both grouped buckets (`2xx`, `3xx`, `4xx`, `5xx`, `timeout`, `networkError`) and exact per-code counts (`statusCodeCounts`), highlighting `429 Rate Limit` responses in `StatusBreakdown` and exporting them in reports.
- **0.5s-bucketed baseline comparison:** Pins any run (`summary` + `ticks`) to `localStorage` (`pulseload:baseline`), aligns dashed baseline `p95`/`p99` overlays by rounded `0.5s` `elapsedMs` bucket (preventing drift across mismatched durations or early aborts), and renders a delta `%` table.
- **RFC-4180 CSV & Markdown exports:** Exports tick-by-tick metrics with full RFC-4180 escaping (`\r\n` endings, quote escaping) plus `status_429`, alongside a Markdown report containing headline metrics, exact status codes, baseline deltas, and automated bottleneck insights.
- **SSRF guardrail (`ALLOW_LOCAL_TARGETS`):** Defaults to `true` in local dev. When set to `false`, blocks `localhost`, `*.localhost`, `*.local`, `metadata.google.internal`, loopback (`127.0.0.0/8`, `::1`, `0.0.0.0/8`), RFC1918 private ranges (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64/10`), link-local/metadata (`169.254/16`, `fe80::/10`, `fc00::/7`), DNS records resolving to blocked IPs, and **IPv4-mapped IPv6 addresses in both dotted-quad (`::ffff:127.0.0.1`) and URL-canonical hex (`::ffff:7f00:1`) form**.

---

## Quick Start

Install dependencies from `pulseload/`:

```bash
npm install
```

Run server and client in two terminals:

```bash
# Terminal 1 — HTTP API + WebSocket server (http://localhost:4000)
npm run dev:server

# Terminal 2 — React + Vite dashboard (http://localhost:5173)
npm run dev:client
```

Production build & type-check:

```bash
npm run typecheck --workspace=server
npm run build
```

Disable local/private targets when exposing the server outside local dev:

```bash
# PowerShell
$env:ALLOW_LOCAL_TARGETS="false"; npm run start --workspace=server
```

---

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Server uptime, active test state, and `runId` |
| `POST` | `/api/test/start` | Validate config (incl. SSRF check) and start a load test |
| `POST` | `/api/test/stop` | Cleanly abort the active load test via `AbortController` |
| `*` | `/api/mock-target` | Demo target (`?latencyMs=50&errorRate=0.05&degradeAt=50`) |
| `WS` | `/ws` | Streams `status`, `tick` (every 500ms), and `complete` payloads |

---

## Benchmark Reference

Observed on a **10s `spike` profile** run against `/api/mock-target`:

| Metric | Value |
| --- | --- |
| Total Requests | `5,321` |
| Average RPS | `527.93 RPS` |
| Peak RPS | `871.65 RPS` |
| Latency `p50` | `64.8 ms` |
| Latency `p95` | `264.47 ms` |
| Latency `p99` | `450.23 ms` |
| Error Rate | `7.33%` |

> **Note:** Live chart `p50`/`p95`/`p99` ticks are **rolling** metrics computed over the recent sliding window, while post-run summary percentiles are estimated from a bounded **Algorithm R reservoir** (`10,000` samples) across the entire run.

---

## Security Note

- **Do not paste production bearer tokens, API keys, or session cookies** into screenshots, shared Markdown/CSV exports, or pinned baselines in shared environments.
- When running PulseLoad outside a trusted local machine, set `ALLOW_LOCAL_TARGETS=false` to enforce SSRF protection against loopback, private, link-local, and cloud metadata endpoints.
