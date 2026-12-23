import { useState } from 'react';
import type { CrossMatrixCell } from '../../types/fx';

export function CrossRateMatrixCard({
  currencies,
  matrix,
  horizon,
  selectedBase,
  onSelectPair,
}: {
  currencies: string[];
  matrix: CrossMatrixCell[];
  horizon: string;
  selectedBase: string;
  onSelectPair: (base: string, quote: string) => void;
}) {
  const [view, setView] = useState<'SPOT' | 'PCT'>('SPOT');
  const lookup = new Map<string, CrossMatrixCell>();
  for (const c of matrix) {
    lookup.set(`${c.base}_${c.quote}`, c);
  }

  return (
    <div className="flex h-full flex-col rounded-md border border-[#1E2433] bg-[#12161F] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <span className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            7×7 Cross-Rate Matrix
          </span>
          <span className="ml-2 text-[10px] text-[#848E9C]">
            Click any cell to shock pair
          </span>
        </div>
        <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[10px] font-semibold">
          <button
            type="button"
            onClick={() => setView('SPOT')}
            className={`rounded px-2 py-0.5 ${
              view === 'SPOT' ? 'bg-[#3B82F6]/20 text-[#3B82F6]' : 'text-[#848E9C]'
            }`}
          >
            Spot Rate
          </button>
          <button
            type="button"
            onClick={() => setView('PCT')}
            className={`rounded px-2 py-0.5 ${
              view === 'PCT' ? 'bg-[#3B82F6]/20 text-[#3B82F6]' : 'text-[#848E9C]'
            }`}
          >
            %Δ ({horizon})
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1 text-center text-[10px]">
          <thead>
            <tr>
              <th className="mono p-1 text-left text-[#848E9C]">B \ Q</th>
              {currencies.map((q) => (
                <th key={q} className="mono p-1 font-bold text-[#EAECEF]">
                  {q}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {currencies.map((b) => (
              <tr key={b}>
                <td className="mono p-1 text-left font-bold text-[#EAECEF]">{b}</td>
                {currencies.map((q) => {
                  const cell = lookup.get(`${b}_${q}`);
                  const diag = b === q;
                  const chg = cell?.change_pct ?? 0;
                  const intensity = Math.min(0.32, Math.abs(chg) * 0.08 + 0.06);
                  const bg = diag
                    ? '#0B0E14'
                    : chg > 0.01
                      ? `rgba(8, 153, 129, ${intensity})`
                      : chg < -0.01
                        ? `rgba(242, 54, 69, ${intensity})`
                        : '#171C28';
                  const active = selectedBase === b && !diag;

                  return (
                    <td key={q}>
                      <button
                        type="button"
                        disabled={diag || !cell}
                        onClick={() => onSelectPair(b, q)}
                        style={{ backgroundColor: bg }}
                        title={
                          cell && !diag
                            ? `1 ${b} = ${cell.spot.toFixed(4)} ${q} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% in ${horizon})`
                            : undefined
                        }
                        className={`mono w-full rounded border px-1.5 py-2 tabular-nums transition ${
                          diag
                            ? 'cursor-default border-[#1E2433]/50 text-[#848E9C]/50'
                            : active
                              ? 'border-[#3B82F6] text-[#EAECEF]'
                              : 'border-[#1E2433] text-[#EAECEF] hover:border-[#3B82F6]'
                        }`}
                      >
                        {diag
                          ? view === 'SPOT'
                            ? '1.0000'
                            : '—'
                          : !cell
                            ? '—'
                            : view === 'SPOT'
                              ? cell.spot >= 10
                                ? cell.spot.toFixed(2)
                                : cell.spot.toFixed(4)
                              : `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
