import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { LoadTestRunner } from './engine/runner.js';
import type {
  HttpMethod,
  LoadProfile,
  RunSummary,
  TestConfig,
  TestRunState,
  WsMessage,
} from './engine/types.js';
import { handleMockTarget } from './mockTarget.js';
import { areLocalTargetsAllowed, validateTargetSafety } from './ssrfGuard.js';

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

const MAX_VUS = Math.max(1, Math.floor(Number(process.env.MAX_VUS ?? 1000)) || 1000);
const MAX_DURATION_SEC = Math.max(
  1,
  Math.floor(Number(process.env.MAX_DURATION_SEC ?? 600)) || 600
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST_DIR = path.resolve(__dirname, '../../client/dist');
const HAS_CLIENT_DIST = fs.existsSync(path.join(CLIENT_DIST_DIR, 'index.html'));

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const VALID_METHODS = new Set<HttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);
const VALID_PROFILES = new Set<LoadProfile>(['constant', 'ramp-up', 'spike']);

let activeRunner: LoadTestRunner | null = null;
let startLock = false;
let shuttingDown = false;
let currentState: TestRunState = 'idle';
let lastConfig: TestConfig | undefined;
let lastSummary: RunSummary | null = null;

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function validateConfig(raw: unknown): { config?: TestConfig; error?: string } {
  if (!raw || typeof raw !== 'object') {
    return { error: 'Request body must be a JSON object.' };
  }
  const input = raw as Record<string, unknown>;

  if (typeof input.url !== 'string' || !input.url.trim()) {
    return { error: 'A valid target URL is required.' };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url.trim());
  } catch {
    return { error: 'Target URL is not a valid absolute URL.' };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { error: 'Only http:// and https:// URLs are supported.' };
  }

  const method = String(input.method ?? 'GET').toUpperCase() as HttpMethod;
  if (!VALID_METHODS.has(method)) {
    return { error: `Unsupported HTTP method: ${method}` };
  }

  const profile = String(input.profile ?? 'constant') as LoadProfile;
  if (!VALID_PROFILES.has(profile)) {
    return { error: `Unsupported load profile: ${profile}` };
  }

  const concurrency = Math.floor(Number(input.concurrency ?? 10));
  if (!Number.isFinite(concurrency) || concurrency < 1 || concurrency > MAX_VUS) {
    return { error: `Concurrency must be between 1 and ${MAX_VUS}.` };
  }

  const durationSec = Math.floor(Number(input.durationSec ?? 15));
  if (!Number.isFinite(durationSec) || durationSec < 1 || durationSec > MAX_DURATION_SEC) {
    return { error: `Duration must be between 1 and ${MAX_DURATION_SEC} seconds.` };
  }

  const timeoutMs =
    input.timeoutMs !== undefined ? Math.floor(Number(input.timeoutMs)) : 10000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
    return { error: 'Timeout must be between 100 and 60000 ms.' };
  }

  let headers: Record<string, string> | undefined;
  if (input.headers !== undefined && input.headers !== null) {
    if (typeof input.headers !== 'object' || Array.isArray(input.headers)) {
      return { error: 'Headers must be a JSON object of string key/value pairs.' };
    }
    headers = {};
    for (const [k, v] of Object.entries(input.headers as Record<string, unknown>)) {
      headers[k] = String(v);
    }
  }

  let body: string | undefined;
  if (input.body !== undefined && input.body !== null) {
    body = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
  }

  return {
    config: {
      url: parsedUrl.toString(),
      method,
      headers,
      body,
      concurrency,
      durationSec,
      profile,
      timeoutMs,
    },
  };
}

