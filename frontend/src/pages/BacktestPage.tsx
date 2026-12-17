import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
  Download,
  FlaskConical,
  History,
  Layers,
  Play,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { WalkForwardTab } from '../components/backtest/WalkForwardTab';
import { PortfolioBasketTab } from '../components/backtest/PortfolioBasketTab';
import { useChartStudyStore } from '../stores/useChartStudyStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type {
  BacktestResult,
  ConditionGroup,
  ConditionRule,
  OperandSpec,
  SavedStrategyRow,
} from '../types/workspaces';
import { formatMoney, formatPrice } from '../utils/format';
import { getInstrumentSegment, MARKET_SEGMENT_LABELS } from '../utils/segment';

const PRESET_STRATEGIES: Array<{
  name: string;
  entryLong: ConditionGroup;
  exitRules: ConditionGroup;
  slPct: number;
  tpPct: number;
}> = [
  {
    name: 'EMA 9/21 Momentum',
    entryLong: {
      gate: 'ALL',
      rules: [
        {
          left: { kind: 'ema', period: 9 },
          operator: 'crosses_above',
          right: { kind: 'ema', period: 21 },
        },
      ],
    },
    exitRules: {
      gate: 'ANY',
      rules: [
        {
          left: { kind: 'ema', period: 9 },
          operator: 'crosses_below',
          right: { kind: 'ema', period: 21 },
        },
      ],
    },
    slPct: 1.5,
    tpPct: 3.0,
  },
  {
    name: 'RSI Oversold Bounce',
    entryLong: {
      gate: 'ALL',
      rules: [
        {
          left: { kind: 'rsi', period: 14 },
          operator: 'crosses_above',
          right: { kind: 'constant', value: 30 },
        },
      ],
    },
    exitRules: {
      gate: 'ANY',
      rules: [
        {
          left: { kind: 'rsi', period: 14 },
          operator: 'gt',
          right: { kind: 'constant', value: 70 },
        },
      ],
    },
    slPct: 2.0,
    tpPct: 4.0,
  },
  {
    name: 'SuperTrend Rider',
    entryLong: {
      gate: 'ALL',
      rules: [
        {
          left: { kind: 'supertrend', period: 10, multiplier: 3 },
          operator: 'is_bullish',
        },
      ],
    },
    exitRules: {
      gate: 'ANY',
      rules: [
        {
          left: { kind: 'supertrend', period: 10, multiplier: 3 },
          operator: 'is_bearish',
        },
      ],
    },
    slPct: 2.5,
    tpPct: 5.0,
  },
];

function EquityDrawdownSvg({
  points,
}: {
  points: BacktestResult['equity_curve'];
}) {
  if (points.length < 2) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-[#848E9C]">
        Run a backtest to view equity curve &amp; drawdown.
      </div>
    );
  }
  const w = 680;
  const eqH = 175;
  const ddH = 65;
  const totalH = eqH + ddH + 16;

  const eqVals = points.flatMap((p) => [p.strategy_equity, p.buy_hold_equity]);
  const eqMin = Math.min(...eqVals);
  const eqMax = Math.max(...eqVals);
  const eqSpan = eqMax - eqMin || 1;

  const ddMin = Math.min(-0.5, ...points.map((p) => p.drawdown_pct));

  const stratPath = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = 8 + (eqH - 16) - ((p.strategy_equity - eqMin) / eqSpan) * (eqH - 16);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const bhPath = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = 8 + (eqH - 16) - ((p.buy_hold_equity - eqMin) / eqSpan) * (eqH - 16);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const ddTop = eqH + 12;
  const ddPath =
    points
      .map((p, i) => {
        const x = (i / (points.length - 1)) * w;
        const y = ddTop + (p.drawdown_pct / ddMin) * ddH;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ') + ` L${w},${ddTop} L0,${ddTop} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${totalH}`} className="h-64 w-full">
      <path d={bhPath} fill="none" stroke="#848E9C" strokeWidth="1.3" strokeDasharray="4 4" />
      <path d={stratPath} fill="none" stroke="#3B82F6" strokeWidth="2" />
      <line x1={0} y1={ddTop} x2={w} y2={ddTop} stroke="#1E2433" strokeWidth="1" />
      <path d={ddPath} fill="#F23645" fillOpacity="0.28" stroke="#F23645" strokeWidth="1" />
    </svg>
  );
}

