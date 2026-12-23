import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Globe, TrendingDown, TrendingUp } from 'lucide-react';
import { api } from '../../api/client';
import {
  formatBaselineMoney,
  type BaselineCurrency,
  type FxAttributionResponse,
  type FxUsdtMode,
} from '../../types/fx';

interface FxAttributionCardProps {
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  baseline: BaselineCurrency;
  usdtMode: FxUsdtMode;
  days?: number;
}

export function FxAttributionCard({
  mode,
  baseline,
  usdtMode,
  days = 30,
}: FxAttributionCardProps) {
  const [data, setData] = useState<FxAttributionResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getFxAttribution({ mode, baseline, usdtMode, days })
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, baseline, usdtMode, days]);

  if (loading && !data) {
    return (
      <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4 text-xs text-[#848E9C]">
        Computing FX return attribution...
      </div>
    );
  }
  if (!data) return null;

  const waterfallRows = [
    {
      label: 'Pure Asset Return',
      sub: 'Strategy skill @ entry FX',
      val: data.asset_pnl_home,
      pct: data.asset_return_pct,
      color: '#3B82F6',
    },
    {
      label: 'Deployed Principal FX',
      sub: 'FX move on deployed capital',
      val: data.principal_fx_home,
      pct: data.fx_return_pct,
      color: data.principal_fx_home >= 0 ? '#089981' : '#F23645',
    },
    {
      label: 'Cross-Term (FX × PnL)',
      sub: 'FX erosion / boost on gains',
      val: data.cross_term_home,
      pct: data.cross_term_pct,
      color: '#F59E0B',
    },
    {
      label: 'Idle Foreign Cash FX',
      sub: 'Uninvested cash drift',
      val: data.idle_cash_fx_home,
      pct: data.idle_cash_fx_pct,
      color: '#848E9C',
    },
  ];

  const maxAbs = Math.max(
    1,
    ...waterfallRows.map((r) => Math.abs(r.pct)),
    Math.abs(data.net_home_return_pct)
  );

  return (
    <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-4 space-y-3">
      {/* Header & Sensitivity Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2433] pb-2.5">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-[#22D3EE]" />
          <span className="text-xs font-bold uppercase tracking-wide text-[#EAECEF]">
            FX Return Attribution Waterfall ({data.baseline_currency} Baseline · {data.lookback_days}D)
          </span>
          <span
            className={`mono rounded px-1.5 py-0.5 text-[10px] font-semibold ${
              data.market_status === 'LIVE'
                ? 'bg-[#089981]/15 text-[#089981]'
                : 'bg-[#F59E0B]/15 text-[#F59E0B]'
            }`}
          >
            FX: {data.market_status === 'LIVE' ? 'LIVE' : 'WEEKEND CARRY'}
          </span>
        </div>

        <div className="mono flex flex-wrap items-center gap-3 text-[10px] text-[#848E9C] tabular-nums">
          <span>
            Foreign Exposure:{' '}
            <strong className="text-[#EAECEF]">
              {formatBaselineMoney(data.net_foreign_exposure_home, data.baseline_currency)}
            </strong>{' '}
            ({data.foreign_nav_share_pct.toFixed(1)}% NAV)
          </span>
          <span>
            ±1% FX Move:{' '}
            <strong className="text-[#22D3EE]">
              ±{formatBaselineMoney(data.fx_sensitivity_1pct_home, data.baseline_currency)}
            </strong>
          </span>
          <span>
            USDT/USD: <strong className="text-[#EAECEF]">{data.usdt_usd_peg.toFixed(4)}</strong>
          </span>
          <Link
            to="/profile?tab=fx"
            className="flex items-center gap-0.5 font-semibold text-[#3B82F6] hover:underline"
          >
            FX &amp; Macro <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {/* Insight Banner */}
      <div className="flex items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#EAECEF]">
        {data.principal_fx_home + data.idle_cash_fx_home >= 0 ? (
          <TrendingUp className="h-3.5 w-3.5 shrink-0 text-[#089981]" />
        ) : (
          <TrendingDown className="h-3.5 w-3.5 shrink-0 text-[#F23645]" />
        )}
        <span>{data.insight}</span>
      </div>

      {/* 4-Part Waterfall + Net */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-6">
          {waterfallRows.map((row) => {
            const widthPct = Math.min(100, (Math.abs(row.pct) / maxAbs) * 100);
            return (
              <div key={row.label} className="space-y-0.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#EAECEF]">
                    {row.label}{' '}
                    <span className="text-[10px] font-normal text-[#848E9C]">· {row.sub}</span>
                  </span>
                  <span
                    className="mono font-bold tabular-nums"
                    style={{ color: row.val >= 0 ? row.color : '#F23645' }}
                  >
                    {row.pct >= 0 ? '+' : ''}
                    {row.pct.toFixed(2)}% ({formatBaselineMoney(row.val, data.baseline_currency)})
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded bg-[#0B0E14]">
                  <div
                    className="h-full rounded transition-all"
                    style={{ width: `${Math.max(2, widthPct)}%`, backgroundColor: row.color }}
                  />
                </div>
              </div>
            );
          })}

          <div className="flex items-center justify-between border-t border-[#1E2433] pt-2 text-xs">
            <span className="font-bold uppercase tracking-wide text-[#EAECEF]">
              = Net {data.baseline_currency} Return
            </span>
            <span
              className={`mono text-sm font-bold tabular-nums ${
                data.net_home_pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
              }`}
            >
              {data.net_home_return_pct >= 0 ? '+' : ''}
              {data.net_home_return_pct.toFixed(2)}% (
              {formatBaselineMoney(data.net_home_pnl, data.baseline_currency)})
            </span>
          </div>
        </div>

        {/* Per-Currency FX Rate & Impact Table */}
        <div className="overflow-x-auto lg:col-span-6">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                <th className="py-1.5">Currency</th>
                <th className="py-1.5 text-right">Start FX</th>
                <th className="py-1.5 text-right">Live FX</th>
                <th className="py-1.5 text-right">FX Δ%</th>
                <th className="py-1.5 text-right">Home Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {data.currencies.map((c) => {
                const fxChg =
                  c.start_fx_to_baseline > 0
                    ? ((c.live_fx_to_baseline - c.start_fx_to_baseline) / c.start_fx_to_baseline) *
                      100
                    : 0;
                return (
                  <tr key={c.currency} className="hover:bg-[#171C28]">
                    <td className="mono py-2 font-bold text-[#EAECEF]">
                      {c.currency}
                      {!c.is_foreign && (
                        <span className="ml-1.5 rounded bg-[#3B82F6]/15 px-1 py-0.5 text-[9px] text-[#3B82F6]">
                          HOME
                        </span>
                      )}
                    </td>
                    <td className="mono py-2 text-right tabular-nums text-[#848E9C]">
                      {c.start_fx_to_baseline.toFixed(4)}
                    </td>
                    <td className="mono py-2 text-right tabular-nums text-[#EAECEF]">
                      {c.live_fx_to_baseline.toFixed(4)}
                    </td>
                    <td
                      className={`mono py-2 text-right font-semibold tabular-nums ${
                        fxChg > 0
                          ? 'text-[#089981]'
                          : fxChg < 0
                            ? 'text-[#F23645]'
                            : 'text-[#848E9C]'
                      }`}
                    >
                      {fxChg >= 0 ? '+' : ''}
                      {fxChg.toFixed(2)}%
                    </td>
                    <td className="mono py-2 text-right font-bold tabular-nums text-[#EAECEF]">
                      {formatBaselineMoney(c.home_equity_now, data.baseline_currency)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
