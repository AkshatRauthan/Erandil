import { useEffect, useState } from 'react';
import { AlertTriangle, Landmark } from 'lucide-react';
import { api } from '../../api/client';
import { useAuthStore } from '../../stores/useAuthStore';
import { usePreferencesStore } from '../../stores/usePreferencesStore';
import { formatBaselineMoney } from '../../types/fx';
import type { CurrencyFootprintCard } from '../../types/profile';

interface TaxEstimateData {
  enabled: boolean;
  jurisdiction: string;
  segment: string;
  currency: string;
  gross_realized_pnl: number;
  disallowed_losses: number;
  ltcg_exemption_applied: number;
  taxable_gain_base: number;
  est_income_tax: number;
  est_tds_withheld: number;
  est_post_tax_pnl: number;
  effective_tax_rate_pct: number;
  risk_free_context: {
    annual_rate_pct: number;
    benchmark_label: string;
    excess_return_pct: number;
    cash_opportunity_cost: number;
  };
}

export function TaxEstimateCard({
  accounts = [],
  segment = 'ALL',
}: {
  accounts?: CurrencyFootprintCard[];
  segment?: string;
}) {
  const { user, isGuestMode } = useAuthStore();
  const isAuthenticated = Boolean(user && !isGuestMode);
  const { tax_jurisdiction, tax_slab_pct, setFxPreference } = usePreferencesStore();
  const [selectedCur, setSelectedCur] = useState<string>(accounts[0]?.currency ?? 'INR');
  const [data, setData] = useState<TaxEstimateData | null>(null);

  const selectedCard = accounts.find((c) => c.currency === selectedCur) ?? accounts[0];
  const accountId = selectedCard?.account_ids[0];

  useEffect(() => {
    let cancelled = false;
    api
      .getTaxEstimate({
        accountId,
        segment,
        jurisdiction: tax_jurisdiction,
        slabPct: tax_slab_pct,
      })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, segment, tax_jurisdiction, tax_slab_pct]);

  if (!data) return null;

  return (
    <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] pb-2">
        <div className="flex items-center gap-2">
          <Landmark className="h-4 w-4 text-[#F59E0B]" />
          <span className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            Post-Tax Take-Home &amp; Risk-Free Hurdle (Illustrative)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[10px]">
          {accounts.length > 1 && (
            <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
              {accounts.map((c) => (
                <button
                  key={c.currency}
                  type="button"
                  onClick={() => setSelectedCur(c.currency)}
                  className={`mono rounded px-2 py-0.5 ${
                    selectedCard?.currency === c.currency
                      ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {c.currency}
                </button>
              ))}
            </div>
          )}

          <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[#22D3EE]">
            Rf {data.risk_free_context.annual_rate_pct.toFixed(2)}% ·{' '}
            {data.risk_free_context.benchmark_label}
          </span>

          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
            {(['IN', 'US', 'NONE'] as const).map((j) => (
              <button
                key={j}
                type="button"
                onClick={() => void setFxPreference({ tax_jurisdiction: j }, isAuthenticated)}
                className={`rounded px-2 py-0.5 ${
                  tax_jurisdiction === j
                    ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {j}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Gross Realized</div>
          <div
            className={`mono mt-0.5 text-sm font-bold tabular-nums ${
              data.gross_realized_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {formatBaselineMoney(data.gross_realized_pnl, data.currency)}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Est. Tax (+Cess)</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#F23645]">
            {data.enabled ? `-${formatBaselineMoney(data.est_income_tax, data.currency)}` : 'Off'}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Est. 1% TDS</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#F59E0B]">
            {formatBaselineMoney(data.est_tds_withheld, data.currency)}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Net Take-Home</div>
          <div
            className={`mono mt-0.5 text-sm font-bold tabular-nums ${
              data.est_post_tax_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {formatBaselineMoney(data.est_post_tax_pnl, data.currency)}
          </div>
        </div>
        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Excess vs Rf</div>
          <div
            className={`mono mt-0.5 text-sm font-bold tabular-nums ${
              data.risk_free_context.excess_return_pct >= 0 ? 'text-[#089981]' : 'text-[#F59E0B]'
            }`}
          >
            {data.risk_free_context.excess_return_pct >= 0 ? '+' : ''}
            {data.risk_free_context.excess_return_pct.toFixed(2)}%
          </div>
        </div>
      </div>

      {data.disallowed_losses > 0 && (
        <div className="flex items-center gap-2 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-1.5 text-xs text-[#F59E0B]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            VDA Loss Trap: {formatBaselineMoney(data.disallowed_losses, data.currency)} in losing
            trades cannot offset winners — effective tax rate:{' '}
            <strong className="mono">{data.effective_tax_rate_pct.toFixed(1)}%</strong>.
          </span>
        </div>
      )}
    </div>
  );
}