export function BacktestPage() {
  const navigate = useNavigate();
  const { instruments, accounts, activeAccountId, marketSegment } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);
  const addCustomIndicator = useChartStudyStore((s) => s.addCustomIndicator);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = activeAccount?.currency ?? (marketSegment === 'CRYPTO' ? 'USDT' : 'INR');

  const segInstruments = useMemo(
    () => instruments.filter((i) => getInstrumentSegment(i.instrument_key) === marketSegment),
    [instruments, marketSegment]
  );

  const [symbolId, setSymbolId] = useState<number>(0);
  const [timeframe, setTimeframe] = useState<'1m' | '5m' | '15m' | '1h' | '1d'>('5m');
  const [lookback, setLookback] = useState(500);
  const [strategyName, setStrategyName] = useState(PRESET_STRATEGIES[0].name);
  const [savedStrategies, setSavedStrategies] = useState<SavedStrategyRow[]>([]);

  const [entryLong, setEntryLong] = useState<ConditionGroup>(PRESET_STRATEGIES[0].entryLong);
  const [exitRules, setExitRules] = useState<ConditionGroup>(PRESET_STRATEGIES[0].exitRules);

  const [initCap, setInitCap] = useState('1000000');
  const [sizingMode, setSizingMode] = useState<'fixed_qty' | 'pct_equity' | 'risk_based'>('pct_equity');
  const [sizingVal, setSizingVal] = useState('25');
  const [slPct, setSlPct] = useState('1.5');
  const [tpPct, setTpPct] = useState('3.0');
  const [trailingSl, setTrailingSl] = useState(false);
  const [slippageBps, setSlippageBps] = useState('2');
  const [feeBps, setFeeBps] = useState(marketSegment === 'CRYPTO' ? '10' : '3');

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [baseline, setBaseline] = useState<BacktestResult | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [tearTab, setTearTab] = useState<'overlay' | 'trades' | 'monthly'>('overlay');
  const [researchTab, setResearchTab] = useState<'single' | 'wfa' | 'portfolio'>('single');

  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);

  // Sync default instrument to active segment
  useEffect(() => {
    const preferred =
      marketSegment === 'CRYPTO'
        ? 'BINANCE:BTCUSDT'
        : marketSegment === 'FNO'
          ? 'NFO:NIFTY_FUT'
          : 'NSE:NIFTY50';
    const found =
      segInstruments.find((i) => i.instrument_key === preferred) ?? segInstruments[0];
    if (found) setSymbolId(found.symbol_id);
    setFeeBps(marketSegment === 'CRYPTO' ? '10' : '3');
    setResult(null);
  }, [marketSegment, segInstruments.length]);

  useEffect(() => {
    if (!activeAccount?.id) return;
    api
      .listBacktestStrategies(activeAccount.id, marketSegment)
      .then(setSavedStrategies)
      .catch(() => {});
  }, [activeAccount?.id, marketSegment]);

  const selectedInst = segInstruments.find((i) => i.symbol_id === symbolId) ?? segInstruments[0];

  const handleRun = async () => {
    if (!activeAccount?.id || !selectedInst) return;
    setRunning(true);
    try {
      const res = await api.runBacktest({
        account_id: activeAccount.id,
        symbol_id: selectedInst.symbol_id,
        instrument_key: selectedInst.instrument_key,
        timeframe,
        lookback_bars: lookback,
        entry_long: entryLong,
        exit_rules: exitRules,
        risk: {
          initial_capital: Number(initCap) || 1000000,
          sizing_mode: sizingMode,
          sizing_value: Number(sizingVal) || 25,
          stop_loss_pct: slPct ? Number(slPct) : undefined,
          take_profit_pct: tpPct ? Number(tpPct) : undefined,
          trailing_sl: trailingSl,
        },
        cost: {
          slippage_bps: Number(slippageBps) || 2,
          fee_bps: Number(feeBps) || 3,
        },
      });
      if (compareMode && result && !baseline) {
        setBaseline(result);
      }
      setResult(res);
      pushToast({
        title: `Backtest Complete (${res.total_trades} trades)`,
        detail: `Net: ${res.net_return_pct.toFixed(2)}% · Sharpe: ${res.sharpe_ratio.toFixed(2)}`,
        tone: res.net_return_pct >= 0 ? 'bull' : 'bear',
      });
    } catch (err) {
      pushToast({
        title: 'Backtest Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    } finally {
      setRunning(false);
    }
  };

  // Keyboard Ctrl+Enter to run backtest
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleRun();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Render Trade Chart Overlay
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || tearTab !== 'overlay') return;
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
  }, [tearTab]);

  useEffect(() => {
    const cs = seriesRef.current;
    if (!cs || !result) return;
    const bars = result.candles
      .map((c) => ({
        time: Math.floor(new Date(c.time).getTime() / 1000) as UTCTimestamp,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
      }))
      .sort((a, b) => (a.time as number) - (b.time as number));
    cs.setData(bars);

    const markers: SeriesMarker<Time>[] = [];
    for (const tr of result.trades) {
      const et = Math.floor(new Date(tr.entry_time).getTime() / 1000) as Time;
      const xt = Math.floor(new Date(tr.exit_time).getTime() / 1000) as Time;
      markers.push({
        time: et,
        position: tr.direction === 'LONG' ? 'belowBar' : 'aboveBar',
        color: '#089981',
        shape: 'arrowUp',
        text: `#${tr.idx} IN`,
      });
      markers.push({
        time: xt,
        position: tr.direction === 'LONG' ? 'aboveBar' : 'belowBar',
        color: tr.net_pnl >= 0 ? '#3B82F6' : '#F23645',
        shape: 'arrowDown',
        text: `#${tr.idx} ${tr.exit_reason}`,
      });
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    try {
      cs.setMarkers(markers);
    } catch {
      // ignore
    }
    chartRef.current?.timeScale().fitContent();
  }, [result, tearTab]);

  const updateRule = (
    setter: React.Dispatch<React.SetStateAction<ConditionGroup>>,
    idx: number,
    patch: Partial<ConditionRule>
  ) => {
    setter((prev) => ({
      ...prev,
      rules: prev.rules.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    }));
  };

  const applyToTerminal = () => {
    for (const r of entryLong.rules) {
      const addOp = (op?: OperandSpec) => {
        if (!op) return;
        if (op.kind === 'ema' || op.kind === 'sma' || op.kind === 'supertrend') {
          addCustomIndicator({
            type: op.kind,
            period: op.period ?? 20,
            multiplier: op.multiplier,
            color: '#F59E0B',
          });
        }
      };
      addOp(r.left);
      addOp(r.right);
    }
    pushToast({ title: 'Indicators Applied to Terminal', tone: 'bull' });
    navigate('/');
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14] text-[#EAECEF]">
      {/* Top Strategy Header Bar (48px) */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#1E2433] bg-[#12161F] px-3">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-[#3B82F6]" />
          <span className="text-xs font-bold uppercase tracking-wider">
            {MARKET_SEGMENT_LABELS[marketSegment]} Strategy Backtester
          </span>

          <select
            value=""
            onChange={(e) => {
              const p = PRESET_STRATEGIES.find((x) => x.name === e.target.value);
              if (p) {
                setStrategyName(p.name);
                setEntryLong(p.entryLong);
                setExitRules(p.exitRules);
                setSlPct(String(p.slPct));
                setTpPct(String(p.tpPct));
              }
              const s = savedStrategies.find((x) => x.id === e.target.value);
              if (s && typeof s.spec_json === 'object' && s.spec_json !== null) {
                const spec = s.spec_json as {
                  entryLong?: ConditionGroup;
                  exitRules?: ConditionGroup;
                };
                setStrategyName(s.name);
                if (spec.entryLong) setEntryLong(spec.entryLong);
                if (spec.exitRules) setExitRules(spec.exitRules);
              }
            }}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs outline-none"
          >
            <option value="">Load Preset / Saved...</option>
            {PRESET_STRATEGIES.map((p) => (
              <option key={p.name} value={p.name}>
                Preset: {p.name}
              </option>
            ))}
            {savedStrategies.map((s) => (
              <option key={s.id} value={s.id}>
                Saved: {s.name}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={strategyName}
            onChange={(e) => setStrategyName(e.target.value)}
            className="w-44 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs font-semibold outline-none focus:border-[#3B82F6]"
          />
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => {
              setCompareMode((v) => !v);
              if (!compareMode && result) setBaseline(result);
              if (compareMode) setBaseline(null);
            }}
            className={`rounded border px-2.5 py-1 font-semibold ${
              compareMode
                ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#F59E0B]'
                : 'border-[#1E2433] text-[#848E9C]'
            }`}
          >
            Compare Run
          </button>

          <button
            type="button"
            onClick={async () => {
              if (!activeAccount?.id) return;
              const saved = await api.saveBacktestStrategy({
                account_id: activeAccount.id,
                name: strategyName,
                segment: marketSegment,
                spec_json: { entryLong, exitRules, slPct, tpPct },
              });
              setSavedStrategies((prev) => [saved, ...prev]);
              pushToast({ title: `Strategy "${saved.name}" Saved`, tone: 'bull' });
            }}
            className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 font-semibold hover:border-[#3B82F6]/50"
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </button>

          <button
            type="button"
            disabled={running}
            onClick={() => void handleRun()}
            className="flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1 font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {running ? 'Running...' : 'Run Backtest'}
          </button>

          <button
            type="button"
            onClick={async () => {
              if (!activeAccount?.id || !selectedInst) return;
              try {
                const dep = await api.deployStrategy({
                  account_id: activeAccount.id,
                  strategy_name: strategyName || 'Live Strategy',
                  mode: activeAccount.mode,
                  segment: marketSegment,
                  instrument_key: selectedInst.instrument_key,
                  timeframe,
                  ast_snapshot_json: {
                    entry_long: entryLong,
                    exit_rules: exitRules,
                  },
                });
                pushToast({
                  title: `Deployed "${dep.strategy_name}" LIVE`,
                  detail: `${dep.instrument_key} (${dep.timeframe}) · Status: ${dep.status}`,
                  tone: 'bull',
                });
              } catch (e) {
                pushToast({
                  title: 'Deploy Failed',
                  detail: e instanceof Error ? e.message : 'Error',
                  tone: 'bear',
                });
              }
            }}
            className="flex items-center gap-1.5 rounded bg-[#089981] px-3 py-1 font-semibold text-white hover:bg-[#07806B]"
          >
            Deploy Live
          </button>
        </div>
      </div>

      {/* Research Mode Sub-Bar */}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[#1E2433] bg-[#0F131C] px-3">
        {[
          { id: 'single' as const, label: 'Single Backtest' },
          { id: 'wfa' as const, label: 'Walk-Forward & Heatmap' },
          { id: 'portfolio' as const, label: 'Portfolio Basket' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setResearchTab(t.id)}
            className={`rounded px-3 py-1 text-xs font-semibold ${
              researchTab === t.id
                ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {researchTab === 'wfa' ? (
        <WalkForwardTab
          symbol={selectedInst?.instrument_key ?? 'NSE:RELIANCE'}
          onApplyParams={() => setResearchTab('single')}
        />
      ) : researchTab === 'portfolio' ? (
        <PortfolioBasketTab
          segment={marketSegment}
          defaultSymbols={segInstruments.slice(0, 4).map((i) => i.instrument_key)}
        />
      ) : (
      /* Main 2-Column Workspace */
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Pane: Rule Builder (38%) */}
        <div className="w-[38%] min-w-[420px] overflow-y-auto border-r border-[#1E2433] bg-[#12161F]/50 p-3 space-y-3">
          {/* Universe & Data Window */}
          <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 space-y-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
              1. Universe &amp; Data Window ({MARKET_SEGMENT_LABELS[marketSegment]})
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="col-span-2">
                <select
                  value={symbolId}
                  onChange={(e) => setSymbolId(Number(e.target.value))}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5 outline-none"
                >
                  {segInstruments.slice(0, 120).map((inst) => (
                    <option key={inst.symbol_id} value={inst.symbol_id}>
                      {inst.instrument_key}
                    </option>
                  ))}
                </select>
              </div>
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value as typeof timeframe)}
                className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5 outline-none"
              >
                {(['1m', '5m', '15m', '1h', '1d'] as const).map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#848E9C]">
              <span>Lookback Bars</span>
              <select
                value={lookback}
                onChange={(e) => setLookback(Number(e.target.value))}
                className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 mono text-xs text-[#EAECEF]"
              >
                {[200, 500, 1000, 2000].map((n) => (
                  <option key={n} value={n}>
                    {n} bars
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Entry & Exit Rule Builders */}
          {[
            { title: '2. Long Entry Conditions', grp: entryLong, setter: setEntryLong },
            { title: '3. Exit Conditions', grp: exitRules, setter: setExitRules },
          ].map((sec) => (
            <div
              key={sec.title}
              className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 space-y-2"
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
                  {sec.title}
                </span>
                <div className="flex items-center gap-1 text-[10px]">
                  {(['ALL', 'ANY'] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => sec.setter((p) => ({ ...p, gate: g }))}
                      className={`rounded px-1.5 py-0.5 font-bold ${
                        sec.grp.gate === g
                          ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                          : 'text-[#848E9C]'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>

              {sec.grp.rules.map((rule, idx) => (
                <div
                  key={idx}
                  className="flex flex-wrap items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] p-2 text-xs"
                >
                  <select
                    value={rule.left.kind}
                    onChange={(e) =>
                      updateRule(sec.setter, idx, {
                        left: {
                          kind: e.target.value as OperandSpec['kind'],
                          period: 14,
                        },
                      })
                    }
                    className="rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-1 text-[11px]"
                  >
                    <option value="price">Close</option>
                    <option value="ema">EMA</option>
                    <option value="sma">SMA</option>
                    <option value="rsi">RSI</option>
                    <option value="supertrend">SuperTrend</option>
                    <option value="bb">Bollinger</option>
                    <option value="vwap">VWAP</option>
                  </select>
                  {(rule.left.kind === 'ema' ||
                    rule.left.kind === 'sma' ||
                    rule.left.kind === 'rsi' ||
                    rule.left.kind === 'supertrend') && (
                    <input
                      type="number"
                      value={rule.left.period ?? 14}
                      onChange={(e) =>
                        updateRule(sec.setter, idx, {
                          left: { ...rule.left, period: Number(e.target.value) || 14 },
                        })
                      }
                      className="w-12 rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-1 mono text-[11px]"
                    />
                  )}
                  <select
                    value={rule.operator}
                    onChange={(e) =>
                      updateRule(sec.setter, idx, {
                        operator: e.target.value as ConditionRule['operator'],
                      })
                    }
                    className="rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-1 text-[11px]"
                  >
                    <option value="crosses_above">Crosses Above</option>
                    <option value="crosses_below">Crosses Below</option>
                    <option value="gt">&gt;</option>
                    <option value="lt">&lt;</option>
                    <option value="is_bullish">Is Bullish</option>
                    <option value="is_bearish">Is Bearish</option>
                  </select>

                  {rule.operator !== 'is_bullish' && rule.operator !== 'is_bearish' && (
                    <>
                      <select
                        value={rule.right?.kind ?? 'constant'}
                        onChange={(e) =>
                          updateRule(sec.setter, idx, {
                            right: {
                              kind: e.target.value as OperandSpec['kind'],
                              period: 21,
                              value: 50,
                            },
                          })
                        }
                        className="rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-1 text-[11px]"
                      >
                        <option value="ema">EMA</option>
                        <option value="sma">SMA</option>
                        <option value="vwap">VWAP</option>
                        <option value="price">Close</option>
                        <option value="constant">Value</option>
                      </select>
                      {rule.right?.kind === 'constant' ? (
                        <input
                          type="number"
                          value={rule.right.value ?? 50}
                          onChange={(e) =>
                            updateRule(sec.setter, idx, {
                              right: { ...rule.right!, value: Number(e.target.value) },
                            })
                          }
                          className="w-14 rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-1 mono text-[11px]"
                        />
                      ) : (
                        (rule.right?.kind === 'ema' || rule.right?.kind === 'sma') && (
                          <input
                            type="number"
                            value={rule.right.period ?? 21}
                            onChange={(e) =>
                              updateRule(sec.setter, idx, {
                                right: { ...rule.right!, period: Number(e.target.value) || 21 },
                              })
                            }
                            className="w-12 rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-1 mono text-[11px]"
                          />
                        )
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      sec.setter((p) => ({
                        ...p,
                        rules: p.rules.filter((_, i) => i !== idx),
                      }))
                    }
                    className="ml-auto text-[#848E9C] hover:text-[#F23645]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}

              <button
                type="button"
                onClick={() =>
                  sec.setter((p) => ({
                    ...p,
                    rules: [
                      ...p.rules,
                      {
                        left: { kind: 'ema', period: 9 },
                        operator: 'gt',
                        right: { kind: 'ema', period: 21 },
                      },
                    ],
                  }))
                }
                className="flex items-center gap-1 text-[11px] font-semibold text-[#3B82F6] hover:underline"
              >
                <Plus className="h-3 w-3" /> Add Condition
              </button>
            </div>
          ))}

          {/* Risk & Cost Realism */}
          <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 space-y-2.5 text-xs">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
              4. Risk Management &amp; Cost Model
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Initial Capital</label>
                <input
                  type="number"
                  value={initCap}
                  onChange={(e) => setInitCap(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Sizing Mode</label>
                <select
                  value={sizingMode}
                  onChange={(e) => setSizingMode(e.target.value as typeof sizingMode)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1"
                >
                  <option value="pct_equity">% of Equity</option>
                  <option value="fixed_qty">Fixed Qty</option>
                  <option value="risk_based">Risk-Based (%)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Sizing Value</label>
                <input
                  type="number"
                  value={sizingVal}
                  onChange={(e) => setSizingVal(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Stop Loss (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={slPct}
                  onChange={(e) => setSlPct(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Take Profit (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={tpPct}
                  onChange={(e) => setTpPct(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-[11px] text-[#EAECEF]">
                  <input
                    type="checkbox"
                    checked={trailingSl}
                    onChange={(e) => setTrailingSl(e.target.checked)}
                  />
                  Trailing SL
                </label>
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Slippage (bps)</label>
                <input
                  type="number"
                  value={slippageBps}
                  onChange={(e) => setSlippageBps(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#848E9C]">Fee (bps)</label>
                <input
                  type="number"
                  value={feeBps}
                  onChange={(e) => setFeeBps(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 mono"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Pane: Backtest Tear Sheet (62%) */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!result ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-xs text-[#848E9C]">
              <FlaskConical className="mb-2 h-8 w-8 text-[#3B82F6]/60" />
              <p className="font-semibold text-[#EAECEF]">Configure rules and click Run Backtest (Ctrl+Enter)</p>
              <p className="mt-1">Simulates directly against TimescaleDB historical candles.</p>
            </div>
          ) : (
            <>
              {/* 6-Card Core Performance KPI Strip */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">Net Return</div>
                  <div
                    className={`mt-1 mono text-base font-bold ${
                      result.net_return_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {result.net_return_pct >= 0 ? '+' : ''}
                    {result.net_return_pct.toFixed(2)}%
                  </div>
                  <div className="mono text-[10px] text-[#848E9C]">
                    B&amp;H {result.buy_hold_return_pct.toFixed(1)}%
                  </div>
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">Sharpe / Sortino</div>
                  <div className="mt-1 mono text-base font-bold text-[#EAECEF]">
                    {result.sharpe_ratio.toFixed(2)} / {result.sortino_ratio.toFixed(2)}
                  </div>
                  {baseline && (
                    <div className="mono text-[10px] text-[#3B82F6]">
                      Δ {(result.sharpe_ratio - baseline.sharpe_ratio).toFixed(2)}
                    </div>
                  )}
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">Max Drawdown</div>
                  <div className="mt-1 mono text-base font-bold text-[#F23645]">
                    {result.max_drawdown_pct.toFixed(2)}%
                  </div>
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">Profit Factor</div>
                  <div className="mt-1 mono text-base font-bold text-[#EAECEF]">
                    {result.profit_factor.toFixed(2)}
                  </div>
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">Win Rate &amp; Payoff</div>
                  <div className="mt-1 mono text-base font-bold text-[#EAECEF]">
                    {result.win_rate_pct.toFixed(1)}%
                  </div>
                  <div className="mono text-[10px] text-[#848E9C]">
                    W/L {result.payoff_ratio.toFixed(2)}
                  </div>
                </div>

                <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">Trades &amp; Fees</div>
                  <div className="mt-1 mono text-base font-bold text-[#EAECEF]">
                    {result.total_trades}
                  </div>
                  <div className="mono text-[10px] text-[#848E9C]">
                    {formatMoney(result.total_fees, currency)}
                  </div>
                </div>
              </div>

              {/* Dual Equity Curve & Drawdown */}
              <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                <div className="mb-2 flex items-center justify-between text-[11px]">
                  <span className="font-bold uppercase tracking-wider text-[#848E9C]">
                    Equity Curve vs Buy &amp; Hold ({result.bars_scanned} bars)
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="flex items-center gap-1 text-[#3B82F6]">● Strategy</span>
                    <span className="flex items-center gap-1 text-[#848E9C]">● Buy &amp; Hold</span>
                    <span className="flex items-center gap-1 text-[#F23645]">● Drawdown</span>
                  </div>
                </div>
                <EquityDrawdownSvg points={result.equity_curve} />
              </div>

              {/* Tear Sheet Tabs */}
              <div className="rounded-md border border-[#1E2433] bg-[#12161F]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] px-3 py-2">
                  <div className="flex items-center gap-1 text-xs">
                    {(
                      [
                        ['overlay', 'Trade Chart Overlay'],
                        ['trades', `Trade List (${result.trades.length})`],
                        ['monthly', 'Monthly Returns'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setTearTab(id)}
                        className={`rounded px-2.5 py-1 font-semibold ${
                          tearTab === id
                            ? 'bg-[#3B82F6]/15 text-[#3B82F6]'
                            : 'text-[#848E9C] hover:text-[#EAECEF]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={applyToTerminal}
                      className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2 py-1 text-[#EAECEF] hover:border-[#3B82F6]/50"
                    >
                      <Layers className="h-3 w-3" />
                      Apply to Terminal
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate('/replay')}
                      className="flex items-center gap-1 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2 py-1 text-[#F59E0B]"
                    >
                      <History className="h-3 w-3" />
                      Practice in Replay
                    </button>
                  </div>
                </div>

                {tearTab === 'overlay' && <div ref={chartBoxRef} className="h-[340px] w-full" />}

                {tearTab === 'trades' && (
                  <div className="overflow-x-auto">
                    <div className="flex justify-end border-b border-[#1E2433] px-3 py-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const csv = [
                            'idx,direction,entry_time,entry_price,exit_time,exit_price,qty,exit_reason,net_pnl,return_pct',
                            ...result.trades.map((t) =>
                              [
                                t.idx,
                                t.direction,
                                t.entry_time,
                                t.entry_price,
                                t.exit_time,
                                t.exit_price,
                                t.qty,
                                t.exit_reason,
                                t.net_pnl.toFixed(2),
                                t.return_pct.toFixed(2),
                              ].join(',')
                            ),
                          ].join('\n');
                          const blob = new Blob([csv], { type: 'text/csv' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `backtest-${strategyName.replace(/\s+/g, '_')}.csv`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="flex items-center gap-1 text-[11px] font-semibold text-[#3B82F6] hover:underline"
                      >
                        <Download className="h-3 w-3" /> Export Trades CSV
                      </button>
                    </div>
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                        <tr>
                          <th className="px-3 py-2">#</th>
                          <th className="px-2 py-2">Side</th>
                          <th className="px-2 py-2">Entry</th>
                          <th className="px-2 py-2">Exit</th>
                          <th className="px-2 py-2">Reason</th>
                          <th className="px-2 py-2 text-right">Net PnL</th>
                          <th className="px-3 py-2 text-right">Ret %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1E2433]/60">
                        {result.trades.map((t) => (
                          <tr key={t.idx} className="hover:bg-[#171C28]/50">
                            <td className="px-3 py-1.5 mono">{t.idx}</td>
                            <td className="px-2 py-1.5 font-semibold text-[#089981]">
                              {t.direction}
                            </td>
                            <td className="px-2 py-1.5 mono">{formatPrice(t.entry_price)}</td>
                            <td className="px-2 py-1.5 mono">{formatPrice(t.exit_price)}</td>
                            <td className="px-2 py-1.5 text-[11px] text-[#848E9C]">
                              {t.exit_reason}
                            </td>
                            <td
                              className={`px-2 py-1.5 text-right mono font-semibold ${
                                t.net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                              }`}
                            >
                              {formatMoney(t.net_pnl, currency)}
                            </td>
                            <td
                              className={`px-3 py-1.5 text-right mono ${
                                t.return_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                              }`}
                            >
                              {t.return_pct >= 0 ? '+' : ''}
                              {t.return_pct.toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {tearTab === 'monthly' && (
                  <div className="grid grid-cols-3 gap-2 p-3 sm:grid-cols-6">
                    {result.monthly_returns.map((m) => (
                      <div
                        key={`${m.year}-${m.month}`}
                        className={`rounded border p-2.5 text-center mono text-xs ${
                          m.net_pnl >= 0
                            ? 'border-[#089981]/40 bg-[#089981]/10'
                            : 'border-[#F23645]/40 bg-[#F23645]/10'
                        }`}
                      >
                        <div className="text-[10px] text-[#848E9C]">
                          {m.year}-{String(m.month).padStart(2, '0')}
                        </div>
                        <div
                          className={`mt-1 font-bold ${
                            m.return_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {m.return_pct >= 0 ? '+' : ''}
                          {m.return_pct.toFixed(2)}%
                        </div>
                        <div className="text-[10px] text-[#848E9C]">{m.trades} trades</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
