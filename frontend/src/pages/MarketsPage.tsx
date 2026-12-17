import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  ExternalLink,
  Flame,
  Gauge,
  Layers,
  Scale,
  Search,
  TrendingUp,
} from 'lucide-react';
import { api } from '../api/client';
import { useMarketStore } from '../stores/useMarketStore';
import type { Candle, OptionChainResponse } from '../types/api';
import { formatMoney, formatPrice } from '../utils/format';
import {
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../utils/segment';

interface EnrichedInstrument {
  symbol_id: number;
  instrument_key: string;
  exchange: string;
  symbol: string;
  segment: MarketSegment;
  ltp: number;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  prevClose: number;
  chg: number;
  chgPct: number;
  spreadBps: number;
  imbalancePct: number;
  volume24h: number;
  oi: number;
  hasQuote: boolean;
}

type SortKey = 'symbol' | 'chgPct' | 'ltp' | 'spreadBps' | 'volume24h' | 'oi' | 'imbalancePct';

function formatMiniTime(iso: string, showDate: boolean, showYear = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (showDate) {
    if (showYear) {
      return d.toLocaleDateString([], { day: '2-digit', month: 'short', year: '2-digit' });
    }
    return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function MiniAreaChart({
  candles,
  positive,
  isDaily,
}: {
  candles: Candle[];
  positive: boolean;
  isDaily?: boolean;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (candles.length < 2) {
    return (
      <div className="flex h-40 items-center justify-center text-xs text-[#848E9C]">
        No historical bars loaded for mini chart
      </div>
    );
  }
  const valid = candles
    .map((c) => ({ close: Number(c.close), time: c.time }))
    .filter((c) => Number.isFinite(c.close));
  if (valid.length < 2) return null;

  const firstTs = new Date(valid[0].time).getTime();
  const lastTs = new Date(valid[valid.length - 1].time).getTime();
  const spanMs = lastTs - firstTs;
  const showDate = Boolean(isDaily) || spanMs > 36 * 3600 * 1000;
  const showYear = spanMs > 300 * 86400 * 1000;

  const min = Math.min(...valid.map((v) => v.close));
  const max = Math.max(...valid.map((v) => v.close));
  const mid = (min + max) / 2;
  const span = max - min || 1;
  const w = 500;
  const plotW = 436;
  const h = 148;
  const padTop = 10;
  const padBot = 22;
  const plotH = h - padTop - padBot;

  const pts = valid.map((v, i) => {
    const x = (i / (valid.length - 1)) * plotW;
    const y = padTop + plotH - ((v.close - min) / span) * plotH;
    return { x, y, close: v.close, time: v.time };
  });

  const linePath = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${plotW},${padTop + plotH} L0,${padTop + plotH} Z`;
  const stroke = positive ? '#089981' : '#F23645';

  const gridLevels = [
    { val: max, y: padTop },
    { val: mid, y: padTop + plotH / 2 },
    { val: min, y: padTop + plotH },
  ];
  const timeTicks = [
    pts[0],
    pts[Math.floor((pts.length - 1) * 0.33)],
    pts[Math.floor((pts.length - 1) * 0.66)],
    pts[pts.length - 1],
  ];
  const activePt = hoverIdx !== null ? pts[hoverIdx] : null;

  return (
    <div className="relative select-none">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-40 w-full cursor-crosshair"
        onMouseMove={(e) => {
          const svg = e.currentTarget;
          const ctm = svg.getScreenCTM();
          let relX = 0;
          if (ctm) {
            const p = svg.createSVGPoint();
            p.x = e.clientX;
            p.y = e.clientY;
            relX = p.matrixTransform(ctm.inverse()).x;
          } else {
            const rect = svg.getBoundingClientRect();
            relX = ((e.clientX - rect.left) / rect.width) * w;
          }
          const clamped = Math.max(0, Math.min(plotW, relX));
          const idx = Math.round((clamped / plotW) * (pts.length - 1));
          setHoverIdx(Math.max(0, Math.min(pts.length - 1, idx)));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="mktMiniGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal Gridlines & Right Price Scale Markings */}
        {gridLevels.map((g, idx) => (
          <g key={idx}>
            <line
              x1={0}
              y1={g.y}
              x2={plotW}
              y2={g.y}
              stroke="#1E2433"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <text
              x={plotW + 6}
              y={g.y + 3}
              fill="#848E9C"
              fontSize="9.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {formatPrice(g.val)}
            </text>
          </g>
        ))}

        {/* Area & Line */}
        <path d={areaPath} fill="url(#mktMiniGrad)" />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2" />

        {/* Bottom X-Axis Time Markings + Vertical Ticks */}
        <line
          x1={0}
          y1={padTop + plotH}
          x2={plotW}
          y2={padTop + plotH}
          stroke="#1E2433"
          strokeWidth="1"
        />
        {timeTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={t.x}
              y1={padTop}
              x2={t.x}
              y2={padTop + plotH + 3}
              stroke="#1E2433"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <text
              x={i === 0 ? 2 : i === timeTicks.length - 1 ? plotW - 2 : t.x}
              y={h - 4}
              textAnchor={i === 0 ? 'start' : i === timeTicks.length - 1 ? 'end' : 'middle'}
              fill="#848E9C"
              fontSize="9.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {formatMiniTime(t.time, showDate, showYear)}
            </text>
          </g>
        ))}

        {/* Interactive Hover Crosshair & Tooltip */}
        {activePt && (
          <g>
            <line
              x1={activePt.x}
              y1={padTop}
              x2={activePt.x}
              y2={padTop + plotH}
              stroke="#3B82F6"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <circle cx={activePt.x} cy={activePt.y} r="3.5" fill={stroke} stroke="#EAECEF" strokeWidth="1.2" />
            <g
              transform={`translate(${Math.min(
                plotW - 126,
                Math.max(4, activePt.x - 63)
              )}, 2)`}
            >
              <rect
                rx={3}
                width={126}
                height={18}
                fill="#0B0E14"
                fillOpacity={0.92}
                stroke="#3B82F6"
                strokeOpacity={0.6}
                strokeWidth={0.8}
              />
              <text
                x={63}
                y={12}
                textAnchor="middle"
                fill="#EAECEF"
                fontSize="9.5"
                fontFamily="JetBrains Mono, monospace"
              >
                {formatPrice(activePt.close)} · {formatMiniTime(activePt.time, showDate, showYear)}
              </text>
            </g>
          </g>
        )}
      </svg>
    </div>
  );
}

export function MarketsPage() {
  const navigate = useNavigate();
  const {
    instruments,
    ticks,
    prevCloseById,
    marketSegment,
    setMarketSegment,
    setSelectedSymbolId,
    positions,
  } = useMarketStore();

  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('symbol');
  const [sortDesc, setSortDesc] = useState(false);
  const [rankEpoch, setRankEpoch] = useState(0);
  const [moversTab, setMoversTab] = useState<'gainers' | 'losers'>('gainers');
  const [exchangeFilter, setExchangeFilter] = useState<string>('ALL');
  const [rightTableTab, setRightTableTab] = useState<'active' | 'tight'>('active');
  const [selectedBenchId, setSelectedBenchId] = useState<number | null>(null);
  const [benchCandles, setBenchCandles] = useState<Candle[]>([]);
  const [benchRange, setBenchRange] = useState<'1D' | '1W' | '1M' | '1Y' | 'All'>('1D');
  const [optionChain, setOptionChain] = useState<OptionChainResponse | null>(null);
  const [oiTab, setOiTab] = useState<'combined' | 'pcr'>('combined');

  useEffect(() => {
    setExchangeFilter('ALL');
    setSelectedBenchId(null);
    setRankEpoch((e) => e + 1);
  }, [marketSegment]);

  // Re-rank movers/signals only every 5s so symbols never jump under the cursor
  useEffect(() => {
    const id = window.setInterval(() => setRankEpoch((e) => e + 1), 5000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (marketSegment !== 'FNO') return;
    let cancelled = false;
    api
      .getOptionChain('NIFTY')
      .then((res) => {
        if (!cancelled) setOptionChain(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [marketSegment]);

  const enrichedAll = useMemo<EnrichedInstrument[]>(() => {
    return instruments.map((inst) => {
      const t = ticks[inst.symbol_id];
      const ltp = t ? Number(t.ltp) : 0;
      const bid = t ? Number(t.bid) : 0;
      const ask = t ? Number(t.ask) : 0;
      const bidQty = t ? Number(t.bid_qty) : 0;
      const askQty = t ? Number(t.ask_qty) : 0;
      const prevClose = prevCloseById[inst.symbol_id] ?? 0;
      const chg = prevClose > 0 && ltp > 0 ? ltp - prevClose : 0;
      const chgPct = prevClose > 0 && ltp > 0 ? (chg / prevClose) * 100 : 0;
      const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : ltp;
      const spreadBps =
        bid > 0 && ask > 0 && mid > 0 ? ((ask - bid) / mid) * 10000 : 0;
      const totalDepth = bidQty + askQty;
      const imbalancePct = totalDepth > 0 ? (bidQty / totalDepth) * 100 : 50;
      const volume24h = t?.volume_24h ? Number(t.volume_24h) : 0;
      const oi = t?.open_interest ? Number(t.open_interest) : 0;
      const [rawExch, rawSym] = inst.instrument_key.includes(':')
        ? inst.instrument_key.split(':', 2)
        : ['NSE', inst.instrument_key];

      return {
        symbol_id: inst.symbol_id,
        instrument_key: inst.instrument_key,
        exchange: rawExch,
        symbol: rawSym,
        segment: getInstrumentSegment(inst.instrument_key),
        ltp,
        bid,
        ask,
        bidQty,
        askQty,
        prevClose,
        chg,
        chgPct,
        spreadBps,
        imbalancePct,
        volume24h: Number.isFinite(volume24h) ? volume24h : 0,
        oi: Number.isFinite(oi) ? oi : 0,
        hasQuote: Boolean(t && ltp > 0),
      };
    });
  }, [instruments, ticks, prevCloseById]);

  const activeRows = useMemo(
    () => enrichedAll.filter((i) => i.segment === marketSegment),
    [enrichedAll, marketSegment]
  );
  const quotedRows = useMemo(
    () => activeRows.filter((i) => i.hasQuote),
    [activeRows]
  );

  // Benchmark tabs for the top Index/Benchmark Overview card (up to 6)
  const benchmarks = useMemo(() => {
    const preferredKeys =
      marketSegment === 'EQUITY'
        ? ['NSE:NIFTY50', 'NSE:BANKNIFTY', 'BSE:SENSEX', 'NSE:FINNIFTY', 'NASDAQ:QQQ', 'NYSE:SPY']
        : marketSegment === 'FNO'
          ? ['NFO:NIFTY_FUT', 'NFO:BANKNIFTY_FUT', 'NFO:FINNIFTY_FUT', 'NSE:NIFTY50']
          : ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'BINANCE:SOLUSDT', 'BINANCE:BNBUSDT'];

    const picked: EnrichedInstrument[] = [];
    for (const k of preferredKeys) {
      const found = enrichedAll.find((i) => i.instrument_key === k);
      if (found) picked.push(found);
    }
    for (const r of quotedRows) {
      if (picked.length >= 6) break;
      if (!picked.some((p) => p.symbol_id === r.symbol_id)) picked.push(r);
    }
    return picked;
  }, [enrichedAll, quotedRows, marketSegment]);

  const activeBench =
    benchmarks.find((b) => b.symbol_id === selectedBenchId) ?? benchmarks[0] ?? null;

  useEffect(() => {
    if (!activeBench) {
      setBenchCandles([]);
      return;
    }
    let cancelled = false;
    const rangeCfg: Record<
      '1D' | '1W' | '1M' | '1Y' | 'All',
      { iv: '5m' | '15m' | '1h' | '1d'; limit: number }
    > = {
      '1D': { iv: '5m', limit: 80 },
      '1W': { iv: '15m', limit: 160 },
      '1M': { iv: '1h', limit: 220 },
      '1Y': { iv: '1d', limit: 260 },
      All: { iv: '1d', limit: 1000 },
    };
    const { iv, limit } = rangeCfg[benchRange];
    api
      .getCandles(activeBench.symbol_id, iv, limit)
      .then((rows) => {
        if (cancelled) return;
        const sorted = [...rows].sort(
          (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime()
        );
        setBenchCandles(sorted);
      })
      .catch(() => {
        if (!cancelled) setBenchCandles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeBench?.symbol_id, benchRange]);

  const benchStats = useMemo(() => {
    if (benchCandles.length === 0) {
      return {
        open: activeBench?.ltp ?? 0,
        high: activeBench?.ltp ?? 0,
        low: activeBench?.ltp ?? 0,
        close: activeBench?.prevClose || activeBench?.ltp || 0,
        posPct: 50,
      };
    }
    const open = Number(benchCandles[0].open);
    const high = Math.max(...benchCandles.map((c) => Number(c.high)));
    const low = Math.min(...benchCandles.map((c) => Number(c.low)).filter((v) => v > 0));
    const close = activeBench?.prevClose || Number(benchCandles[benchCandles.length - 1].close);
    const cur = activeBench?.ltp || Number(benchCandles[benchCandles.length - 1].close);
    const span = high - low;
    const posPct = span > 0 ? Math.max(0, Math.min(100, ((cur - low) / span) * 100)) : 50;
    return { open, high, low, close, posPct };
  }, [benchCandles, activeBench]);

  // Deep Ratios & Metrics
  const metrics = useMemo(() => {
    const adv = quotedRows.filter((i) => i.chgPct > 0).length;
    const dec = quotedRows.filter((i) => i.chgPct < 0).length;
    const flat = quotedRows.length - adv - dec;
    const adRatio = dec > 0 ? adv / dec : adv > 0 ? adv : 0;
    const breadthPct = quotedRows.length > 0 ? (adv / quotedRows.length) * 100 : 50;
    const avgChg =
      quotedRows.length > 0
        ? quotedRows.reduce((s, x) => s + x.chgPct, 0) / quotedRows.length
        : 0;
    const withSpread = quotedRows.filter((x) => x.spreadBps > 0);
    const avgSpreadBps =
      withSpread.length > 0
        ? withSpread.reduce((s, x) => s + x.spreadBps, 0) / withSpread.length
        : 0;
    const avgImbalance =
      quotedRows.length > 0
        ? quotedRows.reduce((s, x) => s + x.imbalancePct, 0) / quotedRows.length
        : 50;
    const totalVol = quotedRows.reduce((s, x) => s + x.volume24h, 0);

    // Breakdown by exchange or F&O type
    const breakdownMap = new Map<string, { count: number; avgChg: number; sumChg: number }>();
    for (const r of activeRows) {
      const key =
        marketSegment === 'FNO'
          ? r.instrument_key.endsWith('CE')
            ? 'Calls (CE)'
            : r.instrument_key.endsWith('PE')
              ? 'Puts (PE)'
              : 'Futures'
          : r.exchange;
      const prev = breakdownMap.get(key) ?? { count: 0, avgChg: 0, sumChg: 0 };
      prev.count += 1;
      if (r.hasQuote) prev.sumChg += r.chgPct;
      breakdownMap.set(key, prev);
    }
    const breakdown = Array.from(breakdownMap.entries()).map(([label, v]) => ({
      label,
      count: v.count,
      pct: activeRows.length > 0 ? (v.count / activeRows.length) * 100 : 0,
      avgChg: v.count > 0 ? v.sumChg / v.count : 0,
    }));

    // F&O Option Chain OI Analysis
    let ceOi = 0;
    let peOi = 0;
    let maxOiStrike: { strike: number; oi: number } | null = null;
    if (optionChain) {
      for (const row of optionChain.strikes) {
        const cOi = row.ce.open_interest ?? 0;
        const pOi = row.pe.open_interest ?? 0;
        ceOi += cOi;
        peOi += pOi;
        const comb = cOi + pOi;
        if (!maxOiStrike || comb > maxOiStrike.oi) {
          maxOiStrike = { strike: row.strike, oi: comb };
        }
      }
    }
    const pcr = ceOi > 0 ? peOi / ceOi : 0;
    const niftySpot = enrichedAll.find((i) => i.instrument_key === 'NSE:NIFTY50')?.ltp ?? 0;
    const niftyFut = enrichedAll.find((i) => i.instrument_key === 'NFO:NIFTY_FUT')?.ltp ?? 0;
    const futBasis = niftySpot > 0 && niftyFut > 0 ? niftyFut - niftySpot : 0;
    const futBasisBps = niftySpot > 0 && futBasis !== 0 ? (futBasis / niftySpot) * 10000 : 0;

    const byId = new Map(enrichedAll.map((e) => [e.symbol_id, e]));
    const segPositions = positions.filter((p) => {
      if (Number(p.net_qty) === 0) return false;
      return byId.get(p.symbol_id)?.segment === marketSegment;
    });
    const segUnrealizedPnl = segPositions.reduce((s, p) => {
      const qty = Number(p.net_qty);
      const entry = Number(p.avg_entry_price);
      const ltp = byId.get(p.symbol_id)?.ltp || entry;
      return s + (ltp - entry) * qty;
    }, 0);

    return {
      adv,
      dec,
      flat,
      adRatio,
      breadthPct,
      avgChg,
      avgSpreadBps,
      avgImbalance,
      totalVol,
      breakdown,
      ceOi,
      peOi,
      pcr,
      maxOiStrike,
      niftySpot,
      niftyFut,
      futBasis,
      futBasisBps,
      segPositionCount: segPositions.length,
      segUnrealizedPnl,
    };
  }, [activeRows, quotedRows, enrichedAll, marketSegment, optionChain, positions]);

  // Dual Movers tables
  const exchangeOptions = useMemo(() => {
    const set = new Set<string>(['ALL']);
    for (const r of activeRows) set.add(r.exchange);
    return Array.from(set);
  }, [activeRows]);

  const quotedById = useMemo(
    () => new Map(quotedRows.map((r) => [r.symbol_id, r])),
    [quotedRows]
  );
  const quotedRowsRef = useRef(quotedRows);
  quotedRowsRef.current = quotedRows;

  const leftMoverIds = useMemo(() => {
    const base = quotedRowsRef.current.filter(
      (r) => exchangeFilter === 'ALL' || r.exchange === exchangeFilter
    );
    return [...base]
      .sort((a, b) => (moversTab === 'gainers' ? b.chgPct - a.chgPct : a.chgPct - b.chgPct))
      .slice(0, 6)
      .map((r) => r.symbol_id);
  }, [rankEpoch, quotedRows.length, exchangeFilter, moversTab, marketSegment]);

  const leftMoverRows = useMemo(
    () =>
      leftMoverIds
        .map((id) => quotedById.get(id))
        .filter((r): r is EnrichedInstrument => Boolean(r)),
    [leftMoverIds, quotedById]
  );

  const rightMoverIds = useMemo(() => {
    const base = quotedRowsRef.current.filter(
      (r) => exchangeFilter === 'ALL' || r.exchange === exchangeFilter
    );
    if (rightTableTab === 'active') {
      return [...base]
        .sort((a, b) =>
          marketSegment === 'FNO' ? b.oi - a.oi : b.volume24h - a.volume24h
        )
        .slice(0, 6)
        .map((r) => r.symbol_id);
    }
    return [...base]
      .filter((r) => r.spreadBps > 0)
      .sort((a, b) => a.spreadBps - b.spreadBps)
      .slice(0, 6)
      .map((r) => r.symbol_id);
  }, [rankEpoch, quotedRows.length, exchangeFilter, rightTableTab, marketSegment]);

  const rightMoverRows = useMemo(
    () =>
      rightMoverIds
        .map((id) => quotedById.get(id))
        .filter((r): r is EnrichedInstrument => Boolean(r)),
    [rightMoverIds, quotedById]
  );

  // Live Trading Signals derived from actual quote dispersion & orderbook imbalance (re-ranked every 5s)
  const signalMeta = useMemo(() => {
    const list = quotedRowsRef.current;
    const bullImbal = [...list]
      .filter((r) => r.imbalancePct >= 58)
      .sort((a, b) => b.imbalancePct - a.imbalancePct)[0];
    const bearImbal = [...list]
      .filter((r) => r.imbalancePct <= 42)
      .sort((a, b) => a.imbalancePct - b.imbalancePct)[0];
    const topMom = [...list].sort(
      (a, b) => Math.abs(b.chgPct) - Math.abs(a.chgPct)
    )[0];
    return {
      bullId: bullImbal?.symbol_id ?? null,
      bearId: bearImbal?.symbol_id ?? null,
      momId: topMom?.symbol_id ?? null,
    };
  }, [rankEpoch, quotedRows.length, marketSegment]);

  const liveSignals = useMemo(() => {
    const bullImbal = signalMeta.bullId ? quotedById.get(signalMeta.bullId) : undefined;
    const bearImbal = signalMeta.bearId ? quotedById.get(signalMeta.bearId) : undefined;
    const topMom = signalMeta.momId ? quotedById.get(signalMeta.momId) : undefined;
    return [
      bullImbal && {
        tag: 'Bid Accumulation (Bullish)',
        tone: 'bull' as const,
        row: bullImbal,
        detail: `Bid Depth ${bullImbal.imbalancePct.toFixed(0)}% · Spread ${bullImbal.spreadBps.toFixed(1)} bps`,
      },
      bearImbal && {
        tag: 'Ask Pressure (Bearish)',
        tone: 'bear' as const,
        row: bearImbal,
        detail: `Ask Depth ${(100 - bearImbal.imbalancePct).toFixed(0)}% · Spread ${bearImbal.spreadBps.toFixed(1)} bps`,
      },
      topMom && {
        tag: 'Highest Momentum Mover',
        tone: topMom.chgPct >= 0 ? ('bull' as const) : ('bear' as const),
        row: topMom,
        detail: `${topMom.chgPct >= 0 ? '+' : ''}${topMom.chgPct.toFixed(2)}% session move`,
      },
    ].filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [signalMeta, quotedById]);

  const filteredTableRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q
      ? activeRows.filter(
          (r) =>
            r.symbol.toLowerCase().includes(q) ||
            r.instrument_key.toLowerCase().includes(q) ||
            r.exchange.toLowerCase().includes(q)
        )
      : quotedRows.length > 0
        ? quotedRows
        : activeRows.slice(0, 60);

    return [...base]
      .sort((a, b) => {
        if (sortBy === 'symbol') {
          return sortDesc
            ? b.symbol.localeCompare(a.symbol)
            : a.symbol.localeCompare(b.symbol);
        }
        return sortDesc ? b[sortBy] - a[sortBy] : a[sortBy] - b[sortBy];
      })
      .slice(0, 100);
  }, [activeRows, quotedRows, query, sortBy, sortDesc]);

  const openInTerminal = (symbolId: number, seg: MarketSegment) => {
    setMarketSegment(seg);
    setSelectedSymbolId(symbolId);
    navigate('/');
  };

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortDesc((v) => !v);
    else {
      setSortBy(key);
      setSortDesc(true);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#0B0E14] p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2433] pb-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-[#EAECEF]">
            {MARKET_SEGMENT_LABELS[marketSegment]} Markets Discovery
          </h1>
          <p className="text-xs text-[#848E9C]">
            Real-time benchmark overview, top movers, breadth ratios, orderbook signals, and market matrix for {MARKET_SEGMENT_LABELS[marketSegment]}.
          </p>
        </div>
        <span className="rounded-md border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-3 py-1 text-xs font-semibold text-[#3B82F6]">
          {MARKET_SEGMENT_LABELS[marketSegment]} Segment
        </span>
      </div>

      {/* 1. Angel One Style Index / Benchmark Overview Card */}
      {benchmarks.length > 0 && (
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F]">
          {/* Benchmark Tabs */}
          <div className="flex items-center overflow-x-auto border-b border-[#1E2433]">
            {benchmarks.map((b) => {
              const isSel = activeBench?.symbol_id === b.symbol_id;
              const up = b.chgPct >= 0;
              return (
                <button
                  key={b.symbol_id}
                  type="button"
                  onClick={() => setSelectedBenchId(b.symbol_id)}
                  className={`min-w-[140px] border-b-2 px-4 py-2.5 text-left transition-colors ${
                    isSel
                      ? 'border-[#3B82F6] bg-[#171C28]/70'
                      : 'border-transparent hover:bg-[#171C28]/40'
                  }`}
                >
                  <div className="text-xs font-bold text-[#EAECEF]">{b.symbol}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 mono text-[11px]">
                    <span className="text-[#EAECEF]">
                      {b.ltp > 0 ? formatPrice(b.ltp) : '—'}
                    </span>
                    <span className={up ? 'text-[#089981]' : 'text-[#F23645]'}>
                      {up ? '▲' : '▼'} {b.chgPct >= 0 ? '+' : ''}
                      {b.chgPct.toFixed(2)}%
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Left: Day's High/Low Range Slider & OHLC | Right: Live Mini Area Chart */}
          {activeBench && (
            <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-2">
              <div className="flex flex-col justify-between space-y-4">
                <div>
                  <div className="flex items-center justify-between text-xs text-[#848E9C]">
                    <span>Session High / Low Range</span>
                    <button
                      type="button"
                      onClick={() => openInTerminal(activeBench.symbol_id, activeBench.segment)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3B82F6] hover:underline"
                    >
                      Open in Terminal <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="relative mt-4 h-1.5 w-full rounded-full bg-gradient-to-r from-[#F23645] via-[#F59E0B] to-[#089981]">
                    <div
                      className="absolute -top-1.5 h-4 w-1.5 -translate-x-1/2 rounded-full bg-white shadow"
                      style={{ left: `${benchStats.posPct}%` }}
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between mono text-xs">
                    <div>
                      <div className="font-semibold text-[#EAECEF]">
                        {formatPrice(benchStats.low)}
                      </div>
                      <div className="text-[10px] text-[#848E9C]">Low</div>
                    </div>
                    <div className="text-right">
                      <div className="font-semibold text-[#EAECEF]">
                        {formatPrice(benchStats.high)}
                      </div>
                      <div className="text-[10px] text-[#848E9C]">High</div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-3 border-t border-[#1E2433] pt-3 mono text-xs">
                  <div>
                    <div className="text-[10px] text-[#848E9C]">Open</div>
                    <div className="font-semibold text-[#EAECEF]">
                      {formatPrice(benchStats.open)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">High</div>
                    <div className="font-semibold text-[#089981]">
                      {formatPrice(benchStats.high)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">Low</div>
                    <div className="font-semibold text-[#F23645]">
                      {formatPrice(benchStats.low)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#848E9C]">Prev Close</div>
                    <div className="font-semibold text-[#EAECEF]">
                      {formatPrice(benchStats.close)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col justify-between border-t border-[#1E2433] pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
                <MiniAreaChart
                  candles={benchCandles}
                  positive={activeBench.chgPct >= 0}
                  isDaily={benchRange === '1Y' || benchRange === 'All'}
                />
                <div className="mt-2 flex items-center justify-between">
                  <div className="flex items-center gap-1">
                    {(['1D', '1W', '1M', '1Y', 'All'] as const).map((rg) => (
                      <button
                        key={rg}
                        type="button"
                        onClick={() => setBenchRange(rg)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                          benchRange === rg
                            ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                            : 'border-[#1E2433] text-[#848E9C] hover:text-[#EAECEF]'
                        }`}
                      >
                        {rg}
                      </button>
                    ))}
                  </div>
                  <span className="mono text-[11px] text-[#848E9C]">
                    Spread: {activeBench.spreadBps.toFixed(1)} bps
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2. Key Ratios & Breadth Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#848E9C]">
            <span>Advance / Decline Ratio</span>
            <Scale className="h-3.5 w-3.5 text-[#3B82F6]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="mono text-xl font-bold text-[#EAECEF]">
              {metrics.adRatio.toFixed(2)}
            </span>
            <span className="mono text-xs text-[#848E9C]">
              <span className="text-[#089981]">{metrics.adv}↑</span> ·{' '}
              <span className="text-[#F23645]">{metrics.dec}↓</span> · {metrics.flat}–
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#F23645]/40">
            <div className="h-full bg-[#089981]" style={{ width: `${metrics.breadthPct}%` }} />
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#848E9C]">
            <span>Segment Momentum</span>
            <Activity className="h-3.5 w-3.5 text-[#F59E0B]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span
              className={`mono text-xl font-bold ${
                metrics.avgChg >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
              }`}
            >
              {metrics.avgChg >= 0 ? '+' : ''}
              {metrics.avgChg.toFixed(2)}%
            </span>
            <span className="mono text-xs text-[#848E9C]">
              {quotedRows.length}/{activeRows.length} quoted
            </span>
          </div>
          <div className="mt-2 text-[11px] text-[#848E9C]">
            Open Positions: {metrics.segPositionCount} (
            <span
              className={
                metrics.segUnrealizedPnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
              }
            >
              {formatMoney(
                metrics.segUnrealizedPnl,
                marketSegment === 'CRYPTO' ? 'USDT' : 'INR'
              )}
            </span>
            )
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#848E9C]">
            <span>Liquidity &amp; Imbalance</span>
            <Gauge className="h-3.5 w-3.5 text-[#089981]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="mono text-xl font-bold text-[#EAECEF]">
              {metrics.avgSpreadBps.toFixed(2)}{' '}
              <span className="text-xs font-normal text-[#848E9C]">bps</span>
            </span>
            <span className="mono text-xs text-[#848E9C]">
              Bid {metrics.avgImbalance.toFixed(0)}% / Ask{' '}
              {(100 - metrics.avgImbalance).toFixed(0)}%
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#F23645]/40">
            <div className="h-full bg-[#3B82F6]" style={{ width: `${metrics.avgImbalance}%` }} />
          </div>
        </div>

        {marketSegment === 'FNO' ? (
          <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#848E9C]">
              <span>PCR &amp; Futures Basis</span>
              <Layers className="h-3.5 w-3.5 text-[#A855F7]" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="mono text-xl font-bold text-[#EAECEF]">
                {metrics.pcr.toFixed(2)}
              </span>
              <span className="mono text-xs text-[#848E9C]">
                Basis {metrics.futBasis >= 0 ? '+' : ''}
                {metrics.futBasis.toFixed(1)} ({metrics.futBasisBps.toFixed(1)} bps)
              </span>
            </div>
            <div className="mt-2 text-[11px] text-[#848E9C]">
              Max OI Strike: {metrics.maxOiStrike ? metrics.maxOiStrike.strike : '—'}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[#848E9C]">
              <span>24h Quoted Volume</span>
              <BarChart2 className="h-3.5 w-3.5 text-[#A855F7]" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="mono text-xl font-bold text-[#EAECEF]">
                {metrics.totalVol > 0
                  ? metrics.totalVol >= 1_000_000
                    ? `${(metrics.totalVol / 1_000_000).toFixed(2)}M`
                    : metrics.totalVol.toLocaleString(undefined, { maximumFractionDigits: 0 })
                  : '—'}
              </span>
              <span className="mono text-xs text-[#848E9C]">
                {metrics.breakdown.length} venues
              </span>
            </div>
            <div className="mt-2 truncate text-[11px] text-[#848E9C]">
              {metrics.breakdown.map((b) => `${b.label} (${b.count})`).join(' · ')}
            </div>
          </div>
        )}
      </div>

      {/* 3. F&O Specific Angel One Sections: Call/Put Watchlist + OI Analysis Bar Chart */}
      {marketSegment === 'FNO' && optionChain && (
        <div className="space-y-4">
          {/* CE / PE Side-by-Side Watchlist */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {(['ce', 'pe'] as const).map((sideKey) => {
              const isCall = sideKey === 'ce';
              const spot = optionChain.spot_price ? Number(optionChain.spot_price) : 24650;
              return (
                <div
                  key={sideKey}
                  className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5"
                >
                  <div className="mb-2 flex items-center justify-between">
                    <span className="flex items-center gap-2 text-xs font-bold text-[#EAECEF]">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                          isCall
                            ? 'bg-[#A855F7]/20 text-[#A855F7]'
                            : 'bg-[#F59E0B]/20 text-[#F59E0B]'
                        }`}
                      >
                        {isCall ? 'CE' : 'PE'}
                      </span>
                      {isCall ? 'Call Options' : 'Put Options'} ({optionChain.expiry})
                    </span>
                    <span className="mono text-[11px] text-[#848E9C]">
                      Spot: {formatPrice(spot)}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {optionChain.strikes.slice(0, 7).map((row) => {
                      const leg = row[sideKey];
                      const diff = Math.abs(row.strike - spot);
                      const moneyness =
                        diff <= 35
                          ? 'ATM'
                          : isCall
                            ? row.strike < spot
                              ? 'ITM'
                              : 'OTM'
                            : row.strike > spot
                              ? 'ITM'
                              : 'OTM';
                      return (
                        <button
                          key={leg.symbol_id}
                          type="button"
                          onClick={() => openInTerminal(leg.symbol_id, 'FNO')}
                          className="flex w-full items-center justify-between rounded border border-[#1E2433]/60 bg-[#0B0E14]/70 px-2.5 py-1.5 text-xs hover:border-[#3B82F6]/50"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[#EAECEF]">
                              NIFTY {row.strike}
                            </span>
                            <span
                              className={`rounded px-1 py-0.2 text-[9px] font-bold ${
                                moneyness === 'ATM'
                                  ? 'bg-[#A855F7]/20 text-[#A855F7]'
                                  : moneyness === 'ITM'
                                    ? 'bg-[#089981]/20 text-[#089981]'
                                    : 'bg-[#1E2433] text-[#848E9C]'
                              }`}
                            >
                              {moneyness}
                            </span>
                          </div>
                          <div className="flex items-center gap-4 mono">
                            <span className="text-[11px] text-[#848E9C]">
                              OI: {leg.open_interest?.toLocaleString() ?? '—'}
                            </span>
                            <span className="font-semibold text-[#EAECEF]">
                              {leg.ltp ? formatPrice(leg.ltp) : '—'}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* OI Analysis Bar Chart */}
          <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                  OI Analysis (Call OI vs Put OI)
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setOiTab('combined')}
                    className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                      oiTab === 'combined'
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                        : 'border-[#1E2433] text-[#848E9C]'
                    }`}
                  >
                    Open Interest
                  </button>
                  <button
                    type="button"
                    onClick={() => setOiTab('pcr')}
                    className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                      oiTab === 'pcr'
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                        : 'border-[#1E2433] text-[#848E9C]'
                    }`}
                  >
                    Strike PCR
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-4 text-[11px]">
                <span className="flex items-center gap-1.5 text-[#848E9C]">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#F23645]" /> Call OI
                </span>
                <span className="flex items-center gap-1.5 text-[#848E9C]">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#089981]" /> Put OI
                </span>
              </div>
            </div>

            {(() => {
              const maxOi = Math.max(
                1,
                ...optionChain.strikes.flatMap((s) => [
                  s.ce.open_interest ?? 0,
                  s.pe.open_interest ?? 0,
                ])
              );
              return (
                <div className="grid grid-cols-6 gap-2 pt-2 sm:grid-cols-11">
                  {optionChain.strikes.map((row) => {
                    const cOi = row.ce.open_interest ?? 0;
                    const pOi = row.pe.open_interest ?? 0;
                    const cPct = (cOi / maxOi) * 100;
                    const pPct = (pOi / maxOi) * 100;
                    const strikePcr = cOi > 0 ? (pOi / cOi).toFixed(2) : '—';
                    return (
                      <div key={row.strike} className="flex flex-col items-center">
                        <div className="flex h-32 w-full items-end justify-center gap-1 border-b border-[#1E2433] pb-1">
                          <div
                            title={`CE OI: ${cOi.toLocaleString()}`}
                            className="w-2.5 rounded-t bg-[#F23645]/85 transition-all"
                            style={{ height: `${Math.max(4, cPct)}%` }}
                          />
                          <div
                            title={`PE OI: ${pOi.toLocaleString()}`}
                            className="w-2.5 rounded-t bg-[#089981]/85 transition-all"
                            style={{ height: `${Math.max(4, pPct)}%` }}
                          />
                        </div>
                        <div className="mt-1 mono text-[10px] text-[#EAECEF]">
                          {row.strike}
                        </div>
                        {oiTab === 'pcr' && (
                          <div className="mono text-[9px] text-[#848E9C]">
                            {strikePcr}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* 4. Angel One Dual Movers Tables */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Left: Gainers / Losers with Exchange Filter */}
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setMoversTab('gainers')}
                className={`flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-semibold ${
                  moversTab === 'gainers'
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                Gainers
              </button>
              <button
                type="button"
                onClick={() => setMoversTab('losers')}
                className={`flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-semibold ${
                  moversTab === 'losers'
                    ? 'border-[#F23645] bg-[#F23645]/15 text-[#F23645]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                <ArrowDownRight className="h-3.5 w-3.5" />
                Losers
              </button>
            </div>

            <div className="flex items-center gap-1">
              {exchangeOptions.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setExchangeFilter(ex)}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                    exchangeFilter === ex
                      ? 'bg-[#171C28] text-[#EAECEF] ring-1 ring-[#3B82F6]/40'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-[#1E2433]/60">
            {leftMoverRows.map((r) => (
              <button
                key={r.symbol_id}
                type="button"
                onClick={() => openInTerminal(r.symbol_id, r.segment)}
                className="flex w-full items-center justify-between py-2 text-xs hover:bg-[#171C28]/50 px-1 rounded"
              >
                <div className="text-left">
                  <div className="font-semibold text-[#EAECEF]">{r.symbol}</div>
                  <div className="text-[10px] text-[#848E9C]">{r.exchange}</div>
                </div>
                <div className="flex items-center gap-4 mono">
                  <span className="text-[#EAECEF]">{formatPrice(r.ltp)}</span>
                  <span className="text-[#848E9C]">
                    {r.chg >= 0 ? '+' : ''}
                    {r.chg.toFixed(2)}
                  </span>
                  <span
                    className={`min-w-[60px] rounded px-1.5 py-0.5 text-right text-[11px] font-semibold ${
                      r.chgPct >= 0
                        ? 'bg-[#089981]/15 text-[#089981]'
                        : 'bg-[#F23645]/15 text-[#F23645]'
                    }`}
                  >
                    {r.chgPct >= 0 ? '+' : ''}
                    {r.chgPct.toFixed(2)}%
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Right: Most Active / Tightest Spread */}
        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setRightTableTab('active')}
                className={`rounded border px-2.5 py-1 text-xs font-semibold ${
                  rightTableTab === 'active'
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                {marketSegment === 'FNO' ? 'Highest OI' : 'Most Active (Vol)'}
              </button>
              <button
                type="button"
                onClick={() => setRightTableTab('tight')}
                className={`rounded border px-2.5 py-1 text-xs font-semibold ${
                  rightTableTab === 'tight'
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                Tightest Spread
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#1E2433]/60">
            {rightMoverRows.map((r) => (
              <button
                key={r.symbol_id}
                type="button"
                onClick={() => openInTerminal(r.symbol_id, r.segment)}
                className="flex w-full items-center justify-between py-2 text-xs hover:bg-[#171C28]/50 px-1 rounded"
              >
                <div className="text-left">
                  <div className="font-semibold text-[#EAECEF]">{r.symbol}</div>
                  <div className="text-[10px] text-[#848E9C]">{r.exchange}</div>
                </div>
                <div className="flex items-center gap-4 mono">
                  <span className="text-[#EAECEF]">{formatPrice(r.ltp)}</span>
                  <span className="text-[11px] text-[#848E9C]">
                    {rightTableTab === 'tight'
                      ? `${r.spreadBps.toFixed(2)} bps`
                      : marketSegment === 'FNO'
                        ? `OI ${r.oi.toLocaleString()}`
                        : `Vol ${r.volume24h.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
                  </span>
                  <span
                    className={`min-w-[60px] rounded px-1.5 py-0.5 text-right text-[11px] font-semibold ${
                      r.chgPct >= 0
                        ? 'bg-[#089981]/15 text-[#089981]'
                        : 'bg-[#F23645]/15 text-[#F23645]'
                    }`}
                  >
                    {r.chgPct >= 0 ? '+' : ''}
                    {r.chgPct.toFixed(2)}%
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 5. Live Orderbook Signals & Venue Heatmap */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            <TrendingUp className="h-4 w-4 text-[#3B82F6]" />
            Live Market Signals
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {liveSignals.length === 0 ? (
              <div className="col-span-3 py-4 text-center text-xs text-[#848E9C]">
                Waiting for live orderbook &amp; momentum signals...
              </div>
            ) : (
              liveSignals.map((sig) => (
                <button
                  key={sig.tag}
                  type="button"
                  onClick={() => openInTerminal(sig.row.symbol_id, sig.row.segment)}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    sig.tone === 'bull'
                      ? 'border-[#089981]/35 bg-[#089981]/5 hover:border-[#089981]'
                      : 'border-[#F23645]/35 bg-[#F23645]/5 hover:border-[#F23645]'
                  }`}
                >
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
                    {sig.tag}
                  </div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="font-bold text-[#EAECEF]">{sig.row.symbol}</span>
                    <span className="mono text-xs text-[#EAECEF]">
                      {formatPrice(sig.row.ltp)}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[#848E9C]">{sig.detail}</div>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="rounded-lg border border-[#1E2433] bg-[#12161F] p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              <Flame className="h-4 w-4 text-[#3B82F6]" />
              Venue Heatmap
            </span>
            <span className="mono text-[11px] text-[#848E9C]">
              {activeRows.length} total
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {metrics.breakdown.map((b) => (
              <div
                key={b.label}
                className={`rounded border p-2.5 ${
                  b.avgChg >= 0
                    ? 'border-[#089981]/30 bg-[#089981]/10'
                    : 'border-[#F23645]/30 bg-[#F23645]/10'
                }`}
              >
                <div className="text-xs font-bold text-[#EAECEF]">{b.label}</div>
                <div className="mt-0.5 mono text-[11px] text-[#848E9C]">
                  {b.count} ({b.pct.toFixed(0)}%)
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 6. Full Segment Market Matrix */}
      <div className="rounded-lg border border-[#1E2433] bg-[#12161F]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] px-4 py-2.5">
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            {MARKET_SEGMENT_LABELS[marketSegment]} Market Matrix
          </span>
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#848E9C]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${MARKET_SEGMENT_LABELS[marketSegment]}...`}
              className="w-full rounded border border-[#1E2433] bg-[#0B0E14] py-1 pl-8 pr-2.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1E2433] bg-[#0B0E14]/60 text-[10px] uppercase tracking-wider text-[#848E9C]">
              <tr>
                <th className="px-4 py-2">Symbol</th>
                <th className="px-3 py-2">Exchange</th>
                <th
                  onClick={() => toggleSort('ltp')}
                  className="cursor-pointer px-3 py-2 text-right hover:text-[#EAECEF]"
                >
                  LTP {sortBy === 'ltp' ? (sortDesc ? '▼' : '▲') : ''}
                </th>
                <th
                  onClick={() => toggleSort('chgPct')}
                  className="cursor-pointer px-3 py-2 text-right hover:text-[#EAECEF]"
                >
                  Chg % {sortBy === 'chgPct' ? (sortDesc ? '▼' : '▲') : ''}
                </th>
                <th
                  onClick={() => toggleSort('spreadBps')}
                  className="cursor-pointer px-3 py-2 text-right hover:text-[#EAECEF]"
                >
                  Spread (bps) {sortBy === 'spreadBps' ? (sortDesc ? '▼' : '▲') : ''}
                </th>
                <th
                  onClick={() => toggleSort('imbalancePct')}
                  className="cursor-pointer px-3 py-2 text-right hover:text-[#EAECEF]"
                >
                  Bid Imbal {sortBy === 'imbalancePct' ? (sortDesc ? '▼' : '▲') : ''}
                </th>
                <th
                  onClick={() => toggleSort(marketSegment === 'FNO' ? 'oi' : 'volume24h')}
                  className="cursor-pointer px-3 py-2 text-right hover:text-[#EAECEF]"
                >
                  {marketSegment === 'FNO' ? 'Open Interest' : '24h Vol'}
                </th>
                <th className="px-4 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {filteredTableRows.map((r) => (
                <tr key={r.symbol_id} className="hover:bg-[#171C28]/60">
                  <td className="px-4 py-2 font-semibold text-[#EAECEF]">
                    {r.symbol}
                  </td>
                  <td className="px-3 py-2 text-[#848E9C]">{r.exchange}</td>
                  <td className="px-3 py-2 text-right mono text-[#EAECEF]">
                    {r.ltp > 0 ? formatPrice(r.ltp) : '—'}
                  </td>
                  <td
                    className={`px-3 py-2 text-right mono font-semibold ${
                      r.chgPct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {r.hasQuote
                      ? `${r.chgPct >= 0 ? '+' : ''}${r.chgPct.toFixed(2)}%`
                      : '—'}
                  </td>
                  <td className="px-3 py-2 text-right mono text-[#848E9C]">
                    {r.spreadBps > 0 ? r.spreadBps.toFixed(2) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right mono text-[#EAECEF]">
                    {r.hasQuote ? `${r.imbalancePct.toFixed(0)}%` : '—'}
                  </td>
                  <td className="px-3 py-2 text-right mono text-[#848E9C]">
                    {marketSegment === 'FNO'
                      ? r.oi > 0
                        ? r.oi.toLocaleString()
                        : '—'
                      : r.volume24h > 0
                        ? r.volume24h.toLocaleString(undefined, { maximumFractionDigits: 0 })
                        : '—'}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => openInTerminal(r.symbol_id, r.segment)}
                      className="inline-flex items-center gap-1 rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2 py-0.5 text-[11px] font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/20"
                    >
                      Trade
                      <ExternalLink className="h-3 w-3" />
                    </button>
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
