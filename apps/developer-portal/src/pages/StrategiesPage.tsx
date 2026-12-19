import { useCallback, useEffect, useRef, useState } from 'react';
import {
  OctagonAlert,
  Pause,
  Play,
  RefreshCw,
  ScrollText,
  Skull,
  X,
} from 'lucide-react';
import { devFetch, formatRelativeTime } from '../lib/api';
import type { StrategyDeploymentDto, StrategyLogDto } from '../types';

export function StrategiesPage() {
  const [deployments, setDeployments] = useState<StrategyDeploymentDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [logsTarget, setLogsTarget] = useState<StrategyDeploymentDto | null>(null);
  const [logs, setLogs] = useState<StrategyLogDto[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  const killDialogRef = useRef<HTMLDialogElement | null>(null);
  const [killingAll, setKillingAll] = useState(false);

  const loadDeployments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await devFetch<StrategyDeploymentDto[]>('/api/v1/strategies/deployments');
      setDeployments(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load strategy deployments');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDeployments();
  }, [loadDeployments]);

  const changeStatus = async (id: string, status: 'RUNNING' | 'PAUSED' | 'KILLED') => {
    setError(null);
    setNotice(null);
    try {
      await devFetch(`/api/v1/strategies/deployments/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(`Deployment updated to ${status}.`);
      await loadDeployments();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Status update failed');
    }
  };

  const openLogs = async (dep: StrategyDeploymentDto) => {
    setLogsTarget(dep);
    setLogsLoading(true);
    try {
      const rows = await devFetch<StrategyLogDto[]>(`/api/v1/strategies/deployments/${dep.id}/logs`);
      setLogs(rows);
    } catch {
      setLogs([]);
    } finally {
      setLogsLoading(false);
    }
  };

  const confirmKillAll = async () => {
    setKillingAll(true);
    setError(null);
    try {
      await devFetch('/api/v1/strategies/deployments/kill-all', { method: 'POST' });
      setNotice('Emergency Kill Switch fired — all RUNNING strategies halted.');
      killDialogRef.current?.close();
      await loadDeployments();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Kill-all request failed');
    } finally {
      setKillingAll(false);
    }
  };

  const runningCount = deployments.filter((d) => d.status === 'RUNNING').length;
  const totalPnl = deployments.reduce((acc, d) => acc + d.total_realized_pnl, 0);

  return (
    <div className="mx-auto max-w-[1180px] space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL · STRATEGY RUNNER
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Deployed Algorithms
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Monitor live bar evaluations, realized PnL, risk caps, and execution logs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDeployments()}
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
          <button
            type="button"
            onClick={() => killDialogRef.current?.showModal()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold"
            style={{
              backgroundColor: 'var(--bg-callout-danger)',
              borderColor: 'var(--border-callout-danger)',
              color: 'var(--text-callout-danger)',
            }}
          >
            <OctagonAlert className="h-3.5 w-3.5" />
            KILL ALL ALGOS
          </button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { label: 'Total Deployments', value: String(deployments.length), color: 'var(--text-primary)' },
          { label: 'Active / Running', value: String(runningCount), color: '#16a34a' },
          {
            label: 'Aggregate Realized PnL',
            value: `${totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(2)}`,
            color: totalPnl >= 0 ? '#16a34a' : '#dc2626',
          },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-2xl border p-5"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {k.label}
            </div>
            <div className="mt-1.5 mono text-2xl font-bold" style={{ color: k.color }}>
              {k.value}
            </div>
          </div>
        ))}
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

      <div
        className="overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        {deployments.length === 0 ? (
          <div className="p-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No strategies deployed yet. Deploy an AST strategy via{' '}
            <span className="inline-code">POST /api/v1/strategies/deployments</span> in the API
            Reference.
          </div>
        ) : (
          <div className="table-wrapper" role="region" aria-label="Deployed algorithms" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {['Strategy', 'Instrument', 'Status', 'Daily PnL', 'Total PnL', 'Win Rate', 'Last Signal', 'Controls'].map((h) => (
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
                {deployments.map((d) => {
                  const wr = d.total_trades > 0 ? (d.winning_trades / d.total_trades) * 100 : 0;
                  return (
                    <tr key={d.id}>
                      <td className="px-4 py-3 font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {d.strategy_name}
                      </td>
                      <td className="px-4 py-3 mono text-[11px]">
                        {d.instrument_key} · {d.timeframe}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className="rounded-md px-2 py-0.5 mono text-[10px] font-bold"
                          style={{
                            backgroundColor:
                              d.status === 'RUNNING'
                                ? 'var(--bg-callout-success)'
                                : d.status === 'PAUSED'
                                ? 'var(--bg-callout-warn)'
                                : 'var(--bg-callout-danger)',
                            color:
                              d.status === 'RUNNING'
                                ? 'var(--text-callout-success)'
                                : d.status === 'PAUSED'
                                ? 'var(--text-callout-warn)'
                                : 'var(--text-callout-danger)',
                          }}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 mono">{d.daily_realized_pnl.toFixed(2)}</td>
                      <td className="px-4 py-3 mono">{d.total_realized_pnl.toFixed(2)}</td>
                      <td className="px-4 py-3 mono">
                        {wr.toFixed(1)}% ({d.winning_trades}/{d.total_trades})
                      </td>
                      <td className="px-4 py-3 mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {d.last_signal_side ? `${d.last_signal_side} · ${formatRelativeTime(d.last_signal_ts)}` : 'None'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          {d.status !== 'RUNNING' && (
                            <button
                              type="button"
                              onClick={() => void changeStatus(d.id, 'RUNNING')}
                              className="rounded-lg border p-1.5"
                              style={{ borderColor: 'var(--border-default)', color: '#16a34a' }}
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {d.status === 'RUNNING' && (
                            <button
                              type="button"
                              onClick={() => void changeStatus(d.id, 'PAUSED')}
                              className="rounded-lg border p-1.5"
                              style={{ borderColor: 'var(--border-default)', color: '#b45309' }}
                            >
                              <Pause className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {d.status !== 'KILLED' && (
                            <button
                              type="button"
                              onClick={() => void changeStatus(d.id, 'KILLED')}
                              className="rounded-lg border p-1.5"
                              style={{ borderColor: 'var(--border-default)', color: '#dc2626' }}
                            >
                              <Skull className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void openLogs(d)}
                            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
                            style={{ borderColor: 'var(--border-default)' }}
                          >
                            <ScrollText className="h-3 w-3" />
                            Logs
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {logsTarget && (
        <div
          className="overflow-hidden rounded-2xl border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--primary)',
          }}
        >
          <div
            className="flex items-center justify-between border-b px-4 py-3"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-subtle)',
            }}
          >
            <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Execution Logs — {logsTarget.strategy_name} ({logsTarget.instrument_key})
            </div>
            <button type="button" onClick={() => setLogsTarget(null)} aria-label="Close logs">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div
            className="max-h-72 overflow-y-auto p-3 mono text-xs"
            style={{ backgroundColor: 'var(--code-bg)', color: 'var(--code-text)' }}
          >
            {logsLoading ? (
              <div>Loading logs...</div>
            ) : logs.length === 0 ? (
              <div style={{ color: 'var(--text-muted)' }}>No execution logs recorded yet.</div>
            ) : (
              logs.map((l) => (
                <div key={l.id} className="flex gap-3 border-b py-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                  <span style={{ color: 'var(--text-faint)' }}>{new Date(l.ts).toLocaleTimeString()}</span>
                  <span className="w-12 font-bold">{l.level}</span>
                  <span>{l.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <dialog
        ref={killDialogRef}
        aria-labelledby="kill-all-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div
          className="overflow-hidden rounded-2xl border shadow-2xl"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-callout-danger)',
          }}
        >
          <div
            className="flex items-center gap-2 border-b px-5 py-3.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <OctagonAlert className="h-4 w-4 text-rose-600" />
            <h1 id="kill-all-title" className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Confirm Emergency Kill Switch
            </h1>
          </div>
          <div className="space-y-4 p-5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <p>
              This immediately marks all <span className="inline-code">RUNNING</span> deployments as{' '}
              <span className="inline-code">KILLED</span> and halts further automated orders.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => killDialogRef.current?.close()}
                className="rounded-xl border px-3.5 py-1.5 font-medium"
                style={{ borderColor: 'var(--border-default)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={killingAll}
                onClick={() => void confirmKillAll()}
                className="rounded-xl bg-rose-600 px-4 py-1.5 font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {killingAll ? 'Halting...' : 'Kill All Algos'}
              </button>
            </div>
          </div>
        </div>
      </dialog>
    </div>
  );
}
