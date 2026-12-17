import { useState } from 'react';
import { Play } from 'lucide-react';
import { api } from '../../api/client';
import { SharpeHeatmap2D } from './SharpeHeatmap2D';

interface Props {
  symbol: string;
  onApplyParams?: (params: { xParam: string; xVal: number; yParam: string; yVal: number }) => void;
}

export function WalkForwardTab({ symbol, onApplyParams }: Props) {
  const [anchored, setAnchored] = useState(false);
  const [isBars, setIsBars] = useState(120);
  const [oosBars, setOosBars] = useState(40);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wfa, setWfa] = useState<Awaited<ReturnType<typeof api.runWfa>> | null>(null);
  const [heatmap, setHeatmap] = useState<Awaited<ReturnType<typeof api.runHeatmap2d>> | null>(
    null
  );

  const runResearch = async () => {
    setLoading(true);
    setErr(null);
    try {
      const [wfaRes, hmRes] = await Promise.all([
        api.runWfa({
          symbol,
          anchored,
          is_window_bars: isBars,
          oos_window_bars: oosBars,
          param_axes: [
            { name: 'fast_ema', values: [5, 9, 13] },
            { name: 'slow_ema', values: [21, 34, 50] },
          ],
        }),
        api.runHeatmap2d({
          symbol,
          x_param: 'fast_ema',
          y_param: 'slow_ema',
          x_values: [5, 8, 12, 16],
          y_values: [20, 28, 36, 50],
        }),
      ]);
      setWfa(wfaRes);
      setHeatmap(hmRes);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Walk-Forward run failed');
    } finally {
      setLoading(false);
    }
  };

  const verdictBadge = (verdict: string, wfe: number) => {
    const color =
      verdict === 'ROBUST'
        ? 'border-[#089981]/50 bg-[#089981]/15 text-[#089981]'
        : verdict === 'MODERATE'
          ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#F59E0B]'
          : 'border-[#F23645]/50 bg-[#F23645]/15 text-[#F23645]';
    return (
      <span className={`rounded border px-2.5 py-1 mono text-xs font-bold ${color}`}>
        WFE {wfe.toFixed(2)} • {verdict.replace('_', ' ')}
      </span>
    );
  };

  return (
    <div className="flex-1 space-y-4 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#1E2433] bg-[#12161F] p-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-semibold text-[#EAECEF]">Symbol: {symbol}</span>
          <label className="flex items-center gap-1.5 text-[#848E9C]">
            IS Bars
            <input
              type="number"
              value={isBars}
              onChange={(e) => setIsBars(Number(e.target.value) || 120)}
              className="h-7 w-16 rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[#848E9C]">
            OOS Bars
            <input
              type="number"
              value={oosBars}
              onChange={(e) => setOosBars(Number(e.target.value) || 40)}
              className="h-7 w-16 rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[#848E9C]">
            <input
              type="checkbox"
              checked={anchored}
              onChange={(e) => setAnchored(e.target.checked)}
            />
            Anchored IS
          </label>
        </div>

        <div className="flex items-center gap-3">
          {wfa && verdictBadge(wfa.verdict, wfa.walk_forward_efficiency)}
          <button
            type="button"
            disabled={loading}
            onClick={() => void runResearch()}
            className="flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1.5 font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {loading ? 'Optimizing...' : 'Run WFA + 2D Grid'}
          </button>
        </div>
      </div>

      {err && (
        <div className="rounded border border-[#F23645]/40 bg-[#F23645]/10 p-3 text-xs text-[#F23645]">
          {err}
        </div>
      )}

      {wfa && (
        <div className="overflow-hidden rounded-md border border-[#1E2433] bg-[#12161F]">
          <div className="border-b border-[#1E2433] px-3 py-2 text-xs font-bold uppercase text-[#EAECEF]">
            Walk-Forward Windows ({wfa.windows.length}) · OOS Sharpe {wfa.oos_sharpe.toFixed(2)} · OOS Max DD {wfa.oos_max_drawdown_pct.toFixed(2)}%
          </div>
          <table className="w-full text-left mono text-[11px]">
            <thead className="bg-[#0B0E14] text-[#848E9C]">
              <tr>
                <th className="px-3 py-2">Win #</th>
                <th className="px-3 py-2">Best Params</th>
                <th className="px-3 py-2">IS Sharpe</th>
                <th className="px-3 py-2">OOS Sharpe</th>
                <th className="px-3 py-2">IS Ann %</th>
                <th className="px-3 py-2">OOS Ann %</th>
                <th className="px-3 py-2">OOS Trades</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]">
              {wfa.windows.map((w) => (
                <tr key={w.window_index}>
                  <td className="px-3 py-2">W{w.window_index + 1}</td>
                  <td className="px-3 py-2 text-[#3B82F6]">
                    {Object.entries(w.best_params)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(', ')}
                  </td>
                  <td className="px-3 py-2">{w.is_sharpe.toFixed(2)}</td>
                  <td className="px-3 py-2">{w.oos_sharpe.toFixed(2)}</td>
                  <td className="px-3 py-2">{w.is_annualized_return.toFixed(1)}%</td>
                  <td className="px-3 py-2">{w.oos_annualized_return.toFixed(1)}%</td>
                  <td className="px-3 py-2">{w.oos_trades}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {heatmap && (
        <SharpeHeatmap2D
          xParam={heatmap.x_param}
          yParam={heatmap.y_param}
          xValues={heatmap.x_values}
          yValues={heatmap.y_values}
          cells={heatmap.cells}
          bestPlateau={heatmap.best_plateau_cell}
          onSelectParams={onApplyParams}
        />
      )}
    </div>
  );
}