function serveStaticSpa(pathname: string, res: ServerResponse): boolean {
  if (!HAS_CLIENT_DIST) return false;

  const decoded = decodeURIComponent(pathname);
  const safePath = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.join(CLIENT_DIST_DIR, safePath === '/' ? 'index.html' : safePath);

  if (!filePath.startsWith(CLIENT_DIST_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return true;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for client routes (skip obvious API/asset misses)
    if (path.extname(safePath)) {
      return false;
    }
    filePath = path.join(CLIENT_DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const host = req.headers.host ?? `localhost:${PORT}`;
  const url = new URL(req.url ?? '/', `http://${host}`);

  // Health check
  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, {
      status: 'ok',
      env: IS_PROD ? 'production' : 'development',
      uptimeSec: Math.round(process.uptime()),
      state: currentState,
      activeTest: activeRunner !== null && activeRunner.isRunning(),
      runId: activeRunner?.runId ?? null,
      allowLocalTargets: areLocalTargetsAllowed(),
      limits: {
        maxVus: MAX_VUS,
        maxDurationSec: MAX_DURATION_SEC,
      },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // Built-in mock target (supports GET, POST, PUT, PATCH, DELETE)
  if (url.pathname === '/api/mock-target') {
    handleMockTarget(req, res, url);
    return;
  }

  // Start load test (guarded by single-active-run lock)
  if (req.method === 'POST' && url.pathname === '/api/test/start') {
    if (shuttingDown) {
      sendJson(res, 503, { error: 'Server is shutting down.' });
      return;
    }

    if (startLock || (activeRunner && activeRunner.isRunning())) {
      sendJson(res, 409, {
        error: 'A load test is already running. Stop it before starting a new one.',
        runId: activeRunner?.runId ?? null,
      });
      return;
    }

    startLock = true;
    try {
      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON request body.' });
        return;
      }

      const { config, error } = validateConfig(rawBody);
      if (error || !config) {
        sendJson(res, 400, { error: error ?? 'Invalid configuration.' });
        return;
      }

      const ssrfError = await validateTargetSafety(new URL(config.url));
      if (ssrfError) {
        sendJson(res, 403, { error: ssrfError });
        return;
      }

      lastConfig = config;
      lastSummary = null;
      currentState = 'running';

      const runner = new LoadTestRunner(config, {
        onTick(snapshot) {
          broadcast(snapshot);
        },
        onComplete(summary) {
          lastSummary = summary;
          currentState = summary.stoppedEarly ? 'stopped' : 'completed';
          if (activeRunner?.runId === summary.runId) {
            activeRunner = null;
          }
          broadcast({ type: 'complete', summary });
          broadcast({
            type: 'status',
            state: currentState,
            runId: summary.runId,
            config: summary.config,
          });
        },
      });

      activeRunner = runner;
      broadcast({
        type: 'status',
        state: 'running',
        runId: runner.runId,
        config,
      });

      // Launch asynchronously without blocking the HTTP response
      void runner.start().catch((err) => {
        console.error('Load runner error:', err);
        broadcast({
          type: 'error',
          message: err instanceof Error ? err.message : 'Load test runner failed.',
        });
      });

      sendJson(res, 200, {
        status: 'started',
        runId: runner.runId,
        config,
      });
    } finally {
      startLock = false;
    }
    return;
  }

  // Stop active load test
  if (req.method === 'POST' && url.pathname === '/api/test/stop') {
    if (!activeRunner) {
      sendJson(res, 200, { stopped: false, message: 'No active load test running.' });
      return;
    }
    const runId = activeRunner.runId;
    await activeRunner.stop();
    sendJson(res, 200, { stopped: true, runId });
    return;
  }

  // Serve built client/dist in production (or whenever present) with SPA fallback
  if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
    if (serveStaticSpa(url.pathname, res)) {
      return;
    }
  }

  sendJson(res, 404, { error: 'Not found' });
});

const wss = new WebSocketServer({ server });

function broadcast(message: WsMessage): void {
  const serialized = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

wss.on('connection', (socket) => {
  const initialStatus: WsMessage = {
    type: 'status',
    state: currentState,
    runId: activeRunner?.runId ?? lastSummary?.runId,
    config: lastConfig,
  };
  socket.send(JSON.stringify(initialStatus));

  if (lastSummary && (currentState === 'completed' || currentState === 'stopped')) {
    socket.send(JSON.stringify({ type: 'complete', summary: lastSummary }));
  }
});

async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}. Draining active load test and closing server...`);

  try {
    if (activeRunner) {
      await Promise.race([
        activeRunner.stop(),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
  } catch (err) {
    console.error('Error while stopping active runner:', err);
  }

  for (const client of wss.clients) {
    client.terminate();
  }
  wss.close();

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    setTimeout(resolve, 2000);
  });

  process.exit(0);
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));

server.listen(PORT, HOST, () => {
  console.log(`⚡ PulseLoad server listening on http://${HOST}:${PORT}`);
  console.log(`   Mode:             ${IS_PROD ? 'production' : 'development'}`);
  console.log(`   Client dist:      ${HAS_CLIENT_DIST ? CLIENT_DIST_DIR : 'not built (API-only)'}`);
  console.log(`   Limits:           MAX_VUS=${MAX_VUS}, MAX_DURATION_SEC=${MAX_DURATION_SEC}s`);
  console.log(`   Local targets:    ${areLocalTargetsAllowed() ? 'allowed' : 'blocked'}`);
  console.log(`   WebSocket stream: ws://${HOST}:${PORT}/ws`);
});
