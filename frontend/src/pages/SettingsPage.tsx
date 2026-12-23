import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Globe, RotateCcw, Server, ShieldCheck, Wallet } from 'lucide-react';
import { api } from '../api/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import { usePreferencesStore } from '../stores/usePreferencesStore';
import type { TotpSetupResponse } from '../types/api';
import type { BaselineCurrency, FxRateItem, FxUsdtMode } from '../types/fx';
import { formatMoney } from '../utils/format';
import {
  COMMON_TIMEZONES,
  formatTzAbbr,
  resolveEffectiveTimezone,
  type TimezoneMode,
} from '../utils/timezone';

export function SettingsPage() {
  const { user, isGuestMode, refreshUser } = useAuthStore();
  const { wsConnected, wsMode, wsLatencyMs, accounts, refreshAccountState, marketSegment, equityRegion } =
    useMarketStore();
  const {
    timezone_mode,
    timezone_override,
    reporting_currency,
    fx_usdt_mode,
    tax_jurisdiction,
    tax_slab_pct,
    saving: tzSaving,
    hydrate: hydratePrefs,
    setTimezone,
    setFxPreference,
  } = usePreferencesStore();
  const pushToast = useToastStore((s) => s.push);
  const isAuthenticated = Boolean(user && !isGuestMode);

  useEffect(() => {
    void hydratePrefs(isAuthenticated);
  }, [hydratePrefs, isAuthenticated]);

  const effectiveTz = resolveEffectiveTimezone(marketSegment, equityRegion ?? 'IN', {
    timezone_mode,
    timezone_override,
  });

  const handleTimezoneChange = async (mode: TimezoneMode, override: string) => {
    try {
      await setTimezone(mode, override, isAuthenticated);
      pushToast({
        title: 'Timezone Preference Saved',
        detail:
          mode === 'AUTO_BY_SEGMENT'
            ? 'Auto by segment (IST / EST / UTC)'
            : `Manual override: ${override}`,
        tone: 'bull',
      });
    } catch (err) {
      pushToast({
        title: 'Failed to Save Timezone',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [liveCurrencies, setLiveCurrencies] = useState<FxRateItem[]>([]);
  const [health, setHealth] = useState<{ status: string; service: string; version: string } | null>(
    null
  );

  useEffect(() => {
    api
      .health()
      .then(setHealth)
      .catch(() => setHealth(null));
    api
      .getFxRates()
      .then((res) => setLiveCurrencies(res.rates.filter((r) => r.currency !== 'USDT')))
      .catch(() => setLiveCurrencies([]));
  }, []);

  const handleStartTotp = async () => {
    try {
      const res = await api.totpSetup();
      setTotpSetup(res);
    } catch (err) {
      pushToast({
        title: 'TOTP Setup Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleEnableTotp = async () => {
    try {
      await api.totpEnable(totpCode.trim());
      setTotpSetup(null);
      setTotpCode('');
      await refreshUser();
      pushToast({ title: 'TOTP 2FA Enabled', tone: 'bull' });
    } catch (err) {
      pushToast({
        title: 'Invalid TOTP Code',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleDisableTotp = async () => {
    try {
      await api.totpDisable(totpCode.trim());
      setTotpCode('');
      await refreshUser();
      pushToast({ title: 'TOTP 2FA Disabled', tone: 'info' });
    } catch (err) {
      pushToast({
        title: 'Disable Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <h1 className="text-lg font-bold">Settings, Security &amp; Feed Health</h1>

      {/* Security / TOTP */}
      <div className="rounded border border-[#1E2433] bg-[#12161F] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#089981]" />
            <h2 className="text-sm font-bold">Account &amp; TOTP Multi-Factor Authentication</h2>
          </div>
          <span
            className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
              user?.totp_enabled
                ? 'bg-[#089981]/15 text-[#089981]'
                : 'bg-[#F59E0B]/15 text-[#F59E0B]'
            }`}
          >
            {user?.totp_enabled ? '2FA ENABLED' : '2FA NOT CONFIGURED'}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs text-[#848E9C]">
          <span>
            Signed in as <strong className="text-[#EAECEF]">{user?.email ?? 'Guest / Dev Mode'}</strong>
          </span>
          {isGuestMode && !user && (
            <Link
              to="/auth"
              className="rounded bg-[#3B82F6] px-3 py-1 text-xs font-semibold text-white hover:bg-[#2563EB]"
            >
              Sign In / Register
            </Link>
          )}
        </div>

        {!user?.totp_enabled && !totpSetup && (
          <button
            type="button"
            onClick={() => void handleStartTotp()}
            className="rounded bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2563EB]"
          >
            Setup TOTP Authenticator
          </button>
        )}

        {totpSetup && (
          <div className="space-y-3 rounded border border-[#1E2433] bg-[#0B0E14] p-4 text-xs">
            <div>
              Add this secret to Google Authenticator / Authy:
              <div className="mono mt-1 select-all rounded bg-[#12161F] p-2 font-bold text-[#3B82F6]">
                {totpSetup.secret_base32}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={6}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="Enter 6-digit code"
                className="mono rounded border border-[#1E2433] bg-[#12161F] px-3 py-1.5 text-xs outline-none"
              />
              <button
                type="button"
                onClick={() => void handleEnableTotp()}
                className="rounded bg-[#089981] px-3 py-1.5 text-xs font-semibold text-white"
              >
                Verify &amp; Enable
              </button>
            </div>
          </div>
        )}

        {user?.totp_enabled && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              maxLength={6}
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              placeholder="Current 6-digit TOTP"
              className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs outline-none"
            />
            <button
              type="button"
              onClick={() => void handleDisableTotp()}
              className="rounded border border-[#F23645]/40 bg-[#F23645]/10 px-3 py-1.5 text-xs font-semibold text-[#F23645]"
            >
              Disable 2FA
            </button>
          </div>
        )}
      </div>

      {/* Display & Session Timezone */}
      <div className="rounded border border-[#1E2433] bg-[#12161F] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[#22D3EE]" />
            <h2 className="text-sm font-bold">Display &amp; Session Timezone</h2>
          </div>
          <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[11px] font-semibold text-[#22D3EE]">
            Active: {formatTzAbbr(effectiveTz)} ({effectiveTz})
          </span>
        </div>

        <p className="text-xs text-[#848E9C]">
          Controls how Daily Session Log calendar dates, intraday PnL curves, execution timelines,
          and session-hour heatmaps are bucketed. Historical timestamps stay immutable in UTC.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <button
            type="button"
            data-testid="tz-mode-auto"
            disabled={tzSaving}
            onClick={() => void handleTimezoneChange('AUTO_BY_SEGMENT', timezone_override)}
            className={`rounded border p-3 text-left transition ${
              timezone_mode === 'AUTO_BY_SEGMENT'
                ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                : 'border-[#1E2433] bg-[#0B0E14] hover:border-[#2E364A]'
            }`}
          >
            <div className="font-bold text-[#EAECEF]">Auto by Segment (Recommended)</div>
            <div className="mt-1 text-[11px] text-[#848E9C]">
              India Equity &amp; F&amp;O → IST · US Equity → EST/EDT · Crypto → UTC
            </div>
          </button>

          <button
            type="button"
            data-testid="tz-mode-manual"
            disabled={tzSaving}
            onClick={() => void handleTimezoneChange('MANUAL_OVERRIDE', timezone_override)}
            className={`rounded border p-3 text-left transition ${
              timezone_mode === 'MANUAL_OVERRIDE'
                ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                : 'border-[#1E2433] bg-[#0B0E14] hover:border-[#2E364A]'
            }`}
          >
            <div className="font-bold text-[#EAECEF]">Manual Override</div>
            <div className="mt-1 text-[11px] text-[#848E9C]">
              Force a single IANA timezone across every segment and journal view
            </div>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <label htmlFor="tz-override-select" className="text-xs font-semibold text-[#848E9C]">
            Override Timezone
          </label>
          <select
            id="tz-override-select"
            data-testid="tz-override-select"
            value={timezone_override}
            disabled={timezone_mode !== 'MANUAL_OVERRIDE' || tzSaving}
            onChange={(e) => void handleTimezoneChange('MANUAL_OVERRIDE', e.target.value)}
            className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6] disabled:opacity-50"
          >
            {COMMON_TIMEZONES.map((tz) => (
              <option key={tz.value} value={tz.value}>
                {tz.label}
              </option>
            ))}
          </select>
          {tzSaving && <span className="mono text-[11px] text-[#848E9C]">Saving...</span>}
        </div>
      </div>

      {/* Baseline Currency & FX Attribution */}
      <div className="rounded border border-[#1E2433] bg-[#12161F] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-[#089981]" />
            <h2 className="text-sm font-bold">Baseline Currency &amp; FX Attribution</h2>
          </div>
          <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 text-[11px] font-semibold text-[#089981]">
            Baseline: {reporting_currency}
          </span>
        </div>

        <p className="text-xs text-[#848E9C]">
          Execution, orderbooks, margin, and ledger always stay in the instrument&apos;s native
          currency (INR / USD / USDT). Baseline currency is your read-side lens for FX return
          decomposition in <strong className="text-[#EAECEF]">/profile</strong>.
        </p>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-2">
            <label htmlFor="baseline-currency-select" className="font-semibold text-[#848E9C]">
              Baseline Currency
            </label>
            <select
              id="baseline-currency-select"
              data-testid="baseline-currency-select"
              value={reporting_currency}
              disabled={tzSaving}
              onChange={(e) => {
                const code = e.target.value as BaselineCurrency;
                void setFxPreference({ reporting_currency: code }, isAuthenticated)
                  .then(() =>
                    pushToast({ title: 'Baseline Currency Saved', detail: code, tone: 'bull' })
                  )
                  .catch(() => pushToast({ title: 'Save Failed', tone: 'bear' }));
              }}
              className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#089981]"
            >
              {liveCurrencies.length > 0 ? (
                liveCurrencies.map((c) => (
                  <option key={c.currency} value={c.currency}>
                    {c.currency} · {c.name} ({c.rate_per_usd.toFixed(4)} / USD)
                  </option>
                ))
              ) : (
                <option value={reporting_currency}>
                  {reporting_currency} (loading live currencies...)
                </option>
              )}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-semibold text-[#848E9C]">USDT Peg Mode</span>
            <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
              {(
                [
                  ['LIVE_PEG', 'Live USDT/USD'],
                  ['PARITY', '1:1 Parity'],
                ] as Array<[FxUsdtMode, string]>
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  disabled={tzSaving}
                  onClick={() => {
                    void setFxPreference({ fx_usdt_mode: m }, isAuthenticated)
                      .then(() =>
                        pushToast({ title: 'USDT Peg Mode Saved', detail: lbl, tone: 'bull' })
                      )
                      .catch(() => pushToast({ title: 'Save Failed', tone: 'bear' }));
                  }}
                  className={`rounded px-2.5 py-1 text-[11px] ${
                    fx_usdt_mode === m
                      ? 'bg-[#089981]/20 text-[#089981]'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-semibold text-[#848E9C]">Tax Jurisdiction</span>
            <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 font-semibold">
              {(['IN', 'US', 'NONE'] as const).map((j) => (
                <button
                  key={j}
                  type="button"
                  disabled={tzSaving}
                  onClick={() => {
                    void setFxPreference({ tax_jurisdiction: j }, isAuthenticated)
                      .then(() =>
                        pushToast({ title: 'Tax Jurisdiction Saved', detail: j, tone: 'bull' })
                      )
                      .catch(() => pushToast({ title: 'Save Failed', tone: 'bear' }));
                  }}
                  className={`rounded px-2.5 py-1 text-[11px] ${
                    tax_jurisdiction === j
                      ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {j}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="tax-slab-select" className="font-semibold text-[#848E9C]">
              Tax Slab %
            </label>
            <select
              id="tax-slab-select"
              value={tax_slab_pct}
              disabled={tzSaving || tax_jurisdiction === 'NONE'}
              onChange={(e) => {
                const slab = Number(e.target.value);
                void setFxPreference({ tax_slab_pct: slab }, isAuthenticated)
                  .then(() =>
                    pushToast({ title: 'Tax Slab Saved', detail: `${slab}%`, tone: 'bull' })
                  )
                  .catch(() => pushToast({ title: 'Save Failed', tone: 'bear' }));
              }}
              className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#EAECEF] outline-none disabled:opacity-50"
            >
              {[10, 15, 20, 25, 30, 35, 40].map((v) => (
                <option key={v} value={v}>
                  {v}%
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Paper Trading Accounts */}
      <div className="rounded border border-[#1E2433] bg-[#12161F] p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Wallet className="h-4 w-4 text-[#F59E0B]" />
          <h2 className="text-sm font-bold">Paper &amp; Sandbox Accounts</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          {accounts.map((acc) => (
            <div
              key={acc.id}
              className="flex items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] p-3"
            >
              <div>
                <div className="font-bold text-[#EAECEF]">
                  {acc.mode} · {acc.currency}
                </div>
                <div className="mono mt-1 text-[#848E9C]">
                  Avail: {formatMoney(acc.available_cash, acc.currency)} | Margin:{' '}
                  {formatMoney(acc.blocked_margin, acc.currency)}
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.resetAccount(acc.id);
                    await refreshAccountState();
                    pushToast({ title: `${acc.mode} Reset`, tone: 'info' });
                  } catch (err) {
                    pushToast({
                      title: 'Reset Failed',
                      detail: err instanceof Error ? err.message : 'Error',
                      tone: 'bear',
                    });
                  }
                }}
                className="flex items-center gap-1 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2.5 py-1 text-[11px] font-semibold text-[#F59E0B] hover:bg-[#F59E0B]/20"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            </div>
          ))}
          {accounts.length === 0 && (
            <div className="text-xs text-[#848E9C]">No accounts loaded yet.</div>
          )}
        </div>
      </div>

      {/* System & Feed Telemetry */}
      <div className="rounded border border-[#1E2433] bg-[#12161F] p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-[#3B82F6]" />
          <h2 className="text-sm font-bold">Engine &amp; Feed Connectivity</h2>
        </div>

        <div className="grid grid-cols-3 gap-3 text-xs">
          <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-3">
            <div className="text-[#848E9C]">REST API (/health)</div>
            <div className="mono mt-1 font-bold text-[#089981]">
              {health ? `${health.status.toUpperCase()} (${health.version})` : 'UNREACHABLE'}
            </div>
          </div>
          <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-3">
            <div className="text-[#848E9C]">WebSocket Stream</div>
            <div
              className={`mono mt-1 font-bold ${
                wsConnected ? 'text-[#089981]' : 'text-[#F23645]'
              }`}
            >
              {wsConnected ? `CONNECTED (${wsMode.toUpperCase()})` : 'DISCONNECTED'}
            </div>
          </div>
          <div className="rounded border border-[#1E2433] bg-[#0B0E14] p-3">
            <div className="text-[#848E9C]">Ingest Latency</div>
            <div className="mono mt-1 font-bold">{wsLatencyMs} ms</div>
          </div>
        </div>
      </div>
    </div>
  );
}
