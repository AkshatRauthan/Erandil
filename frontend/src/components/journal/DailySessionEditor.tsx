import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Save,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  DailyScores,
  DailySessionRecord,
  JournalDayResponse,
} from '../../types/dailyJournal';
import { formatMoney, formatPrice } from '../../utils/format';
import { formatTimeInTz, formatTzAbbr, shiftDateStr } from '../../utils/timezone';
import { DailyScorecard } from './DailyScorecard';
import { ExecutionTimeline } from './ExecutionTimeline';

interface DailySessionEditorProps {
  date: string;
  accountId: string;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  currency: string;
  timezone: string;
  onDateChange: (nextDate: string) => void;
  onSaved: () => void;
  onInspectTrade: (tradeId: string) => void;
}

const SCORE_FIELDS: Array<{ key: keyof DailyScores; label: string }> = [
  { key: 'discipline', label: 'Discipline' },
  { key: 'risk_management', label: 'Risk Mgmt' },
  { key: 'execution', label: 'Execution' },
  { key: 'emotional_control', label: 'Emotional Control' },
];

export function DailySessionEditor({
  date,
  accountId,
  segment,
  currency,
  timezone,
  onDateChange,
  onSaved,
  onInspectTrade,
}: DailySessionEditorProps) {
  const [dayData, setDayData] = useState<JournalDayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [preNotes, setPreNotes] = useState('');
  const [postNotes, setPostNotes] = useState('');
  const [rules, setRules] = useState<string[]>(['', '', '']);
  const [scores, setScores] = useState<DailyScores>({});
  const [version, setVersion] = useState<number>(0);
  const [marketTz, setMarketTz] = useState<string>(timezone);
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [conflictSession, setConflictSession] = useState<DailySessionRecord | null>(null);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const activeDateRef = useRef<string>(date);

  const hydrateFromRecord = useCallback((rec: DailySessionRecord) => {
    setPreNotes(rec.pre_market_notes ?? '');
    setPostNotes(rec.post_market_notes ?? '');
    const padded = [...(rec.rules_for_tomorrow ?? [])].slice(0, 3);
    while (padded.length < 3) padded.push('');
    setRules(padded);
    setScores(rec.scores_json ?? {});
    setVersion(rec.version ?? 0);
    setMarketTz(rec.market_tz || timezone);
    setConflictSession(null);
    setSaveState('idle');
  }, [timezone]);

  useEffect(() => {
    activeDateRef.current = date;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    let cancelled = false;
    setLoading(true);
    setExpandedTradeId(null);
    setConflictSession(null);

    api
      .getJournalDay({ date, accountId, segment, tz: timezone })
      .then((res) => {
        if (cancelled) return;
        setDayData(res);
        hydrateFromRecord(res.session);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [date, accountId, segment, timezone, hydrateFromRecord]);

  const persistNow = useCallback(
    async (
      targetDate: string,
      payload: {
        pre: string;
        post: string;
        rules: string[];
        scores: DailyScores;
        expectedVersion: number;
        marketTz: string;
      },
      force = false
    ) => {
      setSaveState('saving');
      try {
        const res = await api.putJournalDay(targetDate, {
          account_id: accountId,
          segment,
          market_tz: payload.marketTz,
          pre_market_notes: payload.pre,
          post_market_notes: payload.post,
          rules_for_tomorrow: payload.rules.map((r) => r.trim()).filter(Boolean).slice(0, 3),
          scores_json: payload.scores,
          expected_version: payload.expectedVersion,
          force,
        });
        if (activeDateRef.current !== targetDate) return;
        if (!res.ok && res.conflict) {
          setConflictSession(res.server_session);
          setSaveState('error');
          return;
        }
        if (res.ok) {
          setVersion(res.session.version);
          setMarketTz(res.session.market_tz);
          setConflictSession(null);
          setSaveState('saved');
          setSavedAt(formatTimeInTz(new Date(), timezone));
          onSaved();
        }
      } catch {
        if (activeDateRef.current === targetDate) setSaveState('error');
      }
    },
    [accountId, segment, timezone, onSaved]
  );

  const scheduleSave = useCallback(
    (next: { pre: string; post: string; rules: string[]; scores: DailyScores }) => {
      setSaveState('dirty');
      if (timerRef.current) window.clearTimeout(timerRef.current);
      const snapDate = date;
      const snapVersion = version;
      const snapTz = marketTz;
      timerRef.current = window.setTimeout(() => {
        void persistNow(snapDate, {
          ...next,
          expectedVersion: snapVersion,
          marketTz: snapTz,
        });
      }, 900);
    },
    [date, version, marketTz, persistNow]
  );

  // Alt + Left / Right keyboard date navigation (guarded against inputs/textareas)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onDateChange(shiftDateStr(date, -1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onDateChange(shiftDateStr(date, 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [date, onDateChange]);

  const handleCopyRulesToNextDay = async () => {
    const clean = rules.map((r) => r.trim()).filter(Boolean).slice(0, 3);
    if (clean.length === 0) return;
    const nextDate = shiftDateStr(date, 1);
    try {
      const nextDay = await api.getJournalDay({
        date: nextDate,
        accountId,
        segment,
        tz: timezone,
      });
      const bulletBlock = clean.map((r, i) => `${i + 1}. ${r}`).join('\n');
      const existingPre = nextDay.session.pre_market_notes?.trim();
      const mergedPre = existingPre
        ? `${existingPre}\n\nCarried Rules:\n${bulletBlock}`
        : `Focus Rules (from ${date}):\n${bulletBlock}`;
      await api.putJournalDay(nextDate, {
        account_id: accountId,
        segment,
        market_tz: nextDay.session.market_tz || timezone,
        pre_market_notes: mergedPre,
        post_market_notes: nextDay.session.post_market_notes || '',
        rules_for_tomorrow: nextDay.session.rules_for_tomorrow || [],
        scores_json: nextDay.session.scores_json || {},
        expected_version: nextDay.session.version,
      });
      onDateChange(nextDate);
    } catch {
      setSaveState('error');
    }
  };

  const tzMismatch = Boolean(dayData?.session.id && marketTz !== timezone);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center rounded-md border border-[#1E2433] bg-[#12161F] text-xs text-[#848E9C]">
        Loading session {date}...
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-md border border-[#1E2433] bg-[#12161F]">
      {/* Sticky Header (48px) */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#1E2433] px-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous day"
            onClick={() => onDateChange(shiftDateStr(date, -1))}
            className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span className="mono text-sm font-bold text-[#EAECEF]" data-testid="daily-session-date">
            {date}
          </span>
          <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 text-[10px] text-[#22D3EE]">
            {formatTzAbbr(timezone)}
          </span>
          <button
            type="button"
            aria-label="Next day"
            onClick={() => onDateChange(shiftDateStr(date, 1))}
            className="rounded border border-[#1E2433] bg-[#171C28] p-1 text-[#848E9C] hover:text-[#EAECEF]"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <span className="hidden text-[10px] text-[#848E9C] lg:inline">
            Alt+←/→
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="mono text-[10px] text-[#848E9C]">
            {saveState === 'saving'
              ? 'Saving...'
              : saveState === 'dirty'
                ? 'Unsaved edits'
                : saveState === 'error'
                  ? 'Save conflict / error'
                  : savedAt
                    ? `Saved · ${savedAt}`
                    : `v${version}`}
          </span>
          <button
            type="button"
            data-testid="daily-save-btn"
            onClick={() => {
              if (timerRef.current) window.clearTimeout(timerRef.current);
              void persistNow(date, {
                pre: preNotes,
                post: postNotes,
                rules,
                scores,
                expectedVersion: version,
                marketTz,
              });
            }}
            className="flex items-center gap-1 rounded bg-[#3B82F6] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#2563EB]"
          >
            <Save className="h-3 w-3" />
            Save
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {/* TZ Mismatch Notice */}
        {tzMismatch && (
          <div className="flex items-center gap-2 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-1.5 text-[11px] text-[#F59E0B]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              Notes logged in <strong>{formatTzAbbr(marketTz)}</strong> ({marketTz}) · Viewing metrics
              in <strong>{formatTzAbbr(timezone)}</strong> ({timezone})
            </span>
          </div>
        )}

        {/* 409 Optimistic Concurrency Conflict Banner */}
        {conflictSession && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#F23645]/40 bg-[#F23645]/10 px-3 py-2 text-xs text-[#EAECEF]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[#F23645]" />
              <span>
                This session was updated in another tab (server v{conflictSession.version}).
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => hydrateFromRecord(conflictSession)}
                className="rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-[11px] font-semibold hover:border-[#3B82F6]"
              >
                Load Latest
              </button>
              <button
                type="button"
                onClick={() =>
                  void persistNow(
                    date,
                    {
                      pre: preNotes,
                      post: postNotes,
                      rules,
                      scores,
                      expectedVersion: conflictSession.version,
                      marketTz,
                    },
                    true
                  )
                }
                className="rounded bg-[#F23645] px-2.5 py-1 text-[11px] font-semibold text-white"
              >
                Overwrite
              </button>
            </div>
          </div>
        )}

        {/* Linked EOD Coaching Report */}
        {dayData?.linked_report && (
          <div className="rounded-md border border-[#3B82F6]/30 bg-[#3B82F6]/5 p-3">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-[#3B82F6]">
              <Bot className="h-3.5 w-3.5" />
              <span>Linked {dayData.linked_report.report_type} Report</span>
              <span className="mono ml-auto text-[10px] font-normal text-[#848E9C]">
                {dayData.linked_report.segment}
              </span>
            </div>
            <p className="line-clamp-3 whitespace-pre-wrap text-xs text-[#EAECEF]/85">
              {dayData.linked_report.markdown_body}
            </p>
          </div>
        )}

        {/* Scorecard + Intraday Equity Curve */}
        {dayData && (
          <DailyScorecard
            kpis={dayData.kpis}
            curve={dayData.intraday_curve}
            currency={currency}
            timezone={timezone}
          />
        )}

        {/* Pre-Market Plan */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="pre-market-notes"
              className="text-[11px] font-bold uppercase tracking-wide text-[#3B82F6]"
            >
              Pre-Market Game Plan
            </label>
            <span className="text-[10px] text-[#848E9C]">Bias, key levels, setups to watch</span>
          </div>
          <textarea
            id="pre-market-notes"
            data-testid="pre-market-notes"
            rows={3}
            value={preNotes}
            onChange={(e) => {
              const v = e.target.value;
              setPreNotes(v);
              scheduleSave({ pre: v, post: postNotes, rules, scores });
            }}
            placeholder="Write today's thesis, key support/resistance levels, and A+ setups..."
            className="w-full rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
          />
        </div>

        {/* Day's Trades + Expandable Execution Timeline */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-[#EAECEF]">
            <span>Session Trades ({dayData?.trades.length ?? 0})</span>
            <span className="text-[10px] font-normal text-[#848E9C]">
              Click row to expand fill timeline
            </span>
          </div>

          {dayData && dayData.trades.length > 0 ? (
            <div className="space-y-1.5">
              {dayData.trades.map((t) => {
                const pnl = Number(t.net_pnl);
                const isOpen = expandedTradeId === t.trade_id;
                return (
                  <div
                    key={t.trade_id}
                    className="rounded border border-[#1E2433] bg-[#0B0E14]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTradeId(isOpen ? null : t.trade_id)
                        }
                        className="flex flex-1 items-center gap-2 text-left"
                      >
                        {isOpen ? (
                          <ChevronUp className="h-3.5 w-3.5 text-[#848E9C]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[#848E9C]" />
                        )}
                        <span className="mono font-bold text-[#EAECEF]">{t.symbol}</span>
                        <span
                          className={`mono rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            t.direction === 'LONG'
                              ? 'bg-[#089981]/15 text-[#089981]'
                              : 'bg-[#F23645]/15 text-[#F23645]'
                          }`}
                        >
                          {t.direction}
                        </span>
                        {t.is_overnight_open && (
                          <span className="mono rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#F59E0B]">
                            Overnight Open (PnL on Close Day)
                          </span>
                        )}
                        <span className="mono text-[10px] text-[#848E9C] tabular-nums">
                          {formatPrice(Number(t.entry_price))} → {formatPrice(Number(t.exit_price))}
                        </span>
                      </button>

                      <div className="flex items-center gap-3">
                        <span
                          className={`mono font-bold tabular-nums ${
                            t.is_overnight_open
                              ? 'text-[#848E9C]'
                              : pnl >= 0
                                ? 'text-[#089981]'
                                : 'text-[#F23645]'
                          }`}
                        >
                          {t.is_overnight_open ? '—' : formatMoney(pnl, currency)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onInspectTrade(t.trade_id)}
                          className="flex items-center gap-0.5 rounded border border-[#1E2433] bg-[#171C28] px-2 py-0.5 text-[10px] font-semibold text-[#3B82F6] hover:border-[#3B82F6]"
                        >
                          Inspect <ArrowRight className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="border-t border-[#1E2433] p-2">
                        <ExecutionTimeline
                          tradeId={t.trade_id}
                          accountId={accountId}
                          currency={currency}
                          timezone={timezone}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded border border-dashed border-[#1E2433] bg-[#0B0E14] px-3 py-4 text-center text-xs text-[#848E9C]">
              Zero closed or opened trades in {segment} on {date} ({formatTzAbbr(timezone)}).
            </div>
          )}
        </div>

        {/* Post-Market Review & 4x /10 Progress Scorecard */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="space-y-1.5 lg:col-span-7">
            <label
              htmlFor="post-market-notes"
              className="text-[11px] font-bold uppercase tracking-wide text-[#089981]"
            >
              Post-Market Review &amp; Lessons
            </label>
            <textarea
              id="post-market-notes"
              data-testid="post-market-notes"
              rows={5}
              value={postNotes}
              onChange={(e) => {
                const v = e.target.value;
                setPostNotes(v);
                scheduleSave({ pre: preNotes, post: v, rules, scores });
              }}
              placeholder="What went well? Where did you break rules or hesitate? Key lesson from today..."
              className="w-full rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-xs text-[#EAECEF] outline-none focus:border-[#089981]"
            />
          </div>

          <div className="space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-3 lg:col-span-5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#EAECEF]">
              Daily Execution Scorecard (/10)
            </div>
            {SCORE_FIELDS.map(({ key, label }) => {
              const val = scores[key] ?? 0;
              return (
                <div key={key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#848E9C]">{label}</span>
                    <span className="mono font-bold tabular-nums text-[#EAECEF]">
                      {val > 0 ? `${val} / 10` : '—'}
                    </span>
                  </div>
                  <div className="grid grid-cols-10 gap-0.5">
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => {
                          const nextScores = { ...scores, [key]: n };
                          setScores(nextScores);
                          scheduleSave({
                            pre: preNotes,
                            post: postNotes,
                            rules,
                            scores: nextScores,
                          });
                        }}
                        className={`mono h-5 rounded text-[9px] font-semibold transition ${
                          val >= n && val > 0
                            ? n >= 8
                              ? 'bg-[#089981] text-white'
                              : n >= 5
                                ? 'bg-[#F59E0B] text-[#0B0E14]'
                                : 'bg-[#F23645] text-white'
                            : 'bg-[#171C28] text-[#848E9C] hover:bg-[#1E2433]'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3 Rules for Tomorrow */}
        <div className="space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wide text-[#F59E0B]">
              3 Rules for Tomorrow
            </span>
            <button
              type="button"
              onClick={() => void handleCopyRulesToNextDay()}
              className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#171C28] px-2 py-0.5 text-[10px] font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
            >
              <Copy className="h-3 w-3" />
              Copy to Next Day
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <input
                key={idx}
                type="text"
                value={rules[idx] ?? ''}
                onChange={(e) => {
                  const nextRules = [...rules];
                  nextRules[idx] = e.target.value;
                  setRules(nextRules);
                  scheduleSave({
                    pre: preNotes,
                    post: postNotes,
                    rules: nextRules,
                    scores,
                  });
                }}
                placeholder={`Rule #${idx + 1}...`}
                className="rounded border border-[#1E2433] bg-[#12161F] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#F59E0B]"
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
