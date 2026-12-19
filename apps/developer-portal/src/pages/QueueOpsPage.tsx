import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { devFetch, formatRelativeTime } from '../lib/api';
import type { OrderQueueTelemetryResponse } from '../types';

export function QueueOpsPage() {
  const [data, setData] = useState<OrderQueueTelemetryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await devFetch<OrderQueueTelemetryResponse>('/api/v1/orders/queue/telemetry');
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load order queue telemetry');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 8000);
    return () => window.clearInterval(id);
  }, [load]);

  const handleRetry = async (eventId: string) => {
    setError(null);
    setNotice(null);
    try {
      await devFetch(`/api/v1/orders/queue/dlq/${eventId}/retry`, { method: 'POST' });
      setNotice(`Re-queued dead-letter event ${eventId.slice(0, 8)}...`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Retry failed');
    }
  };

  return (
    <div className="mx-auto max-w-[1180px] space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL · EXECUTION QUEUE
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Order Queue &amp; Latency Ops
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Async worker latency percentiles (µs), idempotency keys, and dead-letter order retries.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div
          className="rounded-2xl border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-callout-danger)',
            borderColor: 'var(--border-callout-danger)',
            color: 'var(--text-callout-danger)',
          }}
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          className="rounded-2xl border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-callout-success)',
            borderColor: 'var(--border-callout-success)',
            color: 'var(--text-callout-success)',
          }}
        >
          {notice}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        {[
          { label: 'Queued', value: String(data?.queued_count ?? 0), color: '#b45309' },
          { label: 'Filled', value: String(data?.filled_count ?? 0), color: '#16a34a' },
          { label: 'Rejected', value: String(data?.rejected_count ?? 0), color: '#dc2626' },
          { label: 'p50 Latency', value: data ? `${Math.round(data.p50_latency_us)}µs` : '—', color: 'var(--text-primary)' },
          { label: 'p95 Latency', value: data ? `${Math.round(data.p95_latency_us)}µs` : '—', color: 'var(--text-primary)' },
          { label: 'p99 Latency', value: data ? `${Math.round(data.p99_latency_us)}µs` : '—', color: 'var(--primary)' },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-2xl border p-4"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {k.label}
            </div>
            <div className="mt-1 mono text-xl font-bold" style={{ color: k.color }}>
              {k.value}
            </div>
          </div>
        ))}
      </div>

      <div
        className="overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-subtle)',
          }}
        >
          <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-heading)' }}>
            Recent Queue Events ({data?.recent_events.length ?? 0})
          </span>
          <span className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Auto-refreshes every 8s
          </span>
        </div>

        {!data || data.recent_events.length === 0 ? (
          <div className="p-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No queued order events recorded yet.
          </div>
        ) : (
          <div className="table-wrapper" role="region" aria-label="Order queue events" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {['Idempotency Key', 'Segment', 'Source', 'Status', 'Latency', 'Reject Reason', 'Enqueued', 'Action'].map((h) => (
                    <th
                      key={h}
                      className="border-b px-4 py-2.5 text-[10.5px] font-semibold uppercase tracking-wider"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {data.recent_events.map((ev) => {
                  const canRetry = ev.status === 'REJECTED' || ev.status === 'FAILED' || ev.status === 'DLQ';
                  return (
                    <tr key={ev.id}>
                      <td className="px-4 py-2.5 mono font-medium" style={{ color: 'var(--text-primary)' }}>
                        {ev.idempotency_key}
                      </td>
                      <td className="px-4 py-2.5 mono">{ev.segment}</td>
                      <td className="px-4 py-2.5 mono">{ev.source}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className="rounded-md px-2 py-0.5 mono text-[10px] font-bold"
                          style={{
                            backgroundColor:
                              ev.status === 'FILLED'
                                ? 'var(--bg-callout-success)'
                                : canRetry
                                ? 'var(--bg-callout-danger)'
                                : 'var(--bg-callout-warn)',
                            color:
                              ev.status === 'FILLED'
                                ? 'var(--text-callout-success)'
                                : canRetry
                                ? 'var(--text-callout-danger)'
                                : 'var(--text-callout-warn)',
                          }}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 mono">{ev.latency_us !== null ? `${ev.latency_us}µs` : '—'}</td>
                      <td className="max-w-xs truncate px-4 py-2.5" style={{ color: 'var(--text-callout-danger)' }}>
                        {ev.reject_reason ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 mono" style={{ color: 'var(--text-muted)' }}>
                        {formatRelativeTime(ev.enqueued_at)}
                      </td>
                      <td className="px-4 py-2.5">
                        {canRetry ? (
                          <button
                            type="button"
                            onClick={() => void handleRetry(ev.id)}
                            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold"
                            style={{ borderColor: 'var(--border-default)' }}
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-faint)' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
