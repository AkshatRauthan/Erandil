import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, Download, RotateCcw, Search, ShieldCheck } from 'lucide-react';
import { CopilotDrawer } from '../components/copilot/CopilotDrawer';
import { api } from '../api/client';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { ClosedTrade } from '../types/api';
import type {
  AdvancedEquityCurveResponse,
  QuantAttributionResponse,
  QuantSummaryResponse,
} from '../types/portfolio';
import { formatMoney, formatPrice } from '../utils/format';
import { getInstrumentSegment, MARKET_SEGMENT_LABELS } from '../utils/segment';
import { QuantStrip } from '../components/portfolio/QuantStrip';
import { QuantEquityChart } from '../components/portfolio/QuantEquityChart';
import { QuantAttributionSuite } from '../components/portfolio/QuantAttributionSuite';
import { MonteCarloLab } from '../components/portfolio/MonteCarloLab';
import { EquityPortfolioView } from '../components/portfolio/EquityPortfolioView';
import { FnoPortfolioView } from '../components/portfolio/FnoPortfolioView';
import { CryptoPortfolioView } from '../components/portfolio/CryptoPortfolioView';

type DateRange = '1W' | '1M' | '3M' | 'YTD' | 'ALL';

export function PortfolioPage() {
  const navigate = useNavigate();
  const {
    accounts,
    activeAccountId,
    setActiveAccountId,
    instrumentById,
    marketSegment,
    equityRegion,
    setEquityRegion,
    refreshAccountState,
  } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency =
    activeAccount?.currency ??
    (marketSegment === 'CRYPTO' || (marketSegment === 'EQUITY' && equityRegion === 'US')
      ? 'USD'
      : 'INR');

  const benchmarkLabel =
    marketSegment === 'CRYPTO'
      ? 'BTCUSDT'
      : marketSegment === 'FNO'
        ? 'NIFTY50'
        : equityRegion === 'US'
          ? 'SPY'
          : 'NIFTY50';

  const [range, setRange] = useState<DateRange>('ALL');
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [summary, setSummary] = useState<QuantSummaryResponse | null>(null);
  const [curve, setCurve] = useState<AdvancedEquityCurveResponse | null>(null);
  const [attribution, setAttribution] = useState<QuantAttributionResponse | null>(null);
  const [trades, setTrades] = useState<ClosedTrade[]>([]);
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const loadAll = async (aid: string) => {
    const reg = marketSegment === 'EQUITY' ? equityRegion : undefined;
    try {
      const [qs, ec, attr, tr] = await Promise.all([
        api.getQuantSummary(aid, marketSegment, reg, range),
        api.getEquityCurveAdvanced(aid, marketSegment, reg, range),
        api.getQuantAttribution(aid, marketSegment, reg, range),
        api.getAnalyticsTrades(aid),
      ]);
      setSummary(qs);
      setCurve(ec);
      setAttribution(attr);
      setTrades(tr);
    } catch {
      // ignore transient errors
    }
  };

  useEffect(() => {
    if (!activeAccount?.id) return;
    void loadAll(activeAccount.id);
  }, [activeAccount?.id, marketSegment, equityRegion, range]);

  const filteredTrades = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trades.filter((t) => {
      const symKey = instrumentById[t.symbol_id]?.instrument_key ?? `#${t.symbol_id}`;
      const seg = getInstrumentSegment(symKey);
      if (seg !== marketSegment) return false;
      if (marketSegment === 'EQUITY') {
        const exch = symKey.split(':')[0];
        const isUs = exch === 'NASDAQ' || exch === 'NYSE';
        if (equityRegion === 'US' && !isUs) return false;
        if (equityRegion === 'IN' && isUs) return false;
      }
      if (selectedDate && !t.closed_at.startsWith(selectedDate)) return false;
      const net = Number(t.net_pnl);
      if (outcomeFilter === 'WIN' && net <= 0) return false;
      if (outcomeFilter === 'LOSS' && net >= 0) return false;
      if (q && !symKey.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [trades, instrumentById, marketSegment, equityRegion, selectedDate, outcomeFilter, search]);

  const handleReset = async () => {
    if (!activeAccount?.id) return;
    try {
      await api.resetAccount(activeAccount.id);
      await refreshAccountState();
      await loadAll(activeAccount.id);
      pushToast({ title: 'Paper Account Reset', tone: 'info' });
    } catch (err) {
      pushToast({
        title: 'Reset failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleExportCsv = () => {
    const header =
      'Symbol,Direction,Qty,Entry,Exit,GrossPnL,Fees,NetPnL,ReturnPct,OpenedAt,ClosedAt';
    const rows = filteredTrades.map((t) => {
      const sym = instrumentById[t.symbol_id]?.instrument_key ?? t.symbol_id;
      return `${sym},${t.direction},${t.qty},${t.entry_price},${t.exit_price},${t.gross_pnl},${t.fees_and_taxes},${t.net_pnl},${t.return_pct.toFixed(2)},${t.opened_at},${t.closed_at}`;
    });
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `erandil-${marketSegment.toLowerCase()}-quant-trades.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="h-full overflow-y-auto bg-[#0B0E14] p-4 text-[#EAECEF]">
      <div className="mx-auto max-w-[1680px] space-y-4">
        {/* Global Portfolio Top Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-[#3B82F6]" />
            <span className="text-sm font-bold text-[#EAECEF]">
              {MARKET_SEGMENT_LABELS[marketSegment]} Quant Prime Desk
            </span>

            <select
              value={activeAccount?.id ?? ''}
              onChange={(e) => setActiveAccountId(e.target.value)}
              className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono text-xs text-[#EAECEF] outline-none"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.mode} · {a.currency}
                </option>
              ))}
            </select>

            {marketSegment === 'EQUITY' && (
              <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setEquityRegion('IN')}
                  className={`rounded px-2.5 py-0.5 font-semibold ${
                    equityRegion === 'IN' ? 'bg-[#3B82F6] text-white' : 'text-[#848E9C]'
                  }`}
                >
                  India · NSE/BSE (INR)
                </button>
                <button
                  type="button"
                  onClick={() => setEquityRegion('US')}
                  className={`rounded px-2.5 py-0.5 font-semibold ${
                    equityRegion === 'US' ? 'bg-[#3B82F6] text-white' : 'text-[#848E9C]'
                  }`}
                >
                  US · NASDAQ/NYSE (USD)
                </button>
              </div>
            )}

            <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[11px]">
              {(['1W', '1M', '3M', 'YTD', 'ALL'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={`rounded px-2 py-0.5 font-semibold ${
                    range === r ? 'bg-[#171C28] text-[#3B82F6]' : 'text-[#848E9C]'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCopilotOpen(true)}
              className="flex items-center gap-1.5 rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-1 text-xs font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/25"
            >
              <Bot className="h-3.5 w-3.5" />
              Ask Copilot
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#EAECEF] hover:bg-[#171C28]"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => void handleReset()}
              className="flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2.5 py-1 text-xs font-medium text-[#F59E0B] hover:bg-[#F59E0B]/20"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Account
            </button>
          </div>
        </div>

        {/* Core Quant Tear Sheet Strip */}
        <QuantStrip summary={summary} currency={currency} benchmarkLabel={benchmarkLabel} />

        {/* Dual-Layer Equity + Underwater Drawdown + Mistake-Adjusted Curve */}
        <QuantEquityChart data={curve} currency={currency} benchmarkLabel={benchmarkLabel} />

        {/* Segment-Specific Prime Risk View */}
        {marketSegment === 'EQUITY' && (
          <EquityPortfolioView
            region={equityRegion}
            totalNav={summary?.nav ?? 1_000_000}
            grossPnl={summary?.waterfall.gross_pnl ?? 0}
            fees={summary?.waterfall.fees_and_taxes ?? 0}
          />
        )}
        {marketSegment === 'FNO' && activeAccount?.id && (
          <FnoPortfolioView accountId={activeAccount.id} />
        )}
        {marketSegment === 'CRYPTO' && activeAccount?.id && (
          <CryptoPortfolioView accountId={activeAccount.id} />
        )}

        {/* Multi-Dimensional Attribution Suite */}
        <QuantAttributionSuite data={attribution} currency={currency} />

        {/* Monte Carlo Risk-of-Ruin Lab & Daily Calendar Heatmap */}
        <MonteCarloLab
          mc={summary?.monte_carlo ?? null}
          kelly={summary?.kelly ?? null}
          scatter={attribution?.mae_mfe_scatter ?? []}
          calendar={attribution?.daily_calendar ?? []}
          currency={currency}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
        />

        {/* Bottom FIFO Closed Trades Ledger */}
        <div className="rounded-md border border-[#1E2433] bg-[#12161F]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                FIFO Closed Trades ({filteredTrades.length})
              </span>
              {(['ALL', 'WIN', 'LOSS'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setOutcomeFilter(f)}
                  className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                    outcomeFilter === f
                      ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                      : 'border-[#1E2433] text-[#848E9C]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[#848E9C]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol..."
                className="rounded border border-[#1E2433] bg-[#0B0E14] py-1 pl-8 pr-3 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
              />
            </div>
          </div>

          <div className="max-h-[340px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
                <tr className="border-b border-[#1E2433]">
                  <th className="px-4 py-2">Closed At</th>
                  <th className="px-3 py-2">Symbol</th>
                  <th className="px-3 py-2">Side</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2 text-right">Entry</th>
                  <th className="px-3 py-2 text-right">Exit</th>
                  <th className="px-3 py-2 text-right">Fees</th>
                  <th className="px-3 py-2 text-right">Net PnL</th>
                  <th className="px-4 py-2 text-right">Journal</th>
                </tr>
              </thead>
              <tbody>
                {filteredTrades.map((t, idx) => {
                  const sym = instrumentById[t.symbol_id]?.instrument_key ?? `#${t.symbol_id}`;
                  const net = Number(t.net_pnl);
                  return (
                    <tr
                      key={`${t.symbol_id}-${t.closed_at}-${idx}`}
                      className="border-b border-[#1E2433]/60 hover:bg-[#171C28]/60"
                    >
                      <td className="px-4 py-2 mono text-[11px] text-[#848E9C]">
                        {new Date(t.closed_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-bold text-[#EAECEF]">{sym}</td>
                      <td
                        className={`px-3 py-2 mono text-[10px] font-bold ${
                          t.direction === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {t.direction}
                      </td>
                      <td className="px-3 py-2 text-right mono">{t.qty}</td>
                      <td className="px-3 py-2 text-right mono">{formatPrice(t.entry_price)}</td>
                      <td className="px-3 py-2 text-right mono">{formatPrice(t.exit_price)}</td>
                      <td className="px-3 py-2 text-right mono text-[#848E9C]">
                        {formatMoney(t.fees_and_taxes, currency)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right mono font-bold ${
                          net >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {formatMoney(net, currency)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => navigate(`/journal?symbol=${encodeURIComponent(sym)}`)}
                          className="rounded border border-[#1E2433] px-2 py-0.5 text-[10px] text-[#3B82F6] hover:border-[#3B82F6]"
                        >
                          Review
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredTrades.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-xs text-[#848E9C]">
                      No closed trades match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <CopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        segment={marketSegment}
      />
    </div>
  );
}
