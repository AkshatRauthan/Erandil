import { useCallback, useEffect, useState } from 'react';
import { Activity, Layers, RefreshCw, RotateCcw } from 'lucide-react';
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
    <div className="mx-auto max-w-[1380px] space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2736] pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#3B82F6]">
            <Layers className="h-3.5 w-3.5" />
            Execution Queue &amp; DLQ
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#EAECEF]">
            Order Queue &amp; Latency Ops
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Inspect asynchronous execution worker latency percentiles (µs), idempotency keys, and
            retry rejected dead-letter orders.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 text-xs font-medium text-[#EAECEF] hover:border-[#3B82F6]/60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-[#F23645]/40 bg-[#F23645]/10 px-4 py-2.5 text-xs text-[#F87171]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-[#00C896]/40 bg-[#00C896]/10 px-4 py-2.5 text-xs text-[#00C896]">
          {notice}
        </div>
      )}

      {/* Volume + Latency KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div className="dev-card p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B96A8]">Queued</div>
          <div className="mt-1 mono text-2xl font-bold text-[#F5B700]">
            {data?.queued_count ?? 0}
          </div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B96A8]">Filled</div>
          <div className="mt-1 mono text-2xl font-bold text-[#00C896]">
            {data?.filled_count ?? 0}
          </div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B96A8]">Rejected</div>
          <div className="mt-1 mono text-2xl font-bold text-[#F87171]">
            {data?.rejected_count ?? 0}
          </div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B96A8]">p50 Latency</div>
          <div className="mt-1 mono text-2xl font-bold text-[#EAECEF]">
            {data ? `${Math.round(data.p50_latency_us)}µs` : '—'}
          </div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B96A8]">p95 Latency</div>
          <div className="mt-1 mono text-2xl font-bold text-[#EAECEF]">
            {data ? `${Math.round(data.p95_latency_us)}µs` : '—'}
          </div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B96A8]">p99 Latency</div>
          <div className="mt-1 mono text-2xl font-bold text-[#3B82F6]">
            {data ? `${Math.round(data.p99_latency_us)}µs` : '—'}
          </div>
        </div>
      </div>

      {/* Recent Queue Events Table */}
      <div className="dev-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#1E2736] bg-[#0A0F17] px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8B96A8]">
            <Activity className="h-3.5 w-3.5 text-[#3B82F6]" />
            Recent Queue Events ({data?.recent_events.length ?? 0})
          </div>
          <span className="mono text-[10.5px] text-[#5D687B]">Auto-refreshes every 8s</span>
        </div>

        {!data || data.recent_events.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#8B96A8]">
            No queued order events recorded yet. Trigger an order via the TradingView bridge or API
            Explorer to populate latency metrics.
          </div>
        ) : (
          <div className="table-wrapper" role="region" aria-label="Order queue events" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2736] bg-[#0A0F17] text-[10.5px] uppercase tracking-wider text-[#8B96A8]">
                  <th className="px-4 py-2.5">Idempotency Key</th>
                  <th className="px-3 py-2.5">Segment</th>
                  <th className="px-3 py-2.5">Source</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Latency</th>
                  <th className="px-3 py-2.5">Reject Reason</th>
                  <th className="px-3 py-2.5">Enqueued</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2736]">
                {data.recent_events.map((ev) => {
                  const statusClass =
                    ev.status === 'FILLED'
                      ? 'bg-[#00C896]/15 text-[#00C896]'
                      : ev.status === 'REJECTED' || ev.status === 'FAILED'
                      ? 'bg-[#F23645]/15 text-[#F87171]'
                      : 'bg-[#F5B700]/15 text-[#F5B700]';
                  const canRetry = ev.status === 'REJECTED' || ev.status === 'FAILED' || ev.status === 'DLQ';
                  return (
                    <tr key={ev.id} className="bg-[#0E131B] hover:bg-[#111824]">
                      <td className="px-4 py-2.5 mono text-[11px] text-[#EAECEF]">
                        {ev.idempotency_key}
                      </td>
                      <td className="px-3 py-2.5 mono text-[11px] text-[#8B96A8]">{ev.segment}</td>
                      <td className="px-3 py-2.5 mono text-[11px] text-[#94A3B8]">{ev.source}</td>
                      <td className="px-3 py-2.5">
                        <span className={`rounded px-1.5 py-0.5 mono text-[10px] font-bold ${statusClass}`}>
                          {ev.status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 mono text-[11px] text-[#EAECEF]">
                        {ev.latency_us !== null ? `${ev.latency_us}µs` : '—'}
                      </td>
                      <td className="max-w-xs truncate px-3 py-2.5 text-[11px] text-[#F87171]">
                        {ev.reject_reason ?? '—'}
                      </td>
                      <td className="px-3 py-2.5 mono text-[11px] text-[#8B96A8]">
                        {formatRelativeTime(ev.enqueued_at)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {canRetry ? (
                          <button
                            type="button"
                            onClick={() => void handleRetry(ev.id)}
                            className="inline-flex items-center gap-1 rounded border border-[#F5B700]/40 bg-[#F5B700]/10 px-2 py-1 text-[10.5px] font-semibold text-[#F5B700] hover:bg-[#F5B700]/20"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry
                          </button>
                        ) : (
                          <span className="text-[#4B5668]">—</span>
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
