import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Award,
  BookOpen,
  Code2,
  ExternalLink,
  Globe,
  LogIn,
  LogOut,
  ShieldCheck,
  User,
  Wallet,
} from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useMarketStore } from '../../stores/useMarketStore';
import { usePreferencesStore } from '../../stores/usePreferencesStore';
import { formatMoney } from '../../utils/format';
import { formatTzAbbr, resolveEffectiveTimezone } from '../../utils/timezone';

function initialsFromEmail(email?: string | null): string {
  if (!email) return 'ER';
  const name = email.split('@')[0] || 'ER';
  const parts = name.split(/[._-]/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export function ProfileMenuPopover() {
  const { user, isGuestMode, logout } = useAuthStore();
  const { accounts, activeAccountId, marketSegment, equityRegion, setMarketSegment } =
    useMarketStore();
  const { timezone_mode, timezone_override } = usePreferencesStore();
  const location = useLocation();
  const navigate = useNavigate();

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const isOnProfile = location.pathname.startsWith('/profile');
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const activeMode = activeAccount?.mode ?? 'LIVE_PAPER';
  const modeAccounts = accounts.filter((a) => a.mode === activeMode);
  const isAuthenticated = Boolean(user && !isGuestMode);

  const effectiveTz = resolveEffectiveTimezone(marketSegment, equityRegion ?? 'IN', {
    timezone_mode,
    timezone_override,
  });

  const handleGo = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  return (
    <div ref={rootRef} className="relative border-l border-[#1E2433] pl-2.5">
      <button
        type="button"
        data-testid="header-profile-trigger"
        aria-label="User Profile & Integrated Dashboard"
        onClick={() => setOpen((v) => !v)}
        className={`relative flex h-[30px] w-[30px] items-center justify-center rounded-[6px] border transition-colors ${
          isOnProfile
            ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#EAECEF]'
            : 'border-[#1E2433] bg-[#171C28] text-[#EAECEF] hover:border-[#3B82F6]'
        }`}
      >
        {isAuthenticated ? (
          <span className="mono text-[11px] font-semibold">
            {initialsFromEmail(user?.email)}
          </span>
        ) : (
          <User className="h-3.5 w-3.5 text-[#848E9C]" />
        )}
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-[7px] w-[7px] rounded-full border border-[#0B0E14] ${
            isAuthenticated && user?.totp_enabled ? 'bg-[#089981]' : 'bg-[#F59E0B]'
          }`}
        />
      </button>

      {open && (
        <div
          data-testid="header-profile-popover"
          className="absolute right-0 top-10 z-50 w-[268px] overflow-hidden rounded-md border border-[#1E2433] bg-[#12161F] shadow-2xl"
        >
          {isAuthenticated && user ? (
            <>
              {/* Identity Header */}
              <div className="border-b border-[#1E2433] bg-[#171C28]/60 px-3 py-2.5">
                <div className="truncate text-xs font-bold text-[#EAECEF]">
                  {user.email.split('@')[0]}
                </div>
                <div className="truncate text-[11px] text-[#848E9C]">{user.email}</div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span
                    className={`mono rounded px-1.5 py-0.5 font-semibold ${
                      activeMode === 'REPLAY_SANDBOX'
                        ? 'bg-[#F59E0B]/15 text-[#F59E0B]'
                        : 'bg-[#3B82F6]/15 text-[#3B82F6]'
                    }`}
                  >
                    {activeMode === 'REPLAY_SANDBOX' ? 'REPLAY' : 'LIVE_PAPER'}
                  </span>
                  <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 text-[#22D3EE]">
                    {timezone_mode === 'AUTO_BY_SEGMENT' ? 'Auto' : 'Manual'} ({formatTzAbbr(effectiveTz)})
                  </span>
                  {user.totp_enabled && (
                    <span className="flex items-center gap-0.5 rounded bg-[#089981]/15 px-1.5 py-0.5 font-semibold text-[#089981]">
                      <ShieldCheck className="h-2.5 w-2.5" /> 2FA
                    </span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="border-b border-[#1E2433] bg-[#F59E0B]/8 px-3 py-2.5">
              <div className="text-xs font-bold text-[#F59E0B]">Guest Paper Session</div>
              <p className="mt-0.5 text-[11px] text-[#848E9C]">
                Sign in to persist daily journals, timezone prefs, and verified tearsheets.
              </p>
              <Link
                to="/auth"
                onClick={() => setOpen(false)}
                className="mt-2 flex items-center justify-center gap-1.5 rounded bg-[#3B82F6] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#2563EB]"
              >
                <LogIn className="h-3 w-3" />
                Sign In / Create Account
              </Link>
            </div>
          )}

          {/* Mini Multi-Currency Snapshot Strip */}
          {modeAccounts.length > 0 && (
            <div className="border-b border-[#1E2433] px-2 py-1.5 space-y-0.5">
              {modeAccounts.map((acc) => {
                const equity = Number(acc.available_cash) + Number(acc.blocked_margin);
                const init = Number(acc.initial_capital) || 1;
                const ret = ((equity - init) / init) * 100;
                const label =
                  acc.currency === 'INR'
                    ? 'INR · EQ/F&O'
                    : acc.currency === 'USD'
                      ? 'USD · US Eq'
                      : 'USDT · Crypto';
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      if (acc.currency === 'USDT') setMarketSegment('CRYPTO');
                      handleGo('/profile?tab=overview');
                    }}
                    className="flex w-full items-center justify-between rounded px-2 py-1 text-[11px] hover:bg-[#171C28]"
                  >
                    <span className="text-[#848E9C]">{label}</span>
                    <span className="mono flex items-center gap-1.5 tabular-nums">
                      <span className="text-[#EAECEF]">{formatMoney(equity, acc.currency, 0)}</span>
                      <span className={ret >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                        {ret >= 0 ? '+' : ''}
                        {ret.toFixed(1)}%
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Profile Navigation */}
          <div className="p-1 text-xs">
            <button
              type="button"
              onClick={() => handleGo('/profile?tab=overview')}
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#EAECEF] hover:bg-[#171C28]"
            >
              <User className="h-3.5 w-3.5 text-[#3B82F6]" />
              Profile Overview
            </button>
            <button
              type="button"
              data-testid="popover-integrated-journal"
              onClick={() => handleGo('/profile?tab=journal')}
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#EAECEF] hover:bg-[#171C28]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#22D3EE]" />
              Cross-Segment Journal
            </button>
            <button
              type="button"
              onClick={() => handleGo('/profile?tab=discipline')}
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#EAECEF] hover:bg-[#171C28]"
            >
              <Award className="h-3.5 w-3.5 text-[#F59E0B]" />
              Challenges &amp; AI Reports
            </button>
            <button
              type="button"
              onClick={() => handleGo('/profile?tab=tearsheets')}
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#EAECEF] hover:bg-[#171C28]"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-[#089981]" />
              Verified Tearsheets
            </button>
            <button
              type="button"
              onClick={() => handleGo('/profile?tab=accounts')}
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#EAECEF] hover:bg-[#171C28]"
            >
              <Wallet className="h-3.5 w-3.5 text-[#848E9C]" />
              Accounts &amp; Capital
            </button>
          </div>

          {/* System Links */}
          <div className="border-t border-[#1E2433] p-1 text-xs">
            <button
              type="button"
              onClick={() => handleGo('/settings')}
              className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]"
            >
              <Globe className="h-3.5 w-3.5" />
              Timezone &amp; Security Settings
            </button>
            <a
              href="http://localhost:5174"
              target="_blank"
              rel="noreferrer"
              onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]"
            >
              <span className="flex items-center gap-2">
                <Code2 className="h-3.5 w-3.5" />
                Developer Portal
              </span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          {isAuthenticated && (
            <div className="border-t border-[#1E2433] p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void logout();
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-[#F23645] hover:bg-[#F23645]/10"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
