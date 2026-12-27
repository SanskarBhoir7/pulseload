import type { IncomingMessage, ServerResponse } from 'node:http';

let inFlight = 0;

function parseBoundedNumber(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * Built-in demo target route:
 *   /api/mock-target?latencyMs=50&errorRate=0.05&degradeAt=50
 *
 * Simulates realistic latency jitter, nonlinear queueing degradation once
 * concurrent in-flight requests exceed `degradeAt`, and occasional errors.
 */
export function handleMockTarget(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const baseLatencyMs = parseBoundedNumber(url.searchParams.get('latencyMs'), 50, 0, 5000);
  const baseErrorRate = parseBoundedNumber(url.searchParams.get('errorRate'), 0.05, 0, 1);
  const degradeAt = parseBoundedNumber(url.searchParams.get('degradeAt'), 50, 1, 10000);

  inFlight += 1;
  const currentInFlight = inFlight;

  let finished = false;
  let timer: NodeJS.Timeout | null = null;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    inFlight = Math.max(0, inFlight - 1);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  req.on('close', cleanup);

  // Add subtle ±20% jitter around base latency
  const jitterFactor = 0.8 + Math.random() * 0.4;
  let delayMs = baseLatencyMs * jitterFactor;

  // Apply realistic saturation degradation above `degradeAt` concurrent requests
  let overloadRatio = 0;
  if (currentInFlight > degradeAt) {
    overloadRatio = (currentInFlight - degradeAt) / degradeAt;
    // Queueing curve: linear + quadratic penalty
    delayMs += baseLatencyMs * (overloadRatio * 1.8 + overloadRatio * overloadRatio * 2.2);
    // Occasional long tail spike under overload
    if (Math.random() < Math.min(0.25, overloadRatio * 0.15)) {
      delayMs += baseLatencyMs * (2 + Math.random() * 3);
    }
  }

  delayMs = Math.min(5000, Math.max(1, Math.round(delayMs)));

  // Error probability increases gradually once overloaded
  const effectiveErrorRate = Math.min(0.9, baseErrorRate + overloadRatio * 0.08);

  timer = setTimeout(() => {
    if (finished || res.writableEnded) return;
    cleanup();

    const roll = Math.random();
    if (roll < effectiveErrorRate) {
      const errorCodes = overloadRatio > 0.5 ? [503, 500, 429] : [500, 502, 429, 400];
      const status = errorCodes[Math.floor(Math.random() * errorCodes.length)];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: false,
          status,
          error: status === 429 ? 'Rate limit exceeded' : 'Simulated downstream failure',
          inFlight: currentInFlight,
          delayMs,
        })
      );
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        inFlight: currentInFlight,
        degraded: currentInFlight > degradeAt,
        delayMs,
        timestamp: Date.now(),
      })
    );
  }, delayMs);
}
