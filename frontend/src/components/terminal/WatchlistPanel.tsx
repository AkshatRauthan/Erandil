import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useMarketStore } from '../../stores/useMarketStore';
import { formatPrice } from '../../utils/format';
import {
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../../utils/segment';

const SUB_FILTERS: Record<MarketSegment, readonly string[]> = {
  EQUITY: ['ALL', 'NSE', 'BSE', 'NASDAQ'],
  FNO: ['ALL', 'FUT', 'CE', 'PE'],
  CRYPTO: ['ALL', 'BTC', 'ETH', 'SOL'],
};

export function WatchlistPanel() {
  const {
    instruments,
    ticks,
    prevCloseById,
    selectedSymbolId,
    setSelectedSymbolId,
    marketSegment,
  } = useMarketStore();
  const [query, setQuery] = useState('');
  const [subFilter, setSubFilter] = useState<string>('ALL');

  useEffect(() => {
    setSubFilter('ALL');
  }, [marketSegment]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = instruments.filter((inst) => {
      if (getInstrumentSegment(inst.instrument_key) !== marketSegment) {
        return false;
      }
      if (subFilter !== 'ALL') {
        const upper = inst.instrument_key.toUpperCase();
        if (marketSegment === 'EQUITY' && !upper.startsWith(`${subFilter}:`)) return false;
        if (marketSegment === 'FNO' && !upper.endsWith(subFilter)) return false;
        if (marketSegment === 'CRYPTO' && !upper.includes(subFilter)) return false;
      }
      if (q && !inst.instrument_key.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    // Put live-quoted instruments first, then cap DOM list for 60fps rendering
    matched.sort((a, b) => {
      const aLive = ticks[a.symbol_id] ? 1 : 0;
      const bLive = ticks[b.symbol_id] ? 1 : 0;
      return bLive - aLive;
    });
    return matched;
  }, [instruments, query, subFilter, marketSegment, ticks]);

  const visible = filtered.slice(0, 150);
  const subFilters = SUB_FILTERS[marketSegment];

  return (
    <div className="flex h-full min-h-0 flex-col border-r border-[#1E2433] bg-[#12161F]">
      <div className="border-b border-[#1E2433] p-2.5 space-y-2">
        <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#848E9C]">
          <span>{MARKET_SEGMENT_LABELS[marketSegment]} Watchlist</span>
          <span className="mono text-[#3B82F6]">{filtered.length}</span>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#848E9C]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter ${MARKET_SEGMENT_LABELS[marketSegment]}...`}
            className="w-full rounded border border-[#1E2433] bg-[#0B0E14] py-1.5 pl-8 pr-2.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
          />
        </div>
        <div className="flex items-center gap-1">
          {subFilters.map((sf) => (
            <button
              key={sf}
              type="button"
              onClick={() => setSubFilter(sf)}
              className={`flex-1 rounded py-1 text-[10px] font-semibold transition-colors ${
                subFilter === sf
                  ? 'bg-[#3B82F6]/20 text-[#3B82F6]'
                  : 'bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {sf}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#1E2433]/60">
        {visible.map((inst) => {
          const tick = ticks[inst.symbol_id];
          const ltp = tick ? Number(tick.ltp) : null;
          const prev = prevCloseById[inst.symbol_id];
          const chgPct = ltp !== null && prev ? ((ltp - prev) / prev) * 100 : 0;
          const [ex, sym] = inst.instrument_key.split(':');
          const active = inst.symbol_id === selectedSymbolId;
          const positive = chgPct >= 0;

          return (
            <button
              key={inst.symbol_id}
              type="button"
              onClick={() => setSelectedSymbolId(inst.symbol_id)}
              className={`flex w-full items-center justify-between px-3 py-2 text-left transition-colors ${
                active ? 'bg-[#171C28] border-l-2 border-l-[#3B82F6]' : 'hover:bg-[#171C28]/60'
              }`}
            >
              <div className="min-w-0 pr-2">
                <div className="truncate text-xs font-semibold text-[#EAECEF]">
                  {sym ?? inst.instrument_key}
                </div>
                <div className="text-[10px] text-[#848E9C]">{ex}</div>
              </div>
              <div className="shrink-0 text-right">
                <div className="mono text-xs font-semibold text-[#EAECEF]">
                  {ltp !== null ? formatPrice(ltp) : '—'}
                </div>
                <div
                  className={`mono text-[10px] font-medium ${
                    positive ? 'text-[#089981]' : 'text-[#F23645]'
                  }`}
                >
                  {positive ? '+' : ''}
                  {chgPct.toFixed(2)}%
                </div>
              </div>
            </button>
          );
        })}

        {filtered.length > visible.length && (
          <div className="p-3 text-center text-[11px] text-[#848E9C]">
            Showing {visible.length} of {filtered.length} — type to filter
          </div>
        )}
        {filtered.length === 0 && (
          <div className="p-6 text-center text-xs text-[#848E9C]">
            No {MARKET_SEGMENT_LABELS[marketSegment]} symbols found
          </div>
        )}
      </div>
    </div>
  );
}
