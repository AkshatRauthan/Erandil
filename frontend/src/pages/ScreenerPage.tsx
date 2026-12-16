import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import { api } from '../api/client';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { Exchange, SearchInstrumentRow } from '../types/api';
import { formatPrice } from '../utils/format';
import {
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../utils/segment';

export function ScreenerPage() {
  const navigate = useNavigate();
  const { ticks, setSelectedSymbolId, initMarketData, marketSegment, setMarketSegment } =
    useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const [query, setQuery] = useState('');
  const [exchange, setExchange] = useState('ALL');
  const [rows, setRows] = useState<SearchInstrumentRow[]>([]);
  const [newExchange, setNewExchange] = useState<Exchange>('NSE');
  const [newSymbol, setNewSymbol] = useState('');

  const runSearch = async () => {
    try {
      const effectiveEx =
        exchange !== 'ALL'
          ? exchange
          : marketSegment === 'CRYPTO'
            ? 'BINANCE'
            : marketSegment === 'FNO'
              ? 'NFO'
              : undefined;
      const res = await api.searchInstruments(query, effectiveEx, 200);
      setRows(res.filter((r) => getInstrumentSegment(r.instrument_key) === marketSegment));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void runSearch();
  }, [query, exchange, marketSegment]);

  const handleResolve = async (e: FormEvent) => {
    e.preventDefault();
    if (!newSymbol.trim()) return;
    try {
      const item = await api.resolveInstrument(newExchange, newSymbol.trim());
      await api.subscribeSymbol(item.symbol_id);
      await initMarketData();
      await runSearch();
      setNewSymbol('');
      pushToast({
        title: 'Symbol Added & Subscribed',
        detail: item.instrument_key,
        tone: 'bull',
      });
    } catch (err) {
      pushToast({
        title: 'Resolve Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden bg-[#0B0E14] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-[#1E2433] bg-[#12161F] px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5 text-xs">
            {(['EQUITY', 'FNO', 'CRYPTO'] as MarketSegment[]).map((seg) => (
              <button
                key={seg}
                type="button"
                onClick={() => {
                  setExchange('ALL');
                  setMarketSegment(seg);
                }}
                className={`rounded px-2.5 py-1 font-semibold transition-colors ${
                  marketSegment === seg
                    ? 'bg-[#3B82F6] text-white'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {MARKET_SEGMENT_LABELS[seg]}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#848E9C]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search symbol catalog..."
              className="w-64 rounded border border-[#1E2433] bg-[#0B0E14] py-1.5 pl-8 pr-3 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
            />
          </div>
          <select
            value={exchange}
            onChange={(e) => setExchange(e.target.value)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF]"
          >
            <option value="ALL">All Exchanges</option>
            <option value="NSE">NSE</option>
            <option value="NFO">NFO</option>
            <option value="BSE">BSE</option>
            <option value="BINANCE">BINANCE</option>
            <option value="NASDAQ">NASDAQ</option>
          </select>
        </div>

        {/* Dynamic Symbol Resolver */}
        <form onSubmit={handleResolve} className="flex items-center gap-2">
          <select
            value={newExchange}
            onChange={(e) => setNewExchange(e.target.value as Exchange)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5 text-xs text-[#EAECEF]"
          >
            <option value="NSE">NSE</option>
            <option value="BSE">BSE</option>
            <option value="NASDAQ">NASDAQ</option>
            <option value="BINANCE">BINANCE</option>
          </select>
          <input
            type="text"
            value={newSymbol}
            onChange={(e) => setNewSymbol(e.target.value)}
            placeholder="Add symbol (e.g. ZOMATO)"
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none"
          />
          <button
            type="submit"
            className="flex items-center gap-1 rounded bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2563EB]"
          >
            <Plus className="h-3.5 w-3.5" />
            Resolve &amp; Subscribe
          </button>
        </form>
      </div>

      <div className="flex-1 overflow-auto rounded border border-[#1E2433] bg-[#12161F]">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-[#12161F] border-b border-[#1E2433] text-[11px] text-[#848E9C]">
            <tr>
              <th className="px-3 py-2">Instrument</th>
              <th className="px-3 py-2">Exchange</th>
              <th className="px-3 py-2">Asset Class</th>
              <th className="px-3 py-2 text-right">Lot Size</th>
              <th className="px-3 py-2 text-right">Tick Size</th>
              <th className="px-3 py-2 text-right">Live LTP</th>
              <th className="px-3 py-2 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2433]/60">
            {rows.map((r) => {
              const t = ticks[r.symbol_id];
              return (
                <tr key={r.symbol_id} className="hover:bg-[#171C28]/60">
                  <td className="px-3 py-2 font-semibold">{r.instrument_key}</td>
                  <td className="px-3 py-2 text-[#848E9C]">{r.exchange}</td>
                  <td className="px-3 py-2 text-[#848E9C]">{r.asset_class}</td>
                  <td className="mono px-3 py-2 text-right">{r.lot_size}</td>
                  <td className="mono px-3 py-2 text-right">{r.tick_size}</td>
                  <td className="mono px-3 py-2 text-right font-semibold">
                    {t ? formatPrice(t.ltp) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSymbolId(r.symbol_id);
                        navigate('/');
                      }}
                      className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2.5 py-1 text-[11px] font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/20"
                    >
                      Open Terminal
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
