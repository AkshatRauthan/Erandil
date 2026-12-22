import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  createChart,
  ColorType,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  Award,
  BookOpen,
  Bot,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  Play,
  Plus,
  RotateCcw,
  Search,
  Star,
} from 'lucide-react';
import { api } from '../api/client';
import { CopilotDrawer } from '../components/copilot/CopilotDrawer';
import { DailyCalendarGrid } from '../components/journal/DailyCalendarGrid';
import { DailySessionEditor } from '../components/journal/DailySessionEditor';
import { ExecutionTimeline } from '../components/journal/ExecutionTimeline';
import { useAuthStore } from '../stores/useAuthStore';
import { useMarketStore } from '../stores/useMarketStore';
import { usePreferencesStore } from '../stores/usePreferencesStore';
import type { JournalCalendarResponse } from '../types/dailyJournal';
import type {
  JournalAttributionResponse,
  JournalTrade,
  TradeReplayContext,
} from '../types/workspaces';
import { formatMoney, formatPrice } from '../utils/format';
import { MARKET_SEGMENT_LABELS } from '../utils/segment';
import {
  formatDateInTz,
  formatMonthInTz,
  formatTzAbbr,
  resolveEffectiveTimezone,
} from '../utils/timezone';

const DEFAULT_SETUP_TAGS = [
  'Breakout',
  'Mean Reversion',
  'Trend Pullback',
  'Scalp',
  'VWAP Reclaim',
  'ORB',
];

