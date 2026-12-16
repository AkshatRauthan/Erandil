import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { api } from '../api/client';
import { CandlestickChart } from '../components/CandlestickChart';
import { OrderBookPanel } from '../components/OrderBookPanel';
import { OrderTicket } from '../components/OrderTicket';
import { WatchlistPanel } from '../components/WatchlistPanel';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { Order } from '../types/api';
import { formatMoney, formatPrice } from '../utils/format';
import { getInstrumentSegment, MARKET_SEGMENT_LABELS } from '../utils/segment';

type BottomTab = 'positions' | 'orders' | 'history';

export function TerminalPage() {
  const {
    instrumentById,
    selectedSymbolId,
    marketSegment,
    ticks,
    positions,
    orders,
    accounts,
    activeAccountId,
    refreshAccountState,
  } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);
  const [bottomTab, setBottomTab] = useState<BottomTab>('positions');
  const [blotterOpen, setBlotterOpen] = useState(true);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [editPrice, setEditPrice] = useState('');
  const [editQty, setEditQty] = useState('');
  const [selectedBookPrice, setSelectedBookPrice] = useState<{
    price: string;
    nonce: number;
  } | null>(null);

  const handleReversePosition = async (symbolId: number, productType: string) => {
    if (!activeAccount) return;
    try {
      await api.reversePosition(activeAccount.id, symbolId, productType);
      pushToast({ title: 'Position Reversed', tone: 'info' });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Reverse Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleExitAll = async () => {
    if (!activeAccount) return;
    try {
      await api.exitPositions(activeAccount.id);
      pushToast({ title: 'All Positions Exited', tone: 'info' });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Exit All Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleSaveModify = async () => {
    if (!editingOrder) return;
    try {
      await api.modifyOrder(editingOrder.id, {
        qty: editQty || undefined,
        limit_price: editPrice || undefined,
      });
      pushToast({ title: 'Order Modified', tone: 'info' });
      setEditingOrder(null);
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Modify Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const inst = instrumentById[selectedSymbolId];
  const instrumentKey = inst?.instrument_key ?? `SYMBOL:${selectedSymbolId}`;
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  const isInSegment = (symbolId: number) => {
    const key = instrumentById[symbolId]?.instrument_key;
    return !key || getInstrumentSegment(key) === marketSegment;
  };

  const segmentOrders = orders.filter((o) => isInSegment(o.symbol_id));
  const openOrders = segmentOrders.filter(
    (o) => o.status === 'OPEN' || o.status === 'PARTIALLY_FILLED' || o.status === 'PENDING_RMS'
  );
  const openPositions = positions.filter(
    (p) => Number(p.net_qty) !== 0 && isInSegment(p.symbol_id)
  );

  const handleExitPosition = async (symbolId: number) => {
    if (!activeAccount) return;
    try {
      await api.exitPositions(activeAccount.id, symbolId);
      pushToast({ title: 'Position Exit Submitted', tone: 'info' });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Exit Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      await api.cancelOrder(orderId);
      pushToast({ title: 'Order Cancelled', tone: 'info' });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Cancel Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  return (
    <div className="grid h-full w-full grid-cols-[240px_1fr_300px] grid-rows-[minmax(0,1fr)] overflow-hidden">
      {/* Left: Market Watchlist */}
      <WatchlistPanel />

      {/* Center: Chart + Bottom Blotter */}
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-hidden">
          <CandlestickChart symbolId={selectedSymbolId} instrumentKey={instrumentKey} />
        </div>

        {/* Bottom Positions / Orders Blotter (compact + collapsible for taller chart) */}
        <div
          className={`flex shrink-0 flex-col border-t border-[#1E2433] bg-[#12161F] transition-all ${
            blotterOpen ? 'h-36' : 'h-9'
          }`}
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#1E2433] px-3">
            <div className="flex items-center gap-2 text-xs font-medium">
              <button
                type="button"
                onClick={() => setBottomTab('positions')}
                className={`rounded px-2.5 py-1 ${
                  bottomTab === 'positions'
                    ? 'bg-[#171C28] text-[#EAECEF]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                Positions ({openPositions.length})
              </button>
              <button
                type="button"
                onClick={() => setBottomTab('orders')}
                className={`rounded px-2.5 py-1 ${
                  bottomTab === 'orders'
                    ? 'bg-[#171C28] text-[#EAECEF]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                Open Orders ({openOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setBottomTab('history')}
                className={`rounded px-2.5 py-1 ${
                  bottomTab === 'history'
                    ? 'bg-[#171C28] text-[#EAECEF]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                All Orders ({segmentOrders.length})
              </button>
            </div>
            <div className="flex items-center gap-3">
              {marketSegment === 'FNO' && (
                <Link
                  to="/option-chain"
                  className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2 py-0.5 text-[11px] font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/20"
                >
                  Open Option Chain
                </Link>
              )}
              {bottomTab === 'positions' && openPositions.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleExitAll()}
                  className="rounded border border-[#F23645]/40 bg-[#F23645]/10 px-2 py-0.5 text-[11px] font-semibold text-[#F23645] hover:bg-[#F23645]/20"
                >
                  Exit All
                </button>
              )}
              <span className="text-[11px] font-semibold text-[#848E9C]">
                {MARKET_SEGMENT_LABELS[marketSegment]} Blotter
              </span>
              <button
                type="button"
                onClick={() => setBlotterOpen((v) => !v)}
                title={blotterOpen ? 'Collapse Blotter' : 'Expand Blotter'}
                className="rounded p-1 text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]"
              >
                {blotterOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          {blotterOpen && (
          <div className="flex-1 overflow-auto">
            {bottomTab === 'positions' && (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#12161F] text-[11px] text-[#848E9C] border-b border-[#1E2433]">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Symbol</th>
                    <th className="px-3 py-1.5 font-medium">Prod</th>
                    <th className="px-3 py-1.5 font-medium text-right">Net Qty</th>
                    <th className="px-3 py-1.5 font-medium text-right">Avg Entry</th>
                    <th className="px-3 py-1.5 font-medium text-right">LTP</th>
                    <th className="px-3 py-1.5 font-medium text-right">Unrealized PnL</th>
                    <th className="px-3 py-1.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2433]/60">
                  {openPositions.map((pos) => {
                    const qty = Number(pos.net_qty);
                    const avg = Number(pos.avg_entry_price);
                    const cur = ticks[pos.symbol_id] ? Number(ticks[pos.symbol_id].ltp) : avg;
                    const upnl = (cur - avg) * qty;
                    const symKey =
                      instrumentById[pos.symbol_id]?.instrument_key ?? `#${pos.symbol_id}`;
                    return (
                      <tr key={`${pos.symbol_id}-${pos.product_type}`} className="hover:bg-[#171C28]/60">
                        <td className="px-3 py-1.5 font-semibold">{symKey}</td>
                        <td className="px-3 py-1.5 text-[#848E9C]">{pos.product_type}</td>
                        <td
                          className={`mono px-3 py-1.5 text-right font-semibold ${
                            qty > 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {qty}
                        </td>
                        <td className="mono px-3 py-1.5 text-right">{formatPrice(avg)}</td>
                        <td className="mono px-3 py-1.5 text-right">{formatPrice(cur)}</td>
                        <td
                          className={`mono px-3 py-1.5 text-right font-semibold ${
                            upnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {formatMoney(upnl, activeAccount?.currency ?? 'INR')}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void handleReversePosition(pos.symbol_id, pos.product_type)
                              }
                              className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2 py-0.5 text-[11px] font-medium text-[#3B82F6] hover:bg-[#3B82F6]/20"
                            >
                              Reverse
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleExitPosition(pos.symbol_id)}
                              className="rounded border border-[#F23645]/40 bg-[#F23645]/10 px-2 py-0.5 text-[11px] font-medium text-[#F23645] hover:bg-[#F23645]/20"
                            >
                              Exit
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {openPositions.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#848E9C]">
                        No open positions
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {(bottomTab === 'orders' || bottomTab === 'history') && (
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#12161F] text-[11px] text-[#848E9C] border-b border-[#1E2433]">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Symbol</th>
                    <th className="px-3 py-1.5 font-medium">Side</th>
                    <th className="px-3 py-1.5 font-medium">Type</th>
                    <th className="px-3 py-1.5 font-medium text-right">Qty</th>
                    <th className="px-3 py-1.5 font-medium text-right">Price</th>
                    <th className="px-3 py-1.5 font-medium">Status</th>
                    <th className="px-3 py-1.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2433]/60">
                  {(bottomTab === 'orders' ? openOrders : segmentOrders.slice(0, 50)).map((o) => {
                    const symKey =
                      instrumentById[o.symbol_id]?.instrument_key ?? `#${o.symbol_id}`;
                    const canCancel = o.status === 'OPEN' || o.status === 'PARTIALLY_FILLED';
                    return (
                      <tr key={o.id} className="hover:bg-[#171C28]/60">
                        <td className="px-3 py-1.5 font-semibold">{symKey}</td>
                        <td
                          className={`px-3 py-1.5 font-bold ${
                            o.side === 'BUY' ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {o.side}
                        </td>
                        <td className="px-3 py-1.5 text-[#848E9C]">
                          {o.order_type} · {o.product_type}
                        </td>
                        <td className="mono px-3 py-1.5 text-right">
                          {o.filled_qty}/{o.qty}
                        </td>
                        <td className="mono px-3 py-1.5 text-right">
                          {o.avg_fill_price ?? o.limit_price ?? 'MKT'}
                        </td>
                        <td className="px-3 py-1.5 text-[11px] font-medium">{o.status}</td>
                        <td className="px-3 py-1.5 text-right">
                          {canCancel && (
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingOrder(o);
                                  setEditQty(o.qty);
                                  setEditPrice(o.limit_price ?? '');
                                }}
                                className="rounded border border-[#1E2433] px-2 py-0.5 text-[11px] text-[#848E9C] hover:border-[#3B82F6] hover:text-[#3B82F6]"
                              >
                                Modify
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCancelOrder(o.id)}
                                className="rounded border border-[#1E2433] px-2 py-0.5 text-[11px] text-[#848E9C] hover:border-[#F23645] hover:text-[#F23645]"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          )}
        </div>
      </div>

      {/* Right: L2 Order Book + Order Ticket */}
      <div className="flex h-full min-h-0 flex-col border-l border-[#1E2433] bg-[#12161F] overflow-y-auto">
        <OrderBookPanel
          symbolId={selectedSymbolId}
          instrumentKey={instrumentKey}
          onSelectPrice={(price) =>
            setSelectedBookPrice({ price, nonce: Date.now() })
          }
        />

        <OrderTicket
          symbolId={selectedSymbolId}
          instrumentKey={instrumentKey}
          externalLimitPrice={selectedBookPrice}
        />
      </div>

      {/* Inline Modify Order Modal */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="w-80 rounded border border-[#1E2433] bg-[#12161F] p-4 shadow-2xl space-y-3 text-xs">
            <div className="font-bold text-sm">Modify Order</div>
            <div>
              <label className="mb-1 block text-[11px] text-[#848E9C]">Quantity</label>
              <input
                type="number"
                step="any"
                value={editQty}
                onChange={(e) => setEditQty(e.target.value)}
                className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#848E9C]">Limit Price</label>
              <input
                type="number"
                step="any"
                value={editPrice}
                onChange={(e) => setEditPrice(e.target.value)}
                className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="rounded border border-[#1E2433] px-3 py-1 text-[#848E9C]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveModify()}
                className="rounded bg-[#3B82F6] px-3 py-1 font-semibold text-white"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
