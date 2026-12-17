import { useState } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import { api } from '../../api/client';

interface LegInput {
  leg_id: string;
  strategy_name: string;
  symbol: string;
  weight_pct: number;
}

interface Props {
  segment: string;
  defaultSymbols: string[];
}

export function PortfolioBasketTab({ segment, defaultSymbols }: Props) {
  const segKey =
    segment === 'FNO' ? 'FNO_IN' : segment === 'CRYPTO' ? 'CRYPTO' : 'EQUITY_IN';
  const [legs, setLegs] = useState<LegInput[]>([
    {
      leg_id: 'leg-1',
      strategy_name: 'Momentum EMA',
      symbol: defaultSymbols[0] ?? 'NSE:RELIANCE',
      weight_pct: 50,
    },
    {
      leg_id: 'leg-2',
      strategy_name: 'Mean Reversion',
      symbol: defaultSymbols[1] ?? defaultSymbols[0] ?? 'NSE:TCS',
      weight_pct: 50,
    },
  ]);
  const [maxDdPct, setMaxDdPct] = useState(10);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof api.runPortfolioBacktest>
  > | null>(null);

  const totalWeight = legs.reduce((s, l) => s + l.weight_pct, 0);
  const maxAllowed = segKey === 'FNO_IN' || segKey === 'CRYPTO' ? 300 : 100;
  const weightInvalid = totalWeight > maxAllowed || legs.length === 0;

  const runBasket = async () => {
    if (weightInvalid) return;
    setLoading(true);
    setErr(null);
    try {
      const res = await api.runPortfolioBacktest({
        segment: segKey,
        initial_capital: 1_000_000,
        max_portfolio_drawdown_pct: maxDdPct / 100,
        legs: legs.map((l) => ({
          leg_id: l.leg_id,
          strategy_name: l.strategy_name,
          symbol: l.symbol,
          weight_pct: l.weight_pct / 100,
        })),
      });
      setResult(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Portfolio backtest failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
      <div className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-bold uppercase text-[#EAECEF]">
              Multi-Asset Portfolio Basket ({segKey})
            </h3>
            <p className="text-[11px] text-[#848E9C]">
              Total Weight: <span className="mono">{totalWeight}%</span> / {maxAllowed}% max
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-[#848E9C]">
              RMS Max DD %
              <input
                type="number"
                value={maxDdPct}
                onChange={(e) => setMaxDdPct(Number(e.target.value) || 10)}
                className="h-7 w-16 rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
              />
            </label>
            <button
              type="button"
              onClick={() =>
                setLegs((prev) => [
                  ...prev,
                  {
                    leg_id: `leg-${prev.length + 1}`,
                    strategy_name: 'Custom Strategy',
                    symbol: defaultSymbols[0] ?? 'NSE:INFY',
                    weight_pct: 20,
                  },
                ])
              }
              className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 hover:border-[#3B82F6]"
            >
              <Plus className="h-3.5 w-3.5" /> Add Leg
            </button>
            <button
              type="button"
              disabled={loading || weightInvalid}
              onClick={() => void runBasket()}
              className="flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1.5 font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {loading ? 'Simulating...' : 'Run Basket'}
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {legs.map((leg, i) => (
            <div key={leg.leg_id} className="grid grid-cols-12 items-center gap-2">
              <input
                value={leg.strategy_name}
                onChange={(e) =>
                  setLegs((prev) =>
                    prev.map((x, j) => (j === i ? { ...x, strategy_name: e.target.value } : x))
                  )
                }
                className="col-span-4 h-7 rounded border border-[#1E2433] bg-[#0B0E14] px-2 text-[#EAECEF]"
              />
              <input
                value={leg.symbol}
                onChange={(e) =>
                  setLegs((prev) =>
                    prev.map((x, j) => (j === i ? { ...x, symbol: e.target.value } : x))
                  )
                }
                className="col-span-4 h-7 rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
              />
              <input
                type="number"
                value={leg.weight_pct}
                onChange={(e) =>
                  setLegs((prev) =>
                    prev.map((x, j) =>
                      j === i ? { ...x, weight_pct: Number(e.target.value) || 0 } : x
                    )
                  )
                }
                className="col-span-3 h-7 rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
              />
              <button
                type="button"
                onClick={() => setLegs((prev) => prev.filter((_, j) => j !== i))}
                className="col-span-1 flex justify-center text-[#848E9C] hover:text-[#F23645]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {weightInvalid && (
          <div className="text-[#F23645]">
            Total weight ({totalWeight}%) exceeds {maxAllowed}% allocation limit for {segKey}.
          </div>
        )}
      </div>

      {err && (
        <div className="rounded border border-[#F23645]/40 bg-[#F23645]/10 p-3 text-[#F23645]">
          {err}
        </div>
      )}

      {result && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              { label: 'Portfolio Sharpe', val: result.portfolio_sharpe.toFixed(2) },
              { label: 'Max Drawdown', val: `${result.portfolio_max_drawdown_pct.toFixed(2)}%` },
              { label: '95% VaR', val: `${result.portfolio_var_95_pct.toFixed(2)}%` },
              { label: '95% CVaR', val: `${result.portfolio_cvar_95_pct.toFixed(2)}%` },
              { label: 'Diversification Ratio', val: `${result.diversification_ratio.toFixed(2)}x` },
            ].map((k) => (
              <div key={k.label} className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                <div className="text-[10px] uppercase text-[#848E9C]">{k.label}</div>
                <div className="mt-1 mono text-sm font-bold text-[#EAECEF]">{k.val}</div>
              </div>
            ))}
          </div>

          {result.rms_halt_event && (
            <div className="rounded border border-[#F23645]/40 bg-[#F23645]/10 p-3 mono text-xs text-[#F23645]">
              RMS HALT TRIGGERED ({result.rms_halt_event.reason}) at{' '}
              {result.rms_halt_event.drawdown_pct.toFixed(2)}% DD
            </div>
          )}

          <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4">
            <h4 className="mb-2 text-xs font-bold uppercase text-[#EAECEF]">
              Inter-Strategy Correlation Matrix
            </h4>
            <table className="w-full text-center mono text-[11px]">
              <thead>
                <tr>
                  <th className="p-1.5 text-left text-[#848E9C]">Leg</th>
                  {result.leg_ids.map((id) => (
                    <th key={id} className="p-1.5 text-[#848E9C]">
                      {id}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.leg_ids.map((rowId, r) => (
                  <tr key={rowId}>
                    <td className="p-1.5 text-left font-semibold text-[#848E9C]">{rowId}</td>
                    {result.correlation_matrix[r].map((rho, c) => (
                      <td
                        key={c}
                        className={`p-1.5 ${
                          r !== c && Math.abs(rho) > 0.7
                            ? 'text-[#F59E0B] font-bold'
                            : 'text-[#EAECEF]'
                        }`}
                      >
                        {rho.toFixed(2)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
