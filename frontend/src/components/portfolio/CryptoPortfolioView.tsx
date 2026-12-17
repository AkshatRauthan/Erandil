import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ExternalLink } from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore } from '../../stores/useMarketStore';
import type { CryptoRiskResponse } from '../../types/portfolio';
import { formatMoney, formatPrice } from '../../utils/format';

export function CryptoPortfolioView({ accountId }: { accountId: string }) {
  const navigate = useNavigate();
  const { setSelectedSymbolId } = useMarketStore();
  const [risk, setRisk] = useState<CryptoRiskResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getCryptoRisk(accountId)
      .then((res) => {
        if (!cancelled) setRisk(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  return (
    <div className="space-y-4">
      {/* Row 1: Leverage, Margin, Funding & BTC-Equiv Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Effective Account Leverage</div>
          <div className="mt-1 mono text-lg font-bold text-[#EAECEF]">
            {(risk?.effective_leverage ?? 0).toFixed(2)}x
          </div>
          <div className="mt-0.5 text-[11px] text-[#848E9C]">Perp Notional / Equity</div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Margin Ratio</div>
          <div
            className={`mt-1 mono text-lg font-bold ${
              (risk?.margin_ratio_pct ?? 0) > 60 ? 'text-[#F23645]' : 'text-[#089981]'
            }`}
          >
            {(risk?.margin_ratio_pct ?? 0).toFixed(1)}%
          </div>
          <div className="mt-0.5 text-[11px] text-[#848E9C]">Blocked Margin / Equity</div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Price Alpha vs Funding</div>
          <div
            className={`mt-1 mono text-lg font-bold ${
              (risk?.price_alpha_pnl_usdt ?? 0) >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
            }`}
          >
            {formatMoney(risk?.price_alpha_pnl_usdt ?? 0, 'USD')}
          </div>
          <div className="mt-0.5 mono text-[11px] text-[#F59E0B]">
            Funding: {formatMoney(risk?.cumulative_funding_usdt ?? 0, 'USD')}
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
          <div className="text-[10px] uppercase text-[#848E9C]">Net BTC-Equiv Exposure</div>
          <div className="mt-1 mono text-lg font-bold text-[#3B82F6]">
            {formatMoney(risk?.btc_equiv_notional ?? 0, 'USD', 0)}
          </div>
          <div className="mt-0.5 text-[11px] text-[#848E9C]">Beta-weighted net notional</div>
        </div>
      </div>

      {risk?.correlation_warning && (
        <div className="flex items-center gap-2 rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#F59E0B]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{risk.correlation_warning}</span>
        </div>
      )}

      {/* Row 2: Liquidation Radar (60%) + Spot Inventory (40%) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-md border border-[#1E2433] bg-[#12161F] lg:col-span-7">
          <div className="flex items-center justify-between border-b border-[#1E2433] px-4 py-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Perpetual Positions &amp; Liquidation Radar
            </span>
            <span className="mono text-[11px] text-[#848E9C]">
              {risk?.perp_positions.length ?? 0} perps
            </span>
          </div>
          <div className="max-h-[260px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
                <tr className="border-b border-[#1E2433]">
                  <th className="px-3 py-2">Pair</th>
                  <th className="px-2 py-2">Side</th>
                  <th className="px-2 py-2 text-right">Entry</th>
                  <th className="px-2 py-2 text-right">Mark</th>
                  <th className="px-2 py-2 text-right">Liq Price</th>
                  <th className="px-2 py-2 text-right">Dist to Liq</th>
                  <th className="px-3 py-2 text-right">uPnL</th>
                </tr>
              </thead>
              <tbody>
                {(risk?.perp_positions ?? []).map((p) => (
                  <tr
                    key={p.symbol_id}
                    onClick={() => {
                      setSelectedSymbolId(p.symbol_id);
                      navigate('/scalper');
                    }}
                    className="cursor-pointer border-b border-[#1E2433]/60 hover:bg-[#171C28]/60"
                  >
                    <td className="px-3 py-2 font-bold text-[#EAECEF]">{p.symbol}</td>
                    <td
                      className={`px-2 py-2 mono text-[10px] font-bold ${
                        p.side === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {p.side} {p.leverage}x
                    </td>
                    <td className="px-2 py-2 text-right mono text-[#848E9C]">
                      {formatPrice(p.entry_price)}
                    </td>
                    <td className="px-2 py-2 text-right mono">{formatPrice(p.mark_price)}</td>
                    <td className="px-2 py-2 text-right mono text-[#F59E0B]">
                      {formatPrice(p.liq_price)}
                    </td>
                    <td
                      className={`px-2 py-2 text-right mono font-bold ${
                        p.dist_to_liq_pct < 5 ? 'text-[#F23645]' : 'text-[#089981]'
                      }`}
                    >
                      {p.dist_to_liq_pct.toFixed(1)}%
                    </td>
                    <td
                      className={`px-3 py-2 text-right mono font-bold ${
                        p.upnl_usd >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatMoney(p.upnl_usd, 'USD')}
                    </td>
                  </tr>
                ))}
                {(risk?.perp_positions ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-[#848E9C]">
                      No open USDT-M Perpetual positions.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-md border border-[#1E2433] bg-[#12161F] lg:col-span-5">
          <div className="flex items-center justify-between border-b border-[#1E2433] px-4 py-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Spot Inventory
            </span>
            <span className="mono text-[11px] text-[#848E9C]">
              {risk?.spot_holdings.length ?? 0} assets
            </span>
          </div>
          <div className="max-h-[260px] overflow-auto p-3 space-y-2">
            {(risk?.spot_holdings ?? []).map((s) => (
              <div
                key={s.symbol_id}
                className="flex items-center justify-between rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-bold text-[#EAECEF]">{s.symbol}</div>
                  <div className="mono text-[10px] text-[#848E9C]">
                    {s.qty} @ {formatPrice(s.avg_entry)}
                  </div>
                </div>
                <div className="flex items-center gap-2 mono">
                  <div className="text-right">
                    <div className="text-[#EAECEF]">{formatMoney(s.notional_usd, 'USD')}</div>
                    <div className={s.upnl_usd >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
                      {formatMoney(s.upnl_usd, 'USD')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSymbolId(s.symbol_id);
                      navigate('/');
                    }}
                    className="text-[#3B82F6]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {(risk?.spot_holdings ?? []).length === 0 && (
              <div className="py-8 text-center text-xs text-[#848E9C]">
                No Spot Crypto holdings.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
