import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { Fill, GttRule, LedgerEntry, Side } from '../types/api';
import { formatMoney } from '../utils/format';
import {
  getDefaultProductForSegment,
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../utils/segment';

type Tab = 'orders' | 'gtt' | 'fills' | 'ledger';

export function OrdersPage() {
  const { accounts, activeAccountId, orders, instruments, instrumentById, refreshAccountState } =
    useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const currency = activeAccount?.currency ?? 'INR';

  const [tab, setTab] = useState<Tab>('orders');
  const [search, setSearch] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<'ALL' | MarketSegment>('ALL');
  const [gttRules, setGttRules] = useState<GttRule[]>([]);
  const [fills, setFills] = useState<Fill[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);

  // Inline GTT creator state
  const [gttSymbolId, setGttSymbolId] = useState<number>(() => instruments[0]?.symbol_id ?? 1);
  const [gttSide, setGttSide] = useState<Side>('BUY');
  const [gttDir, setGttDir] = useState<'ABOVE' | 'BELOW'>('ABOVE');
  const [gttTrigger, setGttTrigger] = useState('');
  const [gttQty, setGttQty] = useState('1');

  const qLower = search.trim().toLowerCase();

  const filteredOrders = useMemo(
    () =>
      orders.filter((o) => {
        const key = instrumentById[o.symbol_id]?.instrument_key ?? '';
        if (segmentFilter !== 'ALL' && getInstrumentSegment(key) !== segmentFilter) return false;
        if (qLower && !key.toLowerCase().includes(qLower) && !o.status.toLowerCase().includes(qLower)) {
          return false;
        }
        return true;
      }),
    [orders, segmentFilter, qLower, instrumentById]
  );

  const filteredGtt = useMemo(
    () =>
      gttRules.filter((g) => {
        const key = instrumentById[g.symbol_id]?.instrument_key ?? '';
        if (segmentFilter !== 'ALL' && getInstrumentSegment(key) !== segmentFilter) return false;
        if (qLower && !key.toLowerCase().includes(qLower) && !g.status.toLowerCase().includes(qLower)) {
          return false;
        }
        return true;
      }),
    [gttRules, segmentFilter, qLower, instrumentById]
  );

  const filteredFills = useMemo(
    () =>
      fills.filter((f) => {
        const key = instrumentById[f.symbol_id]?.instrument_key ?? '';
        if (segmentFilter !== 'ALL' && getInstrumentSegment(key) !== segmentFilter) return false;
        if (qLower && !key.toLowerCase().includes(qLower)) return false;
        return true;
      }),
    [fills, segmentFilter, qLower, instrumentById]
  );

  const handleCreateGtt = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeAccount || !gttTrigger) return;
    const key = instrumentById[gttSymbolId]?.instrument_key ?? '';
    const prod = getDefaultProductForSegment(getInstrumentSegment(key));
    try {
      await api.createGtt({
        account_id: activeAccount.id,
        symbol_id: gttSymbolId,
        side: gttSide,
        order_type: 'MARKET',
        product_type: prod,
        qty: gttQty,
        trigger_price: gttTrigger,
        trigger_direction: gttDir,
      });
      setGttTrigger('');
      pushToast({ title: 'GTT Rule Created', tone: 'bull' });
      await loadExtra(activeAccount.id);
    } catch (err) {
      pushToast({
        title: 'GTT Creation Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const loadExtra = async (aid: string) => {
    try {
      const [g, f, l] = await Promise.all([
        api.listGtt(aid),
        api.getFills(aid),
        api.getLedger(aid),
      ]);
      setGttRules(g);
      setFills(f);
      setLedger(l);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (activeAccount?.id) {
      void loadExtra(activeAccount.id);
    }
  }, [activeAccount?.id]);

  const handleCancelAll = async () => {
    if (!activeAccount) return;
    try {
      const res = await api.cancelAllOrders(activeAccount.id);
      pushToast({ title: `Cancelled ${res.cancelled} open orders`, tone: 'info' });
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Cancel All Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleCancelOrder = async (id: string) => {
    try {
      await api.cancelOrder(id);
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: 'Cancel Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const handleCancelGtt = async (id: string) => {
    try {
      await api.cancelGtt(id);
      if (activeAccount) await loadExtra(activeAccount.id);
    } catch (err) {
      pushToast({
        title: 'GTT Cancel Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14] p-4 gap-4">
      <div className="flex items-center justify-between rounded border border-[#1E2433] bg-[#12161F] px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium">
          {(
            [
              ['orders', `Orders (${orders.length})`],
              ['gtt', `GTT Triggers (${gttRules.length})`],
              ['fills', `Fills (${fills.length})`],
              ['ledger', `Double-Entry Ledger (${ledger.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded px-3 py-1.5 transition-colors ${
                tab === key
                  ? 'bg-[#3B82F6]/20 text-[#3B82F6] font-semibold'
                  : 'text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {tab !== 'ledger' && (
            <>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol / status..."
                className="w-44 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
              />
              <div className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-[11px]">
              {(['ALL', 'EQUITY', 'FNO', 'CRYPTO'] as const).map((seg) => (
                <button
                  key={seg}
                  type="button"
                  onClick={() => setSegmentFilter(seg)}
                  className={`rounded px-2 py-1 font-semibold ${
                    segmentFilter === seg
                      ? 'bg-[#171C28] text-[#EAECEF]'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {seg === 'ALL' ? 'All' : MARKET_SEGMENT_LABELS[seg]}
                </button>
              ))}
              </div>
            </>
          )}

          {tab === 'orders' && (
            <button
              type="button"
              onClick={() => void handleCancelAll()}
              className="rounded border border-[#F23645]/40 bg-[#F23645]/10 px-3 py-1 text-xs font-semibold text-[#F23645] hover:bg-[#F23645]/20"
            >
              Cancel All Open
            </button>
          )}
        </div>
      </div>

      {tab === 'gtt' && (
        <form
          onSubmit={handleCreateGtt}
          className="flex flex-wrap items-center gap-2 rounded border border-[#1E2433] bg-[#12161F] px-4 py-2.5 text-xs"
        >
          <span className="font-semibold text-[#848E9C]">New GTT:</span>
          <select
            value={gttSymbolId}
            onChange={(e) => setGttSymbolId(Number(e.target.value))}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs"
          >
            {instruments.slice(0, 150).map((i) => (
              <option key={i.symbol_id} value={i.symbol_id}>
                {i.instrument_key}
              </option>
            ))}
          </select>
          <select
            value={gttSide}
            onChange={(e) => setGttSide(e.target.value as Side)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs"
          >
            <option value="BUY">BUY</option>
            <option value="SELL">SELL</option>
          </select>
          <select
            value={gttDir}
            onChange={(e) => setGttDir(e.target.value as 'ABOVE' | 'BELOW')}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs"
          >
            <option value="ABOVE">ABOVE</option>
            <option value="BELOW">BELOW</option>
          </select>
          <input
            type="number"
            step="any"
            required
            placeholder="Trigger Price"
            value={gttTrigger}
            onChange={(e) => setGttTrigger(e.target.value)}
            className="mono w-28 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs"
          />
          <input
            type="number"
            step="any"
            required
            placeholder="Qty"
            value={gttQty}
            onChange={(e) => setGttQty(e.target.value)}
            className="mono w-20 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs"
          />
          <button
            type="submit"
            className="rounded bg-[#3B82F6] px-3 py-1 font-semibold text-white hover:bg-[#2563EB]"
          >
            Create GTT
          </button>
        </form>
      )}

      <div className="flex-1 overflow-auto rounded border border-[#1E2433] bg-[#12161F]">
        {tab === 'orders' && (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] border-b border-[#1E2433] text-[11px] text-[#848E9C]">
              <tr>
                <th className="px-3 py-2">Time</th>
                <th className="px-3 py-2">Symbol</th>
                <th className="px-3 py-2">Side</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {filteredOrders.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-xs text-[#848E9C]">
                    No orders found for the current account or filters.
                  </td>
                </tr>
              )}
              {filteredOrders.map((o) => {
                const canCancel = o.status === 'OPEN' || o.status === 'PARTIALLY_FILLED';
                return (
                  <tr key={o.id} className="hover:bg-[#171C28]/60">
                    <td className="mono px-3 py-2 text-[#848E9C]">
                      {new Date(o.created_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 font-semibold">
                      {instrumentById[o.symbol_id]?.instrument_key ?? `#${o.symbol_id}`}
                    </td>
                    <td
                      className={`px-3 py-2 font-bold ${
                        o.side === 'BUY' ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {o.side}
                    </td>
                    <td className="px-3 py-2 text-[#848E9C]">
                      {o.order_type} · {o.product_type}
                    </td>
                    <td className="mono px-3 py-2 text-right">
                      {o.filled_qty}/{o.qty}
                    </td>
                    <td className="mono px-3 py-2 text-right">
                      {o.avg_fill_price ?? o.limit_price ?? 'MKT'}
                    </td>
                    <td className="px-3 py-2">{o.status}</td>
                    <td className="px-3 py-2 text-right">
                      {canCancel && (
                        <button
                          type="button"
                          onClick={() => void handleCancelOrder(o.id)}
                          className="rounded border border-[#1E2433] px-2 py-0.5 text-[11px] hover:border-[#F23645] hover:text-[#F23645]"
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {tab === 'gtt' && (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] border-b border-[#1E2433] text-[11px] text-[#848E9C]">
              <tr>
                <th className="px-3 py-2">Symbol</th>
                <th className="px-3 py-2">Side</th>
                <th className="px-3 py-2">Direction</th>
                <th className="px-3 py-2 text-right">Trigger</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {filteredGtt.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs text-[#848E9C]">
                    No active GTT trigger rules yet. Use the form above to add one.
                  </td>
                </tr>
              )}
              {filteredGtt.map((g) => (
                <tr key={g.id} className="hover:bg-[#171C28]/60">
                  <td className="px-3 py-2 font-semibold">
                    {instrumentById[g.symbol_id]?.instrument_key ?? `#${g.symbol_id}`}
                  </td>
                  <td className={g.side === 'BUY' ? 'px-3 py-2 text-[#089981]' : 'px-3 py-2 text-[#F23645]'}>
                    {g.side}
                  </td>
                  <td className="px-3 py-2 text-[#848E9C]">{g.trigger_direction}</td>
                  <td className="mono px-3 py-2 text-right">{g.trigger_price}</td>
                  <td className="mono px-3 py-2 text-right">{g.qty}</td>
                  <td className="px-3 py-2">{g.status}</td>
                  <td className="px-3 py-2 text-right">
                    {g.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => void handleCancelGtt(g.id)}
                        className="rounded border border-[#1E2433] px-2 py-0.5 text-[11px] hover:text-[#F23645]"
                      >
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'fills' && (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] border-b border-[#1E2433] text-[11px] text-[#848E9C]">
              <tr>
                <th className="px-3 py-2">Executed At</th>
                <th className="px-3 py-2">Symbol</th>
                <th className="px-3 py-2">Side</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="px-3 py-2 text-right">Brokerage</th>
                <th className="px-3 py-2 text-right">Taxes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {filteredFills.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs text-[#848E9C]">
                    No executed fills recorded yet. Place an order in Terminal or Scalper.
                  </td>
                </tr>
              )}
              {filteredFills.map((f) => (
                <tr key={f.id} className="hover:bg-[#171C28]/60">
                  <td className="mono px-3 py-2 text-[#848E9C]">
                    {new Date(f.executed_at).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 font-semibold">
                    {instrumentById[f.symbol_id]?.instrument_key ?? `#${f.symbol_id}`}
                  </td>
                  <td className={f.side === 'BUY' ? 'px-3 py-2 text-[#089981]' : 'px-3 py-2 text-[#F23645]'}>
                    {f.side}
                  </td>
                  <td className="mono px-3 py-2 text-right">{f.qty}</td>
                  <td className="mono px-3 py-2 text-right">{f.price}</td>
                  <td className="mono px-3 py-2 text-right">{formatMoney(f.brokerage, currency)}</td>
                  <td className="mono px-3 py-2 text-right">{formatMoney(f.taxes, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'ledger' && (
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#12161F] border-b border-[#1E2433] text-[11px] text-[#848E9C]">
              <tr>
                <th className="px-3 py-2">ID</th>
                <th className="px-3 py-2">Timestamp</th>
                <th className="px-3 py-2">Entry Type</th>
                <th className="px-3 py-2 text-right">Amount</th>
                <th className="px-3 py-2 text-right">Balance After</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2433]/60">
              {ledger.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#848E9C]">
                    No double-entry ledger records yet.
                  </td>
                </tr>
              )}
              {ledger.map((l) => {
                const amt = Number(l.amount);
                return (
                  <tr key={l.id} className="hover:bg-[#171C28]/60">
                    <td className="mono px-3 py-2 text-[#848E9C]">#{l.id}</td>
                    <td className="mono px-3 py-2 text-[#848E9C]">
                      {new Date(l.created_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 font-medium">{l.entry_type}</td>
                    <td
                      className={`mono px-3 py-2 text-right font-semibold ${
                        amt >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {formatMoney(amt, currency)}
                    </td>
                    <td className="mono px-3 py-2 text-right">
                      {formatMoney(l.balance_after, currency)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
