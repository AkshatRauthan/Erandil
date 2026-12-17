import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Award, ShieldCheck } from 'lucide-react';
import { api } from '../api/client';

export function VerifiedTearsheetPage() {
  const { handle = '', segment = 'EQUITY_IN' } = useParams();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getPublicTearsheet>> | null>(
    null
  );
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!handle) return;
    api
      .getPublicTearsheet(handle, segment)
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : 'Tearsheet unavailable'));
  }, [handle, segment]);

  const runVerify = async () => {
    try {
      const res = await api.verifyPublicTearsheet(handle, segment);
      setVerifyMsg(
        res.is_valid
          ? `Verified ${res.total_entries_verified} ledger entries • 0 tampered records`
          : `TAMPER DETECTED at ledger ID #${res.broken_at_entry_id}`
      );
    } catch (e) {
      setVerifyMsg(e instanceof Error ? e.message : 'Verification failed');
    }
  };

  if (err) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0B0E14] p-6 text-xs text-[#F23645]">
        {err}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0B0E14] p-6 text-xs text-[#848E9C]">
        Loading verified tearsheet...
      </div>
    );
  }

  const headShort = `${data.chain_head_hash.slice(0, 8)}...${data.chain_head_hash.slice(-6)}`;

  return (
    <div className="min-h-screen bg-[#0B0E14] p-6 text-[#EAECEF]">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-[#1E2433] bg-[#12161F] p-5">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold">{data.display_name}</h1>
              <span className="mono text-xs text-[#848E9C]">@{data.handle}</span>
              <span className="rounded bg-[#171C28] px-2 py-0.5 mono text-[11px] text-[#3B82F6]">
                {data.segment}
              </span>
            </div>
            {data.bio && <p className="mt-1 text-xs text-[#848E9C]">{data.bio}</p>}
            {data.prop_badges.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {data.prop_badges.map((b) => (
                  <span
                    key={b}
                    className="inline-flex items-center gap-1 rounded border border-[#089981]/40 bg-[#089981]/15 px-2 py-0.5 text-[11px] text-[#089981]"
                  >
                    <Award className="h-3 w-3" /> {b} PASSED
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col items-end gap-2">
            <div className="inline-flex items-center gap-1.5 rounded border border-[#089981]/50 bg-[#089981]/15 px-3 py-1 mono text-xs font-semibold text-[#089981]">
              <ShieldCheck className="h-4 w-4" />
              CRYPTOGRAPHICALLY VERIFIED · {headShort}
            </div>
            <button
              type="button"
              onClick={() => void runVerify()}
              className="rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1 text-xs text-[#EAECEF] hover:border-[#3B82F6]"
            >
              Verify Ledger Integrity
            </button>
            {verifyMsg && (
              <span className="mono text-[11px] text-[#089981]">{verifyMsg}</span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          {[
            { label: 'Net PnL', val: data.net_pnl },
            { label: 'Sharpe', val: data.sharpe_ratio.toFixed(2) },
            { label: 'Sortino', val: data.sortino_ratio.toFixed(2) },
            { label: 'Profit Factor', val: data.profit_factor.toFixed(2) },
            { label: 'Win Rate', val: `${data.win_rate.toFixed(1)}%` },
            { label: 'Max DD', val: `${data.max_drawdown_pct.toFixed(2)}%` },
          ].map((k) => (
            <div key={k.label} className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
              <div className="text-[10px] uppercase text-[#848E9C]">{k.label}</div>
              <div className="mt-1 mono text-sm font-bold">{k.val}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
