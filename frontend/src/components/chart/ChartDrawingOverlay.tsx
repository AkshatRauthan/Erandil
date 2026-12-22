import { useCallback, useEffect, useRef, useState } from 'react';
import type { IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import { Check, Lock, Pencil, Trash2, X } from 'lucide-react';
import {
  FIB_LEVELS,
  type ChartDrawing,
  type DrawingTool,
  type StudyPoint,
} from '../../types/chartStudy';
import type { OhlcvBar } from '../../utils/indicators';

interface ChartDrawingOverlayProps {
  chart: IChartApi | null;
  primarySeries: ISeriesApi<'Candlestick' | 'Line' | 'Area'> | null;
  barsRef: React.MutableRefObject<OhlcvBar[]>;
  drawings: ChartDrawing[];
  activeTool: DrawingTool;
  activeColor: string;
  activeEmoji: string;
  studiesLocked: boolean;
  studiesHidden: boolean;
  contractStartTime?: UTCTimestamp | null;
  contractExpiry?: string | null;
  selectedId: string | null;
  onSelectDrawing: (id: string | null) => void;
  onAddDrawing: (drawing: ChartDrawing) => void;
  onUpdateDrawing: (id: string, patch: Partial<ChartDrawing>) => void;
  onDeleteDrawing: (id: string) => void;
  onCompleteTool: () => void;
}

interface ProjectedPoint {
  x: number;
  y: number;
}

function snapToNearestBarTime(
  rawTime: number,
  bars: OhlcvBar[]
): UTCTimestamp {
  if (bars.length === 0) return rawTime as UTCTimestamp;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid].time as number) < rawTime) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0) {
    const prevDiff = Math.abs(rawTime - (bars[lo - 1].time as number));
    const curDiff = Math.abs((bars[lo].time as number) - rawTime);
    if (prevDiff < curDiff) return bars[lo - 1].time;
  }
  return bars[lo].time;
}

