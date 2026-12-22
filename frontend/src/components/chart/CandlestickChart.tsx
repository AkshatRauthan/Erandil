import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Plus, X } from 'lucide-react';
import {
  createChart,
  ColorType,
  CrosshairMode,
  LineStyle,
  PriceScaleMode,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
  type HistogramData,
} from 'lightweight-charts';
import { api } from '../../api/client';
import { useMarketStore, useToastStore } from '../../stores/useMarketStore';
import { useChartStudyStore } from '../../stores/useChartStudyStore';
import { ChartDrawingToolbar } from './ChartDrawingToolbar';
import { ChartDrawingOverlay } from './ChartDrawingOverlay';
import { CustomIndicatorModal } from './CustomIndicatorModal';
import { STUDY_COLORS, type DrawingTool } from '../../types/chartStudy';
import { formatMoney } from '../../utils/format';
import {
  getDefaultProductForSegment,
  getInstrumentSegment,
  getProductsForSegment,
} from '../../utils/segment';
import {
  computeBollinger,
  computeEma,
  computeSma,
  computeSuperTrend,
  computeVwap,
  toHeikinAshi,
  type OhlcvBar,
} from '../../utils/indicators';

interface CandlestickChartProps {
  symbolId: number;
  instrumentKey: string;
}

const INTERVALS = ['1m', '5m', '15m', '1h', '1d'] as const;
type ChartMode = 'candles' | 'heikin' | 'line' | 'area';
type IndicatorKey = 'ema9' | 'ema21' | 'sma50' | 'bb' | 'vwap';

