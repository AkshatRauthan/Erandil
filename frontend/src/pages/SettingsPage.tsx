import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RotateCcw, Server, ShieldCheck, Wallet } from 'lucide-react';
import { api } from '../api/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { TotpSetupResponse } from '../types/api';
import { formatMoney } from '../utils/format';

export function SettingsPage() {
  const { user, isGuestMode, refreshUser } = useAuthStore();
  const { wsConnected, wsMode, wsLatencyMs, accounts, refreshAccountState } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [health, setHealth] = useState<{ status: string; service: string; version: string } | null>(
    null
  );

  useEffect(() => {
    api
      .health()
      .then(setHealth)
      .catch(() => setHealth(null));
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
