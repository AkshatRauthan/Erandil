import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ColorType, createChart, type IChartApi, type Time } from 'lightweight-charts';
import { ArrowRight, Star } from 'lucide-react';
import { usePreferencesStore } from '../../stores/usePreferencesStore';
import {
  SUB_SEGMENT_META,
  type ProfileOverviewResponse,
  type ReportingBasis,
} from '../../types/profile';
import { formatMoney } from '../../utils/format';
import { formatTimeInTz, formatTzAbbr } from '../../utils/timezone';
import { FxAttributionCard } from './FxAttributionCard';
import { TaxEstimateCard } from './TaxEstimateCard';

interface ProfileOverviewTabProps {
  data: ProfileOverviewResponse;
  basis: ReportingBasis;
  timezone: string;
}

export function ProfileOverviewTab({ data, basis, timezone }: ProfileOverviewTabProps) {
  const { reporting_currency, fx_usdt_mode } = usePreferencesStore();
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el || data.indexed_curve.length === 0) return;

    const chart = createChart(el, {
      width: el.clientWidth || 640,
      height: 240,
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
      timeScale: { borderColor: '#1E2433' },
    });
    chartRef.current = chart;

    const defs: Array<{ key: 'equity_in' | 'fno_in' | 'equity_us' | 'crypto' | 'composite'; color: string; title: string; width: 1 | 2 }> = [
      { key: 'equity_in', color: '#3B82F6', title: 'EQ-IN', width: 1 },
      { key: 'fno_in', color: '#F59E0B', title: 'FNO', width: 1 },
      { key: 'equity_us', color: '#22D3EE', title: 'EQ-US', width: 1 },
      { key: 'crypto', color: '#089981', title: 'CR', width: 1 },
      { key: 'composite', color: '#EAECEF', title: 'Composite', width: 2 },
    ];

    for (const def of defs) {
      const s = chart.addLineSeries({
        color: def.color,
        lineWidth: def.width,
        title: def.title,
      });
      s.setData(
        data.indexed_curve.map((pt) => ({
          time: pt.date as Time,
          value: pt[def.key],
        }))
      );
    }

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (chartBoxRef.current) {
        chart.applyOptions({ width: chartBoxRef.current.clientWidth || 640 });
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [data.indexed_curve]);

  const cardLabel = (cur: string) =>
    cur === 'INR'
      ? 'India · INR (EQ + F&O)'
      : cur === 'USD'
        ? 'US · USD (NASDAQ/NYSE)'
        : 'Crypto · USDT (Spot + Perps)';

  return (
    <div className="space-y-4">
      {/* Indicative Combined NAV Summary Bar (when FX basis selected) */}
      {basis !== 'NORMALIZED' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#3B82F6]/30 bg-[#3B82F6]/8 px-4 py-2 text-xs">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-[#3B82F6]">
              Indicative Combined NAV ({basis}):
            </span>
            <span className="mono text-sm font-bold tabular-nums text-[#EAECEF]">
              ~{formatMoney(data.combined_nav_estimate, basis)}
            </span>
            <span
              className={`mono font-semibold tabular-nums ${
                data.combined_return_pct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
              }`}
            >
              {data.combined_return_pct >= 0 ? '+' : ''}
              {data.combined_return_pct.toFixed(2)}%
            </span>
          </div>
          <span className="mono text-[10px] text-[#848E9C]">
            FX-Normalized Estimate · USD/INR {data.fx_rate_usdinr.toFixed(2)} · USDT ≈ USD
          </span>
        </div>
      )}

      {/* Band 1: 3 Native Currency Capital Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {data.currency_cards.map((card) => (
          <div
            key={card.currency}
            className="flex flex-col justify-between rounded-md border border-[#1E2433] bg-[#12161F] p-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wide text-[#848E9C]">
                {cardLabel(card.currency)}
              </span>
              <span
                className={`mono rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                  card.return_pct >= 0
                    ? 'bg-[#089981]/15 text-[#089981]'
                    : 'bg-[#F23645]/15 text-[#F23645]'
                }`}
              >
                {card.return_pct >= 0 ? '+' : ''}
                {card.return_pct.toFixed(2)}%
              </span>
            </div>

            <div className="mt-2">
              <div className="mono text-xl font-bold tabular-nums text-[#EAECEF]">
                {formatMoney(card.equity, card.currency)}
              </div>
              <div className="mono mt-1 flex items-center justify-between text-[11px] text-[#848E9C] tabular-nums">
                <span>Avail: {formatMoney(card.available_cash, card.currency, 0)}</span>
                <span>Margin: {formatMoney(card.blocked_margin, card.currency, 0)}</span>
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-[#1E2433] pt-2 text-[11px]">
              <span className="mono text-[#848E9C]">
                {card.closed_trades} trades · Realized{' '}
                <strong className={card.realized_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                  {formatMoney(card.realized_pnl, card.currency, 0)}
                </strong>
              </span>
              <Link
                to="/portfolio"
                className="flex items-center gap-0.5 font-semibold text-[#3B82F6] hover:underline"
              >
                Portfolio <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </div>
        ))}
      </div>

      {/* Real FX Return Attribution Waterfall */}
      <FxAttributionCard
        mode={data.mode}
        baseline={basis === 'USD' ? 'USD' : basis === 'INR' ? 'INR' : reporting_currency}
        usdtMode={fx_usdt_mode}
        days={data.range === '7D' ? 7 : data.range === '90D' ? 90 : data.range === 'ALL' ? 365 : 30}
      />

      {/* Lightweight Post-Tax Take-Home & Risk-Free Hurdle */}
      <TaxEstimateCard accountId={data.currency_cards[0]?.account_ids[0]} />

      {/* Band 2: Indexed-to-100 Curve (62%) + Segment Behavioral Health (38%) */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-7">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
              Normalized Multi-Segment Curve (Indexed to 100)
            </span>
            <div className="flex items-center gap-2 text-[10px] text-[#848E9C]">
              <span className="text-[#3B82F6]">● EQ-IN</span>
              <span className="text-[#F59E0B]">● FNO</span>
              <span className="text-[#22D3EE]">● EQ-US</span>
              <span className="text-[#089981]">● CR</span>
              <span className="text-[#EAECEF]">● Composite</span>
            </div>
          </div>
          {data.indexed_curve.length > 0 ? (
            <div
              ref={chartBoxRef}
              className="h-[240px] w-full overflow-hidden rounded border border-[#1E2433]"
            />
          ) : (
            <div className="flex h-[240px] items-center justify-center rounded border border-dashed border-[#1E2433] bg-[#0B0E14] text-xs text-[#848E9C]">
              Close trades across segments to plot the FX-free normalized return curve.
            </div>
          )}
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-5">
          <div className="mb-2 text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            Cross-Segment Behavioral Health
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                  <th className="py-1.5">Segment</th>
                  <th className="py-1.5 text-right">Trades</th>
                  <th className="py-1.5 text-right">Win %</th>
                  <th className="py-1.5 text-right">Avg R</th>
                  <th className="py-1.5 text-right">Rating</th>
                  <th className="py-1.5 text-right">Mistake</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2433]/60">
                {data.segment_health.map((row) => {
                  const meta = SUB_SEGMENT_META[row.segment];
                  return (
                    <tr key={row.segment} className="hover:bg-[#171C28]">
                      <td className="py-2 font-semibold" style={{ color: meta.color }}>
                        {meta.label}
                      </td>
                      <td className="mono py-2 text-right tabular-nums text-[#EAECEF]">
                        {row.trades}
                      </td>
                      <td className="mono py-2 text-right tabular-nums text-[#EAECEF]">
                        {row.trades > 0 ? `${row.win_rate.toFixed(1)}%` : '—'}
                      </td>
                      <td className="mono py-2 text-right tabular-nums text-[#EAECEF]">
                        {row.trades > 0 ? `${row.avg_r >= 0 ? '+' : ''}${row.avg_r.toFixed(2)}R` : '—'}
                      </td>
                      <td className="mono py-2 text-right tabular-nums text-[#F59E0B]">
                        {row.avg_rating > 0 ? `${row.avg_rating.toFixed(1)}★` : '—'}
                      </td>
                      <td
                        className={`mono py-2 text-right tabular-nums ${
                          row.mistake_rate > 25 ? 'text-[#F23645]' : 'text-[#848E9C]'
                        }`}
                      >
                        {row.trades > 0 ? `${row.mistake_rate.toFixed(0)}%` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Band 3: Recent Cross-Segment Closed Trades */}
      <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            Recent Cross-Segment Closed Trades
          </span>
          <span className="mono text-[10px] text-[#848E9C]">{formatTzAbbr(timezone)}</span>
        </div>
        {data.recent_trades.length === 0 ? (
          <div className="py-6 text-center text-xs text-[#848E9C]">
            No closed trades in this mode &amp; range yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                  <th className="py-1.5">Time</th>
                  <th className="py-1.5">Segment</th>
                  <th className="py-1.5">Symbol</th>
                  <th className="py-1.5">Side</th>
                  <th className="py-1.5 text-right">Native Net PnL</th>
                  <th className="py-1.5 text-right">Return %</th>
                  <th className="py-1.5 text-right">R-Mult</th>
                  <th className="py-1.5 text-right">Rating</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2433]/60">
                {data.recent_trades.map((t) => {
                  const meta = SUB_SEGMENT_META[t.sub_segment];
                  return (
                    <tr key={t.trade_id} className="hover:bg-[#171C28]">
                      <td className="mono py-2 text-[11px] text-[#848E9C] tabular-nums">
                        {formatTimeInTz(t.closed_at, timezone)}
                      </td>
                      <td className="py-2">
                        <span
                          className="mono rounded px-1.5 py-0.5 text-[10px] font-bold"
                          style={{ backgroundColor: `${meta.color}22`, color: meta.color }}
                        >
                          {meta.short}
                        </span>
                      </td>
                      <td className="mono py-2 font-bold text-[#EAECEF]">{t.symbol}</td>
                      <td
                        className={`mono py-2 font-semibold ${
                          t.direction === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {t.direction}
                      </td>
                      <td
                        className={`mono py-2 text-right font-bold tabular-nums ${
                          t.native_net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {formatMoney(t.native_net_pnl, t.currency)}
                      </td>
                      <td className="mono py-2 text-right tabular-nums text-[#848E9C]">
                        {t.return_pct >= 0 ? '+' : ''}
                        {t.return_pct.toFixed(2)}%
                      </td>
                      <td className="mono py-2 text-right tabular-nums text-[#EAECEF]">
                        {t.r_multiple !== null && t.r_multiple !== undefined
                          ? `${t.r_multiple >= 0 ? '+' : ''}${t.r_multiple.toFixed(2)}R`
                          : '—'}
                      </td>
                      <td className="py-2 text-right">
                        {t.execution_rating ? (
                          <span className="mono inline-flex items-center gap-0.5 text-[#F59E0B]">
                            {t.execution_rating}
                            <Star className="h-2.5 w-2.5 fill-[#F59E0B]" />
                          </span>
                        ) : (
                          <span className="text-[#848E9C]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