export function CandlestickChart({ symbolId, instrumentKey }: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const areaSeriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);

  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const sma50Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpperRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbMidRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerRef = useRef<ISeriesApi<'Line'> | null>(null);
  const vwapRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);

  const barsRef = useRef<OhlcvBar[]>([]);
  const barMapRef = useRef<Map<number, OhlcvBar>>(new Map());
  const legendElRef = useRef<HTMLDivElement | null>(null);
  const loadingMoreRef = useRef(false);
  const hasMoreRef = useRef(true);
  const symbolIdRef = useRef(symbolId);

  const [interval, setInterval] = useState<(typeof INTERVALS)[number]>('1m');
  const intervalRef = useRef(interval);
  const [chartMode, setChartMode] = useState<ChartMode>('candles');
  const [indicators, setIndicators] = useState<Record<IndicatorKey, boolean>>({
    ema9: true,
    ema21: true,
    sma50: false,
    bb: false,
    vwap: false,
  });
  const [logScale, setLogScale] = useState(false);
  const [magnet, setMagnet] = useState(false);
  const [autoScale, setAutoScale] = useState(true);
  const [isFloating, setIsFloating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const symbolBoxRef = useRef<HTMLDivElement | null>(null);
  const symbolTextRef = useRef<HTMLSpanElement | null>(null);
  const [marqueeShift, setMarqueeShift] = useState(0);

  useEffect(() => {
    const measure = () => {
      const box = symbolBoxRef.current;
      const txt = symbolTextRef.current;
      if (!box || !txt) return;
      const overflow = txt.scrollWidth - box.clientWidth;
      setMarqueeShift(overflow > 2 ? overflow : 0);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [instrumentKey, isFloating]);

  // Study & Drawing Tools state (auto-persisted via useChartStudyStore)
  const [activeTool, setActiveTool] = useState<DrawingTool>('select');
  const [activeColor, setActiveColor] = useState<string>(STUDY_COLORS[0]);
  const [activeEmoji, setActiveEmoji] = useState<string>('🚀');
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [showCustomIndModal, setShowCustomIndModal] = useState(false);
  const customSeriesMapRef = useRef<Map<string, ISeriesApi<'Line'>[]>>(new Map());

  const drawingsByInstrument = useChartStudyStore((s) => s.drawingsByInstrument);
  const customIndicators = useChartStudyStore((s) => s.customIndicators);
  const studiesLocked = useChartStudyStore((s) => s.studiesLocked);
  const studiesHidden = useChartStudyStore((s) => s.studiesHidden);
  const toggleStudiesLocked = useChartStudyStore((s) => s.toggleStudiesLocked);
  const toggleStudiesHidden = useChartStudyStore((s) => s.toggleStudiesHidden);
  const addDrawing = useChartStudyStore((s) => s.addDrawing);
  const updateDrawing = useChartStudyStore((s) => s.updateDrawing);
  const deleteDrawing = useChartStudyStore((s) => s.deleteDrawing);
  const undoDrawing = useChartStudyStore((s) => s.undoDrawing);
  const clearDrawings = useChartStudyStore((s) => s.clearDrawings);
  const addCustomIndicator = useChartStudyStore((s) => s.addCustomIndicator);
  const toggleCustomIndicator = useChartStudyStore((s) => s.toggleCustomIndicator);
  const removeCustomIndicator = useChartStudyStore((s) => s.removeCustomIndicator);

  const symbolDrawings = useMemo(
    () => drawingsByInstrument[instrumentKey] ?? [],
    [drawingsByInstrument, instrumentKey]
  );

  const updateLegendDom = (bar: OhlcvBar | null) => {
    const el = legendElRef.current;
    if (!el) return;
    if (!bar) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'flex';
    const pct = bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;
    const cls = pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]';
    const sign = pct >= 0 ? '+' : '';
    const dec = bar.close > 0 && bar.close < 10 ? 4 : 2;
    el.innerHTML =
      `<span class="text-[#848E9C]">O <strong class="text-[#EAECEF]">${bar.open.toFixed(dec)}</strong></span>` +
      `<span class="text-[#848E9C]">H <strong class="text-[#EAECEF]">${bar.high.toFixed(dec)}</strong></span>` +
      `<span class="text-[#848E9C]">L <strong class="text-[#EAECEF]">${bar.low.toFixed(dec)}</strong></span>` +
      `<span class="text-[#848E9C]">C <strong class="${cls}">${bar.close.toFixed(dec)}</strong></span>` +
      `<span class="${cls}">${sign}${pct.toFixed(2)}%</span>` +
      `<span class="text-[#848E9C]">V <strong class="text-[#EAECEF]">${bar.volume.toFixed(0)}</strong></span>`;
  };

  // Floating window quick-trade bar state
  const segment = getInstrumentSegment(instrumentKey);
  const allowedProducts = getProductsForSegment(segment);
  const [qtProduct, setQtProduct] = useState(() => getDefaultProductForSegment(segment));
  const [qtOrderType, setQtOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [qtQty, setQtQty] = useState(() => (segment === 'CRYPTO' ? '0.05' : '1'));
  const [qtLimitPrice, setQtLimitPrice] = useState('');
  const [qtSubmitting, setQtSubmitting] = useState(false);

  symbolIdRef.current = symbolId;
  intervalRef.current = interval;

  const liveTick = useMarketStore((s) => s.ticks[symbolId]);
  const positions = useMarketStore((s) => s.positions);
  const orders = useMarketStore((s) => s.orders);
  const accounts = useMarketStore((s) => s.accounts);
  const activeAccountId = useMarketStore((s) => s.activeAccountId);
  const instrumentMetaById = useMarketStore((s) => s.instrumentMetaById);
  const refreshAccountState = useMarketStore((s) => s.refreshAccountState);
  const pushToast = useToastStore((s) => s.push);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const contractMeta = instrumentMetaById[symbolId];
  const lotSize = contractMeta?.lot_size ?? '1';
  const isContract =
    Boolean(contractMeta?.expiry) ||
    contractMeta?.asset_class === 'FUTURE' ||
    contractMeta?.asset_class === 'OPTION' ||
    segment === 'FNO';
  const contractExpiry =
    contractMeta?.expiry ?? (segment === 'FNO' ? '2026-12-31' : null);
  const isContractRef = useRef(isContract);
  isContractRef.current = isContract;

  useEffect(() => {
    setQtProduct(getDefaultProductForSegment(segment));
    setQtQty(segment === 'CRYPTO' ? '0.05' : lotSize);
  }, [segment, symbolId, lotSize]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (isTyping) return;

      if (e.key === 'Escape') {
        if (activeTool !== 'select') {
          setActiveTool('select');
        } else if (selectedDrawingId) {
          setSelectedDrawingId(null);
        } else if (isFloating) {
          setIsFloating(false);
        }
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedDrawingId &&
        !studiesLocked
      ) {
        deleteDrawing(instrumentKey, selectedDrawingId);
        setSelectedDrawingId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTool, selectedDrawingId, isFloating, instrumentKey, deleteDrawing, studiesLocked]);

  const handleQuickTrade = async (side: 'BUY' | 'SELL') => {
    if (!activeAccount) {
      pushToast({ title: 'No active account', tone: 'bear' });
      return;
    }
    setQtSubmitting(true);
    try {
      const order = await api.placeOrder({
        account_id: activeAccount.id,
        symbol_id: symbolId,
        side,
        order_type: qtOrderType,
        product_type: qtProduct,
        qty: qtQty,
        limit_price: qtOrderType === 'LIMIT' ? qtLimitPrice || liveTick?.ltp : null,
      });
      pushToast({
        title: `${order.side} ${instrumentKey} (${order.status})`,
        detail: `${order.qty} @ ${order.avg_fill_price ?? order.limit_price ?? 'MKT'}`,
        tone: order.status === 'REJECTED' ? 'bear' : side === 'BUY' ? 'bull' : 'info',
      });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Quick Order Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    } finally {
      setQtSubmitting(false);
    }
  };

  const toggleIndicator = (key: IndicatorKey) => {
    setIndicators((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Initialize TradingView Lightweight Chart once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E14' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#141923' },
        horzLines: { color: '#141923' },
      },
      crosshair: {
        mode: CrosshairMode.Magnet,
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

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#089981',
      downColor: '#F23645',
      borderVisible: false,
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
    });

    const lineSeries = chart.addLineSeries({
      color: '#3B82F6',
      lineWidth: 2,
      visible: false,
    });

    const areaSeries = chart.addAreaSeries({
      lineColor: '#3B82F6',
      topColor: 'rgba(59, 130, 246, 0.30)',
      bottomColor: 'rgba(59, 130, 246, 0.02)',
      lineWidth: 2,
      visible: false,
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      priceLineVisible: false,
      lastValueVisible: false,
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.88, bottom: 0 },
    });

    // Indicator overlay series
    const ema9 = chart.addLineSeries({
      color: '#F59E0B',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const ema21 = chart.addLineSeries({
      color: '#3B82F6',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const sma50 = chart.addLineSeries({
      color: '#A855F7',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const bbUpper = chart.addLineSeries({
      color: 'rgba(132, 142, 156, 0.6)',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const bbMid = chart.addLineSeries({
      color: 'rgba(132, 142, 156, 0.4)',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const bbLower = chart.addLineSeries({
      color: 'rgba(132, 142, 156, 0.6)',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const vwap = chart.addLineSeries({
      color: '#EC4899',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    lineSeriesRef.current = lineSeries;
    areaSeriesRef.current = areaSeries;
    volumeSeriesRef.current = volumeSeries;
    ema9Ref.current = ema9;
    ema21Ref.current = ema21;
    sma50Ref.current = sma50;
    bbUpperRef.current = bbUpper;
    bbMidRef.current = bbMid;
    bbLowerRef.current = bbLower;
    vwapRef.current = vwap;

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        updateLegendDom(barsRef.current[barsRef.current.length - 1] ?? null);
        return;
      }
      const found = barMapRef.current.get(param.time as number);
      if (found) updateLegendDom(found);
    });

    // Lazy-load older historical bars early (pre-fetch at 80 bars from left edge)
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range || range.from >= 80 || loadingMoreRef.current || !hasMoreRef.current) {
        return;
      }
      const curBars = barsRef.current;
      if (curBars.length === 0) return;

      const oldest = curBars[0].time as number;
      const reqSym = symbolIdRef.current;
      const reqIv = intervalRef.current;

      loadingMoreRef.current = true;
      setLoadingMore(true);

      api
        .getCandles(reqSym, reqIv, 1000, oldest)
        .then((rows) => {
          if (symbolIdRef.current !== reqSym || intervalRef.current !== reqIv) return;
          const byTime = new Map<number, OhlcvBar>();
          for (const b of barsRef.current) {
            byTime.set(b.time as number, b);
          }
          const prevCount = byTime.size;
          for (const c of rows) {
            const t = Math.floor(new Date(c.time).getTime() / 1000);
            if (t >= oldest) continue;
            const open = Number(c.open);
            const high = Number(c.high);
            const rawLow = Number(c.low);
            const close = Number(c.close);
            const low = rawLow <= 0 && open > 0 ? Math.min(open, close) : rawLow;
            const volume = Number(c.volume);
            if (
              Number.isFinite(t) &&
              Number.isFinite(open) &&
              Number.isFinite(high) &&
              Number.isFinite(low) &&
              Number.isFinite(close)
            ) {
              byTime.set(t, {
                time: t as UTCTimestamp,
                open,
                high,
                low,
                close,
                volume: Number.isFinite(volume) ? volume : 0,
              });
            }
          }
          const addedCount = byTime.size - prevCount;
          if (addedCount <= 0) {
            hasMoreRef.current = false;
            if (isContractRef.current) {
              chartRef.current?.timeScale().applyOptions({ fixLeftEdge: true });
            }
            return;
          }
          const merged = Array.from(byTime.values()).sort(
            (a, b) => (a.time as number) - (b.time as number)
          );
          // Read live logical range right before prepending so active pan/inertia never snaps back
          const liveRange = chartRef.current?.timeScale().getVisibleLogicalRange() ?? range;
          barsRef.current = merged;
          barMapRef.current = byTime;
          requestAnimationFrame(() => {
            if (symbolIdRef.current !== reqSym || intervalRef.current !== reqIv) return;
            syncAllSeriesRef.current(merged);
            chartRef.current?.timeScale().setVisibleLogicalRange({
              from: liveRange.from + addedCount,
              to: liveRange.to + addedCount,
            });
          });
        })
        .catch(() => {
          hasMoreRef.current = false;
        })
        .finally(() => {
          loadingMoreRef.current = false;
          setLoadingMore(false);
        });
    });

    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, []);

  // Sync chart options (log scale, autoScale & crosshair magnet)
  useEffect(() => {
    chartRef.current?.applyOptions({
      crosshair: { mode: magnet ? CrosshairMode.Magnet : CrosshairMode.Normal },
      rightPriceScale: {
        autoScale,
        mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      },
    });
  }, [logScale, magnet, autoScale]);

  const syncAllSeries = (bars: OhlcvBar[]) => {
    if (!candleSeriesRef.current || !lineSeriesRef.current || !areaSeriesRef.current || !volumeSeriesRef.current) {
      return;
    }

    const isCandleOrHa = chartMode === 'candles' || chartMode === 'heikin';
    candleSeriesRef.current.applyOptions({ visible: isCandleOrHa });
    lineSeriesRef.current.applyOptions({ visible: chartMode === 'line' });
    areaSeriesRef.current.applyOptions({ visible: chartMode === 'area' });

    if (chartMode === 'heikin') {
      candleSeriesRef.current.setData(toHeikinAshi(bars));
    } else if (chartMode === 'candles') {
      candleSeriesRef.current.setData(
        bars.map((b) => ({
          time: b.time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        }))
      );
    } else if (chartMode === 'line') {
      lineSeriesRef.current.setData(bars.map((b) => ({ time: b.time, value: b.close })));
    } else if (chartMode === 'area') {
      areaSeriesRef.current.setData(bars.map((b) => ({ time: b.time, value: b.close })));
    }

    const vols: HistogramData[] = bars.map((b) => ({
      time: b.time,
      value: b.volume,
      color: b.close >= b.open ? 'rgba(8, 153, 129, 0.35)' : 'rgba(242, 54, 69, 0.35)',
    }));
    volumeSeriesRef.current.setData(vols);

    ema9Ref.current?.applyOptions({ visible: indicators.ema9 });
    if (indicators.ema9) ema9Ref.current?.setData(computeEma(bars, 9));

    ema21Ref.current?.applyOptions({ visible: indicators.ema21 });
    if (indicators.ema21) ema21Ref.current?.setData(computeEma(bars, 21));

    sma50Ref.current?.applyOptions({ visible: indicators.sma50 });
    if (indicators.sma50) sma50Ref.current?.setData(computeSma(bars, 50));

    bbUpperRef.current?.applyOptions({ visible: indicators.bb });
    bbMidRef.current?.applyOptions({ visible: indicators.bb });
    bbLowerRef.current?.applyOptions({ visible: indicators.bb });
    if (indicators.bb) {
      const bb = computeBollinger(bars, 20, 2);
      bbUpperRef.current?.setData(bb.upper);
      bbMidRef.current?.setData(bb.middle);
      bbLowerRef.current?.setData(bb.lower);
    }

    vwapRef.current?.applyOptions({ visible: indicators.vwap });
    if (indicators.vwap) vwapRef.current?.setData(computeVwap(bars));

    // Sync user-defined custom indicators
    const chart = chartRef.current;
    if (chart) {
      const activeIds = new Set(customIndicators.map((c) => c.id));
      for (const [id, seriesList] of customSeriesMapRef.current.entries()) {
        if (!activeIds.has(id)) {
          for (const s of seriesList) {
            try {
              chart.removeSeries(s);
            } catch {
              // ignore if chart already disposed
            }
          }
          customSeriesMapRef.current.delete(id);
        }
      }

      for (const cfg of customIndicators) {
        let seriesList = customSeriesMapRef.current.get(cfg.id);
        const neededCount = cfg.type === 'bb' ? 2 : 1;
        if (!seriesList || seriesList.length !== neededCount) {
          if (seriesList) {
            for (const s of seriesList) {
              try {
                chart.removeSeries(s);
              } catch {
                // ignore
              }
            }
          }
          seriesList = Array.from({ length: neededCount }, () =>
            chart.addLineSeries({
              color: cfg.color,
              lineWidth: 1,
              lineStyle: cfg.type === 'bb' ? LineStyle.Dashed : LineStyle.Solid,
              priceLineVisible: false,
              lastValueVisible: false,
            })
          );
          customSeriesMapRef.current.set(cfg.id, seriesList);
        }
        for (const s of seriesList) {
          s.applyOptions({ visible: cfg.visible, color: cfg.color });
        }
        if (cfg.visible) {
          if (cfg.type === 'ema') {
            seriesList[0].setData(computeEma(bars, cfg.period));
          } else if (cfg.type === 'sma') {
            seriesList[0].setData(computeSma(bars, cfg.period));
          } else if (cfg.type === 'bb') {
            const bb = computeBollinger(bars, cfg.period, cfg.multiplier ?? 2);
            seriesList[0].setData(bb.upper);
            seriesList[1].setData(bb.lower);
          } else if (cfg.type === 'supertrend') {
            seriesList[0].setData(computeSuperTrend(bars, cfg.period, cfg.multiplier ?? 3));
          }
        }
      }
    }
  };

  const syncAllSeriesRef = useRef(syncAllSeries);
  syncAllSeriesRef.current = syncAllSeries;

  // Fetch historical candles on symbolId or interval change
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    hasMoreRef.current = true;
    loadingMoreRef.current = false;
    barsRef.current = [];
    barMapRef.current.clear();
    updateLegendDom(null);
    chartRef.current?.timeScale().applyOptions({ fixLeftEdge: false });

    api
      .getCandles(symbolId, interval, 1000)
      .then((rows) => {
        if (cancelled) return;
        if (isContract && rows.length < 1000) {
          hasMoreRef.current = false;
        }
        const byTime = new Map<number, OhlcvBar>();
        for (const c of rows) {
          const t = Math.floor(new Date(c.time).getTime() / 1000);
          const open = Number(c.open);
          const high = Number(c.high);
          const rawLow = Number(c.low);
          const close = Number(c.close);
          const low = rawLow <= 0 && open > 0 ? Math.min(open, close) : rawLow;
          const volume = Number(c.volume);
          if (
            Number.isFinite(t) &&
            Number.isFinite(open) &&
            Number.isFinite(high) &&
            Number.isFinite(low) &&
            Number.isFinite(close)
          ) {
            byTime.set(t, {
              time: t as UTCTimestamp,
              open,
              high,
              low,
              close,
              volume: Number.isFinite(volume) ? volume : 0,
            });
          }
        }
        const bars = Array.from(byTime.values()).sort(
          (a, b) => (a.time as number) - (b.time as number)
        );
        barsRef.current = bars;
        barMapRef.current = byTime;
        updateLegendDom(bars[bars.length - 1] ?? null);
        const lastClose = bars[bars.length - 1]?.close ?? 100;
        const isSubTen = lastClose > 0 && lastClose < 10;
        candleSeriesRef.current?.applyOptions({
          priceFormat: isSubTen
            ? { type: 'price', precision: 4, minMove: 0.0001 }
            : { type: 'price', precision: 2, minMove: 0.01 },
        });
        syncAllSeries(bars);
        const visibleCount = Math.min(bars.length, 90);
        if (bars.length > visibleCount) {
          chartRef.current?.timeScale().setVisibleLogicalRange({
            from: bars.length - visibleCount,
            to: bars.length + 5,
          });
        } else {
          chartRef.current?.timeScale().fitContent();
        }
        chartRef.current?.timeScale().applyOptions({
          fixLeftEdge: isContract && !hasMoreRef.current,
        });
        chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
      })
      .catch(() => {
        barsRef.current = [];
        syncAllSeries([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [symbolId, interval]);

  // Re-sync when chartMode, indicators, or customIndicators change
  useEffect(() => {
    syncAllSeries(barsRef.current);
  }, [chartMode, indicators, customIndicators]);

  // Sync user study markers (Buy / Sell / Flag) + Contract Inception marker onto candlestick series
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;
    const lifecycleMarkers: SeriesMarker<Time>[] =
      isContract && barsRef.current.length > 0
        ? [
            {
              time: barsRef.current[0].time as Time,
              position: 'belowBar',
              color: '#F59E0B',
              shape: 'square',
              text: 'CONTRACT START',
            },
          ]
        : [];
    const userMarkers: SeriesMarker<Time>[] = studiesHidden
      ? []
      : symbolDrawings
          .filter(
            (d) =>
              (d.tool === 'marker_buy' ||
                d.tool === 'marker_sell' ||
                d.tool === 'marker_flag') &&
              d.points[0]
          )
          .map((d) => {
            const isBuy = d.tool === 'marker_buy';
            const isSell = d.tool === 'marker_sell';
            return {
              time: d.points[0].time as Time,
              position: (isBuy ? 'belowBar' : 'aboveBar') as SeriesMarker<Time>['position'],
              color: d.color,
              shape: (isBuy ? 'arrowUp' : isSell ? 'arrowDown' : 'circle') as SeriesMarker<Time>['shape'],
              text: d.label || (isBuy ? 'BUY' : isSell ? 'SELL' : 'FLAG'),
            };
          });
    const markers = [...lifecycleMarkers, ...userMarkers].sort(
      (a, b) => (a.time as number) - (b.time as number)
    );
    try {
      series.setMarkers(markers);
    } catch {
      // ignore if series has no bars yet
    }
  }, [symbolDrawings, loading, studiesHidden, isContract]);

  // Update latest bar on live tick
  useEffect(() => {
    if (!liveTick || !candleSeriesRef.current) return;
    const price = Number(liveTick.ltp);
    if (!Number.isFinite(price)) return;

    const bucketSec =
      interval === '1m'
        ? 60
        : interval === '5m'
          ? 300
          : interval === '15m'
            ? 900
            : interval === '1h'
              ? 3600
              : 86400;
    const ts = (Math.floor(new Date(liveTick.timestamp).getTime() / 1000 / bucketSec) *
      bucketSec) as UTCTimestamp;

    const bars = barsRef.current;
    const last = bars[bars.length - 1];
    if (last && (ts as number) < (last.time as number)) {
      return;
    }
    if (last && (last.time as number) === (ts as number)) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
    } else {
      bars.push({
        time: ts,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: Number(liveTick.last_qty) || 0,
      });
    }

    const updated = bars[bars.length - 1];
    barMapRef.current.set(updated.time as number, updated);
    updateLegendDom(updated);

    try {
      if (chartMode === 'candles') {
        candleSeriesRef.current.update({
          time: updated.time,
          open: updated.open,
          high: updated.high,
          low: updated.low,
          close: updated.close,
        });
      } else if (chartMode === 'heikin') {
        candleSeriesRef.current.setData(toHeikinAshi(bars));
      } else if (chartMode === 'line') {
        lineSeriesRef.current?.update({ time: updated.time, value: updated.close });
      } else if (chartMode === 'area') {
        areaSeriesRef.current?.update({ time: updated.time, value: updated.close });
      }
    } catch {
      // ignore out-of-order tick during symbol switch
    }
  }, [liveTick, interval, chartMode]);

  // Draw Position Entry & Open Orders as TradingView Price Lines
  const activePos = useMemo(
    () => positions.find((p) => p.symbol_id === symbolId && Number(p.net_qty) !== 0),
    [positions, symbolId]
  );
  const symbolOpenOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.symbol_id === symbolId &&
          (o.status === 'OPEN' || o.status === 'PARTIALLY_FILLED') &&
          (o.limit_price || o.trigger_price)
      ),
    [orders, symbolId]
  );

  useEffect(() => {
    const primary =
      chartMode === 'line'
        ? lineSeriesRef.current
        : chartMode === 'area'
          ? areaSeriesRef.current
          : candleSeriesRef.current;
    if (!primary) return;

    for (const pl of priceLinesRef.current) {
      try {
        primary.removePriceLine(pl);
      } catch {
        // ignore if series switched
      }
    }
    priceLinesRef.current = [];

    if (activePos) {
      const qty = Number(activePos.net_qty);
      const entry = Number(activePos.avg_entry_price);
      if (entry > 0) {
        const pl = primary.createPriceLine({
          price: entry,
          color: qty > 0 ? '#089981' : '#F23645',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `POS ${qty > 0 ? '+' : ''}${qty}`,
        });
        priceLinesRef.current.push(pl);
      }
    }

    for (const ord of symbolOpenOrders) {
      const p = Number(ord.limit_price ?? ord.trigger_price);
      if (p > 0) {
        const pl = primary.createPriceLine({
          price: p,
          color: ord.side === 'BUY' ? '#3B82F6' : '#F59E0B',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `${ord.side} ${ord.order_type}`,
        });
        priceLinesRef.current.push(pl);
      }
    }
  }, [activePos, symbolOpenOrders, chartMode]);

  const activeLtp = liveTick ? Number(liveTick.ltp) : 0;
  const activePosQty = activePos ? Number(activePos.net_qty) : 0;
  const activePosUpnl =
    activePos && activeLtp > 0
      ? (activeLtp - Number(activePos.avg_entry_price)) * activePosQty
      : 0;

  return (
    <>
      {isFloating && (
        <div
          className="fixed inset-0 z-40 bg-black/75 backdrop-blur-xs"
          onClick={() => setIsFloating(false)}
        />
      )}
      <div
        className={
          isFloating
            ? 'fixed inset-4 z-50 flex flex-col overflow-hidden rounded-lg border border-[#2C354B] bg-[#0B0E14] shadow-2xl'
            : 'flex h-full w-full flex-col bg-[#0B0E14]'
        }
      >
      {/* TradingView Top Toolbar */}
      <div className="border-b border-[#1E2433] bg-[#12161F] px-3 py-1.5 space-y-1.5">
        {/* Upper Line: Symbol, Timeframes, Chart Types on Left — Magnet, Log, Fit on Right */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div
              ref={symbolBoxRef}
              title={instrumentKey}
              className="max-w-[96px] shrink-0 overflow-hidden whitespace-nowrap pr-1"
            >
              <span
                ref={symbolTextRef}
                style={
                  marqueeShift > 0
                    ? ({ '--marquee-shift': `-${marqueeShift}px` } as React.CSSProperties)
                    : undefined
                }
                className={`inline-block text-xs font-bold text-[#EAECEF] ${
                  marqueeShift > 0 ? 'symbol-marquee-track' : ''
                }`}
              >
                {instrumentKey}
              </span>
            </div>

            {/* Timeframes */}
            <div className="flex shrink-0 items-center gap-0.5 border-l border-[#1E2433] pl-1.5">
              {INTERVALS.map((iv) => (
                <button
                  key={iv}
                  type="button"
                  onClick={() => setInterval(iv)}
                  className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    interval === iv
                      ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                      : 'text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]'
                  }`}
                >
                  {iv}
                </button>
              ))}
            </div>

            {/* Chart Types */}
            <div className="flex shrink-0 items-center gap-0.5 border-l border-[#1E2433] pl-1.5">
              {(
                [
                  ['candles', 'Candles'],
                  ['heikin', 'Heikin-Ashi'],
                  ['line', 'Line'],
                  ['area', 'Area'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setChartMode(mode)}
                  className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    chartMode === mode
                      ? 'bg-[#171C28] text-[#EAECEF] ring-1 ring-[#3B82F6]/40'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Right Corner Controls: Zoom, Auto, Fit, Fullscreen */}
          <div className="flex shrink-0 items-center gap-1 text-[11px]">
            <button
              type="button"
              title="Zoom In"
              onClick={() => {
                const ts = chartRef.current?.timeScale();
                const r = ts?.getVisibleLogicalRange();
                if (!ts || !r) return;
                const span = r.to - r.from;
                const nextSpan = Math.max(15, span * 0.7);
                ts.setVisibleLogicalRange({ from: r.to - nextSpan, to: r.to });
              }}
              className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[#848E9C] hover:text-[#EAECEF]"
            >
              +
            </button>
            <button
              type="button"
              title="Zoom Out"
              onClick={() => {
                const ts = chartRef.current?.timeScale();
                const r = ts?.getVisibleLogicalRange();
                if (!ts || !r) return;
                const span = r.to - r.from;
                const nextSpan = Math.min(barsRef.current.length + 10, span * 1.4);
                ts.setVisibleLogicalRange({ from: r.to - nextSpan, to: r.to });
              }}
              className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[#848E9C] hover:text-[#EAECEF]"
            >
              -
            </button>
            <button
              type="button"
              onClick={() => setMagnet((v) => !v)}
              className={`rounded border px-2 py-0.5 ${
                magnet
                  ? 'border-[#3B82F6]/40 bg-[#3B82F6]/15 text-[#3B82F6]'
                  : 'border-[#1E2433] text-[#848E9C]'
              }`}
            >
              Magnet
            </button>
            <button
              type="button"
              onClick={() => setLogScale((v) => !v)}
              className={`rounded border px-2 py-0.5 ${
                logScale
                  ? 'border-[#3B82F6]/40 bg-[#3B82F6]/15 text-[#3B82F6]'
                  : 'border-[#1E2433] text-[#848E9C]'
              }`}
            >
              Log
            </button>
            <button
              type="button"
              title="Toggle Price Auto-Scale"
              onClick={() => {
                setAutoScale(true);
                chartRef.current?.timeScale().applyOptions({
          fixLeftEdge: isContract && !hasMoreRef.current,
        });
        chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
              }}
              className={`rounded border px-2 py-0.5 ${
                autoScale
                  ? 'border-[#3B82F6]/40 bg-[#3B82F6]/15 text-[#3B82F6]'
                  : 'border-[#1E2433] text-[#848E9C]'
              }`}
            >
              Auto
            </button>
            <button
              type="button"
              title="Auto-fit latest candles & price scale"
              onClick={() => {
                const len = barsRef.current.length;
                const vis = Math.min(len, 90);
                if (len > vis) {
                  chartRef.current?.timeScale().setVisibleLogicalRange({
                    from: len - vis,
                    to: len + 5,
                  });
                } else {
                  chartRef.current?.timeScale().fitContent();
                }
                chartRef.current?.timeScale().applyOptions({
          fixLeftEdge: isContract && !hasMoreRef.current,
        });
        chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
              }}
              className="rounded border border-[#1E2433] px-2 py-0.5 text-[#848E9C] hover:text-[#EAECEF]"
            >
              Fit
            </button>
            <button
              type="button"
              title="Show all loaded history"
              onClick={() => {
                chartRef.current?.timeScale().fitContent();
                chartRef.current?.timeScale().applyOptions({
          fixLeftEdge: isContract && !hasMoreRef.current,
        });
        chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
              }}
              className="rounded border border-[#1E2433] px-2 py-0.5 text-[#848E9C] hover:text-[#EAECEF]"
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setIsFloating((v) => !v)}
              title={isFloating ? 'Exit Floating Fullscreen (Esc)' : 'Floating Fullscreen Chart'}
              className={`flex items-center gap-1 rounded border px-2 py-0.5 ${
                isFloating
                  ? 'border-[#F23645]/40 bg-[#F23645]/10 text-[#F23645]'
                  : 'border-[#1E2433] text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {isFloating ? (
                <>
                  <Minimize2 className="h-3 w-3" />
                  <span>Exit</span>
                </>
              ) : (
                <Maximize2 className="h-3 w-3" />
              )}
            </button>
            {isFloating && (
              <button
                type="button"
                onClick={() => setIsFloating(false)}
                title="Close (Esc)"
                className="rounded border border-[#1E2433] p-0.5 text-[#848E9C] hover:text-[#EAECEF]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Lower Line: Indicators & Status */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            {(
              [
                ['ema9', 'EMA9', '#F59E0B'],
                ['ema21', 'EMA21', '#3B82F6'],
                ['sma50', 'SMA50', '#A855F7'],
                ['bb', 'BB', '#848E9C'],
                ['vwap', 'VWAP', '#EC4899'],
              ] as const
            ).map(([key, label, color]) => (
              <button
                key={key}
                type="button"
                onClick={() => toggleIndicator(key)}
                className={`rounded border px-1.5 py-0.5 font-semibold transition-colors ${
                  indicators[key]
                    ? 'border-[#3B82F6]/50 bg-[#171C28] text-[#EAECEF]'
                    : 'border-[#1E2433] text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} />
                {label}
              </button>
            ))}

            {customIndicators.map((ci) => (
              <div
                key={ci.id}
                className={`flex items-center gap-1 rounded border px-1.5 py-0.5 font-semibold ${
                  ci.visible
                    ? 'border-[#3B82F6]/50 bg-[#171C28] text-[#EAECEF]'
                    : 'border-[#1E2433] text-[#848E9C]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleCustomIndicator(ci.id)}
                  className="flex items-center"
                >
                  <span
                    className="mr-1 inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: ci.color }}
                  />
                  {ci.type.toUpperCase()}
                  {ci.period}
                  {ci.multiplier ? `(${ci.multiplier})` : ''}
                </button>
                <button
                  type="button"
                  title="Remove custom indicator"
                  onClick={() => removeCustomIndicator(ci.id)}
                  className="text-[#848E9C] hover:text-[#F23645]"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}

            <button
              type="button"
              onClick={() => setShowCustomIndModal(true)}
              className="flex items-center gap-0.5 rounded border border-dashed border-[#3B82F6]/40 px-1.5 py-0.5 font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/10"
            >
              <Plus className="h-2.5 w-2.5" />
              Indicator
            </button>
          </div>

          <div className="flex items-center gap-2 text-[10px] text-[#848E9C]">
            {isContract && (
              <span className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-1.5 py-0.5 font-semibold text-[#F59E0B]">
                Contract{contractExpiry ? ` · Exp ${contractExpiry}` : ''}
              </span>
            )}
            {symbolDrawings.length > 0 && (
              <span className="rounded border border-[#089981]/30 bg-[#089981]/10 px-1.5 py-0.5 text-[#089981]">
                {symbolDrawings.length} {symbolDrawings.length === 1 ? 'study' : 'studies'} saved
              </span>
            )}
            {(loading || loadingMore) && (
              <span>{loadingMore ? 'Loading history...' : 'Loading...'}</span>
            )}
          </div>
        </div>
      </div>

      {/* Drawing Rail + Canvas + Floating OHLCV Legend */}
      <div className="flex flex-1 min-h-0 w-full overflow-hidden">
        <ChartDrawingToolbar
          activeTool={activeTool}
          onSelectTool={setActiveTool}
          activeColor={activeColor}
          onSelectColor={setActiveColor}
          activeEmoji={activeEmoji}
          onSelectEmoji={setActiveEmoji}
          studiesLocked={studiesLocked}
          onToggleLocked={toggleStudiesLocked}
          studiesHidden={studiesHidden}
          onToggleHidden={toggleStudiesHidden}
          drawingCount={symbolDrawings.length}
          onUndo={() => undoDrawing(instrumentKey)}
          onClearAll={() => {
            clearDrawings(instrumentKey);
            setSelectedDrawingId(null);
          }}
          onExportJson={() => {
            const payload = JSON.stringify(
              {
                instrumentKey,
                exportedAt: new Date().toISOString(),
                studies: symbolDrawings,
                customIndicators,
              },
              null,
              2
            );
            const blob = new Blob([payload], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${instrumentKey.replace(':', '_')}-studies.json`;
            a.click();
            URL.revokeObjectURL(url);
          }}
        />
        <div className="relative flex-1 min-h-0 overflow-hidden">
          <div
            ref={legendElRef}
            style={{ display: 'none' }}
            className="pointer-events-none absolute left-3 top-2 z-20 items-center gap-3 rounded bg-[#0B0E14]/85 px-2.5 py-1 text-[11px] mono backdrop-blur-sm border border-[#1E2433]/60"
          />
          <div ref={containerRef} className="absolute inset-0" />
          <ChartDrawingOverlay
            chart={chartRef.current}
            primarySeries={
              chartMode === 'line'
                ? lineSeriesRef.current
                : chartMode === 'area'
                  ? areaSeriesRef.current
                  : candleSeriesRef.current
            }
            barsRef={barsRef}
            drawings={symbolDrawings}
            activeTool={activeTool}
            activeColor={activeColor}
            activeEmoji={activeEmoji}
            studiesLocked={studiesLocked}
            studiesHidden={studiesHidden}
            contractStartTime={
              isContract && barsRef.current.length > 0 ? barsRef.current[0].time : null
            }
            contractExpiry={isContract ? contractExpiry : null}
            selectedId={selectedDrawingId}
            onSelectDrawing={setSelectedDrawingId}
            onAddDrawing={(d) => addDrawing(instrumentKey, d)}
            onUpdateDrawing={(id, patch) => updateDrawing(instrumentKey, id, patch)}
            onDeleteDrawing={(id) => deleteDrawing(instrumentKey, id)}
            onCompleteTool={() => setActiveTool('select')}
          />
        </div>
      </div>

      {/* Floating Window Quick-Trade Footer Bar */}
      {isFloating && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1E2433] bg-[#12161F] px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold text-[#848E9C]">QUICK TRADE</span>
            <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5">
              {allowedProducts.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setQtProduct(p)}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                    qtProduct === p ? 'bg-[#3B82F6]/20 text-[#3B82F6]' : 'text-[#848E9C]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
            <select
              value={qtOrderType}
              onChange={(e) => setQtOrderType(e.target.value as 'MARKET' | 'LIMIT')}
              className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#EAECEF]"
            >
              <option value="MARKET">MARKET</option>
              <option value="LIMIT">LIMIT</option>
            </select>
            <input
              type="number"
              step="any"
              min="0.0001"
              value={qtQty}
              onChange={(e) => setQtQty(e.target.value)}
              placeholder="Qty"
              className="mono w-24 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#EAECEF]"
            />
            {qtOrderType === 'LIMIT' && (
              <input
                type="number"
                step="any"
                value={qtLimitPrice}
                onChange={(e) => setQtLimitPrice(e.target.value)}
                placeholder={liveTick ? liveTick.ltp : 'Limit Price'}
                className="mono w-28 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#EAECEF]"
              />
            )}
            <button
              type="button"
              disabled={qtSubmitting}
              onClick={() => void handleQuickTrade('BUY')}
              className="rounded bg-[#089981] px-4 py-1 text-xs font-bold text-white hover:bg-[#078470] disabled:opacity-50"
            >
              BUY {liveTick ? Number(liveTick.ltp).toFixed(2) : ''}
            </button>
            <button
              type="button"
              disabled={qtSubmitting}
              onClick={() => void handleQuickTrade('SELL')}
              className="rounded bg-[#F23645] px-4 py-1 text-xs font-bold text-white hover:bg-[#D92D3B] disabled:opacity-50"
            >
              SELL {liveTick ? Number(liveTick.ltp).toFixed(2) : ''}
            </button>
          </div>

          <div className="flex items-center gap-3 text-[11px] mono">
            {activePos ? (
              <span className={activePosUpnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                POS {activePosQty > 0 ? '+' : ''}
                {activePosQty} ({activePosUpnl >= 0 ? '+' : ''}
                {formatMoney(activePosUpnl, activeAccount?.currency ?? 'INR')})
              </span>
            ) : (
              <span className="text-[#848E9C]">Position: Flat</span>
            )}
            {activeAccount && (
              <span className="text-[#848E9C]">
                Avail:{' '}
                <strong className="text-[#EAECEF]">
                  {formatMoney(activeAccount.available_cash, activeAccount.currency)}
                </strong>
              </span>
            )}
          </div>
        </div>
      )}
      </div>
      <CustomIndicatorModal
        open={showCustomIndModal}
        onClose={() => setShowCustomIndModal(false)}
        onAdd={addCustomIndicator}
      />
    </>
  );
}
