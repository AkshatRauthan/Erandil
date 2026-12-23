import type { QuantSummaryResponse } from '../../types/portfolio';
import { formatMoney, formatPct } from '../../utils/format';

export function QuantStrip({
  summary,
  currency,
  benchmarkLabel,
}: {
  summary: QuantSummaryResponse | null;
  currency: string;
  benchmarkLabel: string;
}) {
  const wf = summary?.waterfall;
  const rat = summary?.ratios;
  const tr = summary?.tail_risk;
  const fatTail = (tr?.excess_kurtosis ?? 0) > 3.0;

  return (
    <div className="space-y-2.5">
      {/* Tier 1: Capital, Alpha & PnL Waterfall */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#848E9C]">
            Net Asset Value (NAV)
          </div>
          <div className="mt-1 mono text-lg font-bold text-[#EAECEF]">
            {summary ? formatMoney(summary.nav, currency) : '—'}
          </div>
          <div className="mt-0.5 flex items-center justify-between mono text-[11px]">
            <span className={(summary?.roi_pct ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
              {summary ? `${formatPct(summary.roi_pct)} ROI` : '—'}
            </span>
            <span className="text-[#848E9C]">
              Peak {summary ? formatMoney(summary.peak_nav, currency, 0) : '—'}
            </span>
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#848E9C]">
            Alpha vs {benchmarkLabel}
          </div>
          <div
            className={`mt-1 mono text-lg font-bold ${
              (summary?.alpha_pct ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {summary ? formatPct(summary.alpha_pct) : '—'}
          </div>
          <div className="mt-0.5 flex items-center justify-between mono text-[11px] text-[#848E9C]">
            <span>Bench {summary ? formatPct(summary.benchmark_roi_pct) : '—'}</span>
            <span>β {summary ? summary.beta.toFixed(2) : '—'}</span>
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#848E9C]">
            <span>PnL Waterfall</span>
            {wf && wf.cost_drag_pct > 15 && (
              <span className="rounded bg-[#F59E0B]/20 px-1 py-0.2 mono text-[9px] text-[#F59E0B]">
                DRAG {wf.cost_drag_pct.toFixed(1)}%
              </span>
            )}
          </div>
          <div
            className={`mt-1 mono text-lg font-bold ${
              (wf?.net_pnl ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {wf ? formatMoney(wf.net_pnl, currency) : '—'}
          </div>
          <div className="mt-0.5 mono text-[10px] text-[#848E9C]">
            Gross {wf ? formatMoney(wf.gross_pnl, currency, 0) : '—'} · Fees{' '}
            {wf ? formatMoney(wf.fees_and_taxes, currency, 0) : '—'}
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#848E9C]">
            Profit Factor &amp; Exp (R)
          </div>
          <div className="mt-1 flex items-baseline justify-between mono">
            <span className="text-lg font-bold text-[#EAECEF]">
              {summary ? summary.profit_factor.toFixed(2) : '—'}
            </span>
            <span
              className={`text-xs font-semibold ${
                (summary?.expectancy_r ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
              }`}
            >
              {summary ? `${summary.expectancy_r >= 0 ? '+' : ''}${summary.expectancy_r.toFixed(2)}R` : '—'}
            </span>
          </div>
          <div className="mt-0.5 mono text-[11px] text-[#848E9C]">
            WR {summary ? `${summary.win_rate_pct.toFixed(1)}%` : '—'} ({summary?.winning_trades ?? 0}W/
            {summary?.losing_trades ?? 0}L)
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#848E9C]">
            Max Drawdown &amp; Underwater
          </div>
          <div className="mt-1 mono text-lg font-bold text-[#F23645]">
            {summary
              ? summary.max_drawdown_pct < 0.005
                ? '0.00%'
                : `-${summary.max_drawdown_pct.toFixed(2)}%`
              : '—'}
          </div>
          <div className="mt-0.5 flex items-center justify-between mono text-[11px] text-[#848E9C]">
            <span>
              Cur{' '}
              {summary && summary.current_drawdown_pct >= 0.005
                ? `-${summary.current_drawdown_pct.toFixed(2)}%`
                : '0.00%'}
            </span>
            <span>{summary?.underwater_days ?? 0}d UW</span>
          </div>
        </div>
      </div>

      {/* Tier 2: Quant Tail-Risk & Distribution Strip */}
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2 text-xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
            Risk Ratios
          </span>
          <div className="flex flex-wrap gap-3 mono text-[11px]">
            <span>
              Sharpe <strong>{rat ? rat.sharpe.toFixed(2) : '—'}</strong>
            </span>
            <span>
              Sortino <strong>{rat ? rat.sortino.toFixed(2) : '—'}</strong>
            </span>
            <span>
              Calmar <strong>{rat ? rat.calmar.toFixed(2) : '—'}</strong>
            </span>
            <span>
              Omega <strong>{rat ? rat.omega.toFixed(2) : '—'}</strong>
            </span>
            <span>
              Ulcer <strong>{rat ? rat.ulcer_index.toFixed(2) : '—'}</strong>
            </span>
          </div>
          {summary?.risk_free_context && (
            <div
              title={`Excess return over ${summary.risk_free_context.benchmark_label}: ${summary.risk_free_context.excess_return_pct >= 0 ? '+' : ''}${summary.risk_free_context.excess_return_pct.toFixed(2)}%`}
              className={`mono w-full text-[10px] ${
                summary.roi_pct >= 0 && summary.risk_free_context.excess_return_pct < 0
                  ? 'text-[#F59E0B]'
                  : 'text-[#848E9C]'
              }`}
            >
              Rf {summary.risk_free_context.annual_rate_pct.toFixed(2)}% ·{' '}
              {summary.risk_free_context.benchmark_label} (Excess{' '}
              {summary.risk_free_context.excess_return_pct >= 0 ? '+' : ''}
              {summary.risk_free_context.excess_return_pct.toFixed(2)}%)
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2 text-xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
            VaR &amp; Tail ES
          </span>
          <div className="flex flex-wrap gap-3 mono text-[11px]">
            <span className="text-[#F59E0B]">
              VaR95 <strong>{tr ? `${tr.var_95_hist.toFixed(2)}%` : '—'}</strong>
            </span>
            <span className="text-[#F23645]">
              VaR99 <strong>{tr ? `${tr.var_99_hist.toFixed(2)}%` : '—'}</strong>
            </span>
            <span className="text-[#F23645]">
              CVaR95 <strong>{tr ? `${tr.cvar_95.toFixed(2)}%` : '—'}</strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2 text-xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
            Distribution Shape
          </span>
          <div className="flex items-center gap-3 mono text-[11px]">
            <span className={(tr?.skewness ?? 0) < -0.5 ? 'text-[#F59E0B]' : 'text-[#EAECEF]'}>
              Skew <strong>{tr ? tr.skewness.toFixed(2) : '—'}</strong>
            </span>
            <span>
              Kurtosis <strong>{tr ? tr.excess_kurtosis.toFixed(2) : '—'}</strong>
            </span>
            {fatTail && (
              <span className="rounded bg-[#F23645]/20 px-1.5 py-0.5 text-[9px] font-bold text-[#F23645]">
                FAT TAIL RISK
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
