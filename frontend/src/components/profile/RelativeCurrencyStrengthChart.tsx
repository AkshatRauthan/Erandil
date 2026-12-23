import { useEffect, useRef, useState } from 'react';
import {
  ColorType,
  createChart,
  type IChartApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { CurrencyStrengthSeries } from '../../types/fx';

const PALETTE: Record<string, string> = {
  USD: '#3B82F6',
  EUR: '#22D3EE',
  GBP: '#F59E0B',
  CHF: '#A855F7',
  SGD: '#089981',
  JPY: '#F23645',
  INR: '#14B8A6',
};

export function RelativeCurrencyStrengthChart({
  baseline,
  horizon,
  series,
  highlightedCurrency,
}: {
  baseline: string;
  horizon: string;
  series: CurrencyStrengthSeries[];
  highlightedCurrency: string | null;
}) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const toggle = (cur: string) =>
    setHidden((prev) => ({ ...prev, [cur]: !prev[cur] }));

  useEffect(() => {
    const el = containerRef.current;
    if (!el || series.length === 0) return;

    const chart = createChart(el, {
      width: el.clientWidth || 720,
      height: 250,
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
      timeScale: { borderColor: '#1E2433', timeVisible: horizon === '1D' },
    });
    chartRef.current = chart;

    for (const item of series) {
      if (hidden[item.currency] || item.points.length === 0) continue;
      const isHi = highlightedCurrency === item.currency;
      const color = PALETTE[item.currency] ?? '#EAECEF';
      const line = chart.addLineSeries({
        color,
        lineWidth: isHi ? 3 : 2,
        title: `${item.currency}/${baseline}`,
      });
      const seen = new Set<number>();
      const pts = item.points
        .map((p) => {
          let t = p.ts;
          while (seen.has(t)) t += 1;
          seen.add(t);
          return { time: t as UTCTimestamp, value: p.index };
        })
        .sort((a, b) => a.time - b.time);
      line.setData(pts);
    }

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth || 720 });
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [series, hidden, highlightedCurrency, baseline, horizon]);

  const hasPoints = series.some((s) => s.points.length > 0);

  return (
    <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            Relative Currency Strength vs {baseline} (Indexed to 100 · {horizon})
          </span>
          <span className="ml-2 text-[10px] text-[#848E9C]">
            Rising = foreign currency strengthening (FX tailwind)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {series.map((s) => {
            const color = PALETTE[s.currency] ?? '#EAECEF';
            const off = Boolean(hidden[s.currency]);
            const chg = s.latest_index - 100;
            return (
              <button
                key={s.currency}
                type="button"
                onClick={() => toggle(s.currency)}
                className={`mono flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold transition ${
                  off
                    ? 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] opacity-45'
                    : 'border-[#1E2433] bg-[#171C28] text-[#EAECEF]'
                }`}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} />
                {s.currency}
                <span className={chg >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                  {chg >= 0 ? '+' : ''}
                  {chg.toFixed(2)}%
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {hasPoints ? (
        <div
          ref={containerRef}
          className="h-[250px] w-full overflow-hidden rounded border border-[#1E2433]"
        />
      ) : (
        <div className="flex h-[180px] items-center justify-center rounded border border-dashed border-[#1E2433] bg-[#0B0E14] text-xs text-[#848E9C]">
          Collecting historical FX bars for {horizon} — try switching to 1M or 1Y.
        </div>
      )}
    </div>
  );
}
