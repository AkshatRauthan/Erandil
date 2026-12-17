import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { QuantAttributionResponse } from '../../types/portfolio';
import { formatMoney } from '../../utils/format';

type AttrTab = 'strategy' | 'symbol' | 'side' | 'hour' | 'duration' | 'rating';

export function QuantAttributionSuite({
  data,
  currency,
}: {
  data: QuantAttributionResponse | null;
  currency: string;
}) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<AttrTab>('strategy');

  const bucketRows =
    tab === 'strategy'
      ? data?.by_strategy ?? []
      : tab === 'side'
        ? data?.by_side ?? []
        : tab === 'hour'
          ? data?.by_hour ?? []
          : tab === 'duration'
            ? data?.by_duration ?? []
            : tab === 'rating'
              ? data?.by_rating ?? []
              : [];

  const maxAbsBucket = Math.max(1, ...bucketRows.map((r) => Math.abs(r.net_pnl)));
  const symRows = data?.by_symbol ?? [];
  const maxAbsSym = Math.max(1, ...symRows.map((r) => Math.abs(r.net_pnl)));

  return (
    <div className="rounded-md border border-[#1E2433] bg-[#12161F]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] px-4 py-2.5">
        <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
          Multi-Dimensional Performance &amp; Edge Attribution
        </span>
        <div className="flex flex-wrap gap-1 text-[11px]">
          {(
            [
              ['strategy', 'Per Strategy'],
              ['symbol', 'Per Symbol'],
              ['side', 'By Side'],
              ['hour', 'Time-of-Day'],
              ['duration', 'Hold Duration'],
              ['rating', 'Discipline (1–5★)'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`rounded border px-2.5 py-0.5 font-semibold ${
                tab === k
                  ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                  : 'border-[#1E2433] text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="max-h-[300px] overflow-auto">
        {tab === 'symbol' ? (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
              <tr className="border-b border-[#1E2433]">
                <th className="px-4 py-2">Symbol</th>
                <th className="px-3 py-2 text-right">Trades</th>
                <th className="px-3 py-2 text-right">Win %</th>
                <th className="px-3 py-2 text-right">Long PnL</th>
                <th className="px-3 py-2 text-right">Short PnL</th>
                <th className="px-3 py-2 text-right">Fees</th>
                <th className="px-3 py-2">Attribution</th>
                <th className="px-4 py-2 text-right">Net PnL</th>
              </tr>
            </thead>
            <tbody>
              {symRows.map((r) => {
                const w = Math.min(100, (Math.abs(r.net_pnl) / maxAbsSym) * 100);
                return (
                  <tr
                    key={r.symbol_id}
                    onClick={() => navigate(`/journal?symbol=${encodeURIComponent(r.symbol_key)}`)}
                    className="cursor-pointer border-b border-[#1E2433]/60 hover:bg-[#171C28]/70"
                  >
                    <td className="px-4 py-2 font-bold text-[#EAECEF]">{r.symbol_key}</td>
                    <td className="px-3 py-2 text-right mono">{r.trades}</td>
                    <td className="px-3 py-2 text-right mono">{r.win_rate_pct.toFixed(1)}%</td>
                    <td className="px-3 py-2 text-right mono text-[#848E9C]">
                      {formatMoney(r.long_pnl, currency)}
                    </td>
                    <td className="px-3 py-2 text-right mono text-[#848E9C]">
                      {formatMoney(r.short_pnl, currency)}
                    </td>
                    <td className="px-3 py-2 text-right mono text-[#848E9C]">
                      {formatMoney(r.fees, currency)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded bg-[#0B0E14]">
                        <div
                          className={`h-full ${r.net_pnl >= 0 ? 'bg-[#089981]' : 'bg-[#F23645]'}`}
                          style={{ width: `${w}%` }}
                        />
                      </div>
                    </td>
                    <td
                      className={`px-4 py-2 text-right mono font-bold ${
                        r.net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatMoney(r.net_pnl, currency)}
                    </td>
                  </tr>
                );
              })}
              {symRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-xs text-[#848E9C]">
                    No closed trades in this segment yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
              <tr className="border-b border-[#1E2433]">
                <th className="px-4 py-2">Cohort</th>
                <th className="px-3 py-2 text-right">Trades</th>
                <th className="px-3 py-2 text-right">Win %</th>
                <th className="px-3 py-2 text-right">PF</th>
                <th className="px-3 py-2 text-right">Expectancy</th>
                <th className="px-3 py-2 text-right">Avg Hold</th>
                <th className="px-3 py-2">Attribution</th>
                <th className="px-4 py-2 text-right">Net PnL</th>
              </tr>
            </thead>
            <tbody>
              {bucketRows.map((r) => {
                const w = Math.min(100, (Math.abs(r.net_pnl) / maxAbsBucket) * 100);
                return (
                  <tr
                    key={r.label}
                    onClick={() =>
                      navigate(tab === 'strategy' ? '/backtest' : '/journal')
                    }
                    className="cursor-pointer border-b border-[#1E2433]/60 hover:bg-[#171C28]/70"
                  >
                    <td className="px-4 py-2 font-bold text-[#EAECEF]">
                      {r.label}
                      {r.alpha_decay_flag && (
                        <span className="ml-2 rounded bg-[#F59E0B]/20 px-1 py-0.5 text-[9px] text-[#F59E0B]">
                          ALPHA DECAY
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right mono">{r.trades}</td>
                    <td className="px-3 py-2 text-right mono">{r.win_rate_pct.toFixed(1)}%</td>
                    <td className="px-3 py-2 text-right mono">{r.profit_factor.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right mono">
                      {formatMoney(r.expectancy, currency)}
                    </td>
                    <td className="px-3 py-2 text-right mono text-[#848E9C]">
                      {r.avg_hold_mins.toFixed(0)}m
                    </td>
                    <td className="px-3 py-2">
                      <div className="h-1.5 w-24 overflow-hidden rounded bg-[#0B0E14]">
                        <div
                          className={`h-full ${r.net_pnl >= 0 ? 'bg-[#089981]' : 'bg-[#F23645]'}`}
                          style={{ width: `${w}%` }}
                        />
                      </div>
                    </td>
                    <td
                      className={`px-4 py-2 text-right mono font-bold ${
                        r.net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatMoney(r.net_pnl, currency)}
                    </td>
                  </tr>
                );
              })}
              {bucketRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-xs text-[#848E9C]">
                    No attribution cohorts yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
