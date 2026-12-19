import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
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

  // Logs drawer
  const [logsTarget, setLogsTarget] = useState<StrategyDeploymentDto | null>(null);
  const [logs, setLogs] = useState<StrategyLogDto[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  // Kill-all confirmation modal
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
    <div className="mx-auto max-w-[1380px] space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2736] pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#00C896]">
            <Bot className="h-3.5 w-3.5" />
            StrategyRunner Engine
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#EAECEF]">
            Deployed Algorithms
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Monitor live bar evaluations, realized PnL, risk caps, and execution logs across all
            automated deployments.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDeployments()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 text-xs font-medium text-[#EAECEF] hover:border-[#3B82F6]/60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => killDialogRef.current?.showModal()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#F23645]/60 bg-[#F23645]/15 px-3 py-1.5 text-xs font-bold text-[#F87171] hover:bg-[#F23645]/25"
          >
            <OctagonAlert className="h-3.5 w-3.5" />
            KILL ALL ALGOS
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="dev-card p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8B96A8]">
            Total Deployments
          </div>
          <div className="mt-1 mono text-2xl font-bold text-[#EAECEF]">{deployments.length}</div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8B96A8]">
            Active / Running
          </div>
          <div className="mt-1 mono text-2xl font-bold text-[#00C896]">{runningCount}</div>
        </div>
        <div className="dev-card p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8B96A8]">
            Aggregate Realized PnL
          </div>
          <div
            className={`mt-1 mono text-2xl font-bold ${
              totalPnl >= 0 ? 'text-[#00C896]' : 'text-[#F87171]'
            }`}
          >
            {totalPnl >= 0 ? '+' : ''}
            {totalPnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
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

      {/* Deployments Table */}
      <div className="dev-card overflow-hidden">
        {deployments.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#8B96A8]">
            No strategies deployed yet. Deploy an AST strategy via{' '}
            <span className="mono text-[#EAECEF]">POST /api/v1/strategies/deployments</span> in the
            API Explorer or from the Erandil terminal backtester.
          </div>
        ) : (
          <div className="table-wrapper" role="region" aria-label="Deployed algorithms" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2736] bg-[#0A0F17] text-[10.5px] uppercase tracking-wider text-[#8B96A8]">
                  <th className="px-4 py-3">Strategy</th>
                  <th className="px-3 py-3">Instrument</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Daily PnL</th>
                  <th className="px-3 py-3">Total PnL</th>
                  <th className="px-3 py-3">Win Rate</th>
                  <th className="px-3 py-3">Last Signal</th>
                  <th className="px-4 py-3 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2736]">
                {deployments.map((d) => {
                  const wr = d.total_trades > 0 ? (d.winning_trades / d.total_trades) * 100 : 0;
                  const statusTone =
                    d.status === 'RUNNING'
                      ? 'bg-[#00C896]/15 text-[#00C896]'
                      : d.status === 'PAUSED'
                      ? 'bg-[#F5B700]/15 text-[#F5B700]'
                      : 'bg-[#F23645]/15 text-[#F87171]';
                  return (
                    <tr key={d.id} className="bg-[#0E131B] hover:bg-[#111824]">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[#EAECEF]">{d.strategy_name}</div>
                        <div className="mono text-[10.5px] text-[#8B96A8]">
                          {d.mode} · MaxLoss {d.max_daily_loss.toLocaleString()}
                        </div>
                      </td>
                      <td className="px-3 py-3 mono text-[11px] text-[#EAECEF]">
                        <div>{d.instrument_key}</div>
                        <div className="text-[10px] text-[#8B96A8]">
                          {d.segment} · {d.timeframe}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`rounded px-2 py-0.5 mono text-[10px] font-bold ${statusTone}`}>
                          {d.status}
                        </span>
                      </td>
                      <td
                        className={`px-3 py-3 mono text-[11px] ${
                          d.daily_realized_pnl >= 0 ? 'text-[#00C896]' : 'text-[#F87171]'
                        }`}
                      >
                        {d.daily_realized_pnl >= 0 ? '+' : ''}
                        {d.daily_realized_pnl.toFixed(2)}
                      </td>
                      <td
                        className={`px-3 py-3 mono text-[11px] ${
                          d.total_realized_pnl >= 0 ? 'text-[#00C896]' : 'text-[#F87171]'
                        }`}
                      >
                        {d.total_realized_pnl >= 0 ? '+' : ''}
                        {d.total_realized_pnl.toFixed(2)}
                      </td>
                      <td className="px-3 py-3 mono text-[11px] text-[#EAECEF]">
                        {wr.toFixed(1)}% ({d.winning_trades}/{d.total_trades})
                      </td>
                      <td className="px-3 py-3 mono text-[10.5px] text-[#8B96A8]">
                        {d.last_signal_side ? (
                          <span>
                            {d.last_signal_side} · {formatRelativeTime(d.last_signal_ts)}
                          </span>
                        ) : (
                          'None'
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          {d.status !== 'RUNNING' && (
                            <button
                              type="button"
                              title="Start / Resume"
                              onClick={() => void changeStatus(d.id, 'RUNNING')}
                              className="rounded border border-[#1E2736] bg-[#141B26] p-1.5 text-[#00C896] hover:border-[#00C896]/50"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {d.status === 'RUNNING' && (
                            <button
                              type="button"
                              title="Pause"
                              onClick={() => void changeStatus(d.id, 'PAUSED')}
                              className="rounded border border-[#1E2736] bg-[#141B26] p-1.5 text-[#F5B700] hover:border-[#F5B700]/50"
                            >
                              <Pause className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {d.status !== 'KILLED' && (
                            <button
                              type="button"
                              title="Kill"
                              onClick={() => void changeStatus(d.id, 'KILLED')}
                              className="rounded border border-[#1E2736] bg-[#141B26] p-1.5 text-[#F87171] hover:border-[#F23645]/50"
                            >
                              <Skull className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            title="View execution logs"
                            onClick={() => void openLogs(d)}
                            className="inline-flex items-center gap-1 rounded border border-[#1E2736] bg-[#141B26] px-2 py-1 text-[10.5px] text-[#EAECEF] hover:border-[#3B82F6]/60"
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

      {/* Execution Logs Panel */}
      {logsTarget && (
        <div className="dev-card overflow-hidden border-[#3B82F6]/40">
          <div className="flex items-center justify-between border-b border-[#1E2736] bg-[#0A0F17] px-4 py-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#EAECEF]">
              <ScrollText className="h-4 w-4 text-[#3B82F6]" />
              Execution Logs — {logsTarget.strategy_name} ({logsTarget.instrument_key})
            </div>
            <button
              type="button"
              onClick={() => setLogsTarget(null)}
              aria-label="Close logs"
              className="rounded p-1 text-[#8B96A8] hover:bg-[#141B26] hover:text-[#EAECEF]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="max-h-72 overflow-y-auto bg-[#080B10] p-3 mono text-[11px]">
            {logsLoading ? (
              <div className="text-[#8B96A8]">Loading logs...</div>
            ) : logs.length === 0 ? (
              <div className="text-[#8B96A8]">No execution logs recorded for this deployment.</div>
            ) : (
              <div className="space-y-1.5">
                {logs.map((l) => (
                  <div key={l.id} className="flex gap-3 border-b border-[#141B26] pb-1.5">
                    <span className="shrink-0 text-[#5D687B]">{new Date(l.ts).toLocaleTimeString()}</span>
                    <span
                      className={`w-12 shrink-0 font-bold ${
                        l.level === 'ERROR'
                          ? 'text-[#F87171]'
                          : l.level === 'WARN'
                          ? 'text-[#F5B700]'
                          : 'text-[#00C896]'
                      }`}
                    >
                      {l.level}
                    </span>
                    <span className="text-[#D6DCE5]">{l.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Emergency Kill All Dialog */}
      <dialog
        ref={killDialogRef}
        aria-labelledby="kill-all-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="overflow-hidden rounded-xl border border-[#F23645]/50 bg-[#0E131B] shadow-2xl">
          <div className="flex items-center gap-2 border-b border-[#1E2736] px-5 py-3.5">
            <OctagonAlert className="h-4 w-4 text-[#F87171]" />
            <h1 id="kill-all-title" className="text-sm font-bold text-[#EAECEF]">
              Confirm Emergency Kill Switch
            </h1>
          </div>
          <div className="space-y-4 p-5 text-xs text-[#8B96A8]">
            <p>
              This immediately marks all <span className="mono text-[#EAECEF]">RUNNING</span>{' '}
              strategy deployments as <span className="mono text-[#F87171]">KILLED</span> and stops
              further automated order generation.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => killDialogRef.current?.close()}
                className="rounded-md border border-[#1E2736] px-3.5 py-1.5 text-[#EAECEF] hover:bg-[#141B26]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={killingAll}
                onClick={() => void confirmKillAll()}
                className="rounded-md bg-[#F23645] px-4 py-1.5 font-bold text-white hover:bg-[#DC2626] disabled:opacity-50"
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
