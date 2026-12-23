import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { formatBaselineMoney, type AccountExposureItem } from '../../types/fx';

export function FxShockSimulatorCard({
  baseline,
  exposures,
  selectedCurrency,
  onSelectCurrency,
}: {
  baseline: string;
  exposures: AccountExposureItem[];
  selectedCurrency: string;
  onSelectCurrency: (cur: string) => void;
}) {
  const [shockPct, setShockPct] = useState<number>(0);
  const [useHypothetical, setUseHypothetical] = useState<boolean>(false);

  const foreignExposures = exposures.filter((e) => e.is_foreign);
  const hasForeign = foreignExposures.some((e) => e.native_equity > 0);
  const effectiveExposures: AccountExposureItem[] =
    hasForeign || !useHypothetical
      ? exposures
      : [
          {
            account_id: 'hypo',
            label: 'Hypothetical $10,000 Foreign',
            currency: 'USD',
            native_equity: 10_000,
            spot_to_baseline:
              exposures.find((e) => e.currency === 'USD')?.spot_to_baseline ?? 1,
            baseline_equity:
              10_000 * (exposures.find((e) => e.currency === 'USD')?.spot_to_baseline ?? 1),
            is_foreign: true,
          },
        ];

  const matchShock = (cur: string) => {
    if (selectedCurrency === 'USD' || selectedCurrency === 'USDT') {
      return cur === 'USD' || cur === 'USDT';
    }
    return cur === selectedCurrency;
  };

  const totalBaseNav = effectiveExposures.reduce((s, e) => s + e.baseline_equity, 0);
  const rows = effectiveExposures.map((e) => {
    const affected = e.is_foreign && matchShock(e.currency);
    const shockedRate = affected
      ? e.spot_to_baseline * (1 + shockPct / 100)
      : e.spot_to_baseline;
    const shockedEquity = e.native_equity * shockedRate;
    const delta = shockedEquity - e.baseline_equity;
    return { ...e, affected, shockedRate, delta };
  });
  const totalDelta = rows.reduce((s, r) => s + r.delta, 0);
  const totalImpactPct = totalBaseNav > 0 ? (totalDelta / totalBaseNav) * 100 : 0;

  const targetAcc = rows.find((r) => r.currency === selectedCurrency) ?? rows.find((r) => r.is_foreign);
  const foreignTotalBase = rows
    .filter((r) => r.is_foreign)
    .reduce((s, r) => s + r.baseline_equity, 0);

  return (
    <div className="flex h-full flex-col justify-between rounded-md border border-[#1E2433] bg-[#12161F] p-3 text-xs">
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#22D3EE]" />
            <span className="font-bold uppercase tracking-wide text-[#EAECEF]">
              FX Shock Simulator
            </span>
          </div>
          {!hasForeign && (
            <button
              type="button"
              onClick={() => setUseHypothetical((v) => !v)}
              className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2 py-0.5 text-[10px] font-semibold text-[#3B82F6]"
            >
              {useHypothetical ? 'Hide $10k Sim' : 'Try $10k Hypothetical'}
            </button>
          )}
        </div>

        <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-2">
          <div className="text-[10px] uppercase text-[#848E9C]">Net Foreign Exposure</div>
          <div className="mono mt-0.5 text-sm font-bold tabular-nums text-[#EAECEF]">
            {formatBaselineMoney(foreignTotalBase, baseline)}
          </div>
        </div>

        {/* Pair Selector + Slider */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="shock-currency-sel" className="text-[11px] font-semibold text-[#848E9C]">
              Shock Pair
            </label>
            <select
              id="shock-currency-sel"
              value={selectedCurrency}
              onChange={(e) => onSelectCurrency(e.target.value)}
              className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-[11px] font-semibold text-[#EAECEF] outline-none"
            >
              <option value="USD">USD / {baseline} (incl. USDT)</option>
              <option value="EUR">EUR / {baseline}</option>
              <option value="GBP">GBP / {baseline}</option>
              <option value="JPY">JPY / {baseline}</option>
              <option value="SGD">SGD / {baseline}</option>
            </select>
          </div>

          <input
            type="range"
            min={-10}
            max={10}
            step={0.5}
            value={shockPct}
            onChange={(e) => setShockPct(Number(e.target.value))}
            className="w-full accent-[#3B82F6]"
          />

          <div className="flex items-center justify-between gap-1">
            {[-5, -2, 0, 2, 5].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setShockPct(p)}
                className={`mono flex-1 rounded border py-0.5 text-[10px] font-semibold ${
                  shockPct === p
                    ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#3B82F6]'
                    : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {p > 0 ? `+${p}%` : `${p}%`}
              </button>
            ))}
          </div>

          {targetAcc && (
            <div className="mono rounded bg-[#0B0E14] px-2.5 py-1.5 text-center text-[11px] text-[#848E9C] tabular-nums">
              {targetAcc.spot_to_baseline.toFixed(4)} →{' '}
              <strong className="text-[#EAECEF]">{targetAcc.shockedRate.toFixed(4)}</strong> (
              <span className={shockPct > 0 ? 'text-[#089981]' : shockPct < 0 ? 'text-[#F23645]' : ''}>
                {shockPct > 0 ? `+${shockPct.toFixed(1)}%` : `${shockPct.toFixed(1)}%`}
              </span>
              )
            </div>
          )}
        </div>
      </div>

      {/* Live Impact Breakdown Table */}
      <div className="mt-3 border-t border-[#1E2433] pt-2">
        <table className="w-full text-left text-[11px]">
          <thead>
            <tr className="text-[10px] uppercase text-[#848E9C]">
              <th className="py-1">Account</th>
              <th className="py-1 text-right">Shock Δ ({baseline})</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2433]/60">
            {rows.map((r) => (
              <tr key={r.account_id}>
                <td className="py-1.5 text-[#EAECEF]">
                  {r.label}{' '}
                  <span className="mono text-[10px] text-[#848E9C]">({r.currency})</span>
                </td>
                <td
                  className={`mono py-1.5 text-right font-bold tabular-nums ${
                    r.delta > 0
                      ? 'text-[#089981]'
                      : r.delta < 0
                        ? 'text-[#F23645]'
                        : 'text-[#848E9C]'
                  }`}
                >
                  {r.delta > 0 ? '+' : ''}
                  {formatBaselineMoney(r.delta, baseline)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-2 flex items-center justify-between border-t border-[#1E2433] pt-2">
          <span className="font-bold uppercase text-[#EAECEF]">Total NAV Impact</span>
          <span
            className={`mono text-sm font-bold tabular-nums ${
              totalDelta > 0
                ? 'text-[#089981]'
                : totalDelta < 0
                  ? 'text-[#F23645]'
                  : 'text-[#848E9C]'
            }`}
          >
            {totalDelta > 0 ? '+' : ''}
            {formatBaselineMoney(totalDelta, baseline)} ({totalImpactPct >= 0 ? '+' : ''}
            {totalImpactPct.toFixed(2)}%)
          </span>
        </div>
      </div>
    </div>
  );
}
