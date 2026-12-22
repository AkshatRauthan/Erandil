import { ChevronLeft, ChevronRight, Flame } from 'lucide-react';
import type { CalendarDaySummary, JournalCalendarResponse } from '../../types/dailyJournal';
import { formatMoney } from '../../utils/format';
import { formatTzAbbr, shiftMonthStr } from '../../utils/timezone';

interface DailyCalendarGridProps {
  month: string;
  selectedDate: string;
  timezone: string;
  currency: string;
  calendar: JournalCalendarResponse | null;
  loading: boolean;
  onMonthChange: (nextMonth: string) => void;
  onSelectDate: (date: string) => void;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function compactPnl(val: number, currency: string): string {
  const sym = currency === 'INR' ? '₹' : '$';
  const abs = Math.abs(val);
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  if (abs >= 100000) return `${sign}${sym}${(abs / 1000).toFixed(0)}k`;
  if (abs >= 1000) return `${sign}${sym}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${sym}${abs.toFixed(0)}`;
}

function monthLabel(monthStr: string): string {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, 1));
  return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function DailyCalendarGrid({
  month,
  selectedDate,
  timezone,
  currency,
  calendar,
  loading,
  onMonthChange,
  onSelectDate,
}: DailyCalendarGridProps) {
  const [year, m] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, (m || 1) - 1, 1));
  const daysInMonth = new Date(Date.UTC(year, m || 1, 0)).getUTCDate();
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const startOffset = (firstDay.getUTCDay() + 6) % 7;

  const byDate = new Map<string, CalendarDaySummary>();
  for (const d of calendar?.days ?? []) {
    byDate.set(d.date, d);
  }

  const cells: Array<{ date: string; dayNum: number } | null> = [];
  for (let i = 0; i < startOffset; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) {
    const dateStr = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({ date: dateStr, dayNum: d });
  }

  const summary = calendar?.summary;
  const tzAbbr = formatTzAbbr(timezone);

  return (
    <div className="flex h-full flex-col rounded-md border border-[#1E2433] bg-[#12161F]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[#1E2433] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => onMonthChange(shiftMonthStr(month, -1))}
            className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <div className="min-w-[130px] text-center text-xs font-bold text-[#EAECEF]">
            {monthLabel(month)}
          </div>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => onMonthChange(shiftMonthStr(month, 1))}
            className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[10px] font-semibold text-[#22D3EE]">
          {tzAbbr}
        </span>
      </div>

      {/* Month Summary Strip */}
      <div className="grid grid-cols-4 gap-1.5 border-b border-[#1E2433] bg-[#0B0E14]/50 px-3 py-2 text-[10px]">
        <div>
          <div className="uppercase text-[#848E9C]">Month PnL</div>
          <div
            className={`mono font-bold tabular-nums ${
              (summary?.month_net_pnl ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {formatMoney(summary?.month_net_pnl ?? 0, currency)}
          </div>
        </div>
        <div>
          <div className="uppercase text-[#848E9C]">W / L Days</div>
          <div className="mono font-bold tabular-nums text-[#EAECEF]">
            <span className="text-[#089981]">{summary?.winning_days ?? 0}</span> /{' '}
            <span className="text-[#F23645]">{summary?.losing_days ?? 0}</span>
          </div>
        </div>
        <div>
          <div className="uppercase text-[#848E9C]">Streak</div>
          <div className="mono flex items-center gap-0.5 font-bold tabular-nums text-[#EAECEF]">
            <Flame className="h-3 w-3 text-[#F59E0B]" />
            {summary?.current_streak ?? 0}d
          </div>
        </div>
        <div>
          <div className="uppercase text-[#848E9C]">Logged</div>
          <div className="mono font-bold tabular-nums text-[#3B82F6]">
            {summary?.logged_days ?? 0}d
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center justify-between px-3 py-1.5 text-[10px] text-[#848E9C]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#3B82F6]" /> Pre-Plan
          </span>
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#089981]" /> Post-Review
          </span>
        </div>
        {loading && <span className="mono text-[#3B82F6]">Syncing...</span>}
      </div>

      {/* Weekday Header */}
      <div className="grid grid-cols-7 gap-1 px-2.5 pb-1 text-center text-[10px] font-semibold uppercase text-[#848E9C]">
        {WEEKDAYS.map((w) => (
          <div key={w}>{w}</div>
        ))}
      </div>

      {/* Day Cells */}
      <div className="grid flex-1 grid-cols-7 gap-1 overflow-y-auto px-2.5 pb-3">
        {cells.map((cell, idx) => {
          if (!cell) {
            return <div key={`empty-${idx}`} className="min-h-[60px]" />;
          }
          const info = byDate.get(cell.date);
          const isSelected = cell.date === selectedDate;
          const hasTrades = Boolean(info && info.trades > 0);
          const pnl = info?.net_pnl ?? 0;

          let bgClass = 'bg-[#0B0E14] border-[#1E2433]';
          if (hasTrades && pnl > 0) bgClass = 'bg-[#089981]/12 border-[#089981]/30';
          else if (hasTrades && pnl < 0) bgClass = 'bg-[#F23645]/12 border-[#F23645]/30';
          else if (info?.is_no_trade_day) bgClass = 'bg-[#3B82F6]/8 border-[#3B82F6]/30';

          return (
            <button
              key={cell.date}
              type="button"
              data-testid={`calendar-day-${cell.date}`}
              onClick={() => onSelectDate(cell.date)}
              className={`flex min-h-[60px] flex-col justify-between rounded border p-1.5 text-left transition ${bgClass} ${
                isSelected ? 'ring-2 ring-[#3B82F6]' : 'hover:border-[#3B82F6]/60'
              }`}
            >
              <div className="flex w-full items-center justify-between">
                <span className="mono text-[10px] font-semibold text-[#EAECEF]">
                  {cell.dayNum}
                </span>
                <div className="flex items-center gap-0.5">
                  {info?.has_pre_notes && (
                    <span
                      title="Pre-market plan logged"
                      className="h-1.5 w-1.5 rounded-full bg-[#3B82F6]"
                    />
                  )}
                  {info?.has_post_notes && (
                    <span
                      title="Post-market review logged"
                      className="h-1.5 w-1.5 rounded-full bg-[#089981]"
                    />
                  )}
                  {info?.is_no_trade_day && !info.has_pre_notes && !info.has_post_notes && (
                    <span className="h-1.5 w-1.5 rounded-full border border-[#3B82F6]" />
                  )}
                </div>
              </div>

              {hasTrades ? (
                <div className="space-y-0.5">
                  <div
                    className={`mono text-[10px] font-bold leading-none tabular-nums ${
                      pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {compactPnl(pnl, currency)}
                  </div>
                  <div className="mono text-[9px] text-[#848E9C] tabular-nums">
                    {info?.trades}t
                  </div>
                </div>
              ) : info?.is_no_trade_day ? (
                <div className="mono text-[9px] text-[#3B82F6]">No Trade</div>
              ) : (
                <div />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
