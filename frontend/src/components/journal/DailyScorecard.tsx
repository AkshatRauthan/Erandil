import { useEffect, useRef } from 'react';
import {
  ColorType,
  createChart,
  type IChartApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { DailyKpis, IntradayPnlPoint } from '../../types/dailyJournal';
import { formatMoney } from '../../utils/format';
import { formatTimeInTz, formatTzAbbr } from '../../utils/timezone';

interface DailyScorecardProps {
  kpis: DailyKpis;
  curve: IntradayPnlPoint[];
  currency: string;
  timezone: string;
}

export function DailyScorecard({ kpis, curve, currency, timezone }: DailyScorecardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || curve.length === 0) return;

    const chart = createChart(el, {
      width: el.clientWidth || 520,
      height: 150,
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E14' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: '#1E2433' },
        horzLines: { color: '#1E2433' },
      },
      rightPriceScale: { borderColor: '#1E2433' },
      timeScale: {
        borderColor: '#1E2433',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: number) =>
          formatTimeInTz(new Date(time * 1000), timezone).slice(0, 5),
      },
      localization: {
        timeFormatter: (time: number) =>
          `${formatTimeInTz(new Date(time * 1000), timezone)} ${formatTzAbbr(timezone)}`,
      },
    });
    chartRef.current = chart;

    const finalPnl = curve[curve.length - 1]?.cumulative_pnl ?? 0;
    const isBull = finalPnl >= 0;
    const series = chart.addAreaSeries({
      lineColor: isBull ? '#089981' : '#F23645',
      topColor: isBull ? 'rgba(8, 153, 129, 0.28)' : 'rgba(242, 54, 69, 0.28)',
      bottomColor: 'rgba(11, 14, 20, 0.0)',
      lineWidth: 2,
    });

    // Ensure strictly ascending UTCTimestamp keys
    const seen = new Set<number>();
    const pts = curve
      .map((p) => {
        let ts = Math.floor(new Date(p.time).getTime() / 1000);
        while (seen.has(ts)) ts += 1;
        seen.add(ts);
        return { time: ts as UTCTimestamp, value: p.cumulative_pnl };
      })
      .sort((a, b) => a.time - b.time);

    series.setData(pts);
    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth || 520 });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [curve, timezone]);

  return (
    <div className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-3">
      {/* 5-Card KPI Strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Net PnL</div>
          <div
            className={`mono mt-0.5 text-sm font-bold tabular-nums ${
              kpis.net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {formatMoney(kpis.net_pnl, currency)}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Profit Factor</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#EAECEF]">
            {kpis.total_trades > 0 ? kpis.profit_factor.toFixed(2) : '—'}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Win %</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#EAECEF]">
            {kpis.total_trades > 0 ? `${kpis.win_rate.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Avg Win</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#089981]">
            {kpis.wins > 0 ? formatMoney(kpis.avg_win, currency) : '—'}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Avg Loss</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#F23645]">
            {kpis.losses > 0 ? formatMoney(-kpis.avg_loss, currency) : '—'}
          </div>
        </div>
      </div>

      {/* Intraday Cumulative PnL Curve */}
      {curve.length > 0 ? (
        <div>
          <div className="mb-1 flex items-center justify-between text-[10px] text-[#848E9C]">
            <span className="font-semibold uppercase tracking-wide">
              Intraday Cumulative Realized PnL
            </span>
            <span className="mono">{formatTzAbbr(timezone)} Axis</span>
          </div>
          <div ref={containerRef} className="h-[150px] w-full overflow-hidden rounded border border-[#1E2433]" />
        </div>
      ) : (
        <div className="flex h-[68px] items-center justify-center rounded border border-dashed border-[#1E2433] bg-[#0B0E14] text-xs text-[#848E9C]">
          No closed trades on this session date — log a &ldquo;Sit on Hands&rdquo; plan or review below.
        </div>
      )}
    </div>
  );
}
