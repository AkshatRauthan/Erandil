import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { TimelineLeg, TradeTimelineResponse } from '../../types/dailyJournal';
import { formatMoney, formatPrice } from '../../utils/format';
import { formatDateInTz, formatTimeInTz, formatTzAbbr } from '../../utils/timezone';

interface ExecutionTimelineProps {
  tradeId: string;
  accountId: string;
  currency: string;
  timezone: string;
}

function legColor(leg: TimelineLeg): string {
  switch (leg.leg_type) {
    case 'ENTRY':
      return '#3B82F6';
    case 'ADD':
      return '#22D3EE';
    case 'PARTIAL_EXIT':
      return '#F59E0B';
    case 'EXIT':
      return Number(leg.leg_realized_pnl) >= 0 ? '#089981' : '#F23645';
    default:
      return '#848E9C';
  }
}

export function ExecutionTimeline({
  tradeId,
  accountId,
  currency,
  timezone,
}: ExecutionTimelineProps) {
  const [data, setData] = useState<TradeTimelineResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getTradeTimeline(tradeId, accountId)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load fill timeline');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tradeId, accountId]);

  if (loading) {
    return (
      <div className="mono py-3 text-[11px] text-[#848E9C]">Loading execution legs...</div>
    );
  }
  if (error) {
    return <div className="py-2 text-[11px] text-[#F23645]">{error}</div>;
  }
  if (!data || data.legs.length === 0) {
    return (
      <div className="py-2 text-[11px] text-[#848E9C]">
        No underlying fill records found for this trade slice.
      </div>
    );
  }

  let prevDate = '';
  const tzAbbr = formatTzAbbr(timezone);

  return (
    <div className="space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-3">
      <div className="flex items-center justify-between border-b border-[#1E2433] pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#848E9C]">
        <span>Execution Timeline ({data.legs.length} fills)</span>
        <span className="mono tabular-nums">
          Fees: {formatMoney(Number(data.total_fees), currency)} · Net:{' '}
          <span
            className={
              Number(data.total_realized_pnl) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }
          >
            {formatMoney(Number(data.total_realized_pnl), currency)}
          </span>
        </span>
      </div>

      <div className="relative space-y-2 pl-4">
        <div className="absolute bottom-1 left-[5px] top-1 w-px bg-[#1E2433]" />
        {data.legs.map((leg) => {
          const legDate = formatDateInTz(leg.executed_at, timezone);
          const showDivider = prevDate !== '' && legDate !== prevDate;
          prevDate = legDate;
          const color = legColor(leg);
          const legPnl = Number(leg.leg_realized_pnl);

          return (
            <div key={leg.fill_id} className="space-y-1.5">
              {showDivider && (
                <div className="mono -ml-4 flex items-center gap-2 py-0.5 text-[10px] text-[#F59E0B]">
                  <span className="h-px flex-1 bg-[#F59E0B]/30" />
                  <span>Day Rollover · {legDate} ({tzAbbr})</span>
                  <span className="h-px flex-1 bg-[#F59E0B]/30" />
                </div>
              )}
              <div className="relative flex flex-wrap items-center justify-between gap-2 rounded bg-[#12161F] px-2.5 py-1.5 text-[11px]">
                <span
                  className="absolute -left-[15px] h-2.5 w-2.5 rounded-full border-2 border-[#0B0E14]"
                  style={{ backgroundColor: color }}
                />
                <div className="flex items-center gap-2">
                  <span
                    className="mono rounded px-1.5 py-0.5 text-[10px] font-bold"
                    style={{ backgroundColor: `${color}22`, color }}
                  >
                    {leg.leg_type}
                  </span>
                  <span className="mono text-[#848E9C] tabular-nums">
                    {formatTimeInTz(leg.executed_at, timezone)} {tzAbbr}
                  </span>
                  <span
                    className={`mono font-semibold ${
                      leg.side === 'BUY' ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {leg.side} {leg.qty}
                  </span>
                  <span className="mono text-[#EAECEF] tabular-nums">
                    @ {formatPrice(Number(leg.price))}
                  </span>
                </div>

                <div className="mono flex items-center gap-3 text-[10px] tabular-nums text-[#848E9C]">
                  <span>
                    Net Qty: <strong className="text-[#EAECEF]">{leg.running_net_qty}</strong>
                  </span>
                  <span>
                    Avg: <strong className="text-[#EAECEF]">{formatPrice(Number(leg.running_avg_price))}</strong>
                  </span>
                  <span className={legPnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                    {legPnl >= 0 ? '+' : ''}
                    {formatMoney(legPnl, currency)}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
