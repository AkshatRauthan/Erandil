import { NavLink, Outlet } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  CandlestickChart,
  History,
  Layers,
  ListOrdered,
  LogOut,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { useAuthStore } from '../stores/useAuthStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import { formatMoney, formatPrice } from '../utils/format';
import {
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../utils/segment';

const NAV_ITEMS = [
  { to: '/', label: 'Terminal', icon: CandlestickChart },
  { to: '/option-chain', label: 'Option Chain', icon: Layers },
  { to: '/replay', label: 'Market Replay', icon: History },
  { to: '/portfolio', label: 'Portfolio & Journal', icon: BarChart3 },
  { to: '/orders', label: 'Orders & Ledger', icon: ListOrdered },
  { to: '/screener', label: 'Watchlist & Screener', icon: Search },
  { to: '/settings', label: 'Settings & Feeds', icon: Settings },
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

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  const tickerItems = instruments
    .filter((i) => getInstrumentSegment(i.instrument_key) === marketSegment)
    .slice(0, 4)
    .map((inst) => {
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
            <div className="flex h-7 w-7 items-center justify-center rounded bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/30">
              <Activity className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold tracking-wider text-[#EAECEF]">ERANDIL</span>
            <span className="rounded bg-[#171C28] px-1.5 py-0.5 text-[10px] font-medium text-[#848E9C] border border-[#1E2433]">
              CORE
            </span>
          </div>

          <div className="hidden xl:flex min-w-0 items-center gap-2 overflow-hidden border-l border-[#1E2433] pl-3">
            {tickerItems.slice(0, 3).map(({ inst, ltp, chgPct }) => {
              const positive = chgPct >= 0;
              return (
                <button
                  key={inst.symbol_id}
                  type="button"
                  onClick={() => setSelectedSymbolId(inst.symbol_id)}
                  className="flex shrink-0 items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs hover:border-[#2C354B] transition-colors"
                >
                  <span className="font-semibold text-[#848E9C]">
                    {inst.instrument_key.split(':')[1]}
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
          {/* Account Mode Switcher */}
          {accounts.length > 0 && (
            <div className="flex items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1">
              <span
                className={`h-2 w-2 rounded-full ${
                  activeAccount?.mode === 'REPLAY_SANDBOX' ? 'bg-[#F59E0B]' : 'bg-[#3B82F6]'
                }`}
              />
              <select
                value={activeAccount?.id ?? ''}
                onChange={(e) => setActiveAccountId(e.target.value)}
                aria-label="Trading Account"
                className="bg-transparent text-xs font-medium text-[#EAECEF] outline-none cursor-pointer"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id} className="bg-[#12161F] text-[#EAECEF]">
                    {acc.mode} • {acc.currency}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Available Cash */}
          {activeAccount && (
            <div className="hidden md:flex items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs">
              <span className="text-[#848E9C]">Avail</span>
              <span className="mono font-semibold text-[#EAECEF]">
                {formatMoney(activeAccount.available_cash, activeAccount.currency)}
              </span>
            </div>
          )}

          {/* Market Segment Dropdown (Equity / Futures & Options / Crypto) */}
          <div className="flex items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs">
            <span
              title={wsConnected ? 'Feed Connected' : 'Feed Offline'}
              className={`h-2 w-2 rounded-full ${
                wsConnected ? 'bg-[#089981] pulse-dot' : 'bg-[#F23645]'
              }`}
            />
            <select
              value={marketSegment}
              onChange={(e) => setMarketSegment(e.target.value as MarketSegment)}
              aria-label="Market Segment"
              className="bg-transparent font-semibold text-[#EAECEF] outline-none cursor-pointer"
            >
              {(['EQUITY', 'FNO', 'CRYPTO'] as MarketSegment[]).map((seg) => (
                <option key={seg} value={seg} className="bg-[#12161F] text-[#EAECEF]">
                  {MARKET_SEGMENT_LABELS[seg]}
                </option>
              ))}
            </select>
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
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <nav
          aria-label="Primary"
          className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-[#1E2433] bg-[#12161F] py-2"
        >
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              title={label}
              className={({ isActive }) =>
                `flex h-9 w-9 items-center justify-center rounded transition-colors ${
                  isActive
                    ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                    : 'text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]'
                }`
              }
            >
              <Icon className="h-4 w-4" />
            </NavLink>
          ))}
        </nav>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-[#0B0E14]">
          <Outlet />
        </main>
      </div>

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
    </div>
  );
}
