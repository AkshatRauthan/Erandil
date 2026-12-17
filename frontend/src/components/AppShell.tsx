import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  CandlestickChart,
  Check,
  ChevronDown,
  FlaskConical,
  History,
  LayoutGrid,
  ListOrdered,
  LogOut,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ErandilLogo } from './ErandilLogo';
import { AlertToastStack } from './AlertToastStack';
import { SystemTelemetryBar } from './SystemTelemetryBar';
import { useAuthStore } from '../stores/useAuthStore';
import { useAlertStore } from '../stores/useAlertStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import { formatMoney, formatPrice } from '../utils/format';
import {
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../utils/segment';
import { GlobalSearchModal } from './GlobalSearchModal';

const NAV_CLUSTERS = [
  [
    { to: '/', label: 'Terminal', icon: CandlestickChart },
    { to: '/scalper', label: 'Scalper Split', icon: LayoutGrid },
    { to: '/markets', label: 'Markets', icon: Activity },
    { to: '/replay', label: 'Market Replay', icon: History },
  ],
  [
    { to: '/backtest', label: 'Strategy Backtester', icon: FlaskConical },
    { to: '/screener', label: 'Watchlist & Screener', icon: Search },
    { to: '/alerts', label: 'Alerts & Challenges', icon: Bell, badge: true },
  ],
  [
    { to: '/journal', label: 'Trade Journal', icon: BookOpen },
    { to: '/portfolio', label: 'Portfolio', icon: BarChart3 },
    { to: '/orders', label: 'Orders & Ledger', icon: ListOrdered },
    { to: '/settings', label: 'Settings & Feeds', icon: Settings },
  ],
];

export function AppShell() {
  const { user, logout } = useAuthStore();
  const {
    instruments,
    ticks,
    prevCloseById,
    accounts,
    activeAccountId,
    setActiveAccountId,
    setSelectedSymbolId,
    marketSegment,
    setMarketSegment,
    wsConnected,
  } = useMarketStore();
  const { toasts, dismiss } = useToastStore();
  const { unreadCount, setAlerts } = useAlertStore();
  const [searchOpen, setSearchOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [segmentMenuOpen, setSegmentMenuOpen] = useState(false);
  const [rmsLock, setRmsLock] = useState<{
    is_locked: boolean;
    reason: string | null;
    unlocks_at: string | null;
  } | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const segmentMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const segKey =
      marketSegment === 'FNO'
        ? 'FNO_IN'
        : marketSegment === 'CRYPTO'
          ? 'CRYPTO'
          : 'EQUITY_IN';
    let cancelled = false;
    const poll = () => {
      api
        .fetchRmsStatus(segKey)
        .then((res) => {
          if (!cancelled) setRmsLock(res);
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [marketSegment]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
        setSegmentMenuOpen(false);
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
      if (segmentMenuRef.current && !segmentMenuRef.current.contains(e.target as Node)) {
        setSegmentMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClickOutside);
    };
  }, []);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  useEffect(() => {
    if (!activeAccount?.id) return;
    api
      .listAlerts(activeAccount.id)
      .then(setAlerts)
      .catch(() => {});
  }, [activeAccount?.id, setAlerts]);

  const PREFERRED_HEADER_KEYS: Record<MarketSegment, string[]> = {
    EQUITY: ['NSE:NIFTY50', 'NSE:BANKNIFTY', 'BSE:SENSEX', 'NASDAQ:QQQ'],
    FNO: ['NFO:NIFTY_FUT', 'NFO:BANKNIFTY_FUT', 'NFO:FINNIFTY_FUT', 'NSE:NIFTY50'],
    CRYPTO: ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'BINANCE:SOLUSDT'],
  };

  const preferredKeys = PREFERRED_HEADER_KEYS[marketSegment];
  const pickedHeaderInstruments = preferredKeys
    .map((k) => instruments.find((i) => i.instrument_key === k))
    .filter((i): i is (typeof instruments)[number] => Boolean(i));

  const tickerItems = pickedHeaderInstruments.map((inst) => {
    const tick = ticks[inst.symbol_id];
    const ltp = tick ? Number(tick.ltp) : null;
    const prev = prevCloseById[inst.symbol_id];
    const chgPct = ltp !== null && prev ? ((ltp - prev) / prev) * 100 : 0;
    return { inst, ltp, chgPct };
  });

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#0B0E14] text-[#EAECEF]">
      {/* Top 48px Global Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#1E2433] bg-[#12161F] px-3">
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
          <div className="flex shrink-0 items-center gap-2">
            <ErandilLogo className="h-7 w-7 shrink-0" />
            <span className="text-sm font-bold tracking-wider text-[#EAECEF]">ERANDIL</span>
          </div>

          <div className="hidden xl:flex min-w-0 items-center gap-2 overflow-hidden border-l border-[#1E2433] pl-3">
            {tickerItems.map(({ inst, ltp, chgPct }) => {
              const positive = chgPct >= 0;
              return (
                <button
                  key={inst.symbol_id}
                  type="button"
                  onClick={() => setSelectedSymbolId(inst.symbol_id)}
                  className="flex shrink-0 items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs hover:border-[#2C354B] transition-colors"
                >
                  <span className="font-semibold text-[#848E9C]">
                    {inst.instrument_key === 'NASDAQ:QQQ'
                      ? 'NASDAQ (QQQ)'
                      : inst.instrument_key.split(':')[1]}
                  </span>
                  <span className="mono font-semibold text-[#EAECEF]">
                    {ltp !== null ? formatPrice(ltp) : '—'}
                  </span>
                  <span
                    className={`mono text-[11px] font-medium ${
                      positive ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {positive ? '+' : ''}
                    {chgPct.toFixed(2)}%
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Global Symbol Search (Ctrl+K) */}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            title="Global Symbol Search (Ctrl+K)"
            className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#848E9C] hover:border-[#3B82F6]/50 hover:text-[#EAECEF] transition-colors"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Search</span>
            <kbd className="hidden lg:inline rounded bg-[#171C28] px-1 text-[10px] text-[#848E9C]">
              Ctrl+K
            </kbd>
          </button>

          {/* Account Mode Dropdown */}
          {accounts.length > 0 && (
            <div ref={accountMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen((v) => !v);
                  setSegmentMenuOpen(false);
                }}
                aria-label="Trading Account"
                className="flex h-7 items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 text-xs font-medium text-[#EAECEF] hover:border-[#2C354B] transition-colors"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    activeAccount?.mode === 'REPLAY_SANDBOX' ? 'bg-[#F59E0B]' : 'bg-[#3B82F6]'
                  }`}
                />
                <span className="whitespace-nowrap">
                  {activeAccount?.mode} · {activeAccount?.currency}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-[#848E9C]" />
              </button>

              {accountMenuOpen && (
                <div className="absolute right-0 top-9 z-50 w-56 overflow-hidden rounded-md border border-[#2C354B] bg-[#12161F] py-1 shadow-2xl">
                  {accounts.map((acc) => {
                    const selected = acc.id === activeAccount?.id;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => {
                          setActiveAccountId(acc.id);
                          setAccountMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs transition-colors ${
                          selected
                            ? 'bg-[#171C28] text-[#EAECEF] font-semibold'
                            : 'text-[#848E9C] hover:bg-[#171C28]/70 hover:text-[#EAECEF]'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              acc.mode === 'REPLAY_SANDBOX' ? 'bg-[#F59E0B]' : 'bg-[#3B82F6]'
                            }`}
                          />
                          <span>
                            {acc.mode} · {acc.currency}
                          </span>
                        </span>
                        {selected && <Check className="h-3.5 w-3.5 text-[#3B82F6]" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Available Cash */}
          {activeAccount && (
            <div className="hidden md:flex h-7 items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 text-xs">
              <span className="text-[#848E9C]">Avail</span>
              <span className="mono font-semibold text-[#EAECEF]">
                {formatMoney(activeAccount.available_cash, activeAccount.currency)}
              </span>
            </div>
          )}

          {/* Market Segment Dropdown (Equity / Futures & Options / Crypto) */}
          <div ref={segmentMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setSegmentMenuOpen((v) => !v);
                setAccountMenuOpen(false);
              }}
              aria-label="Market Segment"
              className="flex h-7 items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 text-xs font-semibold text-[#EAECEF] hover:border-[#2C354B] transition-colors"
            >
              <span
                title={wsConnected ? 'Feed Connected' : 'Feed Offline'}
                className={`h-2 w-2 rounded-full ${
                  wsConnected ? 'bg-[#089981] pulse-dot' : 'bg-[#F23645]'
                }`}
              />
              <span className="whitespace-nowrap">{MARKET_SEGMENT_LABELS[marketSegment]}</span>
              <ChevronDown className="h-3.5 w-3.5 text-[#848E9C]" />
            </button>

            {segmentMenuOpen && (
              <div className="absolute right-0 top-9 z-50 w-48 overflow-hidden rounded-md border border-[#2C354B] bg-[#12161F] py-1 shadow-2xl">
                {(['EQUITY', 'FNO', 'CRYPTO'] as MarketSegment[]).map((seg) => {
                  const selected = seg === marketSegment;
                  return (
                    <button
                      key={seg}
                      type="button"
                      onClick={() => {
                        setMarketSegment(seg);
                        setSegmentMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-[#171C28] text-[#EAECEF] font-semibold'
                          : 'text-[#848E9C] hover:bg-[#171C28]/70 hover:text-[#EAECEF]'
                      }`}
                    >
                      <span>{MARKET_SEGMENT_LABELS[seg]}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-[#089981]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* User & Logout */}
          {user && (
            <div className="flex items-center gap-2 border-l border-[#1E2433] pl-3">
              <span className="hidden sm:inline text-xs text-[#848E9C]">{user.email}</span>
              <button
                type="button"
                onClick={() => void logout()}
                title="Sign out"
                className="rounded p-1.5 text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF] transition-colors"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Body: 48px Left Rail + Route Content */}
      {rmsLock?.is_locked && (
        <div className="flex h-7 shrink-0 items-center justify-center gap-2 border-b border-[#F23645]/40 bg-[#F23645]/15 px-3 text-[11px] font-semibold text-[#F23645]">
          <span className="h-2 w-2 rounded-full bg-[#F23645]" />
          <span>
            LOCKED ({rmsLock.reason ?? 'RISK_LIMIT'})
            {rmsLock.unlocks_at ? ` — Unlocks ${new Date(rmsLock.unlocks_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
            {' • '}REDUCE-ONLY MODE ACTIVE
          </span>
        </div>
      )}

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <nav
          aria-label="Primary"
          className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-[#1E2433] bg-[#12161F] py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {NAV_CLUSTERS.map((cluster, ci) => (
            <div
              key={ci}
              className={`flex flex-col items-center gap-1 ${
                ci > 0 ? 'mt-1 border-t border-[#1E2433] pt-1.5' : ''
              }`}
            >
              {cluster.map(({ to, label, icon: Icon, badge }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === '/'}
                  title={label}
                  className={({ isActive }) =>
                    `relative flex h-8 w-8 items-center justify-center rounded transition-colors ${
                      isActive
                        ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                        : 'text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]'
                    }`
                  }
                >
                  <Icon className="h-4 w-4" />
                  {badge && unreadCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#F59E0B] px-1 mono text-[9px] font-bold text-[#0B0E14]">
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-[#0B0E14]">
          <Outlet />
        </main>
      </div>

      <SystemTelemetryBar />

      <AlertToastStack />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-80">
          {toasts.map((t) => {
            const border =
              t.tone === 'bull'
                ? 'border-[#089981]/60'
                : t.tone === 'bear'
                  ? 'border-[#F23645]/60'
                  : t.tone === 'replay'
                    ? 'border-[#F59E0B]/60'
                    : 'border-[#3B82F6]/60';
            return (
              <div
                key={t.id}
                className={`flex items-start justify-between gap-2 rounded border ${border} bg-[#12161F] p-3 shadow-xl`}
              >
                <div>
                  <div className="text-xs font-semibold text-[#EAECEF]">{t.title}</div>
                  {t.detail && <div className="mono mt-0.5 text-[11px] text-[#848E9C]">{t.detail}</div>}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  className="text-[#848E9C] hover:text-[#EAECEF]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <GlobalSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