const DISCIPLINE_TAGS = ['Rule Followed'];
const MISTAKE_TAGS = [
  'FOMO',
  'Over-sized',
  'Early Exit',
  'No SL',
  'Revenge Trade',
  'Moved SL',
];

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${m}m`;
}

export function JournalPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { accounts, activeAccountId, marketSegment, equityRegion } = useMarketStore();
  const { user, isGuestMode } = useAuthStore();
  const { timezone_mode, timezone_override, hydrate: hydratePrefs } = usePreferencesStore();
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = activeAccount?.currency ?? (marketSegment === 'CRYPTO' ? 'USDT' : 'INR');

  useEffect(() => {
    void hydratePrefs(Boolean(user && !isGuestMode));
  }, [hydratePrefs, user, isGuestMode]);

  const effectiveTz = useMemo(
    () =>
      resolveEffectiveTimezone(marketSegment, equityRegion ?? 'IN', {
        timezone_mode,
        timezone_override,
      }),
    [marketSegment, equityRegion, timezone_mode, timezone_override]
  );

  const initialModeParam = searchParams.get('mode');
  const [mode, setModeState] = useState<'forensic' | 'daily' | 'attribution'>(
    initialModeParam === 'daily'
      ? 'daily'
      : initialModeParam === 'attribution'
        ? 'attribution'
        : 'forensic'
  );
  const [selectedDate, setSelectedDateState] = useState<string>(
    () => searchParams.get('date') || formatDateInTz(new Date(), effectiveTz)
  );
  const [calendarMonth, setCalendarMonth] = useState<string>(
    () => (searchParams.get('date') || formatMonthInTz(new Date(), effectiveTz)).slice(0, 7)
  );
  const [calendarData, setCalendarData] = useState<JournalCalendarResponse | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0);

  const setMode = (next: 'forensic' | 'daily' | 'attribution') => {
    setModeState(next);
    const params = new URLSearchParams(searchParams);
    params.set('mode', next);
    if (next === 'daily') params.set('date', selectedDate);
    setSearchParams(params, { replace: true });
  };

  const setSelectedDate = (nextDate: string) => {
    setSelectedDateState(nextDate);
    setCalendarMonth(nextDate.slice(0, 7));
    const params = new URLSearchParams(searchParams);
    params.set('mode', 'daily');
    params.set('date', nextDate);
    setSearchParams(params, { replace: true });
  };

  // Load monthly calendar data when in daily mode
  useEffect(() => {
    if (!activeAccount?.id || mode !== 'daily') return;
    let cancelled = false;
    setCalendarLoading(true);
    api
      .getJournalCalendar({
        accountId: activeAccount.id,
        segment: marketSegment,
        month: calendarMonth,
        tz: effectiveTz,
      })
      .then((res) => {
        if (!cancelled) {
          setCalendarData(res);
          setCalendarLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setCalendarLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeAccount?.id, marketSegment, calendarMonth, effectiveTz, mode, calendarRefreshKey]);
  const [trades, setTrades] = useState<JournalTrade[]>([]);
  const [attribution, setAttribution] = useState<JournalAttributionResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replayCtx, setReplayCtx] = useState<TradeReplayContext | null>(null);
  const [replayTf, setReplayTf] = useState<'1m' | '5m' | '15m'>('5m');
  const [showMfeMae, setShowMfeMae] = useState(true);
  const [isStepping, setIsStepping] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [setupFilter, setSetupFilter] = useState('');
  const [emotionFilter, setEmotionFilter] = useState('');
  const [ratingFilter, setRatingFilter] = useState<'ALL' | 'HIGH' | 'LOW'>('ALL');
  const [unreviewedOnly, setUnreviewedOnly] = useState(false);

  // Inspector form state
  const [setupTags, setSetupTags] = useState<string[]>([]);
  const [emotionTags, setEmotionTags] = useState<string[]>([]);
  const [rating, setRating] = useState<number | null>(null);
  const [plannedSl, setPlannedSl] = useState('');
  const [plannedTp, setPlannedTp] = useState('');
  const [notes, setNotes] = useState('');
  const [noteTab, setNoteTab] = useState<'write' | 'split' | 'preview'>('write');
  const [customTagInput, setCustomTagInput] = useState('');
  const [savedStamp, setSavedStamp] = useState<string | null>(null);

  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  // Load trades & attribution scoped strictly to activeAccount + marketSegment
  useEffect(() => {
    if (!activeAccount?.id) return;
    let cancelled = false;
    api
      .listJournalTrades({
        accountId: activeAccount.id,
        segment: marketSegment,
        unreviewedOnly,
        setupTag: setupFilter || undefined,
        emotionTag: emotionFilter || undefined,
        minRating: ratingFilter === 'HIGH' ? 4 : undefined,
      })
      .then((rows) => {
        if (cancelled) return;
        const filtered =
          ratingFilter === 'LOW'
            ? rows.filter((r) => r.execution_rating !== null && r.execution_rating <= 2)
            : rows;
        setTrades(filtered);
        if (filtered.length > 0 && !filtered.some((t) => t.trade_id === selectedId)) {
          setSelectedId(filtered[0].trade_id);
        } else if (filtered.length === 0) {
          setSelectedId(null);
        }
      })
      .catch(() => {
        if (!cancelled) setTrades([]);
      });

    api
      .getJournalAttribution(activeAccount.id, marketSegment, effectiveTz)
      .then((res) => {
        if (!cancelled) setAttribution(res);
      })
      .catch(() => {
        if (!cancelled) setAttribution(null);
      });

    return () => {
      cancelled = true;
    };
  }, [activeAccount?.id, marketSegment, effectiveTz, unreviewedOnly, setupFilter, emotionFilter, ratingFilter]);

  const visibleTrades = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return trades;
    return trades.filter(
      (t) =>
        t.symbol.toLowerCase().includes(q) ||
        t.instrument_key.toLowerCase().includes(q) ||
        t.setup_tags.some((s) => s.toLowerCase().includes(q))
    );
  }, [trades, searchQ]);

  const selectedTrade = useMemo(
    () => visibleTrades.find((t) => t.trade_id === selectedId) ?? visibleTrades[0] ?? null,
    [visibleTrades, selectedId]
  );

  // Sync inspector inputs when selected trade changes
  useEffect(() => {
    if (!selectedTrade) {
      setReplayCtx(null);
      return;
    }
    setSetupTags(selectedTrade.setup_tags);
    setEmotionTags(selectedTrade.emotion_tags);
    setRating(selectedTrade.execution_rating);
    setPlannedSl(selectedTrade.planned_sl ?? '');
    setPlannedTp(selectedTrade.planned_tp ?? '');
    setNotes(selectedTrade.markdown_notes ?? '');
    setSavedStamp(null);

    if (!activeAccount?.id) return;
    let cancelled = false;
    api
      .getTradeReplayContext(selectedTrade.trade_id, activeAccount.id, replayTf)
      .then((ctx) => {
        if (!cancelled) setReplayCtx(ctx);
      })
      .catch(() => {
        if (!cancelled) setReplayCtx(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTrade?.trade_id, activeAccount?.id, replayTf]);

  // Keyboard J/K & [ / ] & U shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return;
      if (e.key.toLowerCase() === 'u') {
        setUnreviewedOnly((v) => !v);
      } else if ((e.key === 'j' || e.key === ']') && visibleTrades.length > 0 && selectedTrade) {
        const idx = visibleTrades.findIndex((t) => t.trade_id === selectedTrade.trade_id);
        const next = visibleTrades[Math.min(visibleTrades.length - 1, idx + 1)];
        if (next) setSelectedId(next.trade_id);
      } else if ((e.key === 'k' || e.key === '[') && visibleTrades.length > 0 && selectedTrade) {
        const idx = visibleTrades.findIndex((t) => t.trade_id === selectedTrade.trade_id);
        const prev = visibleTrades[Math.max(0, idx - 1)];
        if (prev) setSelectedId(prev.trade_id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visibleTrades, selectedTrade]);

  // Mount & update Entry-to-Exit Replay Chart
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || mode !== 'forensic') return;
    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E14' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: { vertLines: { color: '#141923' }, horzLines: { color: '#141923' } },
      rightPriceScale: { borderColor: '#1E2433' },
      timeScale: { borderColor: '#1E2433', timeVisible: true },
      autoSize: true,
    });
    const cs = chart.addCandlestickSeries({
      upColor: '#089981',
      downColor: '#F23645',
      borderVisible: false,
      wickUpColor: '#089981',
      wickDownColor: '#F23645',
    });
    chartRef.current = chart;
    seriesRef.current = cs;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [mode]);

  useEffect(() => {
    const cs = seriesRef.current;
    if (!cs || !replayCtx) return;
    const bars = replayCtx.candles
      .map((c) => ({
        time: Math.floor(new Date(c.time).getTime() / 1000) as UTCTimestamp,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
      }))
      .sort((a, b) => (a.time as number) - (b.time as number));

    if (bars.length === 0) {
      cs.setData([]);
      return;
    }

    const renderBars = (list: typeof bars) => {
      cs.setData(list);
      const t = replayCtx.trade;
      const openTs = Math.floor(new Date(t.opened_at).getTime() / 1000);
      const closeTs = Math.floor(new Date(t.closed_at).getTime() / 1000);
      const snap = (ts: number) =>
        list.reduce((best, b) =>
          Math.abs((b.time as number) - ts) < Math.abs((best.time as number) - ts) ? b : best
        ).time;

      const markers: SeriesMarker<Time>[] = [
        {
          time: snap(openTs) as Time,
          position: (t.direction === 'LONG' ? 'belowBar' : 'aboveBar') as 'belowBar' | 'aboveBar',
          color: t.direction === 'LONG' ? '#089981' : '#F23645',
          shape: (t.direction === 'LONG' ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
          text: `ENTRY ${formatPrice(t.entry_price)}`,
        },
        {
          time: snap(closeTs) as Time,
          position: (t.direction === 'LONG' ? 'aboveBar' : 'belowBar') as 'aboveBar' | 'belowBar',
          color: '#3B82F6',
          shape: 'circle' as const,
          text: `EXIT ${formatPrice(t.exit_price)}`,
        },
      ].sort((a, b) => (a.time as number) - (b.time as number));
      cs.setMarkers(markers);
      chartRef.current?.timeScale().fitContent();
    };

    if (!isStepping) {
      renderBars(bars);
      return;
    }

    let idx = Math.max(10, Math.floor(bars.length * 0.4));
    const timer = window.setInterval(() => {
      idx += 1;
      if (idx >= bars.length) {
        renderBars(bars);
        setIsStepping(false);
        window.clearInterval(timer);
        return;
      }
      cs.setData(bars.slice(0, idx));
    }, 180);
    return () => window.clearInterval(timer);
  }, [replayCtx, isStepping, showMfeMae]);

  const scheduleSave = (patch: {
    setup_tags?: string[];
    emotion_tags?: string[];
    execution_rating?: number | null;
    planned_sl?: string;
    planned_tp?: string;
    markdown_notes?: string;
  }) => {
    if (!selectedTrade || !activeAccount?.id) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    const nextSetup = patch.setup_tags ?? setupTags;
    const nextEmotion = patch.emotion_tags ?? emotionTags;
    const nextRating = patch.execution_rating !== undefined ? patch.execution_rating : rating;
    const nextSl = patch.planned_sl !== undefined ? patch.planned_sl : plannedSl;
    const nextTp = patch.planned_tp !== undefined ? patch.planned_tp : plannedTp;
    const nextNotes = patch.markdown_notes !== undefined ? patch.markdown_notes : notes;

    saveTimerRef.current = window.setTimeout(() => {
      api
        .upsertJournalTrade(selectedTrade.trade_id, {
          account_id: activeAccount.id,
          symbol_id: selectedTrade.symbol_id,
          instrument_key: selectedTrade.instrument_key,
          side: selectedTrade.direction,
          setup_tags: nextSetup,
          emotion_tags: nextEmotion,
          execution_rating: nextRating,
          planned_sl: nextSl.trim() ? nextSl.trim() : null,
          planned_tp: nextTp.trim() ? nextTp.trim() : null,
          markdown_notes: nextNotes,
        })
        .then(() => {
          setSavedStamp(new Date().toLocaleTimeString([], { hour12: false }));
          setTrades((prev) =>
            prev.map((tr) =>
              tr.trade_id === selectedTrade.trade_id
                ? {
                    ...tr,
                    setup_tags: nextSetup,
                    emotion_tags: nextEmotion,
                    execution_rating: nextRating,
                    markdown_notes: nextNotes,
                    reviewed: true,
                  }
                : tr
            )
          );
        })
        .catch(() => {});
    }, 400);
  };

  const toggleTag = (list: string[], tag: string, isSetup: boolean) => {
    const next = list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag];
    if (isSetup) {
      setSetupTags(next);
      scheduleSave({ setup_tags: next });
    } else {
      setEmotionTags(next);
      scheduleSave({ emotion_tags: next });
    }
  };

  const exportCsv = () => {
    const headers = [
      'trade_id',
      'instrument_key',
      'segment',
      'direction',
      'qty',
      'entry_price',
      'exit_price',
      'net_pnl',
      'return_pct',
      'execution_rating',
      'setup_tags',
      'emotion_tags',
      'opened_at',
      'closed_at',
    ];
    const rows = visibleTrades.map((t) =>
      [
        t.trade_id,
        t.instrument_key,
        t.segment,
        t.direction,
        t.qty,
        t.entry_price,
        t.exit_price,
        t.net_pnl,
        t.return_pct.toFixed(2),
        t.execution_rating ?? '',
        t.setup_tags.join('|'),
        t.emotion_tags.join('|'),
        t.opened_at,
        t.closed_at,
      ].join(',')
    );
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `erandil-journal-${marketSegment.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14] text-[#EAECEF]">
      {/* Top Filter & Mode Toolbar (48px) */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#1E2433] bg-[#12161F] px-3">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-[#3B82F6]" />
          <span className="text-xs font-bold uppercase tracking-wider">
            {MARKET_SEGMENT_LABELS[marketSegment]} Trade Journal
          </span>
          <span className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2 py-0.5 text-[10px] font-semibold text-[#3B82F6]">
            {marketSegment}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-[#848E9C]" />
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Filter symbol or setup..."
              className="w-44 rounded border border-[#1E2433] bg-[#0B0E14] py-1 pl-7 pr-2 text-xs outline-none focus:border-[#3B82F6]"
            />
          </div>

          <select
            value={setupFilter}
            onChange={(e) => setSetupFilter(e.target.value)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs outline-none"
          >
            <option value="">All Setups</option>
            {DEFAULT_SETUP_TAGS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            value={emotionFilter}
            onChange={(e) => setEmotionFilter(e.target.value)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs outline-none"
          >
            <option value="">All Emotions</option>
            {[...DISCIPLINE_TAGS, ...MISTAKE_TAGS].map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[11px]">
            {(['ALL', 'HIGH', 'LOW'] as const).map((rf) => (
              <button
                key={rf}
                type="button"
                onClick={() => setRatingFilter(rf)}
                className={`rounded px-2 py-0.5 font-semibold ${
                  ratingFilter === rf ? 'bg-[#171C28] text-[#EAECEF]' : 'text-[#848E9C]'
                }`}
              >
                {rf === 'ALL' ? 'All ★' : rf === 'HIGH' ? '4–5★' : '1–2★'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setUnreviewedOnly((v) => !v)}
            className={`rounded border px-2 py-1 text-[11px] font-semibold ${
              unreviewedOnly
                ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#F59E0B]'
                : 'border-[#1E2433] text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            Unreviewed (U)
          </button>

          <button
            type="button"
            onClick={exportCsv}
            className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-[11px] font-semibold text-[#EAECEF] hover:border-[#3B82F6]/50"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
        </div>
      </div>

      {/* View Switcher Sub-Bar (36px) */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#1E2433] bg-[#0F131C] px-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="journal-tab-forensic"
            onClick={() => setMode('forensic')}
            className={`rounded px-3 py-1 text-xs font-semibold ${
              mode === 'forensic'
                ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            Trade Forensic Review
          </button>
          <button
            type="button"
            data-testid="journal-tab-daily"
            onClick={() => setMode('daily')}
            className={`flex items-center gap-1.5 rounded px-3 py-1 text-xs font-semibold ${
              mode === 'daily'
                ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5" />
            Daily Session Log
          </button>
          <button
            type="button"
            data-testid="journal-tab-attribution"
            onClick={() => setMode('attribution')}
            className={`rounded px-3 py-1 text-xs font-semibold ${
              mode === 'attribution'
                ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            Edge &amp; Behavioral Attribution
          </button>
        </div>
        <div className="flex items-center gap-3">
          <span className="mono text-[11px] text-[#848E9C]">
            {visibleTrades.length} closed trades · Keys: J/K navigate · U unreviewed
          </span>
          <button
            type="button"
            onClick={() => setCopilotOpen(true)}
            className="flex items-center gap-1.5 rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-1 text-xs font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/25"
          >
            <Bot className="h-3.5 w-3.5" />
            Ask Copilot
          </button>
        </div>
      </div>

      {/* Mode A: Trade Forensic Review */}
      {mode === 'forensic' ? (
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Pane: Closed Trade Feed (36%) */}
          <div className="w-[36%] min-w-[380px] border-r border-[#1E2433] bg-[#12161F]/60 overflow-y-auto">
            {visibleTrades.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-[#848E9C]">
                <p className="font-semibold text-[#EAECEF]">
                  No closed {MARKET_SEGMENT_LABELS[marketSegment]} trades yet
                </p>
                <p className="mt-1">
                  Close a paper position in Terminal or Scalper Split to review it here.
                </p>
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[#1E2433] bg-[#12161F] text-[10px] uppercase tracking-wider text-[#848E9C]">
                  <tr>
                    <th className="px-3 py-2">Symbol</th>
                    <th className="px-2 py-2">Side</th>
                    <th className="px-2 py-2 text-right">Net PnL</th>
                    <th className="px-2 py-2 text-right">Rating</th>
                    <th className="px-2 py-2 text-center">Rev</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2433]/60">
                  {visibleTrades.map((t) => {
                    const active = selectedTrade?.trade_id === t.trade_id;
                    const pnl = Number(t.net_pnl);
                    return (
                      <tr
                        key={t.trade_id}
                        onClick={() => setSelectedId(t.trade_id)}
                        className={`cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#171C28] border-l-2 border-l-[#3B82F6]'
                            : 'hover:bg-[#171C28]/50'
                        }`}
                      >
                        <td className="px-3 py-2">
                          <div className="font-semibold text-[#EAECEF]">{t.symbol}</div>
                          <div className="mono text-[10px] text-[#848E9C]">
                            {new Date(t.closed_at).toLocaleString([], {
                              month: 'short',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              t.direction === 'LONG'
                                ? 'bg-[#089981]/15 text-[#089981]'
                                : 'bg-[#F23645]/15 text-[#F23645]'
                            }`}
                          >
                            {t.direction}
                          </span>
                        </td>
                        <td
                          className={`px-2 py-2 text-right mono font-semibold ${
                            pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {pnl >= 0 ? '+' : ''}
                          {formatMoney(pnl, currency)}
                        </td>
                        <td className="px-2 py-2 text-right mono text-[#F59E0B]">
                          {t.execution_rating ? `${t.execution_rating}★` : '—'}
                        </td>
                        <td className="px-2 py-2 text-center">
                          <span
                            className={`inline-block h-2 w-2 rounded-full ${
                              t.reviewed
                                ? 'bg-[#3B82F6]'
                                : 'border border-[#848E9C] bg-transparent'
                            }`}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Right Pane: Trade Inspector (64%) */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {!selectedTrade ? (
              <div className="flex h-full items-center justify-center text-xs text-[#848E9C]">
                Select a closed trade to inspect its entry-to-exit replay and journal notes.
              </div>
            ) : (
              <>
                {/* Row 1: Trade Header Strip */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#1E2433] bg-[#12161F] px-4 py-2.5">
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-bold text-[#EAECEF]">
                      {selectedTrade.instrument_key}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                        selectedTrade.direction === 'LONG'
                          ? 'bg-[#089981]/20 text-[#089981]'
                          : 'bg-[#F23645]/20 text-[#F23645]'
                      }`}
                    >
                      {selectedTrade.direction}
                    </span>
                    <span className="mono text-xs text-[#848E9C]">
                      Qty {selectedTrade.qty} · {formatDuration(selectedTrade.holding_secs)}
                    </span>
                  </div>

                  <div className="flex items-center gap-4 mono text-xs">
                    <span
                      className={`text-sm font-bold ${
                        Number(selectedTrade.net_pnl) >= 0
                          ? 'text-[#089981]'
                          : 'text-[#F23645]'
                      }`}
                    >
                      {Number(selectedTrade.net_pnl) >= 0 ? '+' : ''}
                      {formatMoney(selectedTrade.net_pnl, currency)}
                    </span>
                    {selectedTrade.r_multiple !== null && (
                      <span className="rounded border border-[#1E2433] bg-[#171C28] px-2 py-0.5 text-[#EAECEF]">
                        {selectedTrade.r_multiple >= 0 ? '+' : ''}
                        {selectedTrade.r_multiple.toFixed(2)}R
                      </span>
                    )}
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const i = visibleTrades.findIndex((t) => t.trade_id === selectedTrade.trade_id);
                          if (i > 0) setSelectedId(visibleTrades[i - 1].trade_id);
                        }}
                        className="rounded border border-[#1E2433] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const i = visibleTrades.findIndex((t) => t.trade_id === selectedTrade.trade_id);
                          if (i < visibleTrades.length - 1) setSelectedId(visibleTrades[i + 1].trade_id);
                        }}
                        className="rounded border border-[#1E2433] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Row 2: Entry-to-Exit Replay Chart */}
                <div className="rounded-md border border-[#1E2433] bg-[#12161F]">
                  <div className="flex items-center justify-between border-b border-[#1E2433] px-3 py-1.5 text-[11px]">
                    <div className="flex items-center gap-1">
                      <span className="font-semibold text-[#848E9C] mr-2">ENTRY-TO-EXIT REPLAY</span>
                      {(['1m', '5m', '15m'] as const).map((tf) => (
                        <button
                          key={tf}
                          type="button"
                          onClick={() => setReplayTf(tf)}
                          className={`rounded px-2 py-0.5 font-semibold ${
                            replayTf === tf
                              ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                              : 'text-[#848E9C] hover:text-[#EAECEF]'
                          }`}
                        >
                          {tf}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      {replayCtx?.mfe_pct !== null && replayCtx?.mfe_pct !== undefined && (
                        <span className="mono text-[#089981]">
                          MFE +{replayCtx.mfe_pct.toFixed(2)}%
                        </span>
                      )}
                      {replayCtx?.mae_pct !== null && replayCtx?.mae_pct !== undefined && (
                        <span className="mono text-[#F23645]">
                          MAE {replayCtx.mae_pct.toFixed(2)}%
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowMfeMae((v) => !v)}
                        className={`rounded border px-2 py-0.5 ${
                          showMfeMae
                            ? 'border-[#3B82F6]/40 text-[#3B82F6]'
                            : 'border-[#1E2433] text-[#848E9C]'
                        }`}
                      >
                        MFE/MAE
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsStepping((v) => !v)}
                        className="flex items-center gap-1 rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2 py-0.5 font-semibold text-[#3B82F6]"
                      >
                        {isStepping ? <RotateCcw className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                        {isStepping ? 'Stop' : 'Replay Trade'}
                      </button>
                    </div>
                  </div>
                  <div ref={chartBoxRef} className="h-[340px] w-full" />
                </div>

                {/* Row 3: Markdown Notes + Tagging & Rating */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  {/* Notes Editor (55%) */}
                  <div className="lg:col-span-7 rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <div className="flex items-center gap-1 text-[11px]">
                        {(['write', 'split', 'preview'] as const).map((tab) => (
                          <button
                            key={tab}
                            type="button"
                            onClick={() => setNoteTab(tab)}
                            className={`rounded px-2 py-0.5 font-semibold capitalize ${
                              noteTab === tab
                                ? 'bg-[#171C28] text-[#EAECEF]'
                                : 'text-[#848E9C]'
                            }`}
                          >
                            {tab}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1 text-[10px]">
                        <button
                          type="button"
                          onClick={() => {
                            const next = `${notes}${notes ? '\n\n' : ''}### Pre-Trade Thesis\n- Trigger:\n- Invalidation:`;
                            setNotes(next);
                            scheduleSave({ markdown_notes: next });
                          }}
                          className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[#848E9C] hover:text-[#EAECEF]"
                        >
                          + Thesis
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = `${notes}${notes ? '\n\n' : ''}### Lesson Learned\n- What worked:\n- Improve next time:`;
                            setNotes(next);
                            scheduleSave({ markdown_notes: next });
                          }}
                          className="rounded border border-[#1E2433] px-1.5 py-0.5 text-[#848E9C] hover:text-[#EAECEF]"
                        >
                          + Lesson
                        </button>
                        {savedStamp && (
                          <span className="ml-2 mono text-[#089981]">Saved · {savedStamp}</span>
                        )}
                      </div>
                    </div>

                    <div className={noteTab === 'split' ? 'grid grid-cols-2 gap-2' : ''}>
                      {noteTab !== 'preview' && (
                        <textarea
                          value={notes}
                          onChange={(e) => {
                            setNotes(e.target.value);
                            scheduleSave({ markdown_notes: e.target.value });
                          }}
                          rows={9}
                          placeholder="Write your trade thesis, execution audit, and key takeaways..."
                          className="w-full rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                        />
                      )}
                      {noteTab !== 'write' && (
                        <div className="min-h-[180px] whitespace-pre-wrap rounded border border-[#1E2433] bg-[#0B0E14]/70 p-2.5 text-xs text-[#EAECEF]">
                          {notes.trim() || (
                            <span className="text-[#848E9C]">No notes written yet.</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Tagging, Execution Rating & Risk Telemetry (45%) */}
                  <div className="lg:col-span-5 rounded-md border border-[#1E2433] bg-[#12161F] p-3 space-y-3">
                    <div>
                      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
                        Setup Tags
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {Array.from(new Set([...DEFAULT_SETUP_TAGS, ...setupTags])).map((tag) => {
                          const on = setupTags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => toggleTag(setupTags, tag, true)}
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                                on
                                  ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#3B82F6]'
                                  : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
                              }`}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const t = customTagInput.trim();
                          if (!t) return;
                          if (!setupTags.includes(t)) {
                            const next = [...setupTags, t];
                            setSetupTags(next);
                            scheduleSave({ setup_tags: next });
                          }
                          setCustomTagInput('');
                        }}
                        className="mt-1.5 flex items-center gap-1"
                      >
                        <input
                          type="text"
                          value={customTagInput}
                          onChange={(e) => setCustomTagInput(e.target.value)}
                          placeholder="+ Custom setup tag"
                          className="w-36 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[11px] outline-none focus:border-[#3B82F6]"
                        />
                        <button
                          type="submit"
                          className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </form>
                    </div>

                    <div>
                      <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
                        Discipline &amp; Emotion Tags
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {DISCIPLINE_TAGS.map((tag) => {
                          const on = emotionTags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => toggleTag(emotionTags, tag, false)}
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                                on
                                  ? 'border-[#089981] bg-[#089981]/20 text-[#089981]'
                                  : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
                              }`}
                            >
                              {tag}
                            </button>
                          );
                        })}
                        {MISTAKE_TAGS.map((tag) => {
                          const on = emotionTags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => toggleTag(emotionTags, tag, false)}
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                                on
                                  ? 'border-[#F23645] bg-[#F23645]/20 text-[#F23645]'
                                  : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
                              }`}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-[#1E2433] pt-2.5">
                      <span className="text-[11px] font-semibold text-[#848E9C]">
                        Execution Rating
                      </span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => {
                              setRating(star);
                              scheduleSave({ execution_rating: star });
                            }}
                            className={`rounded p-1 ${
                              (rating ?? 0) >= star ? 'text-[#F59E0B]' : 'text-[#848E9C]/40'
                            }`}
                          >
                            <Star className="h-4 w-4 fill-current" />
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 border-t border-[#1E2433] pt-2.5 text-xs">
                      <div>
                        <label className="mb-1 block text-[10px] text-[#848E9C]">
                          Planned SL
                        </label>
                        <input
                          type="number"
                          step="any"
                          value={plannedSl}
                          onChange={(e) => {
                            setPlannedSl(e.target.value);
                            scheduleSave({ planned_sl: e.target.value });
                          }}
                          placeholder="Stop Price"
                          className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono text-xs outline-none focus:border-[#3B82F6]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[10px] text-[#848E9C]">
                          Planned TP
                        </label>
                        <input
                          type="number"
                          step="any"
                          value={plannedTp}
                          onChange={(e) => {
                            setPlannedTp(e.target.value);
                            scheduleSave({ planned_tp: e.target.value });
                          }}
                          placeholder="Target Price"
                          className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono text-xs outline-none focus:border-[#3B82F6]"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Leg-by-leg Fill Execution Timeline */}
                {activeAccount?.id && (
                  <div className="px-4 pb-4">
                    <ExecutionTimeline
                      tradeId={selectedTrade.trade_id}
                      accountId={activeAccount.id}
                      currency={currency}
                      timezone={effectiveTz}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : mode === 'daily' ? (
        /* Mode C: Day-Wise Session Log & Calendar */
        <div className="flex flex-1 min-h-0 flex-col gap-3 overflow-hidden p-3 lg:flex-row">
          <div className="w-full shrink-0 lg:w-[34%] lg:min-w-[340px]">
            <DailyCalendarGrid
              month={calendarMonth}
              selectedDate={selectedDate}
              timezone={effectiveTz}
              currency={currency}
              calendar={calendarData}
              loading={calendarLoading}
              onMonthChange={(m) => setCalendarMonth(m)}
              onSelectDate={(d) => setSelectedDate(d)}
            />
          </div>
          <div className="min-h-0 flex-1">
            {activeAccount?.id ? (
              <DailySessionEditor
                date={selectedDate}
                accountId={activeAccount.id}
                segment={marketSegment}
                currency={currency}
                timezone={effectiveTz}
                onDateChange={(d) => setSelectedDate(d)}
                onSaved={() => setCalendarRefreshKey((k) => k + 1)}
                onInspectTrade={(tid) => {
                  setSelectedId(tid);
                  setMode('forensic');
                }}
              />
            ) : (
              <div className="flex h-full items-center justify-center rounded-md border border-[#1E2433] bg-[#12161F] text-xs text-[#848E9C]">
                Select or sign in to a paper account to view daily sessions.
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Mode B: Edge & Behavioral Attribution */
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!attribution ? (
            <div className="py-12 text-center text-xs text-[#848E9C]">
              Loading behavioral attribution...
            </div>
          ) : (
            <>
              {/* Row 1: 5-Card Discipline KPI Strip */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Rule-Followed Win Rate
                  </div>
                  <div className="mt-1 mono text-xl font-bold text-[#089981]">
                    {attribution.rule_followed_win_rate.toFixed(1)}%
                  </div>
                  <div className="mt-0.5 mono text-[10px] text-[#848E9C]">
                    vs {attribution.mistake_win_rate.toFixed(1)}% on mistakes
                  </div>
                </div>

                <div
                  title={`Actual: ${formatMoney(attribution.actual_net_pnl, currency)} | Mistake-Adjusted: ${formatMoney(attribution.mistake_adjusted_pnl, currency)}`}
                  className="rounded-md border border-[#1E2433] bg-[#12161F] p-3"
                >
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Cost of Mistakes
                  </div>
                  <div className="mt-1 mono text-xl font-bold text-[#F23645]">
                    {formatMoney(attribution.cost_of_mistakes, currency)}
                  </div>
                  <div className="mt-0.5 mono text-[10px] text-[#848E9C]">
                    Adj Eq: {formatMoney(attribution.mistake_adjusted_pnl, currency)}
                  </div>
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Avg Execution Score
                  </div>
                  <div className="mt-1 mono text-xl font-bold text-[#F59E0B]">
                    {attribution.avg_execution_score.toFixed(1)} / 5.0
                  </div>
                  <div className="mt-0.5 text-[10px] text-[#848E9C]">
                    Independent of PnL
                  </div>
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Best Setup Expectancy
                  </div>
                  <div className="mt-1 truncate text-sm font-bold text-[#EAECEF]">
                    {attribution.best_setup_name ?? '—'}
                  </div>
                  <div className="mt-0.5 mono text-xs font-semibold text-[#089981]">
                    {formatMoney(attribution.best_setup_expectancy, currency)}/trade
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setUnreviewedOnly(true);
                    setMode('forensic');
                  }}
                  className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 text-left hover:border-[#3B82F6]/50"
                >
                  <div className="flex items-center justify-between text-[10px] font-bold uppercase text-[#848E9C]">
                    <span>Review Coverage</span>
                    <Award className="h-3.5 w-3.5 text-[#3B82F6]" />
                  </div>
                  <div className="mt-1 mono text-xl font-bold text-[#EAECEF]">
                    {attribution.reviewed_count} / {attribution.total_count}
                  </div>
                  <div className="mt-0.5 mono text-[10px] text-[#3B82F6]">
                    Click to audit unreviewed
                  </div>
                </button>
              </div>

              {/* Row 2: Setup Tag Matrix + Mistake Cost Breakdown */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {[
                  { title: 'Setup Tag Performance', rows: attribution.setup_attribution, isSetup: true },
                  { title: 'Discipline & Emotion Attribution', rows: attribution.emotion_attribution, isSetup: false },
                ].map((tbl) => (
                  <div key={tbl.title} className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                    <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                      {tbl.title}
                    </h3>
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                        <tr>
                          <th className="py-1.5">Tag</th>
                          <th className="py-1.5 text-right">Trades</th>
                          <th className="py-1.5 text-right">Win %</th>
                          <th className="py-1.5 text-right">PF</th>
                          <th className="py-1.5 text-right">Net PnL</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E2433]/60">
                        {tbl.rows.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-4 text-center text-[#848E9C]">
                              Tag trades in Forensic Review to populate attribution.
                            </td>
                          </tr>
                        ) : (
                          tbl.rows.map((r) => (
                            <tr
                              key={r.tag_name}
                              onClick={() => {
                                if (tbl.isSetup) setSetupFilter(r.tag_name);
                                else setEmotionFilter(r.tag_name);
                                setMode('forensic');
                              }}
                              className="cursor-pointer hover:bg-[#171C28]"
                            >
                              <td className="py-1.5 font-semibold text-[#EAECEF]">{r.tag_name}</td>
                              <td className="py-1.5 text-right mono">{r.trades}</td>
                              <td className="py-1.5 text-right mono">{r.win_rate.toFixed(1)}%</td>
                              <td className="py-1.5 text-right mono">{r.profit_factor.toFixed(2)}</td>
                              <td
                                className={`py-1.5 text-right mono font-semibold ${
                                  r.total_net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                                }`}
                              >
                                {formatMoney(r.total_net_pnl, currency)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>

              {/* Row 3: Rating Expectancy + Hour Edge */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="lg:col-span-7 rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                    Execution Rating vs Expectancy
                  </h3>
                  <div className="grid grid-cols-5 gap-2">
                    {attribution.rating_buckets.map((b) => (
                      <div key={b.rating} className="rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-center">
                        <div className="mono text-xs font-bold text-[#F59E0B]">{b.rating}★</div>
                        <div
                          className={`mt-1 mono text-sm font-bold ${
                            b.expectancy >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {formatMoney(b.expectancy, currency)}
                        </div>
                        <div className="mt-0.5 mono text-[10px] text-[#848E9C]">
                          {b.trades} trades · {b.win_rate.toFixed(0)}%
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-5 rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                    Session Hour Edge ({formatTzAbbr(attribution.timezone ?? effectiveTz)})
                  </h3>
                  <div className="grid grid-cols-4 gap-1.5">
                    {attribution.hour_heatmap.slice(0, 12).map((h) => (
                      <div
                        key={h.hour_local ?? h.hour_utc}
                        className={`rounded border p-2 text-center mono text-[11px] ${
                          h.total_net_pnl >= 0
                            ? 'border-[#089981]/30 bg-[#089981]/10'
                            : 'border-[#F23645]/30 bg-[#F23645]/10'
                        }`}
                      >
                        <div className="font-bold text-[#EAECEF]">
                          {String(h.hour_local ?? h.hour_utc).padStart(2, '0')}:00
                        </div>
                        <div className={h.total_net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                          {h.win_rate.toFixed(0)}% ({h.trades})
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
      <CopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        segment={marketSegment}
      />
    </div>
  );
}
