import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Compass,
  ExternalLink,
  History,
  Layers,
  LayoutGrid,
  Shield,
  Target,
} from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore, useToastStore } from '../../stores/useMarketStore';
import { useChartStudyStore } from '../../stores/useChartStudyStore';
import type { Candle, OptionChainResponse } from '../../types/api';
import type { FnoCockpitResponse } from '../../types/markets';
import { formatPrice } from '../../utils/format';
import { MiniAreaChart } from './MiniAreaChart';

type OiChartTab = 'total' | 'delta' | 'pcr';

export function FnoMarketsView() {
  const navigate = useNavigate();
  const { instruments, ticks, fnoUnderlying, setFnoUnderlying, setSelectedSymbolId } =
    useMarketStore();
  const pushSystemLevels = useChartStudyStore((s) => s.pushSystemLevels);
  const pushToast = useToastStore((s) => s.push);

  const [cockpit, setCockpit] = useState<FnoCockpitResponse | null>(null);
  const [selectedExpiry, setSelectedExpiry] = useState<string | undefined>(undefined);
  const [optionChain, setOptionChain] = useState<OptionChainResponse | null>(null);
  const [spotCandles, setSpotCandles] = useState<Candle[]>([]);
  const [oiTab, setOiTab] = useState<OiChartTab>('total');

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getFnoCockpit(fnoUnderlying, selectedExpiry)
        .then((res) => {
          if (!cancelled) setCockpit(res);
        })
        .catch(() => {});
      api
        .getOptionChain(fnoUnderlying)
        .then((res) => {
          if (!cancelled) setOptionChain(res);
        })
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [fnoUnderlying, selectedExpiry]);

  const spotInst = useMemo(
    () =>
      instruments.find(
        (i) => i.instrument_key === (cockpit?.spot_key ?? 'NSE:NIFTY50')
      ) ?? instruments.find((i) => i.instrument_key === 'NSE:NIFTY50'),
    [instruments, cockpit?.spot_key]
  );

  useEffect(() => {
    if (!spotInst) return;
    let cancelled = false;
    api
      .getCandles(spotInst.symbol_id, '5m', 90)
      .then((rows) => {
        if (!cancelled) {
          setSpotCandles(
            [...rows].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [spotInst?.symbol_id]);

  const openInTerminal = (symbolId: number) => {
    setSelectedSymbolId(symbolId);
    navigate('/');
  };

  const handleDrawOiWalls = () => {
    if (!cockpit) return;
    pushSystemLevels(cockpit.spot_key, [
      { price: cockpit.max_ce_oi_strike, color: '#F23645', label: 'Max CE OI (Res)' },
      { price: cockpit.max_pe_oi_strike, color: '#089981', label: 'Max PE OI (Sup)' },
      { price: cockpit.max_pain_strike, color: '#F59E0B', label: 'Max Pain' },
    ]);
    pushToast({
      title: `Plotted OI Walls on ${cockpit.spot_key}`,
      detail: `CE ${cockpit.max_ce_oi_strike} · PE ${cockpit.max_pe_oi_strike} · Max Pain ${cockpit.max_pain_strike}`,
      tone: 'bull',
    });
    if (spotInst) openInTerminal(spotInst.symbol_id);
  };

  // Option chain strikes around ATM (±8)
  const strikeRows = useMemo(() => {
    if (!optionChain) return [];
    const atm = cockpit?.atm_strike ?? Number(optionChain.spot_price || 24650);
    const sorted = [...optionChain.strikes].sort(
      (a, b) => Math.abs(Number(a.strike) - atm) - Math.abs(Number(b.strike) - atm)
    );
    return sorted.slice(0, 15).sort((a, b) => Number(a.strike) - Number(b.strike));
  }, [optionChain, cockpit?.atm_strike]);

  const maxOiVal = useMemo(() => {
    let m = 1;
    for (const s of strikeRows) {
      const ce = s.ce ? (ticks[s.ce.symbol_id]?.open_interest ? Number(ticks[s.ce.symbol_id].open_interest) : Number(s.ce.open_interest || 0)) : 0;
      const pe = s.pe ? (ticks[s.pe.symbol_id]?.open_interest ? Number(ticks[s.pe.symbol_id].open_interest) : Number(s.pe.open_interest || 0)) : 0;
      m = Math.max(m, ce, pe);
    }
    return m;
  }, [strikeRows, ticks]);

  const spotPx = cockpit?.spot_price ?? 0;

  return (
    <div className="space-y-4">
      {/* Row 1: Underlying Context Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#1E2433] bg-[#12161F] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-xs">
            {(['NIFTY', 'BANKNIFTY', 'FINNIFTY'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => {
                  setFnoUnderlying(u);
                  setSelectedExpiry(undefined);
                }}
                className={`rounded px-3 py-1 font-bold transition-colors ${
                  fnoUnderlying === u
                    ? 'bg-[#3B82F6] text-white'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {u}
              </button>
            ))}
          </div>

          <span className="mono text-sm font-bold text-[#EAECEF]">
            {spotPx > 0 ? formatPrice(spotPx) : '—'}
          </span>

          <select
            value={cockpit?.active_expiry ?? ''}
            onChange={(e) => setSelectedExpiry(e.target.value)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono text-xs text-[#EAECEF] outline-none"
          >
            {(cockpit?.expiries ?? ['2026-12-24']).map((exp) => (
              <option key={exp} value={exp}>
                Exp: {exp}
              </option>
            ))}
          </select>

          <span className="rounded bg-[#171C28] px-2 py-0.5 mono text-[11px] font-semibold text-[#F59E0B]">
            {cockpit?.dte ?? 7} DTE
          </span>

          <span className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 mono text-[11px] text-[#EAECEF]">
            India VIX: <strong className="text-[#22D3EE]">{(cockpit?.india_vix ?? 13.8).toFixed(2)}</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDrawOiWalls}
            className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-xs font-semibold text-[#EAECEF] hover:border-[#F59E0B]"
          >
            <Target className="h-3.5 w-3.5 text-[#F59E0B]" />
            Draw OI Walls on Chart
          </button>
          <button
            type="button"
            onClick={() => navigate('/replay')}
            className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-xs font-semibold text-[#848E9C] hover:text-[#EAECEF]"
          >
            <History className="h-3.5 w-3.5" />
            Replay Expiry
          </button>
          <button
            type="button"
            onClick={() => navigate('/scalper')}
            className="flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1 text-xs font-bold text-white hover:bg-[#2563EB]"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            Launch ATM Scalper Pack
          </button>
        </div>
      </div>

      {/* Row 2: 4-Card Derivatives Regime Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>OI Sentiment & PCR</span>
            <Activity className="h-3.5 w-3.5 text-[#3B82F6]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">
              {(cockpit?.pcr_total ?? 1).toFixed(2)} PCR
            </span>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                (cockpit?.pcr_total ?? 1) > 1.15
                  ? 'bg-[#089981]/20 text-[#089981]'
                  : (cockpit?.pcr_total ?? 1) < 0.75
                    ? 'bg-[#F23645]/20 text-[#F23645]'
                    : 'bg-[#171C28] text-[#F59E0B]'
              }`}
            >
              {(cockpit?.pcr_total ?? 1) > 1.15
                ? 'Bullish Writers'
                : (cockpit?.pcr_total ?? 1) < 0.75
                  ? 'Oversold / Call Heavy'
                  : 'Neutral Range'}
            </span>
          </div>
          <div className="mt-1 mono text-[11px] text-[#848E9C]">
            Intraday ΔOI PCR: {(cockpit?.pcr_delta_oi ?? 1).toFixed(2)}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Max Pain & OI Walls</span>
            <Target className="h-3.5 w-3.5 text-[#F59E0B]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#F59E0B]">
              {cockpit?.max_pain_strike ?? '—'}
            </span>
            <span className="text-[11px] text-[#848E9C]">
              ATM {cockpit?.atm_strike ?? '—'}
            </span>
          </div>
          <div className="mt-1 flex justify-between mono text-[11px]">
            <span className="text-[#089981]">Sup: {cockpit?.max_pe_oi_strike ?? '—'}</span>
            <span className="text-[#F23645]">Res: {cockpit?.max_ce_oi_strike ?? '—'}</span>
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>ATM Straddle & Exp Move</span>
            <Compass className="h-3.5 w-3.5 text-[#22D3EE]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">
              ₹{(cockpit?.atm_straddle ?? 0).toFixed(1)}
            </span>
            <span className="text-xs font-semibold text-[#22D3EE]">
              ±{(cockpit?.expected_move_pct ?? 1).toFixed(2)}%
            </span>
          </div>
          <div className="mt-1 mono text-[11px] text-[#848E9C]">
            Range: {Math.round(cockpit?.expected_low ?? 0)} – {Math.round(cockpit?.expected_high ?? 0)}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#848E9C]">
            <span>Volatility Regime (IVR/IVP)</span>
            <Shield className="h-3.5 w-3.5 text-[#A855F7]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">
              {(cockpit?.atm_iv ?? 14).toFixed(1)}% IV
            </span>
            <span className="text-xs text-[#A855F7]">
              IVR {(cockpit?.iv_rank ?? 35).toFixed(0)} · IVP {(cockpit?.iv_percentile ?? 40).toFixed(0)}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#0B0E14]">
            <div
              className="h-full bg-gradient-to-r from-[#089981] via-[#F59E0B] to-[#F23645]"
              style={{ width: `${cockpit?.iv_percentile ?? 40}%` }}
            />
          </div>
        </div>
      </div>

      {/* Row 3: OI & ΔOI Bar Chart (55%) + Futures Term Structure & Spot Chart (45%) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              {fnoUnderlying} Strike OI Analysis
            </span>
            <div className="flex gap-1 text-[10px]">
              {(
                [
                  ['total', 'Combined OI'],
                  ['delta', 'Intraday ΔOI'],
                  ['pcr', 'PCR by Strike'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setOiTab(k)}
                  className={`rounded border px-2 py-0.5 font-semibold ${
                    oiTab === k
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
            {strikeRows.map((s) => {
              const strikeNum = Number(s.strike);
              const isAtm = Math.abs(strikeNum - (cockpit?.atm_strike ?? 0)) < 25;
              const ceOi = s.ce
                ? ticks[s.ce.symbol_id]?.open_interest
                  ? Number(ticks[s.ce.symbol_id].open_interest)
                  : Number(s.ce.open_interest || 0)
                : 0;
              const peOi = s.pe
                ? ticks[s.pe.symbol_id]?.open_interest
                  ? Number(ticks[s.pe.symbol_id].open_interest)
                  : Number(s.pe.open_interest || 0)
                : 0;
              const ceW = Math.min(100, (ceOi / maxOiVal) * 100);
              const peW = Math.min(100, (peOi / maxOiVal) * 100);
              const strikePcr = ceOi > 0 ? peOi / ceOi : 0;

              return (
                <div
                  key={s.strike}
                  className={`grid grid-cols-12 items-center gap-2 rounded px-2 py-1 text-[11px] mono ${
                    isAtm ? 'bg-[#3B82F6]/10 border border-[#3B82F6]/30' : ''
                  }`}
                >
                  <div className="col-span-2 font-bold text-[#EAECEF]">
                    {s.strike}
                    {isAtm && <span className="ml-1 text-[9px] text-[#3B82F6]">ATM</span>}
                  </div>
                  {oiTab === 'pcr' ? (
                    <div className="col-span-10 flex items-center gap-2">
                      <div className="h-2 flex-1 overflow-hidden rounded bg-[#0B0E14]">
                        <div
                          className="h-full bg-[#22D3EE]"
                          style={{ width: `${Math.min(100, strikePcr * 40)}%` }}
                        />
                      </div>
                      <span className="w-12 text-right text-[#22D3EE]">
                        {strikePcr.toFixed(2)}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="col-span-5 flex items-center justify-end gap-1.5">
                        <span className="text-[10px] text-[#848E9C]">
                          {(ceOi / 1000).toFixed(0)}k
                        </span>
                        <div className="h-2 w-full max-w-[140px] overflow-hidden rounded bg-[#0B0E14]">
                          <div
                            className="ml-auto h-full bg-[#F23645]"
                            style={{ width: `${ceW}%` }}
                          />
                        </div>
                      </div>
                      <div className="col-span-5 flex items-center gap-1.5">
                        <div className="h-2 w-full max-w-[140px] overflow-hidden rounded bg-[#0B0E14]">
                          <div
                            className="h-full bg-[#089981]"
                            style={{ width: `${peW}%` }}
                          />
                        </div>
                        <span className="text-[10px] text-[#848E9C]">
                          {(peOi / 1000).toFixed(0)}k
                        </span>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Futures Term Structure & Spot Chart */}
        <div className="flex flex-col justify-between gap-3 rounded-lg border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-5">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                Futures Term Structure & Rollover
              </span>
              <span className="mono text-[11px] text-[#22D3EE]">
                Rollover: {(cockpit?.rollover_pct ?? 19.4).toFixed(1)}%
              </span>
            </div>
            <div className="space-y-2">
              {(cockpit?.term_structure ?? []).map((pt) => (
                <div
                  key={pt.symbol}
                  className="flex items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-bold text-[#EAECEF]">{pt.label}</div>
                    <div className="mono text-[10px] text-[#848E9C]">{pt.symbol}</div>
                  </div>
                  <div className="text-right mono">
                    <div className="font-semibold text-[#EAECEF]">{formatPrice(pt.ltp)}</div>
                    <div
                      className={`text-[10px] ${
                        pt.backwardation ? 'text-[#F59E0B]' : 'text-[#089981]'
                      }`}
                    >
                      Basis {pt.basis_pts >= 0 ? '+' : ''}
                      {pt.basis_pts.toFixed(1)} pts ({pt.annualized_carry_pct.toFixed(1)}% ann)
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-[#1E2433] pt-2">
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
              <span>{fnoUnderlying} Spot (5m)</span>
              {spotInst && (
                <button
                  type="button"
                  onClick={() => openInTerminal(spotInst.symbol_id)}
                  className="inline-flex items-center gap-1 text-[#3B82F6] hover:underline"
                >
                  Open Terminal <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
            <MiniAreaChart candles={spotCandles} positive />
          </div>
        </div>
      </div>

      {/* Row 4: 4-Quadrant F&O Buildup Matrix */}
      <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4">
        <div className="mb-3 flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#3B82F6]" />
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            4-Quadrant Futures Buildup Matrix (Price Δ vs OI Δ)
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ['LONG_BUILDUP', 'Long Buildup (P↑ OI↑)', '#089981'],
              ['SHORT_BUILDUP', 'Short Buildup (P↓ OI↑)', '#F23645'],
              ['SHORT_COVERING', 'Short Covering (P↑ OI↓)', '#22D3EE'],
              ['LONG_UNWINDING', 'Long Unwinding (P↓ OI↓)', '#F59E0B'],
            ] as const
          ).map(([qKey, qLabel, qCol]) => {
            const items = (cockpit?.buildups ?? []).filter((b) => b.quadrant === qKey);
            return (
              <div
                key={qKey}
                className="rounded-md border border-[#1E2433] bg-[#0B0E14] p-2.5"
              >
                <div
                  className="mb-2 border-b border-[#1E2433] pb-1.5 text-[11px] font-bold"
                  style={{ color: qCol }}
                >
                  {qLabel}
                </div>
                <div className="space-y-1.5">
                  {items.map((b) => (
                    <button
                      key={b.symbol_id}
                      type="button"
                      onClick={() => openInTerminal(b.symbol_id)}
                      className="flex w-full items-center justify-between rounded border border-[#1E2433]/70 bg-[#12161F] px-2 py-1 text-left text-xs hover:border-[#3B82F6]"
                    >
                      <span className="font-bold text-[#EAECEF]">{b.symbol}</span>
                      <div className="flex items-center gap-2 mono text-[10px]">
                        <span className="text-[#EAECEF]">{formatPrice(b.ltp)}</span>
                        <span style={{ color: qCol }}>
                          {b.chg_pct >= 0 ? '+' : ''}
                          {b.chg_pct.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  ))}
                  {items.length === 0 && (
                    <div className="py-2 text-center text-[10px] text-[#848E9C]">None</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Row 5: Compact CE / PE Strike Ladder */}
      <div className="rounded-lg border border-[#1E2433] bg-[#12161F]">
        <div className="flex items-center justify-between border-b border-[#1E2433] px-4 py-2.5">
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            {fnoUnderlying} CE / PE Strike Ladder ({strikeRows.length} Strikes)
          </span>
          <span className="text-[11px] text-[#848E9C]">Click any contract to inspect on Terminal</span>
        </div>
        <div className="max-h-[360px] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
              <tr className="border-b border-[#1E2433]">
                <th className="px-3 py-2 text-right">CE OI</th>
                <th className="px-3 py-2 text-right">CE LTP</th>
                <th className="px-3 py-2 text-center">Strike</th>
                <th className="px-3 py-2 text-left">PE LTP</th>
                <th className="px-3 py-2 text-left">PE OI</th>
              </tr>
            </thead>
            <tbody>
              {strikeRows.map((s) => {
                const strikeNum = Number(s.strike);
                const isAtm = Math.abs(strikeNum - (cockpit?.atm_strike ?? 0)) < 25;
                const ceLtp = s.ce ? (ticks[s.ce.symbol_id]?.ltp ? Number(ticks[s.ce.symbol_id].ltp) : Number(s.ce.ltp || 0)) : 0;
                const peLtp = s.pe ? (ticks[s.pe.symbol_id]?.ltp ? Number(ticks[s.pe.symbol_id].ltp) : Number(s.pe.ltp || 0)) : 0;
                const ceOi = s.ce ? (ticks[s.ce.symbol_id]?.open_interest ? Number(ticks[s.ce.symbol_id].open_interest) : Number(s.ce.open_interest || 0)) : 0;
                const peOi = s.pe ? (ticks[s.pe.symbol_id]?.open_interest ? Number(ticks[s.pe.symbol_id].open_interest) : Number(s.pe.open_interest || 0)) : 0;
                return (
                  <tr
                    key={s.strike}
                    className={`border-b border-[#1E2433]/60 mono ${
                      isAtm ? 'bg-[#3B82F6]/10' : 'hover:bg-[#171C28]/50'
                    }`}
                  >
                    <td className="px-3 py-1.5 text-right text-[#848E9C]">
                      {(ceOi / 1000).toFixed(1)}k
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {s.ce ? (
                        <button
                          type="button"
                          onClick={() => openInTerminal(s.ce!.symbol_id)}
                          className="font-semibold text-[#089981] hover:underline"
                        >
                          {formatPrice(ceLtp)}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-center font-bold text-[#EAECEF]">
                      {s.strike}
                    </td>
                    <td className="px-3 py-1.5 text-left">
                      {s.pe ? (
                        <button
                          type="button"
                          onClick={() => openInTerminal(s.pe!.symbol_id)}
                          className="font-semibold text-[#F23645] hover:underline"
                        >
                          {formatPrice(peLtp)}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-left text-[#848E9C]">
                      {(peOi / 1000).toFixed(1)}k
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
