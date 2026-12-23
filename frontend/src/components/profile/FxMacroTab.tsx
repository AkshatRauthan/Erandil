import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Globe } from 'lucide-react';
import { api } from '../../api/client';
import type { FxMacroResponse } from '../../types/fx';
import { CrossRateMatrixCard } from './CrossRateMatrixCard';
import { FxShockSimulatorCard } from './FxShockSimulatorCard';
import { RelativeCurrencyStrengthChart } from './RelativeCurrencyStrengthChart';
import { UsdtPegMonitorStrip } from './UsdtPegMonitorStrip';

const HORIZONS = ['1D', '1W', '1M', '3M', '1Y'] as const;

export function FxMacroTab({
  baseline,
  mode,
}: {
  baseline: string;
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
}) {
  const [horizon, setHorizon] = useState<(typeof HORIZONS)[number]>('1M');
  const [selectedCurrency, setSelectedCurrency] = useState<string>(
    baseline === 'USD' ? 'EUR' : 'USD'
  );
  const [data, setData] = useState<FxMacroResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getProfileFxMacro({ baseline, horizon, mode })
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [baseline, horizon, mode]);

  const cryptoNative =
    data?.account_exposures.find((a) => a.currency === 'USDT')?.native_equity ?? 0;

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-[#22D3EE]" />
          <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[11px] font-semibold text-[#EAECEF]">
            Baseline: {data?.baseline ?? baseline}
          </span>
          <span
            className={`mono rounded px-2 py-0.5 text-[10px] font-semibold ${
              data?.fx_market_status === 'LIVE'
                ? 'bg-[#089981]/15 text-[#089981]'
                : 'bg-[#F59E0B]/15 text-[#F59E0B]'
            }`}
          >
            {data?.fx_market_status === 'LIVE' ? 'LIVE SPOT' : 'WEEKEND CARRY'}
          </span>
          {loading && <span className="mono text-[10px] text-[#3B82F6]">Syncing...</span>}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
            {HORIZONS.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHorizon(h)}
                className={`mono rounded px-2 py-0.5 text-[11px] ${
                  horizon === h
                    ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {h}
              </button>
            ))}
          </div>
          <Link
            to="/settings"
            className="rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-[11px] font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
          >
            Change Baseline
          </Link>
        </div>
      </div>

      {!data ? (
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] py-12 text-center text-xs text-[#848E9C]">
          Loading FX &amp; Macro telemetry...
        </div>
      ) : (
        <>
          {/* Band 1: USDT Peg Monitor Strip */}
          <UsdtPegMonitorStrip peg={data.usdt_peg} cryptoNativeEquity={cryptoNative} />

          {/* Band 2: 7x7 Cross-Rate Matrix (58%) + FX Shock Simulator (42%) */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <CrossRateMatrixCard
                currencies={data.currencies}
                matrix={data.matrix}
                horizon={data.horizon}
                selectedBase={selectedCurrency}
                onSelectPair={(b) => setSelectedCurrency(b)}
              />
            </div>
            <div className="lg:col-span-5">
              <FxShockSimulatorCard
                baseline={data.baseline}
                exposures={data.account_exposures}
                selectedCurrency={selectedCurrency}
                onSelectCurrency={setSelectedCurrency}
              />
            </div>
          </div>

          {/* Band 3: Relative Currency Strength Chart */}
          <RelativeCurrencyStrengthChart
            baseline={data.baseline}
            horizon={data.horizon}
            series={data.strength_series}
            highlightedCurrency={selectedCurrency}
          />
        </>
      )}
    </div>
  );
}
