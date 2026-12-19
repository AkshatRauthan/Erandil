import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart,
  ColorType,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  ArrowLeftRight,
  Maximize2,
  Minimize2,
  ShieldAlert,
  Zap,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import { formatMoney, formatPrice } from '../utils/format';
import {
  getDefaultProductForSegment,
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
} from '../utils/segment';

type LayoutMode = '2x2' | '2x1' | '1x2' | '1+2';
type ScalperTf = '1m' | '5m' | '15m';

interface PaneConfig {
  id: number;
  symbolId: number;
  tf: ScalperTf;
}

function ScalperPane({
  pane,
  focused,
  expanded,
  syncCrosshair,
  sharedCrosshairTs,
  onCrosshairMove,
  onFocus,
  onToggleExpand,
  onChangeSymbol,
  onChangeTf,
}: {
  pane: PaneConfig;
  focused: boolean;
  expanded: boolean;
  syncCrosshair: boolean;
  sharedCrosshairTs: { source: number; ts: number } | null;
  onCrosshairMove: (source: number, ts: number) => void;
  onFocus: () => void;
  onToggleExpand: () => void;
  onChangeSymbol: (symbolId: number) => void;
  onChangeTf: (tf: ScalperTf) => void;
}) {
  const {
    instruments,
    ticks,
    prevCloseById,
    positions,
    accounts,
    activeAccountId,
    marketSegment,
    refreshAccountState,
  } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = activeAccount?.currency ?? (marketSegment === 'CRYPTO' ? 'USDT' : 'INR');

  const segInstruments = useMemo(
    () => instruments.filter((i) => getInstrumentSegment(i.instrument_key) === marketSegment),
    [instruments, marketSegment]
  );
  const inst = segInstruments.find((i) => i.symbol_id === pane.symbolId) ?? segInstruments[0];
  const selectOptions = useMemo(() => {
    const out = segInstruments.slice(0, 100);
    if (inst && !out.some((i) => i.symbol_id === inst.symbol_id)) {
      return [inst, ...out];
    }
    return out;
  }, [segInstruments, inst]);
  const tick = inst ? ticks[inst.symbol_id] : undefined;
  const ltp = tick ? Number(tick.ltp) : 0;
  const bid = tick ? Number(tick.bid) : ltp;
  const ask = tick ? Number(tick.ask) : ltp;
  const prevClose = inst ? prevCloseById[inst.symbol_id] : undefined;
  const chgPct = prevClose && ltp > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0;

  const activePos = positions.find(
    (p) => inst && p.symbol_id === inst.symbol_id && Number(p.net_qty) !== 0
  );
  const posQty = activePos ? Number(activePos.net_qty) : 0;
  const posEntry = activePos ? Number(activePos.avg_entry_price) : 0;
  const posUpnl = activePos && ltp > 0 ? (ltp - posEntry) * posQty : 0;

  const [qty, setQty] = useState(marketSegment === 'CRYPTO' ? '0.05' : '1');
  const [slPts, setSlPts] = useState('');
  const [tpPts, setTpPts] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const posLineRef = useRef<IPriceLine | null>(null);
  const lastBarRef = useRef<{ time: UTCTimestamp; open: number; high: number; low: number; close: number } | null>(null);
  const barsRef = useRef<{ time: UTCTimestamp; open: number; high: number; low: number; close: number }[]>([]);
  const hasMoreRef = useRef<boolean>(true);
  const loadingMoreRef = useRef<boolean>(false);
  const symIdRef = useRef<number | undefined>(inst?.symbol_id);
  const tfRef = useRef<string>(pane.tf);
  symIdRef.current = inst?.symbol_id;
  tfRef.current = pane.tf;

  const applySmartZoom = (bars: { time: UTCTimestamp }[]) => {
    const visibleCount = Math.min(bars.length, 90);
    if (bars.length > visibleCount) {
      chartRef.current?.timeScale().setVisibleLogicalRange({
        from: bars.length - visibleCount,
        to: bars.length + 5,
      });
    } else {
      chartRef.current?.timeScale().fitContent();
    }
    chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
  };

  useEffect(() => {
    setQty(marketSegment === 'CRYPTO' ? '0.05' : marketSegment === 'FNO' ? '75' : '1');
  }, [marketSegment]);

  // Mount Lightweight Chart
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E14' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: { vertLines: { color: '#141923' }, horzLines: { color: '#141923' } },
      crosshair: {
        mode: 0,
        vertLine: { color: '#3B82F6', labelBackgroundColor: '#1E2433' },
        horzLine: { color: '#3B82F6', labelBackgroundColor: '#1E2433' },
      },
      rightPriceScale: {
        borderColor: '#1E2433',
        autoScale: true,
        scaleMargins: { top: 0.08, bottom: 0.12 },
      },
      timeScale: {
        borderColor: '#1E2433',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 8,
        minBarSpacing: 2,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: { time: true, price: true },
        mouseWheel: true,
        pinch: true,
      },
      autoSize: true,
    });
    const cs = chart.addCandlestickSeries({
      upColor: '#089981',
      downColor: '#F23645',
      borderVisible: false,
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
        const res = original();
        const bars = barsRef.current;
        const lr = chart.timeScale().getVisibleLogicalRange();
        if (!res || !lr || bars.length === 0) return res;
        const start = Math.max(0, Math.floor(lr.from));
        const end = Math.min(bars.length - 1, Math.ceil(lr.to));
        const vis = bars.slice(start, end + 1);
        if (vis.length < 5) return res;
        const closes = vis.map((b) => b.close).sort((a, b) => a - b);
        const med = closes[Math.floor(closes.length / 2)];
        if (!(med > 0)) return res;
        const inRange = vis.filter(
          (b) => b.low >= med * 0.85 && b.high <= med * 1.15
        );
        if (inRange.length >= Math.floor(vis.length * 0.8)) {
          let minV = Infinity;
          let maxV = -Infinity;
          for (const b of inRange) {
            if (b.low < minV) minV = b.low;
            if (b.high > maxV) maxV = b.high;
          }
          if (Number.isFinite(minV) && Number.isFinite(maxV) && maxV > minV) {
            return { priceRange: { minValue: minV, maxValue: maxV } };
          }
        }
        return res;
      },
    });
    chart.subscribeCrosshairMove((param) => {
      if (param.time) {
        onCrosshairMove(pane.id, param.time as number);
      }
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range || range.from >= 80 || loadingMoreRef.current || !hasMoreRef.current) return;
      const curBars = barsRef.current;
      const reqSym = symIdRef.current;
      const reqTf = tfRef.current;
      if (!reqSym || curBars.length === 0) return;

      const oldest = curBars[0].time as number;
      loadingMoreRef.current = true;
      api
        .getCandles(reqSym, reqTf, 1000, oldest)
        .then((rows) => {
          if (symIdRef.current !== reqSym || tfRef.current !== reqTf || !seriesRef.current) return;
          const byTime = new Map<number, { time: UTCTimestamp; open: number; high: number; low: number; close: number }>();
          for (const b of barsRef.current) {
            byTime.set(b.time as number, b);
          }
          const prevCount = byTime.size;
          for (const c of rows) {
            const t = Math.floor(new Date(c.time).getTime() / 1000);
            if (!Number.isFinite(t) || t >= oldest) continue;
            const open = Number(c.open);
            const high = Number(c.high);
            const rawLow = Number(c.low);
            const close = Number(c.close);
            const low = rawLow <= 0 && open > 0 ? Math.min(open, close) : rawLow;
            if (Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close)) {
              byTime.set(t, { time: t as UTCTimestamp, open, high, low, close });
            }
          }
          if (byTime.size <= prevCount) {
            hasMoreRef.current = false;
            return;
          }
          const merged = Array.from(byTime.values()).sort((a, b) => (a.time as number) - (b.time as number));
          barsRef.current = merged;
          seriesRef.current.setData(merged);
        })
        .catch(() => {})
        .finally(() => {
          loadingMoreRef.current = false;
        });
    });
    chartRef.current = chart;
    seriesRef.current = cs;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [pane.id]);

  // Sync crosshair from sibling panes
  useEffect(() => {
    if (!syncCrosshair || !sharedCrosshairTs || sharedCrosshairTs.source === pane.id) return;
    const chart = chartRef.current;
    const cs = seriesRef.current;
    if (!chart || !cs || !lastBarRef.current) return;
    try {
      chart.setCrosshairPosition(lastBarRef.current.close, sharedCrosshairTs.ts as UTCTimestamp, cs);
    } catch {
      // ignore out-of-range timestamps
    }
  }, [sharedCrosshairTs, syncCrosshair, pane.id]);

  // Load candles
  useEffect(() => {
    if (!inst) return;
    let cancelled = false;
    hasMoreRef.current = true;
    loadingMoreRef.current = false;
    barsRef.current = [];
    api
      .getCandles(inst.symbol_id, pane.tf, 1000)
      .then((rows) => {
        if (cancelled || !seriesRef.current) return;
        const byTime = new Map<number, { time: UTCTimestamp; open: number; high: number; low: number; close: number }>();
        for (const c of rows) {
          const t = Math.floor(new Date(c.time).getTime() / 1000);
          const open = Number(c.open);
          const high = Number(c.high);
          const rawLow = Number(c.low);
          const close = Number(c.close);
          const low = rawLow <= 0 && open > 0 ? Math.min(open, close) : rawLow;
          if (
            Number.isFinite(t) &&
            Number.isFinite(open) &&
            Number.isFinite(high) &&
            Number.isFinite(low) &&
            Number.isFinite(close)
          ) {
            byTime.set(t, { time: t as UTCTimestamp, open, high, low, close });
          }
        }
        const bars = Array.from(byTime.values()).sort((a, b) => (a.time as number) - (b.time as number));
        barsRef.current = bars;
        const lastPx = bars[bars.length - 1]?.close ?? 100;
        seriesRef.current.applyOptions({
          priceFormat:
            lastPx < 2
              ? { type: 'price', precision: 4, minMove: 0.0001 }
              : { type: 'price', precision: 2, minMove: 0.01 },
        });
        seriesRef.current.setData(bars);
        lastBarRef.current = bars[bars.length - 1] ?? null;
        applySmartZoom(bars);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [inst?.symbol_id, pane.tf]);

  // Live tick update
  useEffect(() => {
    if (!tick || !seriesRef.current) return;
    const px = Number(tick.ltp);
    if (!Number.isFinite(px)) return;
    const sec = pane.tf === '15m' ? 900 : pane.tf === '5m' ? 300 : 60;
    const ts = (Math.floor(new Date(tick.timestamp).getTime() / 1000 / sec) * sec) as UTCTimestamp;
    const prev = lastBarRef.current;
    if (prev && (ts as number) < (prev.time as number)) return;
    const next =
      prev && (prev.time as number) === (ts as number)
        ? { ...prev, high: Math.max(prev.high, px), low: Math.min(prev.low, px), close: px }
        : { time: ts, open: px, high: px, low: px, close: px };
    lastBarRef.current = next;
    if (barsRef.current.length > 0 && (barsRef.current[barsRef.current.length - 1].time as number) === (ts as number)) {
      barsRef.current[barsRef.current.length - 1] = next;
    } else {
      barsRef.current.push(next);
    }
    try {
      seriesRef.current.update(next);
    } catch {
      // ignore
    }
  }, [tick, pane.tf]);

  // Draw Position Entry PriceLine
  useEffect(() => {
    const cs = seriesRef.current;
    if (!cs) return;
    if (posLineRef.current) {
      try {
        cs.removePriceLine(posLineRef.current);
      } catch {
        // ignore
      }
      posLineRef.current = null;
    }
    if (activePos && posEntry > 0) {
      posLineRef.current = cs.createPriceLine({
        price: posEntry,
        color: posQty > 0 ? '#089981' : '#F23645',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `POS ${posQty > 0 ? '+' : ''}${posQty}`,
      });
    }
  }, [activePos, posEntry, posQty]);

  const sendOrder = async (side: 'BUY' | 'SELL', type: 'MARKET' | 'LIMIT', limitPx?: number) => {
    if (!activeAccount?.id || !inst) return;
    setSubmitting(true);
    try {
      const refPx = limitPx ?? (side === 'BUY' ? ask : bid) ?? ltp;
      const slNum = Number(slPts);
      const tpNum = Number(tpPts);
      const slPrice =
        Number.isFinite(slNum) && slNum > 0 && refPx > 0
          ? String(side === 'BUY' ? refPx - slNum : refPx + slNum)
          : null;
      const tpPrice =
        Number.isFinite(tpNum) && tpNum > 0 && refPx > 0
          ? String(side === 'BUY' ? refPx + tpNum : refPx - tpNum)
          : null;

      await api.placeOrder({
        account_id: activeAccount.id,
        symbol_id: inst.symbol_id,
        side,
        order_type: type,
        product_type: getDefaultProductForSegment(marketSegment),
        qty,
        limit_price: type === 'LIMIT' && limitPx ? String(limitPx) : null,
        bracket_sl_price: slPrice,
        bracket_target_price: tpPrice,
      });
      await refreshAccountState();
      pushToast({
        title: `${side} ${inst.instrument_key.split(':')[1]} (${type})`,
        detail: `Qty ${qty}`,
        tone: side === 'BUY' ? 'bull' : 'info',
      });
    } catch (err) {
      pushToast({
        title: 'Scalper Order Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onMouseDown={onFocus}
      className={`flex h-full flex-col overflow-hidden rounded border bg-[#12161F] transition-colors ${
        focused ? 'border-[#3B82F6]' : 'border-[#1E2433]'
      }`}
    >
      {/* Pane Header (30px) */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[#1E2433] bg-[#12161F] px-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="rounded bg-[#171C28] px-1 py-0.5 mono text-[10px] font-bold text-[#848E9C]">
            #{pane.id}
          </span>
          <select
            value={inst?.symbol_id ?? ''}
            onChange={(e) => onChangeSymbol(Number(e.target.value))}
            className="max-w-[140px] truncate rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 text-[11px] font-bold text-[#EAECEF] outline-none"
          >
            {selectOptions.map((i) => (
              <option key={i.symbol_id} value={i.symbol_id}>
                {i.instrument_key.split(':')[1]}
              </option>
            ))}
          </select>
          <span className="mono text-[11px] font-semibold text-[#EAECEF]">
            {ltp > 0 ? formatPrice(ltp) : '—'}
          </span>
          <span
            className={`mono text-[10px] font-semibold ${
              chgPct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {chgPct >= 0 ? '+' : ''}
            {chgPct.toFixed(2)}%
          </span>
        </div>

        <div className="flex items-center gap-1">
          {activePos && (
            <div className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 mono text-[10px]">
              <span className={posQty > 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                {posQty > 0 ? '+' : ''}
                {posQty}
              </span>
              <span className={posUpnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                {formatMoney(posUpnl, currency)}
              </span>
              <button
                type="button"
                title="Reverse"
                onClick={async () => {
                  if (!activeAccount?.id || !inst) return;
                  await api.reversePosition(activeAccount.id, inst.symbol_id, activePos.product_type);
                  await refreshAccountState();
                }}
                className="text-[#848E9C] hover:text-[#EAECEF]"
              >
                <ArrowLeftRight className="h-2.5 w-2.5" />
              </button>
              <button
                type="button"
                title="Close Position"
                onClick={async () => {
                  if (!activeAccount?.id || !inst) return;
                  await api.exitPositions(activeAccount.id, inst.symbol_id);
                  await refreshAccountState();
                }}
                className="text-[#F23645] hover:opacity-80"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          )}

          {(['1m', '5m', '15m'] as const).map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onChangeTf(tf)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                pane.tf === tf
                  ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                  : 'text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {tf}
            </button>
          ))}
          <button
            type="button"
            title="Fit candles & reset Y-axis"
            onClick={() => applySmartZoom(barsRef.current)}
            className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]"
          >
            Fit
          </button>
          <button
            type="button"
            aria-label={expanded ? 'Restore pane grid' : 'Maximize pane'}
            onClick={onToggleExpand}
            className="rounded p-1 text-[#848E9C] hover:text-[#EAECEF]"
          >
            {expanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* Chart Canvas */}
      <div ref={boxRef} className="relative flex-1 min-h-0 w-full" />

      {/* Ultra-Compact Bottom 1-Click Execution Strip (38px) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-t border-[#1E2433] bg-[#171C28] px-2 text-[11px]">
        <div className="flex items-center gap-1">
          <input
            type="number"
            step="any"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            title="Qty"
            className="w-14 rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-1 mono text-[11px] text-[#EAECEF] outline-none"
          />
          <input
            type="number"
            step="any"
            value={slPts}
            onChange={(e) => setSlPts(e.target.value)}
            placeholder="SL pts"
            aria-label="Stop loss points"
            className="w-[70px] rounded border border-[#F23645]/30 bg-[#0B0E14] px-1.5 py-1 mono text-[10px] text-[#EAECEF] outline-none"
          />
          <input
            type="number"
            step="any"
            value={tpPts}
            onChange={(e) => setTpPts(e.target.value)}
            placeholder="TP pts"
            aria-label="Take profit points"
            className="w-[70px] rounded border border-[#089981]/30 bg-[#0B0E14] px-1.5 py-1 mono text-[10px] text-[#EAECEF] outline-none"
          />
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void sendOrder('BUY', 'LIMIT', bid)}
            className="rounded border border-[#089981]/40 px-1.5 py-1 text-[10px] font-semibold text-[#089981] hover:bg-[#089981]/10"
          >
            JOIN BID
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void sendOrder('BUY', 'MARKET')}
            className="rounded bg-[#089981] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#07826D]"
          >
            BUY MKT
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void sendOrder('SELL', 'MARKET')}
            className="rounded bg-[#F23645] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#D92D3C]"
          >
            SELL MKT
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void sendOrder('SELL', 'LIMIT', ask)}
            className="rounded border border-[#F23645]/40 px-1.5 py-1 text-[10px] font-semibold text-[#F23645] hover:bg-[#F23645]/10"
          >
            JOIN ASK
          </button>
        </div>
      </div>
    </div>
  );
}

export function ScalperPage() {
  const {
    instruments,
    positions,
    ticks,
    accounts,
    activeAccountId,
    marketSegment,
    refreshAccountState,
  } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = activeAccount?.currency ?? (marketSegment === 'CRYPTO' ? 'USDT' : 'INR');

  const [layout, setLayout] = useState<LayoutMode>('2x2');
  const [syncCrosshair, setSyncCrosshair] = useState(true);
  const [syncTf, setSyncTf] = useState(false);
  const [armed1Click, setArmed1Click] = useState(true);
  const [focusedId, setFocusedId] = useState(1);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [sharedCrosshairTs, setSharedCrosshairTs] = useState<{ source: number; ts: number } | null>(null);

  const segInstruments = useMemo(
    () => instruments.filter((i) => getInstrumentSegment(i.instrument_key) === marketSegment),
    [instruments, marketSegment]
  );

  const [panes, setPanes] = useState<PaneConfig[]>([
    { id: 1, symbolId: 0, tf: '1m' },
    { id: 2, symbolId: 0, tf: '1m' },
    { id: 3, symbolId: 0, tf: '5m' },
    { id: 4, symbolId: 0, tf: '5m' },
  ]);

  // Populate default 4 symbols for the active segment
  useEffect(() => {
    if (segInstruments.length === 0) return;
    const keys =
      marketSegment === 'FNO'
        ? ['NFO:NIFTY_FUT', 'NFO:BANKNIFTY_FUT', 'NFO:NIFTY26DEC24650CE', 'NFO:NIFTY26DEC24650PE']
        : marketSegment === 'CRYPTO'
          ? ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'BINANCE:SOLUSDT', 'BINANCE:BNBUSDT']
          : ['NSE:NIFTY50', 'NSE:BANKNIFTY', 'NASDAQ:QQQ', 'NYSE:SPY'];

    setPanes((prev) =>
      prev.map((p, idx) => {
        const match =
          instruments.find((i) => i.instrument_key === keys[idx]) ??
          segInstruments[idx % segInstruments.length];
        return { ...p, symbolId: match?.symbol_id ?? p.symbolId };
      })
    );
    setExpandedId(null);
  }, [marketSegment, segInstruments.length]);

  const loadFnoAtmPack = async () => {
    try {
      const pack = await api.getFnoAtmPack('NSE:NIFTY50');
      const keys = [pack.future_key, pack.spot_key, pack.ce_key, pack.pe_key];
      setPanes((prev) =>
        prev.map((p, idx) => {
          const match = instruments.find((i) => i.instrument_key === keys[idx]);
          return match ? { ...p, symbolId: match.symbol_id } : p;
        })
      );
      pushToast({ title: `Loaded F&O ATM Pack (${pack.atm_strike})`, tone: 'bull' });
    } catch {
      // ignore
    }
  };

  // Total Session Open PnL in active segment
  const segOpenPnl = useMemo(() => {
    const segSet = new Set(segInstruments.map((i) => i.symbol_id));
    return positions
      .filter((p) => segSet.has(p.symbol_id) && Number(p.net_qty) !== 0)
      .reduce((s, p) => {
        const qty = Number(p.net_qty);
        const entry = Number(p.avg_entry_price);
        const ltp = ticks[p.symbol_id] ? Number(ticks[p.symbol_id].ltp) : entry;
        return s + (ltp - entry) * qty;
      }, 0);
  }, [positions, segInstruments, ticks]);

  const visibleCount = layout === '2x1' || layout === '1x2' ? 2 : layout === '1+2' ? 3 : 4;
  const displayedPanes = expandedId
    ? panes.filter((p) => p.id === expandedId)
    : panes.slice(0, visibleCount);

  const gridClass = expandedId
    ? 'grid-cols-1 grid-rows-1'
    : layout === '2x1'
      ? 'grid-cols-2 grid-rows-1'
      : layout === '1x2'
        ? 'grid-cols-1 grid-rows-2'
        : layout === '1+2'
          ? 'grid-cols-2 grid-rows-2'
          : 'grid-cols-2 grid-rows-2';

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14] text-[#EAECEF]">
      {/* Top Scalper Control Strip (40px) */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#1E2433] bg-[#12161F] px-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-bold uppercase tracking-wider text-[#EAECEF]">
            {MARKET_SEGMENT_LABELS[marketSegment]} Scalper
          </span>
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[10px]">
            {(['2x2', '2x1', '1x2', '1+2'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setLayout(m);
                  setExpandedId(null);
                }}
                className={`rounded px-2 py-0.5 font-semibold ${
                  layout === m ? 'bg-[#3B82F6] text-white' : 'text-[#848E9C]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          {marketSegment === 'FNO' && (
            <button
              type="button"
              onClick={() => void loadFnoAtmPack()}
              className="rounded border border-[#A855F7]/40 bg-[#A855F7]/15 px-2 py-0.5 text-[11px] font-semibold text-[#A855F7] hover:bg-[#A855F7]/25"
            >
              Load ATM CE/PE Pack
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => setSyncCrosshair((v) => !v)}
            className={`rounded border px-2 py-0.5 font-semibold ${
              syncCrosshair
                ? 'border-[#3B82F6]/50 bg-[#3B82F6]/15 text-[#3B82F6]'
                : 'border-[#1E2433] text-[#848E9C]'
            }`}
          >
            Sync Crosshair
          </button>
          <button
            type="button"
            onClick={() => setSyncTf((v) => !v)}
            className={`rounded border px-2 py-0.5 font-semibold ${
              syncTf
                ? 'border-[#3B82F6]/50 bg-[#3B82F6]/15 text-[#3B82F6]'
                : 'border-[#1E2433] text-[#848E9C]'
            }`}
          >
            Sync TF
          </button>
          <button
            type="button"
            onClick={() => setArmed1Click((v) => !v)}
            className={`flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${
              armed1Click
                ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#F59E0B]'
                : 'border-[#1E2433] text-[#848E9C]'
            }`}
          >
            <Zap className="h-3 w-3" />
            1-Click Armed
          </button>

          <span
            className={`rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 mono font-semibold ${
              segOpenPnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            Open PnL: {segOpenPnl >= 0 ? '+' : ''}
            {formatMoney(segOpenPnl, currency)}
          </span>

          <button
            type="button"
            onClick={async () => {
              if (!activeAccount?.id) return;
              await api.exitPositions(activeAccount.id);
              await refreshAccountState();
              pushToast({ title: 'All Positions Flattened', tone: 'bear' });
            }}
            className="flex items-center gap-1 rounded bg-[#F23645] px-2.5 py-0.5 font-bold text-white hover:bg-[#D92D3C]"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Flatten All
          </button>
        </div>
      </div>

      {/* Multi-Chart Grid */}
      <div className={`grid flex-1 min-h-0 gap-1 p-1 ${gridClass}`}>
        {displayedPanes.map((pane, idx) => (
          <div
            key={pane.id}
            className={
              !expandedId && layout === '1+2' && idx === 0
                ? 'row-span-2 min-h-0'
                : 'min-h-0'
            }
          >
            <ScalperPane
              pane={pane}
              focused={focusedId === pane.id}
              expanded={expandedId === pane.id}
              syncCrosshair={syncCrosshair}
              sharedCrosshairTs={sharedCrosshairTs}
              onCrosshairMove={(src, ts) => setSharedCrosshairTs({ source: src, ts })}
              onFocus={() => setFocusedId(pane.id)}
              onToggleExpand={() =>
                setExpandedId((cur) => (cur === pane.id ? null : pane.id))
              }
              onChangeSymbol={(sid) =>
                setPanes((prev) =>
                  prev.map((p) => (p.id === pane.id ? { ...p, symbolId: sid } : p))
                )
              }
              onChangeTf={(tf) =>
                setPanes((prev) =>
                  prev.map((p) => (syncTf || p.id === pane.id ? { ...p, tf } : p))
                )
              }
            />
          </div>
        ))}
      </div>
    </div>
  );
}
