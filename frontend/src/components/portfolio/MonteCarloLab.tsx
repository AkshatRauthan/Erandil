import { Link } from 'react-router-dom';
import type {
  DailyCalendarCell,
  KellyAudit,
  MaeMfePoint,
  MonteCarloResult,
} from '../../types/portfolio';
import { formatMoney } from '../../utils/format';

export function MonteCarloLab({
  mc,
  kelly,
  scatter,
  calendar,
  currency,
  selectedDate,
  onSelectDate,
}: {
  mc: MonteCarloResult | null;
  kelly: KellyAudit | null;
  scatter: MaeMfePoint[];
  calendar: DailyCalendarCell[];
  currency: string;
  selectedDate: string | null;
  onSelectDate: (d: string | null) => void;
}) {
  // Build SVG paths for Monte Carlo percentiles
  const renderMcSvg = () => {
    if (!mc || mc.steps.length < 2) {
      return (
        <div className="flex h-44 items-center justify-center text-xs text-[#848E9C]">
          Close trades to generate 400-path Monte Carlo cone
        </div>
      );
    }
    const allVals = [...mc.p5, ...mc.p95];
    const min = Math.min(...allVals);
    const max = Math.max(...allVals);
    const span = max - min || 1;
    const w = 420;
    const h = 160;
    const pad = 12;
    const toPt = (arr: number[]) =>
      arr.map((v, i) => ({
        x: pad + (i / (arr.length - 1)) * (w - pad * 2),
        y: pad + (h - pad * 2) - ((v - min) / span) * (h - pad * 2),
      }));
    const p5 = toPt(mc.p5);
    const p25 = toPt(mc.p25);
    const p50 = toPt(mc.p50);
    const p75 = toPt(mc.p75);
    const p95 = toPt(mc.p95);

    const poly = (top: { x: number; y: number }[], bot: { x: number; y: number }[]) =>
      `${top.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} ` +
      `${[...bot].reverse().map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} Z`;
    const line = (pts: { x: number; y: number }[]) =>
      pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="h-44 w-full">
        <path d={poly(p95, p5)} fill="rgba(59, 130, 246, 0.10)" />
        <path d={poly(p75, p25)} fill="rgba(59, 130, 246, 0.22)" />
        <path d={line(p50)} fill="none" stroke="#3B82F6" strokeWidth="2" />
        <path d={line(p95)} fill="none" stroke="#089981" strokeDasharray="3 3" strokeWidth="1" />
        <path d={line(p5)} fill="none" stroke="#F23645" strokeDasharray="3 3" strokeWidth="1" />
      </svg>
    );
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Monte Carlo Resampling Fan */}
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 lg:col-span-7">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Monte Carlo Resampling Fan (400 Paths · Next 50 Trades)
            </span>
            <div className="flex gap-2 mono text-[10px]">
              <span className="rounded bg-[#171C28] px-1.5 py-0.5 text-[#F59E0B]">
                P(DD≥10%): {(mc?.prob_dd_10 ?? 0).toFixed(1)}%
              </span>
              <span className="rounded bg-[#171C28] px-1.5 py-0.5 text-[#F23645]">
                P(DD≥20%): {(mc?.prob_dd_20 ?? 0).toFixed(1)}%
              </span>
              <span className="rounded bg-[#171C28] px-1.5 py-0.5 text-[#EAECEF]">
                RoR: {(mc?.risk_of_ruin ?? 0).toFixed(1)}%
              </span>
            </div>
          </div>
          {renderMcSvg()}
          {mc && mc.p50.length > 0 && (
            <div className="mt-1 flex justify-between mono text-[10px] text-[#848E9C]">
              <span>5th Pct: {formatMoney(mc.p5[mc.p5.length - 1], currency, 0)}</span>
              <span className="text-[#3B82F6]">
                Median: {formatMoney(mc.p50[mc.p50.length - 1], currency, 0)}
              </span>
              <span className="text-[#089981]">
                95th Pct: {formatMoney(mc.p95[mc.p95.length - 1], currency, 0)}
              </span>
            </div>
          )}
        </div>

        {/* Right: Kelly Sizing Audit + MAE/MFE Scatter */}
        <div className="flex flex-col justify-between gap-3 rounded-md border border-[#1E2433] bg-[#12161F] p-3 lg:col-span-5">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                Fractional Kelly Sizing Audit
              </span>
              <span
                className={`rounded px-1.5 py-0.5 mono text-[10px] font-bold ${
                  !kelly || kelly.actual_avg_risk_pct <= 0
                    ? 'bg-[#171C28] text-[#848E9C]'
                    : kelly.status === 'OVER_SIZING'
                      ? 'bg-[#F23645]/20 text-[#F23645]'
                      : kelly.status === 'UNDER_SIZING'
                        ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                        : 'bg-[#089981]/20 text-[#089981]'
                }`}
              >
                {!kelly || kelly.actual_avg_risk_pct <= 0 ? 'NO TRADES' : kelly.status}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2 mono text-[11px]">
              <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-2">
                <div className="text-[9px] text-[#848E9C]">Actual Risk</div>
                <div className="font-bold text-[#EAECEF]">
                  {(kelly?.actual_avg_risk_pct ?? 1).toFixed(2)}%
                </div>
              </div>
              <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-2">
                <div className="text-[9px] text-[#848E9C]">0.25× Kelly</div>
                <div className="font-bold text-[#089981]">
                  {(kelly?.quarter_kelly_pct ?? 1).toFixed(2)}%
                </div>
              </div>
              <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-2">
                <div className="text-[9px] text-[#848E9C]">0.50× Kelly</div>
                <div className="font-bold text-[#3B82F6]">
                  {(kelly?.half_kelly_pct ?? 2).toFixed(2)}%
                </div>
              </div>
              <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-2">
                <div className="text-[9px] text-[#848E9C]">Full Kelly</div>
                <div className="font-bold text-[#F59E0B]">
                  {(kelly?.full_kelly_pct ?? 4).toFixed(2)}%
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-[#1E2433] pt-2">
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
              <span className="font-semibold text-[#EAECEF]">MAE / MFE Efficiency</span>
              <span className="mono text-[10px]">{scatter.length} trades</span>
            </div>
            <div className="flex h-20 items-end gap-1 overflow-hidden rounded border border-[#1E2433] bg-[#0B0E14] p-2">
              {scatter.slice(-24).map((pt, idx) => (
                <div
                  key={idx}
                  title={`${pt.symbol}: MAE ${pt.mae_r.toFixed(1)}R / MFE ${pt.mfe_r.toFixed(1)}R`}
                  className={`flex-1 rounded-t ${
                    pt.realized_pnl >= 0 ? 'bg-[#089981]/80' : 'bg-[#F23645]/80'
                  }`}
                  style={{
                    height: `${Math.max(15, Math.min(100, Math.abs(pt.mfe_r) * 30))}%`,
                  }}
                />
              ))}
              {scatter.length === 0 && (
                <div className="w-full text-center text-[10px] text-[#848E9C]">No scatter data</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Daily Calendar PnL Heatmap */}
      <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            Daily Session PnL Heatmap (Click day to filter closed trades)
          </span>
          {selectedDate && (
            <div className="flex items-center gap-2">
              <Link
                to={`/journal?mode=daily&date=${encodeURIComponent(selectedDate)}`}
                className="rounded border border-[#089981]/40 bg-[#089981]/15 px-2 py-0.5 text-[10px] font-semibold text-[#089981] hover:bg-[#089981]/25"
              >
                Open in Daily Session Log →
              </Link>
              <button
                type="button"
                onClick={() => onSelectDate(null)}
                className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2 py-0.5 text-[10px] font-semibold text-[#3B82F6]"
              >
                Date: {selectedDate} ×
              </button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {calendar.map((c) => {
            const up = c.net_pnl >= 0;
            const active = selectedDate === c.date;
            return (
              <button
                key={c.date}
                type="button"
                onClick={() => onSelectDate(active ? null : c.date)}
                title={`${c.date}: ${formatMoney(c.net_pnl, currency)} (${c.trades} trades)`}
                className={`rounded border px-2 py-1 text-left mono text-[10px] transition-colors ${
                  active
                    ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]'
                    : up
                      ? 'border-[#089981]/30 bg-[#089981]/10'
                      : 'border-[#F23645]/30 bg-[#F23645]/10'
                }`}
              >
                <div className="text-[#848E9C]">{c.date.slice(5)}</div>
                <div className={`font-bold ${up ? 'text-[#089981]' : 'text-[#F23645]'}`}>
                  {formatMoney(c.net_pnl, currency, 0)}
                </div>
              </button>
            );
          })}
          {calendar.length === 0 && (
            <div className="py-2 text-xs text-[#848E9C]">No closed trade days yet.</div>
          )}
        </div>
      </div>
    </div>
  );
}
