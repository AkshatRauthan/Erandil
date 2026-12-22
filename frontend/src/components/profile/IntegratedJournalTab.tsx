import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Star,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  SUB_SEGMENT_META,
  type IntegratedCalendarDay,
  type IntegratedCalendarResponse,
  type IntegratedDayResponse,
  type SubSegment,
} from '../../types/profile';
import { formatMoney, formatPrice } from '../../utils/format';
import {
  formatTimeInTz,
  formatTzAbbr,
  shiftDateStr,
  shiftMonthStr,
} from '../../utils/timezone';
import { DailySessionEditor } from '../journal/DailySessionEditor';
import { ExecutionTimeline } from '../journal/ExecutionTimeline';

interface IntegratedJournalTabProps {
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  timezone: string;
  initialDate: string;
}

const ALL_SUB_SEGS: SubSegment[] = ['EQUITY_IN', 'FNO_IN', 'EQUITY_US', 'CRYPTO'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type CalMetric = 'RETURN' | 'R' | 'FX' | 'TRADES';

function monthLabel(monthStr: string): string {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, 1));
  return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function IntegratedJournalTab({
  mode,
  timezone,
  initialDate,
}: IntegratedJournalTabProps) {
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const [month, setMonth] = useState(initialDate.slice(0, 7));
  const [activeSegs, setActiveSegs] = useState<SubSegment[]>(ALL_SUB_SEGS);
  const [metric, setMetric] = useState<CalMetric>('RETURN');
  const [calendar, setCalendar] = useState<IntegratedCalendarResponse | null>(null);
  const [dayData, setDayData] = useState<IntegratedDayResponse | null>(null);
  const [loadingCal, setLoadingCal] = useState(false);
  const [loadingDay, setLoadingDay] = useState(false);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);
  const [editingSeg, setEditingSeg] = useState<'EQUITY' | 'FNO' | 'CRYPTO' | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const toggleSeg = (seg: SubSegment) => {
    setActiveSegs((prev) => {
      if (prev.includes(seg)) {
        return prev.length > 1 ? prev.filter((s) => s !== seg) : prev;
      }
      return [...prev, seg];
    });
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingCal(true);
    api
      .getIntegratedCalendar({ mode, month, tz: timezone, segments: activeSegs })
      .then((res) => {
        if (!cancelled) {
          setCalendar(res);
          setLoadingCal(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadingCal(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, month, timezone, activeSegs, refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setLoadingDay(true);
    setExpandedTradeId(null);
    setEditingSeg(null);
    api
      .getIntegratedDay({ date: selectedDate, mode, tz: timezone, segments: activeSegs })
      .then((res) => {
        if (!cancelled) {
          setDayData(res);
          setLoadingDay(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadingDay(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDate, mode, timezone, activeSegs, refreshKey]);

  const byDate = new Map<string, IntegratedCalendarDay>();
  for (const d of calendar?.days ?? []) byDate.set(d.date, d);

  const [y, m] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(y, (m || 1) - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m || 1, 0)).getUTCDate();
  const startOffset = (firstDay.getUTCDay() + 6) % 7;
  const cells: Array<{ date: string; dayNum: number } | null> = [];
  for (let i = 0; i < startOffset; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) {
    cells.push({
      date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      dayNum: d,
    });
  }

  const fmtCellValue = (info: IntegratedCalendarDay) => {
    if (metric === 'R') return `${info.total_r >= 0 ? '+' : ''}${info.total_r.toFixed(1)}R`;
    if (metric === 'TRADES') return `${info.trade_count} trades`;
    if (metric === 'FX') {
      const sym = calendar?.reporting_currency === 'USD' ? '$' : '₹';
      const abs = Math.abs(info.est_base_pnl);
      const sign = info.est_base_pnl >= 0 ? '+' : '-';
      const txt = abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : abs.toFixed(0);
      return `~${sign}${sym}${txt}`;
    }
    return `${info.composite_return_pct >= 0 ? '+' : ''}${info.composite_return_pct.toFixed(2)}%`;
  };

  const tzAbbr = formatTzAbbr(timezone);

  return (
    <div className="flex flex-col gap-3">
      {/* Sub-Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#1E2433] bg-[#12161F] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {ALL_SUB_SEGS.map((seg) => {
            const meta = SUB_SEGMENT_META[seg];
            const on = activeSegs.includes(seg);
            return (
              <button
                key={seg}
                type="button"
                onClick={() => toggleSeg(seg)}
                className={`rounded border px-2 py-0.5 text-[11px] font-semibold transition ${
                  on
                    ? 'border-[#3B82F6]/40 bg-[#171C28] text-[#EAECEF]'
                    : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] opacity-60'
                }`}
              >
                <span className="mr-1" style={{ color: meta.color }}>●</span>
                {meta.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[10px] font-semibold">
            {(
              [
                ['RETURN', 'Return %'],
                ['R', 'R-Mult'],
                ['FX', `Est. ${calendar?.reporting_currency ?? 'INR'}`],
                ['TRADES', 'Trades'],
              ] as Array<[CalMetric, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMetric(k)}
                className={`rounded px-2 py-0.5 ${
                  metric === k
                    ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <Link
            to="/settings"
            className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[10px] text-[#22D3EE] hover:border-[#22D3EE]"
          >
            Calendar TZ: {tzAbbr}
          </Link>
        </div>
      </div>

      {/* 2-Pane Split */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left Pane: Integrated Calendar + Global Mistake Tags */}
        <div className="space-y-3 lg:col-span-5">
          <div className="rounded-md border border-[#1E2433] bg-[#12161F]">
            <div className="flex items-center justify-between border-b border-[#1E2433] px-3 py-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Previous month"
                  onClick={() => setMonth(shiftMonthStr(month, -1))}
                  className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[120px] text-center text-xs font-bold text-[#EAECEF]">
                  {monthLabel(month)}
                </span>
                <button
                  type="button"
                  aria-label="Next month"
                  onClick={() => setMonth(shiftMonthStr(month, 1))}
                  className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="mono flex items-center gap-2 text-[10px]">
                <span className="text-[#089981]">{calendar?.winning_days ?? 0}W</span>
                <span className="text-[#F23645]">{calendar?.losing_days ?? 0}L</span>
                <span className="text-[#848E9C]">{calendar?.total_trades ?? 0}t</span>
                {loadingCal && <span className="text-[#3B82F6]">…</span>}
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1 px-2.5 pt-2 text-center text-[10px] font-semibold uppercase text-[#848E9C]">
              {WEEKDAYS.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1 p-2.5">
              {cells.map((cell, idx) => {
                if (!cell) return <div key={`e-${idx}`} className="min-h-[60px]" />;
                const info = byDate.get(cell.date);
                const selected = cell.date === selectedDate;
                const active = Boolean(info && info.trade_count > 0);
                const bull = (info?.composite_return_pct ?? 0) >= 0;

                return (
                  <button
                    key={cell.date}
                    type="button"
                    onClick={() => setSelectedDate(cell.date)}
                    title={
                      info
                        ? info.by_currency
                            .map((c) => `${c.currency}: ${formatMoney(c.net_pnl, c.currency)}`)
                            .join(' | ')
                        : cell.date
                    }
                    className={`flex min-h-[60px] flex-col justify-between rounded border p-1 text-left transition ${
                      active
                        ? bull
                          ? 'border-[#089981]/30 bg-[#089981]/10'
                          : 'border-[#F23645]/30 bg-[#F23645]/10'
                        : info?.has_any_notes
                          ? 'border-[#3B82F6]/30 bg-[#3B82F6]/8'
                          : 'border-[#1E2433] bg-[#0B0E14]'
                    } ${selected ? 'ring-2 ring-[#3B82F6]' : 'hover:border-[#3B82F6]/60'}`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span className="mono text-[10px] font-semibold text-[#EAECEF]">
                        {cell.dayNum}
                      </span>
                      {info?.has_any_notes && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[#3B82F6]" />
                      )}
                    </div>
                    {active && info ? (
                      <div
                        className={`mono text-[10px] font-bold leading-none tabular-nums ${
                          bull ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {fmtCellValue(info)}
                      </div>
                    ) : (
                      <div />
                    )}
                    <div className="flex flex-wrap gap-0.5">
                      {info?.segments_traded.map((s) => (
                        <span
                          key={s.sub_segment}
                          className={`rounded px-0.5 text-[7px] font-bold ${
                            s.net_pnl >= 0
                              ? 'bg-[#089981]/25 text-[#089981]'
                              : 'bg-[#F23645]/25 text-[#F23645]'
                          }`}
                        >
                          {SUB_SEGMENT_META[s.sub_segment].short}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Global Top Mistake Tags */}
          <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
            <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-[#EAECEF]">
              Global Top Mistake Tags (All Segments)
            </div>
            {calendar && calendar.top_mistakes.length > 0 ? (
              <div className="space-y-1.5 text-xs">
                {calendar.top_mistakes.map(([tag, cnt, avgR]) => (
                  <div
                    key={tag}
                    className="flex items-center justify-between rounded bg-[#0B0E14] px-2.5 py-1.5"
                  >
                    <span className="font-semibold text-[#F23645]">{tag}</span>
                    <span className="mono text-[11px] text-[#848E9C] tabular-nums">
                      {cnt}× · avg {avgR.toFixed(2)}R
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-2 text-xs text-[#848E9C]">
                No mistake-tagged trades recorded in {month}.
              </div>
            )}
          </div>
        </div>

        {/* Right Pane: Integrated Day Inspector */}
        <div className="space-y-3 lg:col-span-7">
          <div className="rounded-md border border-[#1E2433] bg-[#12161F]">
            {/* Header */}
            <div className="flex h-12 items-center justify-between border-b border-[#1E2433] px-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Previous day"
                  onClick={() => setSelectedDate(shiftDateStr(selectedDate, -1))}
                  className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="mono text-sm font-bold text-[#EAECEF]">{selectedDate}</span>
                <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 text-[10px] text-[#22D3EE]">
                  {tzAbbr}
                </span>
                <button
                  type="button"
                  aria-label="Next day"
                  onClick={() => setSelectedDate(shiftDateStr(selectedDate, 1))}
                  className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              {loadingDay && <span className="mono text-[10px] text-[#3B82F6]">Loading...</span>}
            </div>

            {/* Multi-Currency Daily Scorecard Strip */}
            <div className="flex flex-wrap items-center gap-2 border-b border-[#1E2433] bg-[#0B0E14]/60 px-3 py-2 text-[11px]">
              {dayData?.by_currency.map((c) => (
                <span
                  key={c.currency}
                  className={`mono rounded border px-2 py-0.5 font-semibold tabular-nums ${
                    c.net_pnl >= 0
                      ? 'border-[#089981]/30 bg-[#089981]/10 text-[#089981]'
                      : 'border-[#F23645]/30 bg-[#F23645]/10 text-[#F23645]'
                  }`}
                >
                  {c.currency}: {formatMoney(c.net_pnl, c.currency)} ({c.return_pct >= 0 ? '+' : ''}
                  {c.return_pct.toFixed(2)}%)
                </span>
              ))}
              <span className="mono ml-auto text-[#848E9C] tabular-nums">
                {dayData?.total_trades ?? 0}t · WR {(dayData?.win_rate ?? 0).toFixed(0)}% ·{' '}
                {(dayData?.total_r ?? 0) >= 0 ? '+' : ''}
                {(dayData?.total_r ?? 0).toFixed(2)}R ·{' '}
                {(dayData?.avg_rating ?? 0) > 0 ? `${dayData?.avg_rating.toFixed(1)}★` : '—'}
              </span>
            </div>

            {/* Chronological Cross-Segment Trades */}
            <div className="space-y-2 p-3">
              <div className="text-[11px] font-bold uppercase tracking-wide text-[#EAECEF]">
                Unified Chronological Trades ({dayData?.trades.length ?? 0})
              </div>
              {dayData && dayData.trades.length > 0 ? (
                <div className="space-y-1.5">
                  {dayData.trades.map((t) => {
                    const meta = SUB_SEGMENT_META[t.sub_segment];
                    const isOpen = expandedTradeId === t.trade_id;
                    const tzDateDiff = t.segment_session_date !== selectedDate;
                    return (
                      <div
                        key={t.trade_id}
                        className="rounded border border-[#1E2433] bg-[#0B0E14]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                          <button
                            type="button"
                            onClick={() => setExpandedTradeId(isOpen ? null : t.trade_id)}
                            className="flex flex-1 flex-wrap items-center gap-2 text-left"
                          >
                            {isOpen ? (
                              <ChevronUp className="h-3.5 w-3.5 text-[#848E9C]" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-[#848E9C]" />
                            )}
                            <span className="mono text-[10px] text-[#848E9C]">
                              {formatTimeInTz(t.closed_at, timezone)}
                            </span>
                            <span
                              className="mono rounded px-1.5 py-0.5 text-[10px] font-bold"
                              style={{ backgroundColor: `${meta.color}22`, color: meta.color }}
                            >
                              {meta.short}
                            </span>
                            <span className="mono font-bold text-[#EAECEF]">{t.symbol}</span>
                            <span
                              className={`mono text-[10px] font-bold ${
                                t.direction === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                              }`}
                            >
                              {t.direction}
                            </span>
                            <span className="mono text-[10px] text-[#848E9C] tabular-nums">
                              {formatPrice(Number(t.entry_price))} → {formatPrice(Number(t.exit_price))}
                            </span>
                            {tzDateDiff && (
                              <span className="mono rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[9px] text-[#F59E0B]">
                                {meta.short} Date: {t.segment_session_date}
                              </span>
                            )}
                          </button>

                          <div className="flex items-center gap-2">
                            <span
                              className={`mono font-bold tabular-nums ${
                                t.native_net_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                              }`}
                            >
                              {formatMoney(t.native_net_pnl, t.currency)}
                            </span>
                            {t.execution_rating && (
                              <span className="mono inline-flex items-center gap-0.5 text-[10px] text-[#F59E0B]">
                                {t.execution_rating}
                                <Star className="h-2.5 w-2.5 fill-[#F59E0B]" />
                              </span>
                            )}
                            <Link
                              to={`/journal?mode=daily&date=${encodeURIComponent(t.segment_session_date)}`}
                              className="flex items-center gap-0.5 rounded border border-[#1E2433] bg-[#171C28] px-1.5 py-0.5 text-[10px] text-[#3B82F6] hover:border-[#3B82F6]"
                            >
                              Replay <ArrowRight className="h-2.5 w-2.5" />
                            </Link>
                          </div>
                        </div>

                        {isOpen && (
                          <div className="border-t border-[#1E2433] p-2">
                            <ExecutionTimeline
                              tradeId={t.trade_id}
                              accountId={t.account_id}
                              currency={t.currency}
                              timezone={timezone}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded border border-dashed border-[#1E2433] bg-[#0B0E14] py-4 text-center text-xs text-[#848E9C]">
                  No closed trades across selected segments on {selectedDate} ({tzAbbr}).
                </div>
              )}
            </div>
          </div>

          {/* Stacked Per-Segment Session Notes Accordion */}
          <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#EAECEF]">
              Canonical Per-Segment Session Logs ({dayData?.sessions.length ?? 0})
            </div>
            {dayData && dayData.sessions.length > 0 ? (
              dayData.sessions.map((s) => {
                const open = editingSeg === s.segment;
                return (
                  <div
                    key={`${s.account_id}-${s.segment}`}
                    className="rounded border border-[#1E2433] bg-[#0B0E14]"
                  >
                    <button
                      type="button"
                      onClick={() => setEditingSeg(open ? null : s.segment)}
                      className="flex w-full items-center justify-between px-3 py-2 text-xs hover:bg-[#171C28]"
                    >
                      <span className="flex items-center gap-2 font-bold text-[#EAECEF]">
                        {open ? (
                          <ChevronUp className="h-3.5 w-3.5 text-[#848E9C]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[#848E9C]" />
                        )}
                        {s.segment} Session Log
                        <span className="mono text-[10px] font-normal text-[#848E9C]">
                          ({s.market_tz})
                        </span>
                      </span>
                      <span className="mono text-[10px] text-[#3B82F6]">
                        {open ? 'Collapse' : 'Edit Canonical Note'}
                      </span>
                    </button>
                    {open && (
                      <div className="h-[460px] border-t border-[#1E2433] p-2">
                        <DailySessionEditor
                          date={selectedDate}
                          accountId={s.account_id}
                          segment={s.segment}
                          currency={s.segment === 'CRYPTO' ? 'USDT' : 'INR'}
                          timezone={timezone}
                          onDateChange={(d) => setSelectedDate(d)}
                          onSaved={() => setRefreshKey((k) => k + 1)}
                          onInspectTrade={() => {}}
                        />
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="text-xs text-[#848E9C]">
                No segment session notes written yet for {selectedDate}. Add notes in{' '}
                <Link
                  to={`/journal?mode=daily&date=${encodeURIComponent(selectedDate)}`}
                  className="text-[#3B82F6] hover:underline"
                >
                  /journal → Daily Session Log
                </Link>
                .
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
