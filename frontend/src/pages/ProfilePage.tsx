import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Award,
  BookOpen,
  ExternalLink,
  Flame,
  Globe,
  LayoutDashboard,
  RotateCcw,
  Settings,
  ShieldCheck,
  Star,
  Wallet,
} from 'lucide-react';
import { api } from '../api/client';
import { FxMacroTab } from '../components/profile/FxMacroTab';
import { IntegratedJournalTab } from '../components/profile/IntegratedJournalTab';
import { ProfileOverviewTab } from '../components/profile/ProfileOverviewTab';
import { useAuthStore } from '../stores/useAuthStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import { usePreferencesStore } from '../stores/usePreferencesStore';
import type { ProfileOverviewResponse, ReportingBasis } from '../types/profile';
import { formatMoney } from '../utils/format';
import { formatDateInTz, formatTzAbbr } from '../utils/timezone';

type ProfileTab = 'overview' | 'journal' | 'fx' | 'discipline' | 'tearsheets' | 'accounts';

function initialsFromIdentity(displayName?: string | null, email?: string | null): string {
  const src = displayName?.trim() || email?.split('@')[0] || 'ER';
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export function ProfilePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isGuestMode } = useAuthStore();
  const { accounts, activeAccountId, refreshAccountState } = useMarketStore();
  const { timezone_mode, timezone_override, reporting_currency, hydrate: hydratePrefs } =
    usePreferencesStore();
  const pushToast = useToastStore((s) => s.push);

  const isAuthenticated = Boolean(user && !isGuestMode);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  const [mode, setMode] = useState<'LIVE_PAPER' | 'REPLAY_SANDBOX'>(
    activeAccount?.mode === 'REPLAY_SANDBOX' ? 'REPLAY_SANDBOX' : 'LIVE_PAPER'
  );
  const [basis, setBasis] = useState<ReportingBasis>('NORMALIZED');
  const [range, setRange] = useState<'7D' | '30D' | '90D' | 'ALL'>('30D');
  const [overview, setOverview] = useState<ProfileOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const tabParam = searchParams.get('tab') as ProfileTab | null;
  const activeTab: ProfileTab =
    tabParam &&
    ['overview', 'journal', 'fx', 'discipline', 'tearsheets', 'accounts'].includes(tabParam)
      ? tabParam
      : 'overview';

  const setTab = (next: ProfileTab) => {
    const p = new URLSearchParams(searchParams);
    p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  useEffect(() => {
    void hydratePrefs(isAuthenticated);
  }, [hydratePrefs, isAuthenticated]);

  const calendarTz = useMemo(
    () => (timezone_mode === 'MANUAL_OVERRIDE' && timezone_override ? timezone_override : 'Asia/Kolkata'),
    [timezone_mode, timezone_override]
  );

  const todayStr = useMemo(() => formatDateInTz(new Date(), calendarTz), [calendarTz]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getProfileOverview({
        mode,
        range,
        reportingCurrency: basis === 'USD' ? 'USD' : 'INR',
      })
      .then((res) => {
        if (!cancelled) {
          setOverview(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, range, basis, refreshKey]);

  const tabs: Array<{ id: ProfileTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'journal', label: 'Integrated Journal', icon: BookOpen },
    { id: 'fx', label: 'FX & Macro', icon: Globe },
    { id: 'discipline', label: 'Discipline & Challenges', icon: Award },
    { id: 'tearsheets', label: 'Verified Tearsheets', icon: ShieldCheck },
    { id: 'accounts', label: 'Accounts & Capital', icon: Wallet },
  ];

  const identity = overview?.identity;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14] text-[#EAECEF]">
      {/* Identity Banner & Global Context Controls */}
      <div className="shrink-0 border-b border-[#1E2433] bg-[#12161F] px-4 py-3">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="mono flex h-12 w-12 items-center justify-center rounded-md border border-[#3B82F6]/40 bg-[#171C28] text-base font-bold text-[#EAECEF]">
              {initialsFromIdentity(identity?.display_name, identity?.email ?? user?.email)}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-sm font-bold text-[#EAECEF]">
                  {identity?.display_name || identity?.email?.split('@')[0] || 'Erandil Trader'}
                </h1>
                {identity?.handle && (
                  <span className="mono text-xs text-[#3B82F6]">@{identity.handle}</span>
                )}
                <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 text-[10px] font-semibold text-[#22D3EE]">
                  Cross-Segment View · {formatTzAbbr(calendarTz)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#848E9C]">
                <span>{identity?.email ?? 'Guest Paper Session'}</span>
                <span>·</span>
                <span className="mono">
                  {overview?.active_challenges_count ?? 0} Active Challenges
                </span>
                {identity?.handle && (
                  <Link
                    to={`/u/${identity.handle}/EQUITY_IN`}
                    className="inline-flex items-center gap-0.5 text-[#089981] hover:underline"
                  >
                    Public Profile <ExternalLink className="h-2.5 w-2.5" />
                  </Link>
                )}
              </div>
            </div>
          </div>

          {/* 4 Headline Badges */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5">
              <div className="text-[9px] uppercase text-[#848E9C]">Discipline</div>
              <div className="mono text-xs font-bold text-[#089981] tabular-nums">
                {(overview?.global_discipline_score ?? 0).toFixed(0)} / 100
              </div>
            </div>
            <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5">
              <div className="text-[9px] uppercase text-[#848E9C]">Win Rate</div>
              <div className="mono text-xs font-bold text-[#EAECEF] tabular-nums">
                {(overview?.cross_segment_win_rate ?? 0).toFixed(1)}%
              </div>
            </div>
            <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5">
              <div className="text-[9px] uppercase text-[#848E9C]">Avg Rating</div>
              <div className="mono flex items-center gap-0.5 text-xs font-bold text-[#F59E0B] tabular-nums">
                {(overview?.avg_execution_rating ?? 0) > 0
                  ? overview?.avg_execution_rating.toFixed(1)
                  : '—'}
                <Star className="h-2.5 w-2.5 fill-[#F59E0B]" />
              </div>
            </div>
            <div className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5">
              <div className="text-[9px] uppercase text-[#848E9C]">Streak</div>
              <div className="mono flex items-center gap-0.5 text-xs font-bold text-[#EAECEF] tabular-nums">
                <Flame className="h-3 w-3 text-[#F59E0B]" />
                {overview?.active_streak_days ?? 0}d
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Tab Bar + Mode / Reporting Basis Controls */}
      <div className="shrink-0 border-b border-[#1E2433] bg-[#0F131C] px-4">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-2 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-testid={`profile-tab-${id}`}
                onClick={() => setTab(id)}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-semibold transition ${
                  activeTab === id
                    ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {/* Mode Switch */}
            <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
              {(['LIVE_PAPER', 'REPLAY_SANDBOX'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`rounded px-2 py-0.5 ${
                    mode === m
                      ? m === 'REPLAY_SANDBOX'
                        ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                        : 'bg-[#3B82F6]/20 text-[#3B82F6]'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {m === 'REPLAY_SANDBOX' ? 'REPLAY' : 'LIVE_PAPER'}
                </button>
              ))}
            </div>

            {activeTab === 'overview' && (
              <>
                <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
                  {(['7D', '30D', '90D', 'ALL'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRange(r)}
                      className={`mono rounded px-1.5 py-0.5 ${
                        range === r
                          ? 'bg-[#171C28] text-[#EAECEF]'
                          : 'text-[#848E9C] hover:text-[#EAECEF]'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>

                <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
                  {(
                    [
                      ['NORMALIZED', '% / R'],
                      ['INR', 'Est. INR'],
                      ['USD', 'Est. USD'],
                    ] as Array<[ReportingBasis, string]>
                  ).map(([b, lbl]) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBasis(b)}
                      className={`rounded px-2 py-0.5 ${
                        basis === b
                          ? 'bg-[#22D3EE]/15 text-[#22D3EE]'
                          : 'text-[#848E9C] hover:text-[#EAECEF]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Workspace Content */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-[1680px]">
          {loading && !overview ? (
            <div className="py-12 text-center text-xs text-[#848E9C]">
              Loading cross-segment profile dashboard...
            </div>
          ) : activeTab === 'overview' && overview ? (
            <ProfileOverviewTab data={overview} basis={basis} timezone={calendarTz} />
          ) : activeTab === 'journal' ? (
            <IntegratedJournalTab mode={mode} timezone={calendarTz} initialDate={todayStr} />
          ) : activeTab === 'fx' ? (
            <FxMacroTab baseline={reporting_currency} mode={mode} />
          ) : activeTab === 'discipline' ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-[#F59E0B]" />
                  <h2 className="text-sm font-bold">Prop &amp; Habit Challenges</h2>
                </div>
                <p className="text-xs text-[#848E9C]">
                  Active prop evaluations: <strong className="mono text-[#EAECEF]">{overview?.active_challenges_count ?? 0}</strong>.
                  Global discipline score: <strong className="mono text-[#089981]">{(overview?.global_discipline_score ?? 0).toFixed(0)}/100</strong>.
                </p>
                <Link
                  to="/alerts"
                  className="inline-flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2563EB]"
                >
                  Open Alerts &amp; Challenges
                </Link>
              </div>
              <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-[#22D3EE]" />
                  <h2 className="text-sm font-bold">AI Coaching Reports Vault</h2>
                </div>
                <p className="text-xs text-[#848E9C]">
                  View daily EOD reviews and weekly behavioral diagnostics generated across Equity IN, Equity US, F&amp;O IN, and Crypto.
                </p>
                <Link
                  to="/journal?mode=daily"
                  className="inline-flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#171C28] px-3 py-1.5 text-xs font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
                >
                  Open Journal &amp; Copilot
                </Link>
              </div>
            </div>
          ) : activeTab === 'tearsheets' ? (
            <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#089981]" />
                  <h2 className="text-sm font-bold">Verified Public Tearsheets</h2>
                </div>
                {identity?.handle && (
                  <span className="mono rounded bg-[#089981]/15 px-2 py-0.5 text-[11px] font-semibold text-[#089981]">
                    @{identity.handle}
                  </span>
                )}
              </div>
              {identity?.handle ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  {(['EQUITY_IN', 'FNO_IN', 'EQUITY_US', 'CRYPTO'] as const).map((seg) => (
                    <Link
                      key={seg}
                      to={`/u/${identity.handle}/${seg}`}
                      className="rounded border border-[#1E2433] bg-[#0B0E14] p-3 hover:border-[#3B82F6]"
                    >
                      <div className="flex items-center justify-between text-xs font-bold text-[#EAECEF]">
                        <span>{seg}</span>
                        <ExternalLink className="h-3 w-3 text-[#3B82F6]" />
                      </div>
                      <div className="mono mt-1 text-[10px] text-[#848E9C]">
                        /u/{identity.handle}/{seg}
                      </div>
                    </Link>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[#848E9C]">
                  No public handle configured yet. Publish a verified tearsheet from your Portfolio or sign in to create a handle.
                </div>
              )}
            </div>
          ) : (
            /* Accounts & Capital */
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold">All Provisioned Virtual Accounts ({overview?.all_accounts.length ?? 0})</h2>
                <Link
                  to="/settings"
                  className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#171C28] px-3 py-1 text-xs font-semibold text-[#EAECEF] hover:border-[#3B82F6]"
                >
                  <Settings className="h-3.5 w-3.5" />
                  Timezone &amp; Security Settings
                </Link>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {(overview?.all_accounts ?? []).map((acc) => (
                  <div
                    key={acc.id}
                    className="rounded-md border border-[#1E2433] bg-[#12161F] p-4 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#EAECEF]">
                        {acc.mode} · {acc.currency}
                      </span>
                      <span
                        className={`mono rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          acc.return_pct >= 0
                            ? 'bg-[#089981]/15 text-[#089981]'
                            : 'bg-[#F23645]/15 text-[#F23645]'
                        }`}
                      >
                        {acc.return_pct >= 0 ? '+' : ''}
                        {acc.return_pct.toFixed(2)}%
                      </span>
                    </div>
                    <div className="mono text-lg font-bold tabular-nums text-[#EAECEF]">
                      {formatMoney(acc.equity, acc.currency)}
                    </div>
                    <div className="mono flex justify-between text-[11px] text-[#848E9C] tabular-nums">
                      <span>Avail: {formatMoney(acc.available_cash, acc.currency, 0)}</span>
                      <span>Margin: {formatMoney(acc.blocked_margin, acc.currency, 0)}</span>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#1E2433] pt-2">
                      <span className="mono text-[10px] text-[#848E9C]">
                        {acc.closed_trades} closed trades
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.resetAccount(acc.id);
                            await refreshAccountState();
                            setRefreshKey((k) => k + 1);
                            pushToast({ title: `${acc.mode} · ${acc.currency} Reset`, tone: 'info' });
                          } catch (err) {
                            pushToast({
                              title: 'Reset Failed',
                              detail: err instanceof Error ? err.message : 'Error',
                              tone: 'bear',
                            });
                          }
                        }}
                        className="flex items-center gap-1 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2 py-0.5 text-[10px] font-semibold text-[#F59E0B] hover:bg-[#F59E0B]/20"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
