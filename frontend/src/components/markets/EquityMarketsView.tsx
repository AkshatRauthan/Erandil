import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Clock,
  ExternalLink,
  Flame,
  History,
  LayoutGrid,
  Search,
  TrendingUp,
} from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore } from '../../stores/useMarketStore';
import { useChartStudyStore } from '../../stores/useChartStudyStore';
import type { Candle } from '../../types/api';
import type { EquityOverviewResponse, EquityScannerRow } from '../../types/markets';
import { formatMoney, formatPrice } from '../../utils/format';
import { MiniAreaChart } from './MiniAreaChart';

type ScannerTab = 'rvol' | 'gap' | '52w' | 'orb';

export function EquityMarketsView() {
  const navigate = useNavigate();
  const {
    instruments,
    ticks,
    prevCloseById,
    positions,
    accounts,
    activeAccountId,
    equityRegion,
    setEquityRegion,
    setSelectedSymbolId,
  } = useMarketStore();
  const pushSystemLevels = useChartStudyStore((s) => s.pushSystemLevels);

  const [overview, setOverview] = useState<EquityOverviewResponse | null>(null);
  const [selectedBenchId, setSelectedBenchId] = useState<number | null>(null);
  const [benchCandles, setBenchCandles] = useState<Candle[]>([]);
  const [benchRange, setBenchRange] = useState<'1D' | '1W' | '1M' | '1Y' | 'All'>('1D');
  const [selectedSector, setSelectedSector] = useState<string | null>(null);
  const [scannerTab, setScannerTab] = useState<ScannerTab>('rvol');
  const [query, setQuery] = useState('');
  const [chipFilter, setChipFilter] = useState<'all' | 'rvol2' | 'near52w' | 'gap15'>('all');

  // Load region overview
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getEquityOverview(equityRegion)
        .then((res) => {
          if (!cancelled) setOverview(res);
        })
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [equityRegion]);

  // Benchmark instruments for selected region
  const benchmarks = useMemo(() => {
    const keys =
      equityRegion === 'IN'
        ? ['NSE:NIFTY50', 'NSE:BANKNIFTY', 'NSE:RELIANCE', 'NSE:TCS']
        : ['NASDAQ:QQQ', 'NYSE:SPY', 'NASDAQ:NVDA', 'NASDAQ:AAPL'];
    return keys
      .map((k) => instruments.find((i) => i.instrument_key === k))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [instruments, equityRegion]);

  const activeBench =
    benchmarks.find((b) => b.symbol_id === selectedBenchId) ?? benchmarks[0] ?? null;

  useEffect(() => {
    if (!activeBench) return;
    let cancelled = false;
    const cfg: Record<typeof benchRange, { iv: string; limit: number }> = {
      '1D': { iv: '5m', limit: 90 },
      '1W': { iv: '15m', limit: 180 },
      '1M': { iv: '1h', limit: 200 },
      '1Y': { iv: '1d', limit: 252 },
      All: { iv: '1d', limit: 500 },
    };
    const { iv, limit } = cfg[benchRange];
    api
      .getCandles(activeBench.symbol_id, iv, limit)
      .then((rows) => {
        if (!cancelled) {
          setBenchCandles(
            [...rows].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeBench?.symbol_id, benchRange]);

  const benchTick = activeBench ? ticks[activeBench.symbol_id] : undefined;
  const benchLtp = benchTick
    ? Number(benchTick.ltp)
    : benchCandles[benchCandles.length - 1]
      ? Number(benchCandles[benchCandles.length - 1].close)
      : 0;
  const benchPrev = activeBench ? prevCloseById[activeBench.symbol_id] ?? 0 : 0;
  const benchChgPct = benchPrev > 0 && benchLtp > 0 ? ((benchLtp - benchPrev) / benchPrev) * 100 : 0;

  const benchStats = useMemo(() => {
    if (benchCandles.length === 0) {
      return { open: benchLtp, high: benchLtp, low: benchLtp, prevClose: benchPrev || benchLtp, gapPct: 0, posPct: 50 };
    }
    const open = Number(benchCandles[0].open);
    const high = Math.max(...benchCandles.map((c) => Number(c.high)));
    const low = Math.min(...benchCandles.map((c) => Number(c.low)).filter((v) => v > 0));
    const prev = benchPrev > 0 ? benchPrev : Number(benchCandles[0].open);
    const gapPct = prev > 0 ? ((open - prev) / prev) * 100 : 0;
    const span = high - low;
    const posPct = span > 0 ? Math.max(2, Math.min(98, ((benchLtp - low) / span) * 100)) : 50;
    return { open, high, low, prevClose: prev, gapPct, posPct };
  }, [benchCandles, benchLtp, benchPrev]);

  const openInTerminal = (symbolId: number) => {
    setSelectedSymbolId(symbolId);
    navigate('/');
  };

  // Region-scoped open PnL
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const regionCurrency = equityRegion === 'IN' ? 'INR' : 'USD';
  const regionExchanges = equityRegion === 'IN' ? new Set(['NSE', 'BSE']) : new Set(['NASDAQ', 'NYSE']);
  const regionOpenStats = useMemo(() => {
    const segPos = positions.filter((p) => {
      if (Number(p.net_qty) === 0) return false;
      const inst = instruments.find((i) => i.symbol_id === p.symbol_id);
      const exch = inst ? inst.instrument_key.split(':')[0] : '';
      return regionExchanges.has(exch);
    });
    const pnl = segPos.reduce((s, p) => {
      const qty = Number(p.net_qty);
      const entry = Number(p.avg_entry_price);
      const ltp = ticks[p.symbol_id] ? Number(ticks[p.symbol_id].ltp) : entry;
      return s + (ltp - entry) * qty;
    }, 0);
    const notional = segPos.reduce((s, p) => {
      const ltp = ticks[p.symbol_id] ? Number(ticks[p.symbol_id].ltp) : Number(p.avg_entry_price);
      return s + Math.abs(Number(p.net_qty)) * ltp;
    }, 0);
    const cash = activeAccount ? Number(activeAccount.available_cash) : 1;
    return { count: segPos.length, pnl, exposurePct: cash > 0 ? (notional / cash) * 100 : 0 };
  }, [positions, instruments, ticks, equityRegion, activeAccount]);

  const scannerRows = useMemo(() => {
    const list = overview?.scanners ?? [];
    const base = selectedSector ? list.filter((r) => r.sector === selectedSector) : list;
    if (scannerTab === 'rvol') {
      return [...base].sort((a, b) => b.rvol - a.rvol).slice(0, 8);
    }
    if (scannerTab === 'gap') {
      return [...base].sort((a, b) => Math.abs(b.gap_pct) - Math.abs(a.gap_pct)).slice(0, 8);
    }
    if (scannerTab === '52w') {
      return [...base].sort((a, b) => b.range_52w_pct - a.range_52w_pct).slice(0, 8);
    }
    return [...base].filter((r) => r.above_ema20).sort((a, b) => b.chg_pct - a.chg_pct).slice(0, 8);
  }, [overview, selectedSector, scannerTab]);

  const matrixRows = useMemo(() => {
    let list = overview?.scanners ?? [];
    if (selectedSector) list = list.filter((r) => r.sector === selectedSector);
    if (chipFilter === 'rvol2') list = list.filter((r) => r.rvol >= 1.5);
    if (chipFilter === 'near52w') list = list.filter((r) => r.dist_52w_high_pct <= 3.0);
    if (chipFilter === 'gap15') list = list.filter((r) => Math.abs(r.gap_pct) >= 1.0);
    const q = query.trim().toUpperCase();
    if (q) list = list.filter((r) => r.symbol.toUpperCase().includes(q));
    return list.slice(0, 60);
  }, [overview, selectedSector, chipFilter, query]);

  const session = overview?.session;
  const isClosed = session?.status === 'CLOSED';
  const turnoverLabel =
    equityRegion === 'IN'
      ? `₹${((overview?.session_turnover ?? 0) / 1e7).toFixed(1)} Cr`
      : `$${((overview?.session_turnover ?? 0) / 1e9).toFixed(2)} Bn`;

  return (
    <div className="space-y-4">
      {/* Row 1: Region Switcher & Session Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1E2433] bg-[#12161F] px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setEquityRegion('IN');
                setSelectedSector(null);
              }}
              className={`rounded px-3 py-1 font-semibold transition-colors ${
                equityRegion === 'IN'
                  ? 'bg-[#3B82F6] text-white'
                  : 'text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              India · NSE/BSE (INR)
            </button>
            <button
              type="button"
              onClick={() => {
                setEquityRegion('US');
                setSelectedSector(null);
              }}
              className={`rounded px-3 py-1 font-semibold transition-colors ${
                equityRegion === 'US'
                  ? 'bg-[#3B82F6] text-white'
                  : 'text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              US · NASDAQ/NYSE (USD)
            </button>
          </div>

          {session && (
            <div className="flex items-center gap-2 text-xs">
              <span
                className={`rounded px-2 py-0.5 mono text-[10px] font-bold ${
                  session.status === 'LIVE'
                    ? 'bg-[#089981]/20 text-[#089981]'
                    : session.status === 'PRE_OPEN'
                      ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                      : 'bg-[#171C28] text-[#848E9C]'
                }`}
              >
                {session.status}
              </span>
              <span className="text-[#848E9C]">{session.label}</span>
              <span className="flex items-center gap-1 mono text-[11px] text-[#EAECEF]">
                <Clock className="h-3 w-3 text-[#848E9C]" />
                {session.clock_local}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isClosed && activeBench && (
            <button
              type="button"
              onClick={() => navigate('/replay')}
              className="flex items-center gap-1.5 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 px-2.5 py-1 text-xs font-semibold text-[#F59E0B] hover:bg-[#F59E0B]/25"
            >
              <History className="h-3.5 w-3.5" />
              Replay Last Session in /replay
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/scalper')}
            className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-xs font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-[#3B82F6]" />
            Open Top RVOL in Scalper
          </button>
        </div>
      </div>

      {/* Row 2: Benchmark Overview (68%) + Index Heavyweights (32%) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] lg:col-span-8">
          <div className="flex items-center overflow-x-auto border-b border-[#1E2433]">
            {benchmarks.map((b) => {
              const t = ticks[b.symbol_id];
              const px = t ? Number(t.ltp) : 0;
              const pc = prevCloseById[b.symbol_id] ?? 0;
              const chg = pc > 0 && px > 0 ? ((px - pc) / pc) * 100 : 0;
              const isSel = activeBench?.symbol_id === b.symbol_id;
              return (
                <button
                  key={b.symbol_id}
                  type="button"
                  onClick={() => setSelectedBenchId(b.symbol_id)}
                  className={`min-w-[140px] border-b-2 px-4 py-2.5 text-left transition-colors ${
                    isSel ? 'border-[#3B82F6] bg-[#171C28]/70' : 'border-transparent hover:bg-[#171C28]/40'
                  }`}
                >
                  <div className="text-xs font-bold text-[#EAECEF]">{b.instrument_key.split(':')[1]}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 mono text-[11px]">
                    <span className="text-[#EAECEF]">{px > 0 ? formatPrice(px) : '—'}</span>
                    <span className={chg >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                      {chg >= 0 ? '+' : ''}
                      {chg.toFixed(2)}%
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {activeBench && (
            <div className="grid grid-cols-1 gap-4 p-4 md:grid-cols-2">
              <div className="flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between text-xs text-[#848E9C]">
                    <span>Session High / Low + Gap</span>
                    <span
                      className={`rounded px-1.5 py-0.5 mono text-[10px] font-semibold ${
                        benchStats.gapPct >= 0
                          ? 'bg-[#089981]/15 text-[#089981]'
                          : 'bg-[#F23645]/15 text-[#F23645]'
                      }`}
                    >
                      Gap {benchStats.gapPct >= 0 ? '+' : ''}
                      {benchStats.gapPct.toFixed(2)}%
                    </span>
                  </div>
                  <div className="relative mt-4 h-1.5 w-full rounded-full bg-gradient-to-r from-[#F23645] via-[#F59E0B] to-[#089981]">
                    <div
                      className="absolute -top-1.5 h-4 w-1.5 -translate-x-1/2 rounded-full bg-white shadow"
                      style={{ left: `${benchStats.posPct}%` }}
                    />
                  </div>
                  <div className="mt-2 flex justify-between mono text-xs">
                    <span>{formatPrice(benchStats.low)}</span>
                    <span>{formatPrice(benchStats.high)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 border-t border-[#1E2433] pt-3 mono text-xs">
                  <div>
                    <div className="text-[10px] text-[#848E9C]">Open</div>
                    <div className="font-semibold">{formatPrice(benchStats.open)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">High</div>
                    <div className="font-semibold text-[#089981]">{formatPrice(benchStats.high)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">Low</div>
                    <div className="font-semibold text-[#F23645]">{formatPrice(benchStats.low)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">Prev Close</div>
                    <div className="font-semibold">{formatPrice(benchStats.prevClose)}</div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col justify-between border-t border-[#1E2433] pt-3 md:border-l md:border-t-0 md:pl-4 md:pt-0">
                <MiniAreaChart
                  candles={benchCandles}
                  positive={benchChgPct >= 0}
                  isDaily={benchRange === '1Y' || benchRange === 'All'}
                  showVwap={benchRange === '1D'}
                />
                <div className="mt-2 flex items-center justify-between">
                  <div className="flex gap-1">
                    {(['1D', '1W', '1M', '1Y', 'All'] as const).map((rg) => (
                      <button
                        key={rg}
                        type="button"
                        onClick={() => setBenchRange(rg)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                          benchRange === rg
                            ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                            : 'border-[#1E2433] text-[#848E9C]'
                        }`}
                      >
                        {rg}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => openInTerminal(activeBench.symbol_id)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3B82F6] hover:underline"
                  >
                    Terminal <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Index Points Contributors */}
        <div className="flex flex-col rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-4">
          <div className="flex items-center justify-between border-b border-[#1E2433] pb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Index Points Contributors
            </span>
            <span className="text-[10px] text-[#848E9C]">Top Movers Impact</span>
          </div>
          <div className="mt-2 flex-1 space-y-2">
            {(overview?.contributors ?? []).map((c) => {
              const up = c.points_contrib >= 0;
              return (
                <button
                  key={c.symbol_id}
                  type="button"
                  onClick={() => openInTerminal(c.symbol_id)}
                  className="flex w-full items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs hover:border-[#3B82F6]"
                >
                  <span className="font-semibold text-[#EAECEF]">{c.symbol}</span>
                  <div className="flex items-center gap-2 mono">
                    <span className={up ? 'text-[#089981]' : 'text-[#F23645]'}>
                      {up ? '+' : ''}
                      {c.points_contrib.toFixed(1)} pts
                    </span>
                    <span className="text-[10px] text-[#848E9C]">
                      ({c.chg_pct >= 0 ? '+' : ''}
                      {c.chg_pct.toFixed(2)}%)
                    </span>
                  </div>
                </button>
              );
            })}
            {(overview?.contributors ?? []).length === 0 && (
              <div className="py-8 text-center text-xs text-[#848E9C]">
                Waiting for constituent quotes...
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 3: 4-Col Region KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Region Breadth ({equityRegion})</span>
            <Activity className="h-3.5 w-3.5 text-[#3B82F6]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">
              {(overview?.ad_ratio ?? 1).toFixed(2)}x A/D
            </span>
            <span className="text-xs text-[#089981]">
              {(overview?.above_ema20_pct ?? 50).toFixed(0)}% &gt; 20SMA
            </span>
          </div>
          <div className="mt-1 text-[11px] mono text-[#848E9C]">
            Adv {overview?.adv ?? 0} · Dec {overview?.dec ?? 0} · Flat {overview?.flat ?? 0}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Session Turnover & RVOL</span>
            <BarChart3 className="h-3.5 w-3.5 text-[#089981]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">{turnoverLabel}</span>
            <span className="text-xs text-[#F59E0B]">
              {(overview?.median_rvol ?? 1).toFixed(2)}x Med RVOL
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#848E9C]">20-Day Normalized Volume</div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Gap Regime (&ge; 1%)</span>
            <Flame className="h-3.5 w-3.5 text-[#F59E0B]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#089981]">
              {overview?.gap_ups_count ?? 0} Up
            </span>
            <span className="text-lg font-bold text-[#F23645]">
              {overview?.gap_downs_count ?? 0} Down
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#848E9C]">Open vs Prev Session Close</div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Region Open PnL ({regionCurrency})</span>
            <TrendingUp className="h-3.5 w-3.5 text-[#3B82F6]" />
          </div>
          <div
            className={`mt-1.5 text-lg font-bold mono ${
              regionOpenStats.pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {regionOpenStats.pnl >= 0 ? '+' : ''}
            {formatMoney(regionOpenStats.pnl, regionCurrency)}
          </div>
          <div className="mt-1 text-[11px] mono text-[#848E9C]">
            {regionOpenStats.count} pos · {regionOpenStats.exposurePct.toFixed(1)}% Cash Exp
          </div>
        </div>
      </div>

      {/* Row 4: Sectoral Heatmap (55%) + Equity Action Scanners (45%) */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Sectoral Performance Heatmap
            </span>
            {selectedSector && (
              <button
                type="button"
                onClick={() => setSelectedSector(null)}
                className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2 py-0.5 text-[10px] font-semibold text-[#3B82F6]"
              >
                Filtered: {selectedSector} ×
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {(overview?.sectors ?? []).filter((s) => s.count > 0).map((sec) => {
              const up = sec.avg_chg_pct >= 0;
              const active = selectedSector === sec.sector;
              return (
                <button
                  key={sec.sector}
                  type="button"
                  onClick={() => setSelectedSector(active ? null : sec.sector)}
                  className={`rounded-md border p-2.5 text-left transition-colors ${
                    active
                      ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]'
                      : up
                        ? 'border-[#089981]/30 bg-[#089981]/10 hover:border-[#089981]'
                        : 'border-[#F23645]/30 bg-[#F23645]/10 hover:border-[#F23645]'
                  }`}
                >
                  <div className="truncate text-xs font-bold text-[#EAECEF]">{sec.sector}</div>
                  <div
                    className={`mt-1 mono text-sm font-bold ${
                      up ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {up ? '+' : ''}
                    {sec.avg_chg_pct.toFixed(2)}%
                  </div>
                  <div className="mt-1 mono text-[10px] text-[#848E9C]">
                    {sec.adv}A / {sec.dec}D · {sec.count}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Live Action Scanners
            </span>
            <div className="flex gap-1 text-[10px]">
              {(
                [
                  ['rvol', 'RVOL'],
                  ['gap', 'Gaps'],
                  ['52w', '52W High'],
                  ['orb', '> 20SMA'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setScannerTab(k)}
                  className={`rounded border px-2 py-0.5 font-semibold ${
                    scannerTab === k
                      ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                      : 'border-[#1E2433] text-[#848E9C]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            {scannerRows.map((row: EquityScannerRow) => (
              <div
                key={row.symbol_id}
                className="flex items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => openInTerminal(row.symbol_id)}
                  className="text-left font-bold text-[#EAECEF] hover:text-[#3B82F6]"
                >
                  {row.symbol}
                  <span className="ml-1.5 text-[10px] font-normal text-[#848E9C]">
                    {row.sector}
                  </span>
                </button>
                <div className="flex items-center gap-2.5 mono text-[11px]">
                  <span className="text-[#EAECEF]">{formatPrice(row.ltp)}</span>
                  <span className={row.chg_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                    {row.chg_pct >= 0 ? '+' : ''}
                    {row.chg_pct.toFixed(2)}%
                  </span>
                  <span className="rounded bg-[#171C28] px-1.5 py-0.5 text-[10px] text-[#F59E0B]">
                    {scannerTab === 'rvol'
                      ? `${row.rvol.toFixed(1)}x`
                      : scannerTab === 'gap'
                        ? `${row.gap_pct >= 0 ? '+' : ''}${row.gap_pct.toFixed(1)}% ${row.gap_status}`
                        : `${row.range_52w_pct.toFixed(0)}% 52W`}
                  </span>
                  <button
                    type="button"
                    title="Plot 52W High/Low on Terminal Chart"
                    onClick={() => {
                      const key = `${row.exchange}:${row.symbol}`;
                      pushSystemLevels(key, [
                        { price: row.high_52w, color: '#089981', label: '52W High' },
                        { price: row.low_52w, color: '#F23645', label: '52W Low' },
                      ]);
                      openInTerminal(row.symbol_id);
                    }}
                    className="text-[#848E9C] hover:text-[#3B82F6]"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Row 5: Enhanced Equity Matrix */}
      <div className="rounded-lg border border-[#1E2433] bg-[#12161F]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-2 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              {equityRegion === 'IN' ? 'India NSE/BSE Matrix' : 'US NASDAQ/NYSE Matrix'}
            </span>
            {(
              [
                ['all', 'All'],
                ['rvol2', 'RVOL ≥ 1.5x'],
                ['near52w', 'Near 52W High'],
                ['gap15', 'Gap ≥ 1%'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setChipFilter(k)}
                className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                  chipFilter === k
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[#848E9C]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter symbol..."
              className="rounded border border-[#1E2433] bg-[#0B0E14] py-1 pl-8 pr-3 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
            />
          </div>
        </div>

        <div className="max-h-[420px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
              <tr className="border-b border-[#1E2433]">
                <th className="px-4 py-2">Symbol</th>
                <th className="px-3 py-2">Sector</th>
                <th className="px-3 py-2 text-right">LTP</th>
                <th className="px-3 py-2 text-right">Chg %</th>
                <th className="px-3 py-2 text-right">RVOL</th>
                <th className="px-3 py-2 text-right">Gap %</th>
                <th className="px-3 py-2">52W Range</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {matrixRows.map((r) => (
                <tr
                  key={r.symbol_id}
                  className="border-b border-[#1E2433]/60 hover:bg-[#171C28]/60"
                >
                  <td className="px-4 py-2 font-bold text-[#EAECEF]">
                    {r.symbol}{' '}
                    <span className="ml-1 text-[10px] font-normal text-[#848E9C]">
                      {r.exchange}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-[#848E9C]">{r.sector}</td>
                  <td className="px-3 py-2 text-right mono">{formatPrice(r.ltp)}</td>
                  <td
                    className={`px-3 py-2 text-right mono font-semibold ${
                      r.chg_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {r.chg_pct >= 0 ? '+' : ''}
                    {r.chg_pct.toFixed(2)}%
                  </td>
                  <td className="px-3 py-2 text-right mono text-[#F59E0B]">
                    {r.rvol.toFixed(2)}x
                  </td>
                  <td className="px-3 py-2 text-right mono text-[#848E9C]">
                    {r.gap_pct >= 0 ? '+' : ''}
                    {r.gap_pct.toFixed(2)}% ({r.gap_status})
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#0B0E14]">
                        <div
                          className="h-full bg-[#3B82F6]"
                          style={{ width: `${r.range_52w_pct}%` }}
                        />
                      </div>
                      <span className="mono text-[10px] text-[#848E9C]">
                        {r.range_52w_pct.toFixed(0)}%
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-2 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openInTerminal(r.symbol_id)}
                        className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[10px] text-[#3B82F6] hover:border-[#3B82F6]"
                      >
                        Chart
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate('/backtest')}
                        className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[10px] text-[#848E9C] hover:text-[#EAECEF]"
                      >
                        Test
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate('/alerts')}
                        className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[10px] text-[#F59E0B] hover:border-[#F59E0B]"
                      >
                        Alert
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
