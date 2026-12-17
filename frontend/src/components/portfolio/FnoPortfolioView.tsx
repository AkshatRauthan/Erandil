import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LayoutGrid } from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore } from '../../stores/useMarketStore';
import type { FnoStressResponse } from '../../types/portfolio';
import { formatMoney } from '../../utils/format';

export function FnoPortfolioView({ accountId }: { accountId: string }) {
  const navigate = useNavigate();
  const { fnoUnderlying, setFnoUnderlying } = useMarketStore();
  const [stress, setStress] = useState<FnoStressResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getFnoStress(accountId, fnoUnderlying)
      .then((res) => {
        if (!cancelled) setStress(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId, fnoUnderlying]);

  const g = stress?.rupee_greeks;

  const renderPayoffSvg = () => {
    const pts = stress?.payoff_curve ?? [];
    if (pts.length < 2) {
      return (
        <div className="flex h-44 items-center justify-center text-xs text-[#848E9C]">
          Open F&amp;O positions to inspect T+0 vs Expiry payoff curve
        </div>
      );
    }
    const vals = pts.flatMap((p) => [p.t0_pnl, p.expiry_pnl, 0]);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const w = 440;
    const h = 170;
    const pad = 16;
    const zeroY = pad + (h - pad * 2) - ((0 - min) / span) * (h - pad * 2);
    const toPath = (fn: (p: (typeof pts)[number]) => number) =>
      pts
        .map((p, i) => {
          const x = pad + (i / (pts.length - 1)) * (w - pad * 2);
          const y = pad + (h - pad * 2) - ((fn(p) - min) / span) * (h - pad * 2);
          return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="h-44 w-full">
        <line x1={pad} y1={zeroY} x2={w - pad} y2={zeroY} stroke="#1E2433" strokeDasharray="3 3" />
        <path d={toPath((p) => p.expiry_pnl)} fill="none" stroke="#089981" strokeWidth="2" />
        <path
          d={toPath((p) => p.t0_pnl)}
          fill="none"
          stroke="#3B82F6"
          strokeDasharray="4 3"
          strokeWidth="1.5"
        />
      </svg>
    );
  };

  return (
    <div className="space-y-4">
      {/* Row 1: Underlying Switcher & Rupee-Converted Greeks Desk */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            Derivatives Stress Underlying
          </span>
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-xs">
            {(['NIFTY', 'BANKNIFTY', 'FINNIFTY'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => setFnoUnderlying(u)}
                className={`rounded px-2.5 py-0.5 font-bold ${
                  fnoUnderlying === u ? 'bg-[#3B82F6] text-white' : 'text-[#848E9C]'
                }`}
              >
                {u}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/scalper')}
          className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-xs font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
        >
          <LayoutGrid className="h-3.5 w-3.5 text-[#3B82F6]" />
          Hedge in Scalper
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Net Delta (Lots / +1% Spot)</div>
          <div className="mt-1 mono text-base font-bold text-[#EAECEF]">
            {g ? `${g.net_delta_lots >= 0 ? '+' : ''}${g.net_delta_lots.toFixed(2)} Lots` : '—'}
          </div>
          <div className="mt-0.5 mono text-[11px] text-[#3B82F6]">
            {g ? formatMoney(g.delta_rupee_1pct, 'INR') : '—'} / +1%
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Net Gamma (Convexity)</div>
          <div className="mt-1 mono text-base font-bold text-[#EAECEF]">
            {g ? formatMoney(g.gamma_rupee, 'INR') : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-[#848E9C]">Delta shift per 1% Spot</div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Net Theta (Daily Decay)</div>
          <div
            className={`mt-1 mono text-base font-bold ${
              (g?.theta_daily ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {g ? `${formatMoney(g.theta_daily, 'INR')}/day` : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-[#848E9C]">Time-decay cashflow</div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Net Vega (+1% IV Spike)</div>
          <div className="mt-1 mono text-base font-bold text-[#F59E0B]">
            {g ? formatMoney(g.vega_1pct, 'INR') : '—'}
          </div>
          <div className="mt-0.5 mono text-[11px] text-[#848E9C]">
            Margin Util: {(stress?.utilization_pct ?? 0).toFixed(1)}%
          </div>
        </div>
      </div>

      {/* Row 2: Payoff Curve (55%) + Spot × IV Stress Matrix (45%) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 lg:col-span-6">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-bold uppercase tracking-wider text-[#EAECEF]">
              Combined T+0 vs Expiry Payoff
            </span>
            <div className="flex gap-3 mono text-[10px]">
              <span className="text-[#089981]">Max Profit: {formatMoney(stress?.max_profit ?? 0, 'INR', 0)}</span>
              <span className="text-[#F23645]">Max Loss: {formatMoney(stress?.max_loss ?? 0, 'INR', 0)}</span>
            </div>
          </div>
          {renderPayoffSvg()}
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 lg:col-span-6">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-bold uppercase tracking-wider text-[#EAECEF]">
              2D Spot × IV Stress-Test Matrix
            </span>
            <span className="text-[10px] text-[#848E9C]">Simulated PnL (INR)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-center mono text-[10px]">
              <thead>
                <tr className="text-[#848E9C]">
                  <th className="py-1 text-left">IV \ Spot</th>
                  {(stress?.spot_shifts ?? []).map((sp) => (
                    <th key={sp} className="py-1">
                      {sp >= 0 ? `+${sp}%` : `${sp}%`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(stress?.iv_shifts ?? []).map((iv, rIdx) => (
                  <tr key={iv} className="border-t border-[#1E2433]/60">
                    <td className="py-2 text-left font-bold text-[#EAECEF]">
                      {iv >= 0 ? `+${iv}%` : `${iv}%`}
                    </td>
                    {(stress?.stress_grid[rIdx] ?? []).map((val, cIdx) => (
                      <td
                        key={cIdx}
                        className={`py-2 ${val >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}`}
                        style={{
                          backgroundColor:
                            val >= 0 ? 'rgba(8,153,129,0.08)' : 'rgba(242,54,69,0.08)',
                        }}
                      >
                        {Math.round(val)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
