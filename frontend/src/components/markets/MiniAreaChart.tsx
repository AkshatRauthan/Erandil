import { useState } from 'react';
import type { Candle } from '../../types/api';
import { formatPrice } from '../../utils/format';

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

export function MiniAreaChart({
  candles,
  positive,
  isDaily,
  showVwap = false,
}: {
  candles: Candle[];
  positive: boolean;
  isDaily?: boolean;
  showVwap?: boolean;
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
    .map((c) => ({ close: Number(c.close), vol: Number(c.volume || 1), time: c.time }))
    .filter((c) => Number.isFinite(c.close));
  if (valid.length < 2) return null;

  const firstTs = new Date(valid[0].time).getTime();
  const lastTs = new Date(valid[valid.length - 1].time).getTime();
  const spanMs = lastTs - firstTs;
  const showDate = Boolean(isDaily) || spanMs > 36 * 3600 * 1000;
  const showYear = spanMs > 300 * 86400 * 1000;

  let cumPv = 0;
  let cumV = 0;
  const vwaps = valid.map((v) => {
    const vol = v.vol > 0 ? v.vol : 1;
    cumPv += v.close * vol;
    cumV += vol;
    return cumPv / cumV;
  });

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
    const vy = padTop + plotH - ((vwaps[i] - min) / span) * plotH;
    return { x, y, vy, close: v.close, time: v.time };
  });

  const linePath = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  const vwapPath = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.vy.toFixed(1)}`)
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

        <path d={areaPath} fill="url(#mktMiniGrad)" />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2" />
        {showVwap && (
          <path
            d={vwapPath}
            fill="none"
            stroke="#F59E0B"
            strokeDasharray="3 3"
            strokeWidth="1.2"
          />
        )}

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
                fontSize="9"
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
