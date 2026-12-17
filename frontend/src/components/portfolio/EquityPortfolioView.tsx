import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ExternalLink, X } from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore, useToastStore } from '../../stores/useMarketStore';
import { formatMoney, formatPrice } from '../../utils/format';

export function EquityPortfolioView({
  region,
  totalNav,
  grossPnl,
  fees,
}: {
  region: 'IN' | 'US';
  totalNav: number;
  grossPnl: number;
  fees: number;
}) {
  const navigate = useNavigate();
  const {
    positions,
    orders,
    instrumentById,
    ticks,
    prevCloseById,
    accounts,
    activeAccountId,
    refreshAccountState,
    setSelectedSymbolId,
  } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = region === 'IN' ? 'INR' : 'USD';
  const exchanges = region === 'IN' ? new Set(['NSE', 'BSE']) : new Set(['NASDAQ', 'NYSE']);

  const holdings = useMemo(() => {
    const slSymbols = new Set(
      orders
        .filter((o) => o.order_type === 'SL' || o.order_type === 'SL_M')
        .map((o) => o.symbol_id)
    );
    return positions
      .filter((p) => {
        if (Number(p.net_qty) === 0) return false;
        const inst = instrumentById[p.symbol_id];
        const exch = inst?.instrument_key.split(':')[0] ?? '';
        return exchanges.has(exch);
      })
      .map((p) => {
        const inst = instrumentById[p.symbol_id];
        const key = inst?.instrument_key ?? `#${p.symbol_id}`;
        const sym = key.split(':')[1] ?? key;
        const qty = Number(p.net_qty);
        const avg = Number(p.avg_entry_price);
        const ltp = ticks[p.symbol_id] ? Number(ticks[p.symbol_id].ltp) : avg;
        const pc = prevCloseById[p.symbol_id] ?? avg;
        const dayPnl = (ltp - pc) * qty;
        const upnl = (ltp - avg) * qty;
        const notional = Math.abs(qty) * ltp;
        const weight = totalNav > 0 ? (notional / totalNav) * 100 : 0;
        return {
          symbol_id: p.symbol_id,
          key,
          sym,
          product: p.product_type,
          qty,
          avg,
          ltp,
          dayPnl,
          upnl,
          notional,
          weight,
          hasSl: slSymbols.has(p.symbol_id),
        };
      });
  }, [positions, orders, instrumentById, ticks, prevCloseById, region, totalNav]);

  const grossExposure = holdings.reduce((s, h) => s + h.notional, 0);
  const maxWeight = holdings.reduce((m, h) => Math.max(m, h.weight), 0);
  const costDrag = grossPnl !== 0 ? (fees / Math.abs(grossPnl)) * 100 : 0;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left 65%: Open Holdings Risk Table */}
      <div className="rounded-md border border-[#1E2433] bg-[#12161F] lg:col-span-8">
        <div className="flex items-center justify-between border-b border-[#1E2433] px-4 py-2.5">
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            {region === 'IN' ? 'India NSE/BSE' : 'US NASDAQ/NYSE'} Open Holdings &amp; Risk
          </span>
          <span className="mono text-[11px] text-[#848E9C]">{holdings.length} active</span>
        </div>

        <div className="max-h-[280px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] text-[10px] uppercase text-[#848E9C]">
              <tr className="border-b border-[#1E2433]">
                <th className="px-4 py-2">Symbol</th>
                <th className="px-2 py-2">Prod</th>
                <th className="px-2 py-2 text-right">Qty</th>
                <th className="px-2 py-2 text-right">Avg</th>
                <th className="px-2 py-2 text-right">LTP</th>
                <th className="px-2 py-2 text-right">Day PnL</th>
                <th className="px-2 py-2 text-right">Unrealized</th>
                <th className="px-2 py-2 text-right">Weight</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {holdings.map((h) => (
                <tr key={h.symbol_id} className="border-b border-[#1E2433]/60 hover:bg-[#171C28]/60">
                  <td className="px-4 py-2 font-bold text-[#EAECEF]">
                    {h.sym}
                    {!h.hasSl && (
                      <span className="ml-1.5 rounded bg-[#F59E0B]/20 px-1 py-0.5 text-[9px] text-[#F59E0B]">
                        NO SL
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 mono text-[10px] text-[#848E9C]">{h.product}</td>
                  <td className="px-2 py-2 text-right mono">{h.qty}</td>
                  <td className="px-2 py-2 text-right mono text-[#848E9C]">{formatPrice(h.avg)}</td>
                  <td className="px-2 py-2 text-right mono">{formatPrice(h.ltp)}</td>
                  <td
                    className={`px-2 py-2 text-right mono ${
                      h.dayPnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {formatMoney(h.dayPnl, currency)}
                  </td>
                  <td
                    className={`px-2 py-2 text-right mono font-bold ${
                      h.upnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                    }`}
                  >
                    {formatMoney(h.upnl, currency)}
                  </td>
                  <td className="px-2 py-2 text-right mono text-[#848E9C]">
                    {h.weight.toFixed(1)}%
                  </td>
                  <td className="px-4 py-2 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        title="Open in Terminal"
                        onClick={() => {
                          setSelectedSymbolId(h.symbol_id);
                          navigate('/');
                        }}
                        className="text-[#3B82F6] hover:opacity-80"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Close Holding"
                        onClick={async () => {
                          if (!activeAccount?.id) return;
                          await api.exitPositions(activeAccount.id, h.symbol_id);
                          await refreshAccountState();
                          pushToast({ title: `Closed ${h.sym}`, tone: 'info' });
                        }}
                        className="text-[#F23645] hover:opacity-80"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {holdings.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-xs text-[#848E9C]">
                    No open {region === 'IN' ? 'India' : 'US'} equity holdings.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Right 35%: Concentration & Cost Drag Panel */}
      <div className="flex flex-col justify-between gap-3 rounded-md border border-[#1E2433] bg-[#12161F] p-3 lg:col-span-4">
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
              Concentration &amp; Cost Drag
            </span>
            {maxWeight > 25 && (
              <span className="flex items-center gap-1 rounded bg-[#F59E0B]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#F59E0B]">
                <AlertTriangle className="h-3 w-3" />
                &gt;25% Name Risk
              </span>
            )}
          </div>

          <div className="space-y-2">
            {holdings.slice(0, 4).map((h) => (
              <div key={h.symbol_id} className="space-y-1 text-xs">
                <div className="flex justify-between mono text-[11px]">
                  <span className="text-[#EAECEF]">{h.sym}</span>
                  <span className={h.weight > 25 ? 'text-[#F59E0B]' : 'text-[#848E9C]'}>
                    {h.weight.toFixed(1)}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded bg-[#0B0E14]">
                  <div
                    className={`h-full ${h.weight > 25 ? 'bg-[#F59E0B]' : 'bg-[#3B82F6]'}`}
                    style={{ width: `${Math.min(100, h.weight)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-1.5 border-t border-[#1E2433] pt-2.5 mono text-xs">
          <div className="flex justify-between">
            <span className="text-[#848E9C]">Gross Equity Exposure</span>
            <span className="font-bold text-[#EAECEF]">{formatMoney(grossExposure, currency)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#848E9C]">Brokerage &amp; STT/SEC</span>
            <span className="text-[#F59E0B]">{formatMoney(fees, currency)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#848E9C]">Total Cost Drag</span>
            <span className={costDrag > 15 ? 'text-[#F23645]' : 'text-[#089981]'}>
              {costDrag.toFixed(2)}%
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
