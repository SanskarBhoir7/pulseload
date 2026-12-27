import { useCallback, useEffect, useRef, useState } from 'react';
import type { MetricSnapshot, RunSummary, TestConfig, TestRunState, WsMessage } from '../types';

function getWsUrl(): string {
  const custom = import.meta.env.VITE_WS_URL;
  if (custom) return custom;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Same-origin /ws works for both Vite dev proxy and single-container production
  return `${proto}//${window.location.host}/ws`;
}

export interface UseLoadTestResult {
  wsConnected: boolean;
  status: TestRunState;
  ticks: MetricSnapshot[];
  latestTick: MetricSnapshot | null;
  summary: RunSummary | null;
  error: string | null;
  isSubmitting: boolean;
  startTest: (config: TestConfig) => Promise<void>;
  stopTest: () => Promise<void>;
  clearError: () => void;
}

const MAX_TICKS = 360;

export function useLoadTest(): UseLoadTestResult {
  const [wsConnected, setWsConnected] = useState(false);
  const [status, setStatus] = useState<TestRunState>('idle');
  const [ticks, setTicks] = useState<MetricSnapshot[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  useEffect(() => {
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const ws = new WebSocket(getWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (!unmounted) {
          setWsConnected(true);
        }
      };

      ws.onclose = () => {
        if (!unmounted) {
          setWsConnected(false);
          reconnectTimerRef.current = window.setTimeout(connect, 1500);
        }
      };

      ws.onerror = () => {
        ws.close();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as WsMessage;
          if (msg.type === 'status') {
            setStatus(msg.state);
            if (msg.state === 'running' && msg.runId && msg.runId !== activeRunIdRef.current) {
              activeRunIdRef.current = msg.runId;
              setTicks([]);
              setSummary(null);
            }
          } else if (msg.type === 'tick') {
            if (msg.runId !== activeRunIdRef.current) {
              activeRunIdRef.current = msg.runId;
              setTicks([msg]);
            } else {
              setTicks((prev) => {
                const next = [...prev, msg];
                return next.length > MAX_TICKS ? next.slice(next.length - MAX_TICKS) : next;
              });
            }
            setStatus('running');
          } else if (msg.type === 'complete') {
            setSummary(msg.summary);
            setStatus(msg.summary.stoppedEarly ? 'stopped' : 'completed');
          } else if (msg.type === 'error') {
            setError(msg.message);
          }
        } catch {
          // Ignore malformed WS payloads
        }
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
  }, []);

  const startTest = useCallback(async (config: TestConfig) => {
    setError(null);
    setIsSubmitting(true);
    setTicks([]);
    setSummary(null);

    try {
      const apiBase = import.meta.env.VITE_API_BASE ?? '';
      const res = await fetch(`${apiBase}/api/test/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? `Failed to start test (${res.status})`);
      }
      activeRunIdRef.current = data.runId;
      setStatus('running');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start load test.');
    } finally {
      setIsSubmitting(false);
    }
  }, []);

  const stopTest = useCallback(async () => {
    setError(null);
    setIsSubmitting(true);
    try {
      const apiBase = import.meta.env.VITE_API_BASE ?? '';
      const res = await fetch(`${apiBase}/api/test/stop`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? `Failed to stop test (${res.status})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to stop load test.');
    } finally {
      setIsSubmitting(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const latestTick = ticks.length > 0 ? ticks[ticks.length - 1] : null;

  return {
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
  };
}