function formatDuration(sec: number): string {
  const abs = Math.abs(sec);
  if (abs < 3600) return `${Math.round(abs / 60)}m`;
  if (abs < 86400) {
    const h = Math.floor(abs / 3600);
    const m = Math.round((abs % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${(abs / 86400).toFixed(1)}d`;
}

export function ChartDrawingOverlay({
  chart,
  primarySeries,
  barsRef,
  drawings,
  activeTool,
  activeColor,
  activeEmoji,
  studiesLocked,
  studiesHidden,
  contractStartTime,
  contractExpiry,
  selectedId,
  onSelectDrawing,
  onAddDrawing,
  onUpdateDrawing,
  onDeleteDrawing,
  onCompleteTool,
}: ChartDrawingOverlayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [, setRenderTick] = useState(0);
  const [draftPoints, setDraftPoints] = useState<StudyPoint[]>([]);
  const [hoverPoint, setHoverPoint] = useState<StudyPoint | null>(null);
  const [isBrushing, setIsBrushing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState('');

  useEffect(() => {
    setDraftPoints([]);
    setHoverPoint(null);
    setIsBrushing(false);
  }, [activeTool]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) {
        setSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!chart) return;
    let raf = 0;
    const bump = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setRenderTick((t) => t + 1));
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(bump);
    chart.timeScale().subscribeSizeChange(bump);
    return () => {
      cancelAnimationFrame(raf);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(bump);
      chart.timeScale().unsubscribeSizeChange(bump);
    };
  }, [chart]);

  useEffect(() => {
    setRenderTick((t) => t + 1);
  }, [drawings, studiesHidden]);

  const toPixel = useCallback(
    (pt: StudyPoint): ProjectedPoint | null => {
      if (!chart || !primarySeries) return null;
      const x = chart.timeScale().timeToCoordinate(pt.time);
      const y = primarySeries.priceToCoordinate(pt.price);
      if (x === null || y === null) return null;
      return { x, y };
    },
    [chart, primarySeries]
  );

  const toStudyPoint = useCallback(
    (clientX: number, clientY: number): StudyPoint | null => {
      const el = svgRef.current;
      if (!el || !chart || !primarySeries) return null;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const price = primarySeries.coordinateToPrice(y);
      if (price === null) return null;

      let time = chart.timeScale().coordinateToTime(x) as UTCTimestamp | null;
      const bars = barsRef.current;
      if (time === null && bars.length > 0) {
        const logical = chart.timeScale().coordinateToLogical(x);
        if (logical !== null) {
          const idx = Math.max(0, Math.min(bars.length - 1, Math.round(logical)));
          time = bars[idx].time;
        }
      }
      if (time === null) return null;
      return { time: snapToNearestBarTime(time as number, bars), price };
    },
    [chart, primarySeries, barsRef]
  );

  const isFreehandTool = activeTool === 'brush' || activeTool === 'highlighter';
  const isMarkerTool =
    activeTool === 'marker_buy' ||
    activeTool === 'marker_sell' ||
    activeTool === 'marker_flag';
  const isSinglePointTool =
    activeTool === 'hline' ||
    activeTool === 'vline' ||
    activeTool === 'note' ||
    activeTool === 'emoji' ||
    isMarkerTool;

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!isFreehandTool) return;
    const pt = toStudyPoint(e.clientX, e.clientY);
    if (!pt) return;
    setIsBrushing(true);
    setDraftPoints([pt]);
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (activeTool === 'select') return;
    const pt = toStudyPoint(e.clientX, e.clientY);
    if (!pt) return;
    if (isFreehandTool && isBrushing) {
      setDraftPoints((prev) => {
        const last = prev[prev.length - 1];
        if (
          last &&
          last.time === pt.time &&
          Math.abs(last.price - pt.price) < Math.abs(pt.price) * 0.0002
        ) {
          return prev;
        }
        return [...prev, pt];
      });
      return;
    }
    if (draftPoints.length > 0) {
      setHoverPoint(pt);
    }
  };

  const handleMouseUp = () => {
    if (!isFreehandTool || !isBrushing) return;
    setIsBrushing(false);
    if (draftPoints.length >= 2) {
      const id = `study_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      onAddDrawing({
        id,
        tool: activeTool,
        points: draftPoints,
        color: activeTool === 'highlighter' ? '#F59E0B' : activeColor,
        createdAt: Date.now(),
      });
      onSelectDrawing(id);
    }
    setDraftPoints([]);
    onCompleteTool();
  };

  const handleCanvasClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isFreehandTool) return;
    if (activeTool === 'select') {
      onSelectDrawing(null);
      return;
    }
    const pt = toStudyPoint(e.clientX, e.clientY);
    if (!pt) return;

    if (isSinglePointTool) {
      const id = `study_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const defaultLabel =
        activeTool === 'note'
          ? 'Note'
          : activeTool === 'marker_buy'
            ? 'BUY'
            : activeTool === 'marker_sell'
              ? 'SELL'
              : activeTool === 'marker_flag'
                ? 'FLAG'
                : activeTool === 'hline'
                  ? `S/R ${pt.price.toFixed(2)}`
                  : undefined;

      const drawing: ChartDrawing = {
        id,
        tool: activeTool,
        points: [pt],
        color:
          activeTool === 'marker_buy'
            ? '#089981'
            : activeTool === 'marker_sell'
              ? '#F23645'
              : activeColor,
        label: defaultLabel,
        emoji: activeTool === 'emoji' ? activeEmoji : undefined,
        createdAt: Date.now(),
      };
      onAddDrawing(drawing);
      onSelectDrawing(id);
      if (activeTool === 'note' || isMarkerTool) {
        setEditingId(id);
        setLabelDraft(defaultLabel ?? '');
      }
      onCompleteTool();
      return;
    }

    // Two-point tools: trendline, ray, rect, circle, arrow, fib, long_pos, short_pos, measure
    if (draftPoints.length === 0) {
      setDraftPoints([pt]);
      setHoverPoint(pt);
    } else {
      const id = `study_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      onAddDrawing({
        id,
        tool: activeTool,
        points: [draftPoints[0], pt],
        color: activeColor,
        createdAt: Date.now(),
      });
      onSelectDrawing(id);
      setDraftPoints([]);
      setHoverPoint(null);
      onCompleteTool();
    }
  };

  const selectOrEdit = (
    e: React.MouseEvent,
    d: ChartDrawing,
    isEdit = false
  ) => {
    e.stopPropagation();
    if (studiesLocked) return;
    onSelectDrawing(d.id);
    if (isEdit) {
      setEditingId(d.id);
      setLabelDraft(d.label ?? '');
    }
  };

  const selectedDrawing = !studiesLocked
    ? drawings.find((d) => d.id === selectedId) ?? null
    : null;
  const editingDrawing = drawings.find((d) => d.id === editingId) ?? null;

  const plotHeight = Math.max(
    0,
    size.height - (chart ? chart.timeScale().height() : 26)
  );
  const plotWidth = Math.max(
    0,
    size.width - (chart ? chart.priceScale('right').width() : 0)
  );

  const renderShape = (d: ChartDrawing, isDraft = false) => {
    const isSelected = !studiesLocked && d.id === selectedId;
    const stroke = d.color;
    const strokeWidth = isSelected ? 2.2 : 1.5;
    const hitCls =
      isDraft || studiesLocked
        ? 'pointer-events-none'
        : 'cursor-pointer pointer-events-auto';

    if (d.tool === 'hline' && d.points[0]) {
      const y = primarySeries?.priceToCoordinate(d.points[0].price);
      if (y === null || y === undefined) return null;
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          <line x1={0} y1={y} x2={size.width} y2={y} stroke="transparent" strokeWidth={10} />
          <line
            x1={0}
            y1={y}
            x2={size.width}
            y2={y}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={isSelected ? undefined : '5 3'}
          />
          {d.label && (
            <g transform={`translate(10, ${y - 18})`}>
              <rect
                rx={3}
                width={Math.max(48, d.label.length * 6.5 + 12)}
                height={16}
                fill="#0B0E14"
                fillOpacity={0.85}
                stroke={stroke}
                strokeWidth={0.8}
              />
              <text x={6} y={11.5} fill={stroke} fontSize={10} fontFamily="JetBrains Mono, monospace">
                {d.label}
              </text>
            </g>
          )}
        </g>
      );
    }

    if (d.tool === 'vline' && d.points[0]) {
      const x = chart?.timeScale().timeToCoordinate(d.points[0].time);
      if (x === null || x === undefined) return null;
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          <line x1={x} y1={0} x2={x} y2={plotHeight} stroke="transparent" strokeWidth={10} />
          <line
            x1={x}
            y1={0}
            x2={x}
            y2={plotHeight}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray="4 4"
          />
          {d.label && (
            <g transform={`translate(${x + 4}, 14)`}>
              <rect
                rx={3}
                width={Math.max(40, d.label.length * 6.5 + 10)}
                height={16}
                fill="#0B0E14"
                fillOpacity={0.88}
                stroke={stroke}
                strokeWidth={0.8}
              />
              <text x={5} y={11.5} fill={stroke} fontSize={10} fontFamily="JetBrains Mono, monospace">
                {d.label}
              </text>
            </g>
          )}
        </g>
      );
    }

    if (d.tool === 'note' && d.points[0]) {
      const p = toPixel(d.points[0]);
      if (!p) return null;
      const text = d.label?.trim() || 'Note';
      const w = Math.max(64, Math.min(240, text.length * 6.8 + 18));
      return (
        <g
          key={d.id}
          transform={`translate(${p.x}, ${p.y})`}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          <circle cx={0} cy={0} r={3.5} fill={stroke} />
          <rect
            x={6}
            y={-22}
            rx={4}
            width={w}
            height={22}
            fill="#12161F"
            fillOpacity={0.94}
            stroke={isSelected ? '#FFFFFF' : stroke}
            strokeWidth={isSelected ? 1.5 : 1}
          />
          <text x={13} y={-7.5} fill="#EAECEF" fontSize={11} fontFamily="Inter, sans-serif">
            {text.length > 32 ? `${text.slice(0, 31)}…` : text}
          </text>
        </g>
      );
    }

    if (d.tool === 'emoji' && d.points[0]) {
      const p = toPixel(d.points[0]);
      if (!p) return null;
      return (
        <g
          key={d.id}
          transform={`translate(${p.x}, ${p.y})`}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          {isSelected && (
            <circle cx={0} cy={0} r={16} fill="#3B82F6" fillOpacity={0.18} stroke="#3B82F6" />
          )}
          <text
            x={0}
            y={6}
            textAnchor="middle"
            fontSize={22}
            style={{ userSelect: 'none' }}
          >
            {d.emoji ?? '🚀'}
          </text>
          {d.label && (
            <text
              x={0}
              y={22}
              textAnchor="middle"
              fill={stroke}
              fontSize={10}
              fontFamily="JetBrains Mono, monospace"
            >
              {d.label}
            </text>
          )}
        </g>
      );
    }

    if ((d.tool === 'brush' || d.tool === 'highlighter') && d.points.length >= 2) {
      const pts = d.points
        .map((pt) => toPixel(pt))
        .filter((p): p is ProjectedPoint => p !== null);
      if (pts.length < 2) return null;
      const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const isHi = d.tool === 'highlighter';
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
        >
          <path
            d={pathD}
            fill="none"
            stroke="transparent"
            strokeWidth={14}
            strokeLinecap="round"
          />
          <path
            d={pathD}
            fill="none"
            stroke={stroke}
            strokeWidth={isHi ? 12 : strokeWidth + 0.5}
            strokeOpacity={isHi ? 0.35 : 0.95}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      );
    }

    if (d.points.length < 2) return null;
    const p1 = toPixel(d.points[0]);
    const p2 = toPixel(d.points[1]);
    if (!p1 || !p2) return null;

    if (d.tool === 'trendline' || d.tool === 'ray' || d.tool === 'arrow') {
      let x2 = p2.x;
      let y2 = p2.y;
      if (d.tool === 'ray') {
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);
        if (len > 1) {
          const scale = (Math.max(size.width, size.height) * 2) / len;
          x2 = p1.x + dx * scale;
          y2 = p1.y + dy * scale;
        }
      }
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          {d.tool === 'arrow' && (
            <defs>
              <marker
                id={`arrow-${d.id}`}
                markerWidth="8"
                markerHeight="8"
                refX="6"
                refY="3"
                orient="auto"
              >
                <path d="M0,0 L0,6 L7,3 z" fill={stroke} />
              </marker>
            </defs>
          )}
          <line x1={p1.x} y1={p1.y} x2={x2} y2={y2} stroke="transparent" strokeWidth={12} />
          <line
            x1={p1.x}
            y1={p1.y}
            x2={x2}
            y2={y2}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={isDraft ? '4 4' : undefined}
            markerEnd={d.tool === 'arrow' ? `url(#arrow-${d.id})` : undefined}
          />
          {!isDraft && (
            <>
              <circle cx={p1.x} cy={p1.y} r={isSelected ? 4 : 2.5} fill={stroke} />
              <circle cx={p2.x} cy={p2.y} r={isSelected ? 4 : 2.5} fill={stroke} />
            </>
          )}
          {d.label && (
            <text
              x={(p1.x + p2.x) / 2}
              y={(p1.y + p2.y) / 2 - 6}
              fill={stroke}
              fontSize={10}
              textAnchor="middle"
              fontFamily="JetBrains Mono, monospace"
            >
              {d.label}
            </text>
          )}
        </g>
      );
    }

    if (d.tool === 'rect') {
      const rx = Math.min(p1.x, p2.x);
      const ry = Math.min(p1.y, p2.y);
      const rw = Math.max(2, Math.abs(p2.x - p1.x));
      const rh = Math.max(2, Math.abs(p2.y - p1.y));
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          <rect
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            fill={stroke}
            fillOpacity={0.12}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={isDraft ? '4 4' : undefined}
          />
          {d.label && (
            <text x={rx + 6} y={ry + 14} fill={stroke} fontSize={10} fontFamily="JetBrains Mono, monospace">
              {d.label}
            </text>
          )}
        </g>
      );
    }

    if (d.tool === 'circle') {
      const cx = (p1.x + p2.x) / 2;
      const cy = (p1.y + p2.y) / 2;
      const rx = Math.max(4, Math.abs(p2.x - p1.x) / 2);
      const ry = Math.max(4, Math.abs(p2.y - p1.y) / 2);
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
          onDoubleClick={(e) => selectOrEdit(e, d, true)}
        >
          <ellipse
            cx={cx}
            cy={cy}
            rx={rx}
            ry={ry}
            fill={stroke}
            fillOpacity={0.12}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={isDraft ? '4 4' : undefined}
          />
          {d.label && (
            <text x={cx} y={cy + 3} textAnchor="middle" fill={stroke} fontSize={10} fontFamily="JetBrains Mono, monospace">
              {d.label}
            </text>
          )}
        </g>
      );
    }

    if (d.tool === 'long_pos' || d.tool === 'short_pos') {
      const isLong = d.tool === 'long_pos';
      const xLeft = Math.min(p1.x, p2.x);
      const rw = Math.max(48, Math.abs(p2.x - p1.x));
      const entryY = p1.y;
      const targetY = p2.y;
      const dy = targetY - entryY;
      const slY = entryY - dy * 0.5;
      const rewardH = Math.abs(dy);
      const riskH = Math.abs(slY - entryY);
      const entryP = d.points[0].price;
      const targetP = d.points[1].price;
      const pct = entryP > 0 ? ((targetP - entryP) / entryP) * 100 : 0;

      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
        >
          {/* Profit zone */}
          <rect
            x={xLeft}
            y={Math.min(entryY, targetY)}
            width={rw}
            height={Math.max(4, rewardH)}
            fill="#089981"
            fillOpacity={0.22}
            stroke="#089981"
            strokeWidth={1}
          />
          {/* Stop-Loss zone (2:1 default R:R) */}
          <rect
            x={xLeft}
            y={Math.min(entryY, slY)}
            width={rw}
            height={Math.max(4, riskH)}
            fill="#F23645"
            fillOpacity={0.22}
            stroke="#F23645"
            strokeWidth={1}
          />
          <line x1={xLeft} y1={entryY} x2={xLeft + rw} y2={entryY} stroke="#EAECEF" strokeWidth={1.2} />
          <rect
            x={xLeft + 4}
            y={entryY - 18}
            rx={3}
            width={134}
            height={16}
            fill="#0B0E14"
            fillOpacity={0.9}
          />
          <text
            x={xLeft + 8}
            y={entryY - 7}
            fill={isLong ? '#089981' : '#F23645'}
            fontSize={9.5}
            fontFamily="JetBrains Mono, monospace"
          >
            {isLong ? 'LONG' : 'SHORT'} 2.00R ({pct >= 0 ? '+' : ''}{pct.toFixed(2)}%)
          </text>
        </g>
      );
    }

    if (d.tool === 'measure') {
      const rx = Math.min(p1.x, p2.x);
      const ry = Math.min(p1.y, p2.y);
      const rw = Math.max(2, Math.abs(p2.x - p1.x));
      const rh = Math.max(2, Math.abs(p2.y - p1.y));
      const dp = d.points[1].price - d.points[0].price;
      const pct = d.points[0].price > 0 ? (dp / d.points[0].price) * 100 : 0;
      const dt = (d.points[1].time as number) - (d.points[0].time as number);
      const isUp = dp >= 0;
      const boxColor = isUp ? '#089981' : '#F23645';
      const label1 = `${dp >= 0 ? '+' : ''}${dp.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      const label2 = `${formatDuration(dt)}`;
      const cx = rx + rw / 2;
      const cy = ry + rh / 2;

      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
        >
          <rect
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            fill={boxColor}
            fillOpacity={0.14}
            stroke={boxColor}
            strokeWidth={1}
            strokeDasharray="3 3"
          />
          <g transform={`translate(${cx - 66}, ${cy - 17})`}>
            <rect
              rx={4}
              width={132}
              height={34}
              fill="#0B0E14"
              fillOpacity={0.94}
              stroke={boxColor}
              strokeWidth={1}
            />
            <text
              x={66}
              y={13}
              textAnchor="middle"
              fill={boxColor}
              fontSize={10}
              fontWeight="bold"
              fontFamily="JetBrains Mono, monospace"
            >
              {label1}
            </text>
            <text
              x={66}
              y={26}
              textAnchor="middle"
              fill="#848E9C"
              fontSize={9.5}
              fontFamily="JetBrains Mono, monospace"
            >
              {label2}
            </text>
          </g>
        </g>
      );
    }

    if (d.tool === 'fib') {
      const xLeft = Math.min(p1.x, p2.x);
      const xRight = Math.max(p1.x, p2.x, xLeft + 60);
      const priceA = d.points[0].price;
      const priceB = d.points[1].price;
      return (
        <g
          key={d.id}
          className={hitCls}
          onClick={(e) => selectOrEdit(e, d)}
        >
          {FIB_LEVELS.map((lvl) => {
            const lvlPrice = priceA + (priceB - priceA) * lvl;
            const ly = primarySeries?.priceToCoordinate(lvlPrice);
            if (ly === null || ly === undefined) return null;
            return (
              <g key={lvl}>
                <line
                  x1={xLeft}
                  y1={ly}
                  x2={xRight}
                  y2={ly}
                  stroke={stroke}
                  strokeOpacity={lvl === 0 || lvl === 1 || lvl === 0.618 ? 0.9 : 0.45}
                  strokeWidth={lvl === 0.618 ? 1.5 : 1}
                  strokeDasharray={lvl === 0 || lvl === 1 ? undefined : '3 3'}
                />
                <text
                  x={xLeft + 4}
                  y={ly - 3}
                  fill={stroke}
                  fontSize={9.5}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {(lvl * 100).toFixed(1)}% ({lvlPrice.toFixed(2)})
                </text>
              </g>
            );
          })}
        </g>
      );
    }

    return null;
  };

  const draftDrawing: ChartDrawing | null =
    activeTool === 'select'
      ? null
      : isFreehandTool && draftPoints.length >= 2
        ? {
            id: '__draft__',
            tool: activeTool,
            points: draftPoints,
            color: activeTool === 'highlighter' ? '#F59E0B' : activeColor,
            createdAt: 0,
          }
        : draftPoints.length === 1 && hoverPoint
          ? {
              id: '__draft__',
              tool: activeTool,
              points: [draftPoints[0], hoverPoint],
              color: activeColor,
              createdAt: 0,
            }
          : null;

  return (
    <>
      <svg
        ref={svgRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onClick={handleCanvasClick}
        className={`absolute inset-0 z-10 h-full w-full ${
          activeTool === 'select'
            ? 'pointer-events-none'
            : 'pointer-events-auto cursor-crosshair'
        }`}
      >
        <defs>
          <clipPath id="chart-plot-clip">
            <rect x={0} y={0} width={plotWidth} height={plotHeight} />
          </clipPath>
        </defs>
        <g clipPath="url(#chart-plot-clip)">
        {!studiesHidden &&
          drawings
            .filter(
              (d) =>
                d.tool !== 'marker_buy' &&
                d.tool !== 'marker_sell' &&
                d.tool !== 'marker_flag'
            )
            .map((d) => renderShape(d, false))}
        {contractStartTime != null && (() => {
          const cx = chart?.timeScale().timeToCoordinate(contractStartTime);
          if (cx === null || cx === undefined) return null;
          return (
            <g className="pointer-events-none">
              <rect
                x={0}
                y={0}
                width={Math.max(0, cx)}
                height={plotHeight}
                fill="#0B0E14"
                fillOpacity={0.45}
              />
              <line
                x1={cx}
                y1={0}
                x2={cx}
                y2={plotHeight}
                stroke="#F59E0B"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
              <g transform={`translate(${cx + 6}, 36)`}>
                <rect
                  rx={3}
                  width={contractExpiry ? 182 : 112}
                  height={18}
                  fill="#12161F"
                  fillOpacity={0.92}
                  stroke="#F59E0B"
                  strokeOpacity={0.6}
                  strokeWidth={0.9}
                />
                <text
                  x={6}
                  y={12.5}
                  fill="#F59E0B"
                  fontSize={9.5}
                  fontWeight="bold"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {contractExpiry ? `CONTRACT START · EXP ${contractExpiry}` : 'CONTRACT START'}
                </text>
              </g>
            </g>
          );
        })()}
        {draftDrawing && renderShape(draftDrawing, true)}
        </g>
      </svg>

      {studiesLocked && (
        <div className="pointer-events-none absolute right-16 top-2 z-20 flex items-center gap-1 rounded border border-[#F59E0B]/40 bg-[#12161F]/90 px-2 py-0.5 text-[10px] font-semibold text-[#F59E0B]">
          <Lock className="h-3 w-3" />
          Studies Locked
        </div>
      )}

      {selectedDrawing && !editingDrawing && (
        <div className="absolute right-16 top-2 z-20 flex items-center gap-1.5 rounded-md border border-[#1E2433] bg-[#12161F]/95 px-2.5 py-1 text-[11px] shadow-lg backdrop-blur">
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: selectedDrawing.color }}
          />
          <span className="font-semibold uppercase text-[#EAECEF]">
            {selectedDrawing.tool.replace('_', ' ')}
          </span>
          {selectedDrawing.label && (
            <span className="max-w-[140px] truncate text-[#848E9C]">
              "{selectedDrawing.label}"
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setEditingId(selectedDrawing.id);
              setLabelDraft(selectedDrawing.label ?? '');
            }}
            className="ml-1 flex items-center gap-1 rounded border border-[#1E2433] px-1.5 py-0.5 text-[#EAECEF] hover:border-[#3B82F6]/50 hover:text-[#3B82F6]"
          >
            <Pencil className="h-3 w-3" />
            Label
          </button>
          <button
            type="button"
            onClick={() => {
              onDeleteDrawing(selectedDrawing.id);
              onSelectDrawing(null);
            }}
            className="flex items-center gap-1 rounded border border-[#F23645]/30 px-1.5 py-0.5 text-[#F23645] hover:bg-[#F23645]/15"
          >
            <Trash2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => onSelectDrawing(null)}
            className="text-[#848E9C] hover:text-[#EAECEF]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {editingDrawing && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onUpdateDrawing(editingDrawing.id, { label: labelDraft.trim() || undefined });
            setEditingId(null);
          }}
          className="absolute left-1/2 top-12 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-[#3B82F6]/50 bg-[#12161F] px-2.5 py-1.5 shadow-2xl"
        >
          <input
            type="text"
            autoFocus
            value={labelDraft}
            onChange={(e) => setLabelDraft(e.target.value)}
            placeholder="Enter label, tag, or study note..."
            className="w-56 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
          />
          <button
            type="submit"
            className="flex items-center gap-1 rounded bg-[#3B82F6] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#2563EB]"
          >
            <Check className="h-3 w-3" />
            Save
          </button>
          <button
            type="button"
            onClick={() => setEditingId(null)}
            className="rounded border border-[#1E2433] p-1 text-[#848E9C] hover:text-[#EAECEF]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </form>
      )}
    </>
  );
}
