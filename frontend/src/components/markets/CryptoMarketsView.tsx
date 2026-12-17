import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Clock,
  ExternalLink,
  Flame,
  LayoutGrid,
  Percent,
  Search,
  TrendingUp,
} from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore } from '../../stores/useMarketStore';
import type { Candle } from '../../types/api';
import type { CryptoDerivativesResponse } from '../../types/markets';
import { formatMoney, formatPrice } from '../../utils/format';
import { MiniAreaChart } from './MiniAreaChart';

type CryptoModeTab = 'all' | 'perp' | 'spot';

function fmtCountdown(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function CryptoMarketsView() {
  const navigate = useNavigate();
  const { instruments, ticks, prevCloseById, positions, setSelectedSymbolId } =
    useMarketStore();

  const [derivs, setDerivs] = useState<CryptoDerivativesResponse | null>(null);
  const [countdown, setCountdown] = useState<number>(0);
  const [modeTab, setModeTab] = useState<CryptoModeTab>('all');
  const [selectedBenchId, setSelectedBenchId] = useState<number | null>(null);
  const [benchCandles, setBenchCandles] = useState<Candle[]>([]);
  const [benchRange, setBenchRange] = useState<'1D' | '1W' | '1M' | '1Y' | 'All'>('1D');
  const [fundingSide, setFundingSide] = useState<'pos' | 'neg'>('pos');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getCryptoDerivatives()
        .then((res) => {
          if (!cancelled) {
            setDerivs(res);
            setCountdown(res.funding_countdown_secs);
          }
        })
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setCountdown((c) => (c > 0 ? c - 1 : 28800));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const cryptoInsts = useMemo(
    () =>
      instruments
        .filter((i) => i.instrument_key.startsWith('BINANCE:'))
        .map((i) => ({ ...i, symbol: i.instrument_key.split(':')[1] || i.instrument_key })),
    [instruments]
  );

  const benchmarks = useMemo(() => {
    const keys = [
      'BINANCE:BTCUSDT',
      'BINANCE:ETHUSDT',
      'BINANCE:SOLUSDT',
      'BINANCE:BNBUSDT',
    ];
    return keys
      .map((k) => cryptoInsts.find((i) => i.instrument_key === k))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [cryptoInsts]);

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
  const benchChgPct =
    benchPrev > 0 && benchLtp > 0 ? ((benchLtp - benchPrev) / benchPrev) * 100 : 0;

  const benchStats = useMemo(() => {
    if (benchCandles.length === 0) {
      return { high: benchLtp, low: benchLtp, posPct: 50 };
    }
    const high = Math.max(...benchCandles.map((c) => Number(c.high)));
    const low = Math.min(...benchCandles.map((c) => Number(c.low)).filter((v) => v > 0));
    const span = high - low;
    const posPct = span > 0 ? Math.max(2, Math.min(98, ((benchLtp - low) / span) * 100)) : 50;
    return { high, low, posPct };
  }, [benchCandles, benchLtp]);

  const openInTerminal = (symbolId: number) => {
    setSelectedSymbolId(symbolId);
    navigate('/');
  };

  // 24h Breadth & Open PnL
  const cryptoStats = useMemo(() => {
    let adv = 0;
    let dec = 0;
    for (const inst of cryptoInsts) {
      const t = ticks[inst.symbol_id];
      const px = t ? Number(t.ltp) : 0;
      const pc = prevCloseById[inst.symbol_id] ?? 0;
      if (px > 0 && pc > 0) {
        const chg = ((px - pc) / pc) * 100;
        if (chg > 0.05) adv++;
        else if (chg < -0.05) dec++;
      }
    }
    const idSet = new Set(cryptoInsts.map((i) => i.symbol_id));
    const openPos = positions.filter(
      (p) => idSet.has(p.symbol_id) && Number(p.net_qty) !== 0
    );
    const pnl = openPos.reduce((s, p) => {
      const qty = Number(p.net_qty);
      const entry = Number(p.avg_entry_price);
      const ltp = ticks[p.symbol_id] ? Number(ticks[p.symbol_id].ltp) : entry;
      return s + (ltp - entry) * qty;
    }, 0);
    return { adv, dec, openCount: openPos.length, pnl };
  }, [cryptoInsts, ticks, prevCloseById, positions]);

  const fundingRows = useMemo(() => {
    const list = derivs?.funding_radar ?? [];
    if (fundingSide === 'pos') {
      return [...list].sort((a, b) => b.funding_8h_pct - a.funding_8h_pct).slice(0, 6);
    }
    return [...list].sort((a, b) => a.funding_8h_pct - b.funding_8h_pct).slice(0, 6);
  }, [derivs?.funding_radar, fundingSide]);

  const matrixRows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return cryptoInsts
      .filter((inst) => {
        const isPerp = inst.symbol.endsWith('_PERP');
        if (modeTab === 'perp' && !isPerp) return false;
        if (modeTab === 'spot' && isPerp) return false;
        if (q && !inst.symbol.toUpperCase().includes(q)) return false;
        return Boolean(ticks[inst.symbol_id]);
      })
      .map((inst) => {
        const t = ticks[inst.symbol_id];
        const ltp = t ? Number(t.ltp) : 0;
        const pc = prevCloseById[inst.symbol_id] ?? 0;
        const chg = pc > 0 && ltp > 0 ? ((ltp - pc) / pc) * 100 : 0;
        const tickVol = (t?.volume_24h ? Number(t.volume_24h) : 0) * ltp;
        const derivVol =
          derivs?.volatility_movers.find((v) => v.symbol_id === inst.symbol_id)
            ?.quote_vol_usd ?? 0;
        const quoteVol = tickVol > 0 ? tickVol : derivVol;
        const basisRow = derivs?.basis_pairs.find(
          (b) => b.perp_symbol_id === inst.symbol_id || b.spot_symbol_id === inst.symbol_id
        );
        return {
          symbol_id: inst.symbol_id,
          symbol: inst.symbol,
          isPerp: inst.symbol.endsWith('_PERP'),
          ltp,
          chg,
          quoteVol,
          basisBps: basisRow?.basis_bps ?? 0,
        };
      })
      .sort((a, b) => b.quoteVol - a.quoteVol)
      .slice(0, 60);
  }, [cryptoInsts, ticks, prevCloseById, modeTab, query, derivs?.basis_pairs, derivs?.volatility_movers]);

  const totalVol = (derivs?.spot_quote_vol_usd ?? 0) + (derivs?.perp_quote_vol_usd ?? 0);
  const perpShare = totalVol > 0 ? ((derivs?.perp_quote_vol_usd ?? 0) / totalVol) * 100 : 65;

  return (
    <div className="space-y-4">
      {/* Row 1: 24/7 Crypto Sub-Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1E2433] bg-[#12161F] px-3 py-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-xs">
            {(
              [
                ['all', 'All Crypto'],
                ['perp', 'Perpetuals (USDT-M)'],
                ['spot', 'Spot'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setModeTab(k)}
                className={`rounded px-3 py-1 font-semibold ${
                  modeTab === k ? 'bg-[#3B82F6] text-white' : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="rounded bg-[#089981]/15 px-2 py-0.5 mono text-[10px] font-bold text-[#089981]">
            24/7 LIVE UTC
          </span>

          <span className="flex items-center gap-1.5 mono text-xs text-[#EAECEF]">
            <Clock className="h-3.5 w-3.5 text-[#F59E0B]" />
            8h Funding in <strong className="text-[#F59E0B]">{fmtCountdown(countdown)}</strong>
          </span>

          <span className="mono text-xs text-[#848E9C]">
            Avg 8h Funding:{' '}
            <strong className="text-[#089981]">
              {(derivs?.oi_weighted_funding_8h_pct ?? 0.01).toFixed(4)}%
            </strong>
          </span>
        </div>

        <button
          type="button"
          onClick={() => navigate('/scalper')}
          className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-xs font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
        >
          <LayoutGrid className="h-3.5 w-3.5 text-[#3B82F6]" />
          Open Quad Crypto Scalper
        </button>
      </div>

      {/* Row 2: Benchmark Overview (65%) + Correlation Matrix (35%) */}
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
                  <div className="text-xs font-bold text-[#EAECEF]">{b.symbol}</div>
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
                    <span>24h Rolling High / Low Range</span>
                    <span className="mono text-[11px] text-[#EAECEF]">
                      LTP {formatPrice(benchLtp)}
                    </span>
                  </div>
                  <div className="relative mt-4 h-1.5 w-full rounded-full bg-gradient-to-r from-[#F23645] via-[#F59E0B] to-[#089981]">
                    <div
                      className="absolute -top-1.5 h-4 w-1.5 -translate-x-1/2 rounded-full bg-white shadow"
                      style={{ left: `${benchStats.posPct}%` }}
                    />
                  </div>
                  <div className="mt-2 flex justify-between mono text-xs">
                    <span>24h L: {formatPrice(benchStats.low)}</span>
                    <span>24h H: {formatPrice(benchStats.high)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 border-t border-[#1E2433] pt-3 mono text-xs">
                  <div>
                    <div className="text-[10px] text-[#848E9C]">24h Quote Vol ($)</div>
                    <div className="font-semibold text-[#EAECEF]">
                      $
                      {(
                        ((benchTick?.volume_24h ? Number(benchTick.volume_24h) : 0) * benchLtp) /
                        1e6
                      ).toFixed(1)}
                      M
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">24h Rolling Chg</div>
                    <div
                      className={`font-semibold ${
                        benchChgPct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {benchChgPct >= 0 ? '+' : ''}
                      {benchChgPct.toFixed(2)}%
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col justify-between border-t border-[#1E2433] pt-3 md:border-l md:border-t-0 md:pl-4 md:pt-0">
                <MiniAreaChart
                  candles={benchCandles}
                  positive={benchChgPct >= 0}
                  isDaily={benchRange === '1Y' || benchRange === 'All'}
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

        {/* Correlation Matrix */}
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              24h Return Correlation Matrix
            </span>
            <span className="text-[10px] text-[#848E9C]">Pearson r</span>
          </div>
          {derivs && derivs.correlation_symbols.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-center mono text-[11px]">
                <thead>
                  <tr className="text-[#848E9C]">
                    <th className="py-1 text-left">Pair</th>
                    {derivs.correlation_symbols.map((s) => (
                      <th key={s} className="py-1">
                        {s.replace('USDT', '')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {derivs.correlation_symbols.map((rowSym) => (
                    <tr key={rowSym} className="border-t border-[#1E2433]/60">
                      <td className="py-2 text-left font-bold text-[#EAECEF]">
                        {rowSym.replace('USDT', '')}
                      </td>
                      {derivs.correlation_symbols.map((colSym) => {
                        const cell = derivs.correlations.find(
                          (c) => c.a === rowSym && c.b === colSym
                        );
                        const r = cell?.r ?? 0;
                        return (
                          <td
                            key={colSym}
                            className="py-2"
                            style={{
                              backgroundColor:
                                rowSym === colSym
                                  ? 'rgba(59,130,246,0.18)'
                                  : `rgba(8,153,129,${Math.max(0.05, Math.abs(r) * 0.25)})`,
                            }}
                          >
                            {r.toFixed(2)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-[#848E9C]">
              Loading correlation matrix...
            </div>
          )}
        </div>
      </div>

      {/* Row 3: 4-Col Crypto KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>24h Breadth</span>
            <Activity className="h-3.5 w-3.5 text-[#3B82F6]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#089981]">{cryptoStats.adv} Up</span>
            <span className="text-lg font-bold text-[#F23645]">{cryptoStats.dec} Down</span>
          </div>
          <div className="mt-1 text-[11px] text-[#848E9C]">Rolling 24h UTC Movers</div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Perp Funding & OI</span>
            <Percent className="h-3.5 w-3.5 text-[#F59E0B]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">
              {(derivs?.total_perp_oi_usd ?? 0) >= 1e9
                ? `$${((derivs?.total_perp_oi_usd ?? 0) / 1e9).toFixed(2)}B OI`
                : `$${((derivs?.total_perp_oi_usd ?? 0) / 1e6).toFixed(1)}M OI`}
            </span>
            <span className="text-xs text-[#089981]">
              {((derivs?.oi_weighted_funding_8h_pct ?? 0.01) * 3 * 365).toFixed(1)}% Ann
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#848E9C]">8h Perp Carry</div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Spot vs Perp Volume ($)</span>
            <Flame className="h-3.5 w-3.5 text-[#22D3EE]" />
          </div>
          <div className="mt-1.5 text-lg font-bold mono text-[#EAECEF]">
            {totalVol >= 1e9
              ? `$${(totalVol / 1e9).toFixed(2)}B`
              : `$${(totalVol / 1e6).toFixed(1)}M`}
          </div>
          <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-[#0B0E14]">
            <div className="h-full bg-[#3B82F6]" style={{ width: `${perpShare}%` }} />
            <div className="h-full bg-[#089981]" style={{ width: `${100 - perpShare}%` }} />
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Crypto Open PnL (USDT)</span>
            <TrendingUp className="h-3.5 w-3.5 text-[#089981]" />
          </div>
          <div
            className={`mt-1.5 text-lg font-bold mono ${
              cryptoStats.pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {cryptoStats.pnl >= 0 ? '+' : ''}
            {formatMoney(cryptoStats.pnl, 'USD')}
          </div>
          <div className="mt-1 text-[11px] mono text-[#848E9C]">
            {cryptoStats.openCount} active positions
          </div>
        </div>
      </div>

      {/* Row 4: Funding Rate Radar (50%) + Spot vs Perp Basis Scanner (50%) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Perpetual Funding Rate & Carry Radar
            </span>
            <div className="flex gap-1 text-[10px]">
              <button
                type="button"
                onClick={() => setFundingSide('pos')}
                className={`rounded border px-2 py-0.5 font-semibold ${
                  fundingSide === 'pos'
                    ? 'border-[#089981] bg-[#089981]/15 text-[#089981]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                Highest +
              </button>
              <button
                type="button"
                onClick={() => setFundingSide('neg')}
                className={`rounded border px-2 py-0.5 font-semibold ${
                  fundingSide === 'neg'
                    ? 'border-[#F23645] bg-[#F23645]/15 text-[#F23645]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                Deepest -
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            {fundingRows.map((f) => (
              <div
                key={f.symbol}
                className="flex items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs mono"
              >
                <span className="font-bold text-[#EAECEF]">{f.symbol}</span>
                <div className="flex items-center gap-3">
                  <span className="text-[#848E9C]">{formatPrice(f.mark_price)}</span>
                  <span
                    className={`font-semibold ${
                      f.funding_8h_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {f.funding_8h_pct >= 0 ? '+' : ''}
                    {f.funding_8h_pct.toFixed(4)}% (8h)
                  </span>
                  <span className="text-[10px] text-[#F59E0B]">
                    {f.annualized_carry_pct.toFixed(1)}% ann
                  </span>
                </div>
              </div>
            ))}
            {fundingRows.length === 0 && (
              <div className="py-6 text-center text-xs text-[#848E9C]">
                Waiting for Binance Futures funding feed...
              </div>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Spot vs. Perp Basis Scanner
            </span>
            <span className="text-[10px] text-[#848E9C]">Contango / Backwardation</span>
          </div>
          <div className="space-y-1.5">
            {(derivs?.basis_pairs ?? []).map((b) => (
              <div
                key={b.base}
                className="flex items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs mono"
              >
                <button
                  type="button"
                  onClick={() => openInTerminal(b.perp_symbol_id)}
                  className="font-bold text-[#EAECEF] hover:text-[#3B82F6]"
                >
                  {b.base}
                </button>
                <div className="flex items-center gap-3">
                  <span className="text-[#848E9C]">
                    S: {formatPrice(b.spot_price)} / P: {formatPrice(b.perp_price)}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      b.basis_bps >= 0
                        ? 'bg-[#089981]/15 text-[#089981]'
                        : 'bg-[#F59E0B]/15 text-[#F59E0B]'
                    }`}
                  >
                    {b.basis_bps >= 0 ? '+' : ''}
                    {b.basis_bps.toFixed(1)} bps · {b.regime}
                  </span>
                </div>
              </div>
            ))}
            {(derivs?.basis_pairs ?? []).length === 0 && (
              <div className="py-6 text-center text-xs text-[#848E9C]">
                Waiting for matching Spot & Perp quotes...
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 5: ATR% Volatility Movers + Full Crypto Matrix */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Volatility (1h ATR%) Movers
            </span>
            <span className="text-[10px] text-[#848E9C]">Scalp Setups</span>
          </div>
          <div className="space-y-1.5">
            {(derivs?.volatility_movers ?? []).slice(0, 8).map((v) => (
              <button
                key={v.symbol_id}
                type="button"
                onClick={() => openInTerminal(v.symbol_id)}
                className="flex w-full items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs hover:border-[#3B82F6]"
              >
                <span className="font-bold text-[#EAECEF]">{v.symbol}</span>
                <div className="flex items-center gap-2 mono text-[11px]">
                  <span className="text-[#F59E0B]">{v.atr_pct_1h.toFixed(2)}% ATR</span>
                  <span className="text-[#848E9C]">{v.range_24h_pct.toFixed(1)}% 24h</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] lg:col-span-8">
          <div className="flex items-center justify-between border-b border-[#1E2433] px-4 py-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Crypto Spot & Perpetuals Matrix
            </span>
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[#848E9C]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search pair..."
                className="rounded border border-[#1E2433] bg-[#0B0E14] py-1 pl-8 pr-3 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
              />
            </div>
          </div>

          <div className="max-h-[340px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
                <tr className="border-b border-[#1E2433]">
                  <th className="px-4 py-2">Pair</th>
                  <th className="px-3 py-2 text-right">LTP</th>
                  <th className="px-3 py-2 text-right">24h %</th>
                  <th className="px-3 py-2 text-right">Basis</th>
                  <th className="px-3 py-2 text-right">24h Vol ($)</th>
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
                      <span
                        className={`ml-1 rounded px-1 py-0.5 text-[9px] ${
                          r.isPerp
                            ? 'bg-[#3B82F6]/15 text-[#3B82F6]'
                            : 'bg-[#171C28] text-[#848E9C]'
                        }`}
                      >
                        {r.isPerp ? 'PERP' : 'SPOT'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right mono">{formatPrice(r.ltp)}</td>
                    <td
                      className={`px-3 py-2 text-right mono font-semibold ${
                        r.chg >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {r.chg >= 0 ? '+' : ''}
                      {r.chg.toFixed(2)}%
                    </td>
                    <td className="px-3 py-2 text-right mono text-[#848E9C]">
                      {r.basisBps !== 0 ? `${bSign(r.basisBps)} bps` : '—'}
                    </td>
                    <td className="px-3 py-2 text-right mono text-[#EAECEF]">
                      ${(r.quoteVol / 1e6).toFixed(2)}M
                    </td>
                    <td className="px-4 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => openInTerminal(r.symbol_id)}
                        className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[10px] text-[#3B82F6] hover:border-[#3B82F6]"
                      >
                        Chart
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

function bSign(v: number): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
}
