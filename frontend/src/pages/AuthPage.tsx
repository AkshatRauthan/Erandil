import { useState, type FormEvent } from 'react';
import { ArrowRight, KeyRound, Mail, ShieldCheck } from 'lucide-react';
import { api } from '../api/client';
import { ErandilLogo } from '../components/layout/ErandilLogo';
import { useAuthStore } from '../stores/useAuthStore';

type AuthMode = 'login' | 'register' | 'verify-otp';

export function AuthPage() {
  const {
    login,
    register,
    enterGuestMode,
    mfaRequired,
    clearMfa,
    isLoading,
    error,
    clearError,
  } = useAuthStore();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [localErr, setLocalErr] = useState<string | null>(null);

  const switchMode = (next: AuthMode) => {
    clearError();
    clearMfa();
    setTotpCode('');
    setLocalErr(null);
    setStatusMsg(null);
    setMode(next);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalErr(null);
    setStatusMsg(null);

    if (mode === 'login') {
      if (mfaRequired) {
        if (totpCode.trim().length < 6) {
          setLocalErr('Enter your 6-digit authenticator code.');
          return;
        }
        await login(email, password, totpCode.trim());
      } else {
        await login(email, password);
      }
      return;
    }

    if (mode === 'register') {
      const ok = await register(email, password, phone.trim() || undefined);
      if (ok) {
        setStatusMsg('Account created! Check your email (or server logs in dev) for the 6-digit OTP.');
        setMode('verify-otp');
      }
      return;
    }

    if (mode === 'verify-otp') {
      try {
        await api.verifyOtp(email, otpCode.trim());
        setStatusMsg('Email verified! You can now sign in.');
        setMode('login');
      } catch (err) {
        setLocalErr(err instanceof Error ? err.message : 'OTP verification failed');
      }
    }
  };

  const handleResendOtp = async () => {
    if (!email) {
      setLocalErr('Enter your email first.');
      return;
    }
    try {
      await api.sendOtp(email);
      setStatusMsg('Verification OTP sent.');
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : 'Failed to send OTP');
    }
  };

  const rawError = localErr || error;
  const activeError = rawError
    ? rawError.charAt(0).toUpperCase() + rawError.slice(1)
    : null;

  return (
    <div className="flex min-h-screen w-screen bg-[#0B0E14] text-[#EAECEF]">
      {/* Left Institutional Brand Panel */}
      <div className="auth-grid-bg hidden lg:flex lg:w-1/2 flex-col justify-between border-r border-[#1E2433] p-12">
        <div className="flex items-center gap-3">
          <ErandilLogo className="h-9 w-9 shrink-0" />
          <div>
            <div className="text-lg font-bold tracking-wider">ERANDIL</div>
            <div className="text-xs text-[#848E9C]">Multi-Asset Paper & Replay Trading Engine</div>
          </div>
        </div>

        <div className="max-w-lg space-y-6">
          <h1 className="text-3xl font-bold leading-tight tracking-tight">
            Institutional-grade execution across{' '}
            <span className="text-[#3B82F6]">Equities, F&amp;O, and Crypto</span>.
          </h1>
          <p className="text-sm leading-relaxed text-[#848E9C]">
            Built in Rust with sub-millisecond sharded order matching, deterministic FIFO trade
            journaling, L2 depth simulation, Black-Scholes Greeks, and tick-by-tick market replay.
          </p>

          <div className="grid grid-cols-2 gap-3 pt-2">
            {[
              { label: 'Indian Equities & F&O', tag: 'NSE / NFO / BSE' },
              { label: 'US Equities', tag: 'NASDAQ / NYSE' },
              { label: 'Crypto Spot & Perp', tag: 'BINANCE L2' },
              { label: 'Market Replay', tag: '1x – 50x SANDBOX' },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded border border-[#1E2433] bg-[#12161F]/90 p-3.5"
              >
                <div className="mono text-[11px] font-semibold text-[#3B82F6]">{item.tag}</div>
                <div className="mt-1 text-xs font-medium text-[#EAECEF]">{item.label}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-4 text-xs text-[#848E9C]">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-[#089981]" />
            Argon2id + JWT + TOTP MFA
          </span>
          <span>•</span>
          <span className="mono">TimescaleDB + Redis</span>
        </div>
      </div>

      {/* Right Auth Card */}
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md rounded-lg border border-[#1E2433] bg-[#12161F] p-8 shadow-2xl">
          <div className="mb-6 flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold">
                {mode === 'login' && mfaRequired
                  ? 'Two-Factor Verification'
                  : mode === 'login'
                    ? 'Sign in to Terminal'
                    : mode === 'register'
                      ? 'Create Trading Account'
                      : 'Verify Email OTP'}
              </h2>
              <p className="mt-1 text-xs text-[#848E9C]">
                {mode === 'login' && mfaRequired
                  ? `Enter the 6-digit authenticator code for ${email}`
                  : mode === 'login'
                    ? 'Access your LIVE_PAPER and REPLAY_SANDBOX accounts'
                    : mode === 'register'
                      ? 'Provisions ₹10,00,000 INR & $100,000 USD paper capital'
                      : 'Enter the 6-digit verification code sent to your email'}
              </p>
            </div>
          </div>

          {/* Mode Tabs (only Sign In & Register on landing) */}
          {mode !== 'verify-otp' && !(mode === 'login' && mfaRequired) && (
            <div className="mb-6 grid grid-cols-2 rounded border border-[#1E2433] bg-[#0B0E14] p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`rounded py-1.5 transition-colors ${
                  mode === 'login' ? 'bg-[#171C28] text-[#EAECEF]' : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`rounded py-1.5 transition-colors ${
                  mode === 'register'
                    ? 'bg-[#171C28] text-[#EAECEF]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                Register
              </button>
            </div>
          )}

          {activeError && (
            <div className="mb-4 rounded border border-[#F23645]/40 bg-[#F23645]/10 px-3 py-2 text-xs text-[#F23645]">
              {activeError}
            </div>
          )}

          {statusMsg && (
            <div className="mb-4 rounded border border-[#089981]/40 bg-[#089981]/10 px-3 py-2 text-xs text-[#089981]">
              {statusMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {!(mode === 'login' && mfaRequired) && (
              <div>
                <label htmlFor="auth-email" className="mb-1.5 block text-xs font-medium text-[#848E9C]">Email</label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#848E9C]" />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="trader@erandil.io"
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] py-2 pl-9 pr-3 text-sm text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                  />
                </div>
              </div>
            )}

            {mode !== 'verify-otp' && !(mode === 'login' && mfaRequired) && (
              <div>
                <label htmlFor="auth-password" className="mb-1.5 block text-xs font-medium text-[#848E9C]">Password</label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#848E9C]" />
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] py-2 pl-9 pr-3 text-sm text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                  />
                </div>
              </div>
            )}

            {mode === 'login' && mfaRequired && (
              <div className="space-y-3">
                <div className="flex items-center justify-between rounded border border-[#3B82F6]/30 bg-[#3B82F6]/10 px-3 py-2 text-xs text-[#EAECEF]">
                  <span className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-[#3B82F6]" />
                    Authenticator App Required
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      clearMfa();
                      setTotpCode('');
                    }}
                    className="text-[11px] text-[#3B82F6] hover:underline"
                  >
                    ← Back
                  </button>
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[#848E9C]">
                    6-Digit TOTP Code
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="000000"
                    className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-2.5 text-center text-base tracking-[0.35em] text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                  />
                </div>
              </div>
            )}

            {mode === 'register' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#848E9C]">
                  Phone <span className="text-[11px] opacity-70">(optional)</span>
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-2 text-sm text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                />
              </div>
            )}

            {mode === 'verify-otp' && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-[#848E9C]">6-Digit Email OTP</label>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleResendOtp()}
                      className="text-xs text-[#3B82F6] hover:underline"
                    >
                      Resend OTP
                    </button>
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="text-xs text-[#848E9C] hover:text-[#EAECEF]"
                    >
                      ← Back
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                  className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-2 text-sm tracking-widest text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="flex w-full items-center justify-center gap-2 rounded bg-[#3B82F6] py-2.5 text-sm font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50 transition-colors"
            >
              {isLoading
                ? 'Processing...'
                : mode === 'login' && mfaRequired
                  ? 'Verify & Launch Terminal'
                  : mode === 'login'
                    ? 'Launch Terminal'
                    : mode === 'register'
                      ? 'Create Account'
                      : 'Verify Email'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="mt-5 border-t border-[#1E2433] pt-4 text-center">
            <button
              type="button"
              onClick={enterGuestMode}
              className="w-full rounded border border-[#1E2433] bg-[#0B0E14] py-2 text-xs font-medium text-[#848E9C] hover:border-[#3B82F6]/50 hover:text-[#EAECEF] transition-colors"
            >
              Inspect Terminal Without Sign-In (Dev Mode)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
