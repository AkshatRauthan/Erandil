import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CandlestickChart, Layers, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { OptionChainResponse, Side } from '../types/api';
import { formatPrice } from '../utils/format';

interface StagedLeg {
  id: string;
  symbolId: number;
  instrumentKey: string;
  side: Side;
  qty: string;
  ltp: string;
}

export function OptionChainPage() {
  const navigate = useNavigate();
  const { accounts, activeAccountId, refreshAccountState, setSelectedSymbolId, instrumentMetaById } =
    useMarketStore();
  const pushToast = useToastStore((s) => s.push);
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  const [underlying, setUnderlying] = useState<'NIFTY' | 'BANKNIFTY'>('NIFTY');
  const [chain, setChain] = useState<OptionChainResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [basket, setBasket] = useState<StagedLeg[]>([]);
  const [executingBasket, setExecutingBasket] = useState(false);

  const loadChain = async () => {
    setLoading(true);
    try {
      const data = await api.getOptionChain(underlying);
      setChain(data);
    } catch {
      setChain(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadChain();
  }, [underlying]);

  const defaultQtyFor = (symbolId: number) => {
    const lot = instrumentMetaById[symbolId]?.lot_size;
    return lot ?? (underlying === 'BANKNIFTY' ? '15' : '75');
  };

  const quickTrade = async (symbolId: number, instrumentKey: string, side: Side) => {
    if (!activeAccount) {
      pushToast({ title: 'No active account', tone: 'bear' });
      return;
    }
    try {
      const order = await api.placeOrder({
        account_id: activeAccount.id,
        symbol_id: symbolId,
        side,
        order_type: 'MARKET',
        product_type: 'NRML',
        qty: defaultQtyFor(symbolId),
      });
      pushToast({
        title: `${side} ${instrumentKey}`,
        detail: `${order.qty} @ ${order.avg_fill_price ?? 'MKT'} (${order.status})`,
        tone: side === 'BUY' ? 'bull' : 'bear',
      });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Option Order Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const stageLeg = (symbolId: number, instrumentKey: string, side: Side, ltp?: string | null) => {
    setBasket((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        symbolId,
        instrumentKey,
        side,
        qty: defaultQtyFor(symbolId),
        ltp: ltp ?? '0',
      },
    ]);
  };

  const executeBasket = async () => {
    if (!activeAccount || basket.length === 0) return;
    setExecutingBasket(true);
    try {
      const res = await api.executeBasketOrder(
        activeAccount.id,
        basket.map((leg) => ({
          symbol_id: leg.symbolId,
          side: leg.side,
          order_type: 'MARKET',
          product_type: 'NRML',
          qty: leg.qty,
        }))
      );
      pushToast({
        title: `Basket Executed (${res.executed_legs.length} legs)`,
        detail: res.hedge_margin_relief_applied
          ? 'Hedge margin relief applied'
          : 'Standard margin applied',
        tone: 'bull',
      });
      setBasket([]);
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Basket Execution Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    } finally {
      setExecutingBasket(false);
    }
  };

  const spot = chain?.spot_price ? Number(chain.spot_price) : null;
  let atmStrike: number | null = null;
  if (spot !== null && chain?.strikes.length) {
    atmStrike = chain.strikes.reduce(
      (best, row) => (Math.abs(row.strike - spot) < Math.abs(best - spot) ? row.strike : best),
      chain.strikes[0].strike
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14]">
      {/* Header Bar */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#1E2433] bg-[#12161F] px-4">
        <div className="flex items-center gap-4">
          <h1 className="text-sm font-bold">Option Chain &amp; Greeks</h1>
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-xs">
            {(['NIFTY', 'BANKNIFTY'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => setUnderlying(u)}
                className={`rounded px-3 py-1 font-semibold transition-colors ${
                  underlying === u ? 'bg-[#3B82F6] text-white' : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {u}
              </button>
            ))}
          </div>
          {chain && (
            <div className="flex items-center gap-3 text-xs text-[#848E9C]">
              <span>
                Spot:{' '}
                <strong className="mono text-[#EAECEF]">
                  {spot !== null ? formatPrice(spot) : '—'}
                </strong>
              </span>
              <span>
                Expiry: <strong className="mono text-[#EAECEF]">{chain.expiry}</strong>
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadChain()}
          className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#EAECEF] hover:bg-[#171C28]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Chain Table */}
      <div className="flex-1 overflow-auto">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-[#12161F] text-[11px] text-[#848E9C] border-b border-[#1E2433]">
            <tr>
              <th className="px-2 py-2 text-right font-medium">CE OI</th>
              <th className="px-2 py-2 text-right font-medium">IV%</th>
              <th className="px-2 py-2 text-right font-medium">Delta</th>
              <th className="px-2 py-2 text-right font-medium">Theta</th>
              <th className="px-2 py-2 text-right font-medium">CE LTP</th>
              <th className="px-2 py-2 text-center font-medium">CE Actions</th>
              <th className="bg-[#171C28] px-4 py-2 text-center font-bold text-[#EAECEF]">STRIKE</th>
              <th className="px-2 py-2 text-center font-medium">PE Actions</th>
              <th className="px-2 py-2 text-left font-medium">PE LTP</th>
              <th className="px-2 py-2 text-left font-medium">Theta</th>
              <th className="px-2 py-2 text-left font-medium">Delta</th>
              <th className="px-2 py-2 text-left font-medium">IV%</th>
              <th className="px-2 py-2 text-left font-medium">PE OI</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2433]/60">
            {chain?.strikes.map((row) => {
              const isAtm = row.strike === atmStrike;
              const ceItm = spot !== null && row.strike < spot;
              const peItm = spot !== null && row.strike > spot;
              return (
                <tr
                  key={row.strike}
                  className={`hover:bg-[#171C28]/80 ${isAtm ? 'ring-1 ring-inset ring-[#F59E0B]/50' : ''}`}
                >
                  <td className={`mono px-2 py-2 text-right ${ceItm ? 'bg-[#089981]/5' : ''}`}>
                    {row.ce.open_interest?.toLocaleString() ?? '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-right text-[#848E9C] ${ceItm ? 'bg-[#089981]/5' : ''}`}>
                    {row.ce.greeks ? `${(row.ce.greeks.iv * 100).toFixed(1)}%` : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-right text-[#848E9C] ${ceItm ? 'bg-[#089981]/5' : ''}`}>
                    {row.ce.greeks ? row.ce.greeks.delta.toFixed(2) : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-right text-[#848E9C] ${ceItm ? 'bg-[#089981]/5' : ''}`}>
                    {row.ce.greeks ? row.ce.greeks.theta.toFixed(1) : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-right font-semibold text-[#089981] ${ceItm ? 'bg-[#089981]/5' : ''}`}>
                    {row.ce.ltp ? formatPrice(row.ce.ltp) : '—'}
                  </td>
                  <td className="px-2 py-1.5 text-center">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void quickTrade(row.ce.symbol_id, row.ce.instrument_key, 'BUY')}
                        className="rounded bg-[#089981]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#089981] hover:bg-[#089981] hover:text-white"
                      >
                        B
                      </button>
                      <button
                        type="button"
                        onClick={() => void quickTrade(row.ce.symbol_id, row.ce.instrument_key, 'SELL')}
                        className="rounded bg-[#F23645]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#F23645] hover:bg-[#F23645] hover:text-white"
                      >
                        S
                      </button>
                      <button
                        type="button"
                        title="Stage BUY leg in Basket"
                        onClick={() => stageLeg(row.ce.symbol_id, row.ce.instrument_key, 'BUY', row.ce.ltp)}
                        className="rounded border border-[#1E2433] p-0.5 text-[#848E9C] hover:text-[#3B82F6]"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Open Chart in Terminal"
                        onClick={() => {
                          setSelectedSymbolId(row.ce.symbol_id);
                          navigate('/');
                        }}
                        className="rounded border border-[#1E2433] p-0.5 text-[#848E9C] hover:text-[#EAECEF]"
                      >
                        <CandlestickChart className="h-3 w-3" />
                      </button>
                    </div>
                  </td>

                  <td
                    className={`mono bg-[#171C28] px-4 py-2 text-center font-bold ${
                      isAtm ? 'text-[#F59E0B]' : 'text-[#EAECEF]'
                    }`}
                  >
                    {row.strike}
                  </td>

                  <td className="px-2 py-1.5 text-center">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void quickTrade(row.pe.symbol_id, row.pe.instrument_key, 'BUY')}
                        className="rounded bg-[#089981]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#089981] hover:bg-[#089981] hover:text-white"
                      >
                        B
                      </button>
                      <button
                        type="button"
                        onClick={() => void quickTrade(row.pe.symbol_id, row.pe.instrument_key, 'SELL')}
                        className="rounded bg-[#F23645]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#F23645] hover:bg-[#F23645] hover:text-white"
                      >
                        S
                      </button>
                      <button
                        type="button"
                        title="Stage SELL leg in Basket"
                        onClick={() => stageLeg(row.pe.symbol_id, row.pe.instrument_key, 'SELL', row.pe.ltp)}
                        className="rounded border border-[#1E2433] p-0.5 text-[#848E9C] hover:text-[#3B82F6]"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        title="Open Chart in Terminal"
                        onClick={() => {
                          setSelectedSymbolId(row.pe.symbol_id);
                          navigate('/');
                        }}
                        className="rounded border border-[#1E2433] p-0.5 text-[#848E9C] hover:text-[#EAECEF]"
                      >
                        <CandlestickChart className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                  <td className={`mono px-2 py-2 text-left font-semibold text-[#F23645] ${peItm ? 'bg-[#F23645]/5' : ''}`}>
                    {row.pe.ltp ? formatPrice(row.pe.ltp) : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-left text-[#848E9C] ${peItm ? 'bg-[#F23645]/5' : ''}`}>
                    {row.pe.greeks ? row.pe.greeks.theta.toFixed(1) : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-left text-[#848E9C] ${peItm ? 'bg-[#F23645]/5' : ''}`}>
                    {row.pe.greeks ? row.pe.greeks.delta.toFixed(2) : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-left text-[#848E9C] ${peItm ? 'bg-[#F23645]/5' : ''}`}>
                    {row.pe.greeks ? `${(row.pe.greeks.iv * 100).toFixed(1)}%` : '—'}
                  </td>
                  <td className={`mono px-2 py-2 text-left ${peItm ? 'bg-[#F23645]/5' : ''}`}>
                    {row.pe.open_interest?.toLocaleString() ?? '—'}
                  </td>
                </tr>
              );
            })}
            {!chain?.strikes.length && (
              <tr>
                <td colSpan={13} className="py-12 text-center text-[#848E9C]">
                  {loading ? 'Loading option chain...' : 'No option chain data available yet.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Multi-Leg Strategy Basket Tray */}
      {basket.length > 0 && (
        <div className="shrink-0 border-t border-[#1E2433] bg-[#12161F] p-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold">
              <Layers className="h-4 w-4 text-[#3B82F6]" />
              Strategy Basket ({basket.length} legs)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setBasket([])}
                className="rounded border border-[#1E2433] px-2.5 py-1 text-xs text-[#848E9C] hover:text-[#EAECEF]"
              >
                Clear
              </button>
              <button
                type="button"
                disabled={executingBasket}
                onClick={() => void executeBasket()}
                className="rounded bg-[#3B82F6] px-3 py-1 text-xs font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50"
              >
                {executingBasket ? 'Executing...' : 'Execute Basket (Hedge Margin)'}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {basket.map((leg) => (
              <div
                key={leg.id}
                className="flex items-center gap-2 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() =>
                    setBasket((prev) =>
                      prev.map((x) =>
                        x.id === leg.id
                          ? { ...x, side: x.side === 'BUY' ? 'SELL' : 'BUY' }
                          : x
                      )
                    )
                  }
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    leg.side === 'BUY'
                      ? 'bg-[#089981]/20 text-[#089981]'
                      : 'bg-[#F23645]/20 text-[#F23645]'
                  }`}
                >
                  {leg.side}
                </button>
                <span className="font-semibold">{leg.instrumentKey.split(':')[1]}</span>
                <input
                  type="number"
                  value={leg.qty}
                  onChange={(e) =>
                    setBasket((prev) =>
                      prev.map((x) => (x.id === leg.id ? { ...x, qty: e.target.value } : x))
                    )
                  }
                  className="mono w-14 rounded border border-[#1E2433] bg-[#12161F] px-1.5 py-0.5 text-right text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => setBasket((prev) => prev.filter((x) => x.id !== leg.id))}
                  className="text-[#848E9C] hover:text-[#F23645]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
