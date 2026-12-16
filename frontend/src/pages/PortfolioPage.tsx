import { useEffect, useMemo, useRef, useState } from 'react';
import { createChart, ColorType, type UTCTimestamp } from 'lightweight-charts';
import { Download, RotateCcw } from 'lucide-react';
import { api } from '../api/client';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type {
  ClosedTrade,
  EquityPoint,
  PerformanceSummary,
  PortfolioGreeksExposure,
} from '../types/api';
import { formatDuration, formatMoney, formatPct } from '../utils/format';
import {
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../utils/segment';

export function PortfolioPage() {
  const { accounts, activeAccountId, setActiveAccountId, instrumentById, refreshAccountState } =
    useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = activeAccount?.currency ?? 'INR';

  const [summary, setSummary] = useState<PerformanceSummary | null>(null);
  const [curve, setCurve] = useState<EquityPoint[]>([]);
  const [trades, setTrades] = useState<ClosedTrade[]>([]);
  const [exposure, setExposure] = useState<PortfolioGreeksExposure | null>(null);
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [segmentFilter, setSegmentFilter] = useState<'ALL' | MarketSegment>('ALL');

  const chartRef = useRef<HTMLDivElement | null>(null);

  const loadAnalytics = async (aid: string) => {
    try {
      const [s, c, t, e] = await Promise.all([
        api.getAnalyticsSummary(aid),
        api.getAnalyticsEquityCurve(aid),
        api.getAnalyticsTrades(aid),
        api.getAnalyticsExposure(aid),
      ]);
      setSummary(s);
      setCurve(c);
      setTrades(t);
      setExposure(e);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (activeAccount?.id) {
      void loadAnalytics(activeAccount.id);
    }
  }, [activeAccount?.id]);

  // Render equity curve chart
  useEffect(() => {
    const el = chartRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#12161F' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#1A202E' },
        horzLines: { color: '#1A202E' },
      },
      rightPriceScale: { borderColor: '#1E2433' },
      timeScale: { borderColor: '#1E2433', timeVisible: true },
      autoSize: true,
    });

    const area = chart.addAreaSeries({
      lineColor: '#089981',
      topColor: 'rgba(8, 153, 129, 0.35)',
      bottomColor: 'rgba(8, 153, 129, 0.02)',
      lineWidth: 2,
    });

    const points = curve.map((pt) => ({
      time: Math.floor(new Date(pt.timestamp).getTime() / 1000) as UTCTimestamp,
      value: pt.equity,
    }));
    if (points.length > 0) {
      area.setData(points);
      chart.timeScale().fitContent();
    }

    return () => {
      chart.remove();
    };
  }, [curve]);

  const filteredTrades = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trades.filter((t) => {
      const symKey = instrumentById[t.symbol_id]?.instrument_key ?? `#${t.symbol_id}`;
      if (segmentFilter !== 'ALL' && getInstrumentSegment(symKey) !== segmentFilter) return false;
      if (q && !symKey.toLowerCase().includes(q)) return false;
      const net = Number(t.net_pnl);
      if (outcomeFilter === 'WIN' && net <= 0) return false;
      if (outcomeFilter === 'LOSS' && net >= 0) return false;
      return true;
    });
  }, [trades, search, outcomeFilter, segmentFilter, instrumentById]);

  const handleReset = async () => {
    if (!activeAccount) return;
    try {
      await api.resetAccount(activeAccount.id);
      pushToast({ title: 'Account Reset', detail: 'Capital restored to initial amount.', tone: 'info' });
      await refreshAccountState();
      await loadAnalytics(activeAccount.id);
    } catch (err) {
      pushToast({
        title: 'Reset Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleExportCsv = () => {
    const header =
      'Symbol,Direction,Qty,Entry,Exit,GrossPnL,FeesTaxes,NetPnL,ReturnPct,HoldingSec,ClosedAt';
    const rows = filteredTrades.map((t) => {
      const sym = instrumentById[t.symbol_id]?.instrument_key ?? t.symbol_id;
      return `${sym},${t.direction},${t.qty},${t.entry_price},${t.exit_price},${t.gross_pnl},${t.fees_and_taxes},${t.net_pnl},${t.return_pct.toFixed(2)},${t.holding_seconds},${t.closed_at}`;
    });
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `erandil-trades-${activeAccount?.mode ?? 'account'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4 bg-[#0B0E14]">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-[#1E2433] bg-[#12161F] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-bold">Portfolio Analytics &amp; FIFO Journal</h1>
          <select
            value={activeAccount?.id ?? ''}
            onChange={(e) => setActiveAccountId(e.target.value)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#EAECEF]"
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.mode} • {a.currency}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#EAECEF] hover:bg-[#171C28]"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void handleReset()}
            className="flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-1.5 text-xs font-medium text-[#F59E0B] hover:bg-[#F59E0B]/20"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Account
          </button>
        </div>
      </div>

      {/* 6 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[11px] text-[#848E9C]">Net Equity</div>
          <div className="mono mt-1 text-base font-bold">
            {summary ? formatMoney(summary.net_equity, currency) : '—'}
          </div>
          <div
            className={`mono mt-0.5 text-[11px] ${
              (summary?.total_roi_pct ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {summary ? `${formatPct(summary.total_roi_pct)} ROI` : '—'}
          </div>
        </div>

        <div className="rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[11px] text-[#848E9C]">Realized / Unrealized</div>
          <div className="mono mt-1 text-sm font-bold text-[#089981]">
            {summary ? formatMoney(summary.realized_pnl, currency) : '—'}
          </div>
          <div className="mono mt-0.5 text-[11px] text-[#848E9C]">
            Unreal: {summary ? formatMoney(summary.unrealized_pnl, currency) : '—'}
          </div>
        </div>

        <div className="rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[11px] text-[#848E9C]">Win Rate</div>
          <div className="mono mt-1 text-base font-bold">
            {summary ? `${summary.win_rate_pct.toFixed(1)}%` : '—'}
          </div>
          <div className="mono mt-0.5 text-[11px] text-[#848E9C]">
            {summary ? `${summary.winning_trades}W / ${summary.losing_trades}L` : '—'}
          </div>
        </div>

        <div className="rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[11px] text-[#848E9C]">Profit Factor</div>
          <div className="mono mt-1 text-base font-bold">
            {summary ? summary.profit_factor.toFixed(2) : '—'}
          </div>
          <div className="mono mt-0.5 text-[11px] text-[#848E9C]">
            Exp: {summary ? formatMoney(summary.expectancy, currency) : '—'}
          </div>
        </div>

        <div className="rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[11px] text-[#848E9C]">Max Drawdown</div>
          <div className="mono mt-1 text-base font-bold text-[#F23645]">
            {summary ? `-${summary.max_drawdown_pct.toFixed(2)}%` : '—'}
          </div>
          <div className="mono mt-0.5 text-[11px] text-[#848E9C]">Peak-to-trough</div>
        </div>

        <div className="rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[11px] text-[#848E9C]">Risk Ratios</div>
          <div className="mono mt-1 text-xs font-semibold">
            Sharpe {summary ? summary.sharpe_ratio.toFixed(2) : '—'}
          </div>
          <div className="mono mt-0.5 text-[11px] text-[#848E9C]">
            Sortino {summary ? summary.sortino_ratio.toFixed(2) : '—'} | Calmar{' '}
            {summary ? summary.calmar_ratio.toFixed(2) : '—'}
          </div>
        </div>
      </div>

      {/* Middle Row: Equity Curve (65%) + Greeks & Exposure (35%) */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.8fr_1fr] gap-4">
        <div className="flex h-72 flex-col rounded border border-[#1E2433] bg-[#12161F] p-3">
          <div className="mb-2 text-xs font-semibold text-[#848E9C]">Equity Curve</div>
          <div ref={chartRef} className="flex-1 min-h-0 w-full" />
        </div>

        <div className="flex h-72 flex-col justify-between rounded border border-[#1E2433] bg-[#12161F] p-3 overflow-y-auto">
          <div>
            <div className="mb-2 text-xs font-semibold text-[#848E9C]">
              Portfolio Greeks &amp; Exposure
            </div>
            <div className="grid grid-cols-4 gap-2">
              {[
                { label: 'Delta', val: exposure?.net_delta ?? 0 },
                { label: 'Gamma', val: exposure?.net_gamma ?? 0 },
                { label: 'Theta', val: exposure?.net_theta ?? 0 },
                { label: 'Vega', val: exposure?.net_vega ?? 0 },
              ].map((g) => (
                <div key={g.label} className="rounded border border-[#1E2433] bg-[#0B0E14] p-2">
                  <div className="text-[10px] text-[#848E9C]">{g.label}</div>
                  <div className="mono mt-0.5 text-xs font-bold">{g.val.toFixed(2)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2 mt-3">
            <div className="text-[11px] font-semibold text-[#848E9C]">By Asset Class</div>
            {exposure?.by_asset_class.map((ac) => {
              const total = Math.max(1, exposure.total_gross_notional);
              const pct = Math.min(100, (ac.gross_notional / total) * 100);
              return (
                <div key={ac.asset_class} className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[#EAECEF]">{ac.asset_class}</span>
                    <span className="mono text-[#848E9C]">
                      {formatMoney(ac.gross_notional, currency)} ({pct.toFixed(0)}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded bg-[#0B0E14] overflow-hidden">
                    <div className="h-full bg-[#3B82F6]" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}

            {exposure && exposure.by_exchange.length > 0 && (
              <div className="pt-2 space-y-1.5">
                <div className="text-[11px] font-semibold text-[#848E9C]">By Exchange</div>
                {exposure.by_exchange.map((ex) => (
                  <div key={ex.exchange} className="flex items-center justify-between text-xs">
                    <span className="text-[#EAECEF]">{ex.exchange}</span>
                    <span className="mono text-[#848E9C]">
                      {formatMoney(ex.gross_notional, currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {(!exposure || exposure.by_asset_class.length === 0) && (
              <div className="text-xs text-[#848E9C]">No open exposure</div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom: FIFO Closed Trade Journal */}
      <div className="rounded border border-[#1E2433] bg-[#12161F]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] px-4 py-2.5">
          <div className="text-xs font-bold">FIFO Closed Trade Journal ({filteredTrades.length})</div>
          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', 'EQUITY', 'FNO', 'CRYPTO'] as const).map((seg) => (
              <button
                key={seg}
                type="button"
                onClick={() => setSegmentFilter(seg)}
                className={`rounded px-2 py-1 text-[11px] font-semibold ${
                  segmentFilter === seg
                    ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                    : 'bg-[#0B0E14] text-[#848E9C]'
                }`}
              >
                {seg === 'ALL' ? 'All Segments' : MARKET_SEGMENT_LABELS[seg]}
              </button>
            ))}
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search symbol..."
              className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#EAECEF] outline-none"
            />
            {(['ALL', 'WIN', 'LOSS'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setOutcomeFilter(f)}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                  outcomeFilter === f
                    ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                    : 'bg-[#0B0E14] text-[#848E9C]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1E2433] text-[11px] text-[#848E9C]">
              <tr>
                <th className="px-3 py-2 font-medium">Symbol</th>
                <th className="px-3 py-2 font-medium">Dir</th>
                <th className="px-3 py-2 font-medium text-right">Qty</th>
                <th className="px-3 py-2 font-medium text-right">Entry</th>
                <th className="px-3 py-2 font-medium text-right">Exit</th>
                <th className="px-3 py-2 font-medium text-right">Gross PnL</th>
                <th className="px-3 py-2 font-medium text-right">Fees</th>
                <th className="px-3 py-2 font-medium text-right">Net PnL</th>
                <th className="px-3 py-2 font-medium text-right">Return</th>
                <th className="px-3 py-2 font-medium text-right">Hold</th>
                <th className="px-3 py-2 font-medium text-right">Closed At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {filteredTrades.map((t, idx) => {
                const sym = instrumentById[t.symbol_id]?.instrument_key ?? `#${t.symbol_id}`;
                const net = Number(t.net_pnl);
                return (
                  <tr key={`${t.closed_at}-${idx}`} className="hover:bg-[#171C28]/60">
                    <td className="px-3 py-2 font-semibold">{sym}</td>
                    <td
                      className={`px-3 py-2 font-bold ${
                        t.direction === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {t.direction}
                    </td>
                    <td className="mono px-3 py-2 text-right">{t.qty}</td>
                    <td className="mono px-3 py-2 text-right">{t.entry_price}</td>
                    <td className="mono px-3 py-2 text-right">{t.exit_price}</td>
                    <td className="mono px-3 py-2 text-right">{formatMoney(t.gross_pnl, currency)}</td>
                    <td className="mono px-3 py-2 text-right text-[#848E9C]">
                      {formatMoney(t.fees_and_taxes, currency)}
                    </td>
                    <td
                      className={`mono px-3 py-2 text-right font-bold ${
                        net >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatMoney(t.net_pnl, currency)}
                    </td>
                    <td
                      className={`mono px-3 py-2 text-right ${
                        t.return_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatPct(t.return_pct)}
                    </td>
                    <td className="mono px-3 py-2 text-right text-[#848E9C]">
                      {formatDuration(t.holding_seconds)}
                    </td>
                    <td className="mono px-3 py-2 text-right text-[#848E9C]">
                      {new Date(t.closed_at).toLocaleString()}
                    </td>
                  </tr>
                );
              })}
              {filteredTrades.length === 0 && (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-[#848E9C]">
                    No closed trades recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
