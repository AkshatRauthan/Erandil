import { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, LineStyle, type UTCTimestamp } from 'lightweight-charts';
import type { AdvancedEquityCurveResponse } from '../../types/portfolio';
import { formatMoney } from '../../utils/format';

export function QuantEquityChart({
  data,
  currency,
  benchmarkLabel,
}: {
  data: AdvancedEquityCurveResponse | null;
  currency: string;
  benchmarkLabel: string;
}) {
  const navRef = useRef<HTMLDivElement | null>(null);
  const ddRef = useRef<HTMLDivElement | null>(null);
  const [showBench, setShowBench] = useState(true);
  const [showMistakeAdj, setShowMistakeAdj] = useState(true);

  useEffect(() => {
    const el1 = navRef.current;
    const el2 = ddRef.current;
    if (!el1 || !el2) return;

    const c1 = createChart(el1, {
      layout: {
        background: { type: ColorType.Solid, color: '#12161F' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: { vertLines: { color: '#1A2030' }, horzLines: { color: '#1A2030' } },
      rightPriceScale: { borderColor: '#1E2433' },
      timeScale: { borderColor: '#1E2433', visible: false },
      autoSize: true,
    });

    const c2 = createChart(el2, {
      layout: {
        background: { type: ColorType.Solid, color: '#12161F' },
        textColor: '#848E9C',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: { vertLines: { color: '#1A2030' }, horzLines: { color: '#1A2030' } },
      rightPriceScale: { borderColor: '#1E2433' },
      timeScale: { borderColor: '#1E2433', timeVisible: true },
      autoSize: true,
    });

    const navSeries = c1.addAreaSeries({
      lineColor: '#3B82F6',
      topColor: 'rgba(59, 130, 246, 0.25)',
      bottomColor: 'rgba(59, 130, 246, 0.02)',
      lineWidth: 2,
    });
    const benchSeries = c1.addLineSeries({
      color: '#848E9C',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      visible: showBench,
    });
    const adjSeries = c1.addLineSeries({
      color: '#089981',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      visible: showMistakeAdj,
    });
    const ddSeries = c2.addAreaSeries({
      lineColor: '#F23645',
      topColor: 'rgba(242, 54, 69, 0.05)',
      bottomColor: 'rgba(242, 54, 69, 0.30)',
      lineWidth: 1,
    });

    const pts = data?.points ?? [];
    if (pts.length > 0) {
      // Deduplicate strictly increasing timestamps
      const byTs = new Map<number, (typeof pts)[number]>();
      for (const p of pts) {
        let ts = p.ts;
        while (byTs.has(ts)) ts += 1;
        byTs.set(ts, { ...p, ts });
      }
      const sorted = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
      navSeries.setData(
        sorted.map((p) => ({ time: p.ts as UTCTimestamp, value: p.portfolio_nav }))
      );
      benchSeries.setData(
        sorted.map((p) => ({ time: p.ts as UTCTimestamp, value: p.benchmark_nav }))
      );
      adjSeries.setData(
        sorted.map((p) => ({ time: p.ts as UTCTimestamp, value: p.mistake_adjusted_nav }))
      );
      ddSeries.setData(
        sorted.map((p) => ({ time: p.ts as UTCTimestamp, value: p.drawdown_pct }))
      );
      c1.timeScale().fitContent();
      c2.timeScale().fitContent();
    }

    return () => {
      c1.remove();
      c2.remove();
    };
  }, [data, showBench, showMistakeAdj]);

  const costAmt = data?.cost_of_indiscipline_amount ?? 0;

  return (
    <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-bold uppercase tracking-wider text-[#EAECEF]">
            Equity Curve &amp; Underwater Drawdown
          </span>
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-[#848E9C]">
            <input
              type="checkbox"
              checked={showBench}
              onChange={(e) => setShowBench(e.target.checked)}
              className="accent-[#848E9C]"
            />
            {benchmarkLabel}
          </label>
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-[#089981]">
            <input
              type="checkbox"
              checked={showMistakeAdj}
              onChange={(e) => setShowMistakeAdj(e.target.checked)}
              className="accent-[#089981]"
            />
            Mistake-Adjusted Ghost Curve
          </label>
        </div>

        <div className="rounded border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-0.5 mono text-[11px] text-[#F59E0B]">
          Cost of Indiscipline: {formatMoney(costAmt, currency)} (
          {(data?.cost_of_indiscipline_pct ?? 0).toFixed(2)}%)
        </div>
      </div>

      <div ref={navRef} className="h-[240px] w-full" />
      <div ref={ddRef} className="mt-1 h-[96px] w-full border-t border-[#1E2433] pt-1" />
    </div>
  );
}
