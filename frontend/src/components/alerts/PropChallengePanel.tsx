import { useEffect, useState } from 'react';
import { Award, ShieldAlert } from 'lucide-react';
import { api } from '../../api/client';
import { useAuthStore } from '../../stores/useAuthStore';

const PROP_TIERS = [
  { segment: 'FNO_IN', tier_name: '₹25L NFO Intraday', starting_capital: '2500000' },
  { segment: 'EQUITY_US', tier_name: '$100K US Equity', starting_capital: '100000' },
  { segment: 'CRYPTO', tier_name: '$50K Crypto Perps', starting_capital: '50000' },
];

export function PropChallengePanel() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [challenges, setChallenges] = useState<
    Awaited<ReturnType<typeof api.listPropChallenges>>
  >([]);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    if (!isAuthenticated) return;
    api
      .listPropChallenges()
      .then(setChallenges)
      .catch(() => {});
  };

  useEffect(load, [isAuthenticated]);

  const enroll = async (t: (typeof PROP_TIERS)[number]) => {
    setErr(null);
    if (!isAuthenticated) {
      setErr('Sign in to start a Prop-Firm Evaluation Challenge.');
      return;
    }
    try {
      await api.startPropChallenge(t);
      load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to start challenge';
      setErr(msg.charAt(0).toUpperCase() + msg.slice(1));
    }
  };

  return (
    <div className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-3 text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-bold uppercase text-[#EAECEF]">
          <Award className="h-4 w-4 text-[#F59E0B]" />
          Prop-Firm Evaluation Sandbox
        </div>
        <span className="mono text-[10px] text-[#848E9C]">5% Daily · 10% Max DD · 8% Target</span>
      </div>

      {err && (
        <div className="flex items-center gap-1.5 rounded border border-[#F23645]/40 bg-[#F23645]/10 p-2 text-[#F23645]">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{err}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {PROP_TIERS.map((t) => (
          <button
            key={t.tier_name}
            type="button"
            onClick={() => void enroll(t)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-left hover:border-[#3B82F6]"
          >
            <div className="font-semibold text-[#EAECEF]">{t.tier_name}</div>
            <div className="mt-0.5 mono text-[10px] text-[#3B82F6]">Start Challenge →</div>
          </button>
        ))}
      </div>

      {challenges.map((c) => {
        const start = Math.max(1, Number(c.starting_capital));
        const cur = Number(c.current_equity);
        const dayStart = Math.max(1, Number(c.day_start_equity));
        const dailyLossPct = Math.max(0, ((dayStart - cur) / dayStart) * 100);
        const totalDdPct = Math.max(0, ((start - cur) / start) * 100);
        const profitPct = Math.max(0, ((cur - start) / start) * 100);

        return (
          <div
            key={c.challenge_id}
            className="space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-3"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#EAECEF]">
                {c.tier_name} ({c.segment})
              </span>
              <span
                className={`mono text-[11px] font-bold ${
                  c.status === 'PASSED'
                    ? 'text-[#089981]'
                    : c.status === 'FAILED'
                      ? 'text-[#F23645]'
                      : 'text-[#3B82F6]'
                }`}
              >
                {c.status}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 mono text-[10px]">
              <div>
                <div className="flex justify-between text-[#848E9C]">
                  <span>Daily Loss (5% max)</span>
                  <span className={dailyLossPct >= 3.5 ? 'text-[#F59E0B]' : ''}>
                    {dailyLossPct.toFixed(2)}%
                  </span>
                </div>
                <div className="mt-1 h-1.5 rounded bg-[#171C28]">
                  <div
                    className={`h-full rounded ${
                      dailyLossPct >= 4.5
                        ? 'bg-[#F23645]'
                        : dailyLossPct >= 3.5
                          ? 'bg-[#F59E0B]'
                          : 'bg-[#089981]'
                    }`}
                    style={{ width: `${Math.min(100, (dailyLossPct / 5) * 100)}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[#848E9C]">
                  <span>Profit Target (8%)</span>
                  <span className="text-[#089981]">{profitPct.toFixed(2)}%</span>
                </div>
                <div className="mt-1 h-1.5 rounded bg-[#171C28]">
                  <div
                    className="h-full rounded bg-[#089981]"
                    style={{ width: `${Math.min(100, (profitPct / 8) * 100)}%` }}
                  />
                </div>
              </div>

              <div className="text-[#848E9C]">
                Max DD: {totalDdPct.toFixed(2)}% / 10%
              </div>
              <div className="text-right text-[#848E9C]">
                Days: {c.trading_days_completed} / {c.min_trading_days}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
