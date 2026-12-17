import { useState } from 'react';

export interface HeatmapCell {
  x_val: number;
  y_val: number;
  sharpe: number;
  net_return_pct: number;
  max_drawdown_pct: number;
  total_trades: number;
  plateau_score: number;
}

interface Props {
  xParam: string;
  yParam: string;
  xValues: number[];
  yValues: number[];
  cells: HeatmapCell[];
  bestPlateau: { x_val: number; y_val: number } | null;
  onSelectParams?: (params: { xParam: string; xVal: number; yParam: string; yVal: number }) => void;
}

function sharpeBg(s: number): string {
  if (s >= 1.5) return 'bg-[#089981]/50 border-[#089981]/60 text-[#EAECEF]';
  if (s >= 0.5) return 'bg-[#089981]/25 border-[#089981]/40 text-[#EAECEF]';
  if (s >= 0) return 'bg-[#171C28] border-[#1E2433] text-[#848E9C]';
  return 'bg-[#F23645]/25 border-[#F23645]/40 text-[#F23645]';
}

export function SharpeHeatmap2D({
  xParam,
  yParam,
  xValues,
  yValues,
  cells,
  bestPlateau,
  onSelectParams,
}: Props) {
  const [selected, setSelected] = useState<HeatmapCell | null>(null);

  const cellMap = new Map<string, HeatmapCell>();
  cells.forEach((c) => cellMap.set(`${c.x_val}:${c.y_val}`, c));

  return (
    <div className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            2D Parameter Sensitivity Plateau ({xParam} × {yParam})
          </h3>
          <p className="text-[11px] text-[#848E9C]">
            Selects stable Sharpe plateaus over fragile isolated spikes. Click any cell to inspect or load.
          </p>
        </div>
        {bestPlateau && (
          <span className="rounded border border-[#089981]/40 bg-[#089981]/15 px-2 py-1 mono text-[11px] text-[#089981]">
            Best Plateau: {xParam}={bestPlateau.x_val} · {yParam}={bestPlateau.y_val}
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-center mono text-[11px]">
          <thead>
            <tr>
              <th className="p-1.5 text-left text-[#848E9C]">
                {yParam} \ {xParam}
              </th>
              {xValues.map((xv) => (
                <th key={xv} className="p-1.5 text-[#848E9C]">
                  {xv}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {yValues.map((yv) => (
              <tr key={yv}>
                <td className="p-1.5 text-left font-semibold text-[#848E9C]">{yv}</td>
                {xValues.map((xv) => {
                  const cell = cellMap.get(`${xv}:${yv}`);
                  if (!cell) return <td key={xv} className="p-1 text-[#848E9C]">—</td>;
                  const isBest =
                    bestPlateau &&
                    bestPlateau.x_val === xv &&
                    bestPlateau.y_val === yv;
                  return (
                    <td key={xv} className="p-1">
                      <button
                        type="button"
                        onClick={() => setSelected(cell)}
                        className={`w-full rounded border px-2 py-1.5 transition-all ${sharpeBg(
                          cell.sharpe
                        )} ${isBest ? 'ring-2 ring-[#3B82F6]' : ''}`}
                      >
                        <div className="font-bold">{cell.sharpe.toFixed(2)}</div>
                        <div className="text-[9px] opacity-80">
                          P:{cell.plateau_score.toFixed(2)}
                        </div>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-4 mono text-[11px]">
            <span className="text-[#EAECEF]">
              {xParam}={selected.x_val}, {yParam}={selected.y_val}
            </span>
            <span>Sharpe: {selected.sharpe.toFixed(2)}</span>
            <span>Ret: {selected.net_return_pct.toFixed(2)}%</span>
            <span>MaxDD: {selected.max_drawdown_pct.toFixed(2)}%</span>
            <span>Trades: {selected.total_trades}</span>
            <span className="text-[#3B82F6]">Plateau: {selected.plateau_score.toFixed(2)}</span>
          </div>
          {onSelectParams && (
            <button
              type="button"
              onClick={() =>
                onSelectParams({
                  xParam,
                  xVal: selected.x_val,
                  yParam,
                  yVal: selected.y_val,
                })
              }
              className="rounded bg-[#3B82F6] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#2563EB]"
            >
              Load into Strategy Builder
            </button>
          )}
        </div>
      )}
    </div>
  );
}
