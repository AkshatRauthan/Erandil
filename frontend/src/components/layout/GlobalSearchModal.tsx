import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore } from '../../stores/useMarketStore';
import type { SearchInstrumentRow } from '../../types/api';
import { formatPrice } from '../../utils/format';
import {
  getInstrumentSegment,
  MARKET_SEGMENT_LABELS,
  type MarketSegment,
} from '../../utils/segment';

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
}

export function GlobalSearchModal({ open, onClose }: GlobalSearchModalProps) {
  const navigate = useNavigate();
  const { ticks, setSelectedSymbolId } = useMarketStore();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<'ALL' | MarketSegment>('ALL');
  const [results, setResults] = useState<SearchInstrumentRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 20);
    } else {
      setQuery('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const ex =
      segmentFilter === 'CRYPTO'
        ? 'BINANCE'
        : segmentFilter === 'FNO'
          ? 'NFO'
          : undefined;

    const timer = window.setTimeout(() => {
      api
        .searchInstruments(query.trim(), ex, 80)
        .then((rows) => {
          if (cancelled) return;
          const filtered =
            segmentFilter === 'ALL'
              ? rows
              : rows.filter((r) => getInstrumentSegment(r.instrument_key) === segmentFilter);
          setResults(filtered.slice(0, 50));
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, segmentFilter]);

  if (!open) return null;

  const handleSelect = (row: SearchInstrumentRow) => {
    setSelectedSymbolId(row.symbol_id);
    void api.subscribeSymbol(row.symbol_id).catch(() => {});
    onClose();
    navigate('/');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-20 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-lg border border-[#2C354B] bg-[#12161F] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-[#1E2433] px-4 py-3">
          <Search className="h-4 w-4 text-[#3B82F6]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && results.length > 0) {
                handleSelect(results[0]);
              }
            }}
            placeholder="Search 13,800+ symbols across Equity, F&O, Crypto (e.g. NIFTY, RELIANCE, BTCUSDT, AAPL)..."
            className="flex-1 bg-transparent text-sm text-[#EAECEF] outline-none placeholder:text-[#848E9C]"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Segment Filter Pills */}
        <div className="flex items-center justify-between border-b border-[#1E2433] bg-[#0B0E14] px-4 py-2 text-xs">
          <div className="flex items-center gap-1.5">
            {(['ALL', 'EQUITY', 'FNO', 'CRYPTO'] as const).map((seg) => (
              <button
                key={seg}
                type="button"
                onClick={() => setSegmentFilter(seg)}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  segmentFilter === seg
                    ? 'bg-[#3B82F6] text-white'
                    : 'text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]'
                }`}
              >
                {seg === 'ALL' ? 'All Markets' : MARKET_SEGMENT_LABELS[seg]}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-[#848E9C]">
            {loading ? 'Searching...' : `${results.length} matches · Enter to open`}
          </span>
        </div>

        {/* Results */}
        <div className="max-h-96 overflow-y-auto divide-y divide-[#1E2433]/60">
          {results.map((r) => {
            const t = ticks[r.symbol_id];
            const seg = getInstrumentSegment(r.instrument_key);
            return (
              <button
                key={r.symbol_id}
                type="button"
                onClick={() => handleSelect(r)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-[#171C28] transition-colors"
              >
                <div className="flex items-center gap-3">
                  <span className="rounded border border-[#1E2433] bg-[#0B0E14] px-1.5 py-0.5 text-[10px] font-semibold text-[#3B82F6]">
                    {r.exchange}
                  </span>
                  <div>
                    <div className="text-xs font-bold text-[#EAECEF]">{r.symbol}</div>
                    <div className="text-[10px] text-[#848E9C]">
                      {MARKET_SEGMENT_LABELS[seg]} · Lot {r.lot_size} · Tick {r.tick_size}
                    </div>
                  </div>
                </div>
                <div className="mono text-xs font-semibold text-[#EAECEF]">
                  {t ? formatPrice(t.ltp) : '—'}
                </div>
              </button>
            );
          })}

          {!loading && results.length === 0 && (
            <div className="py-10 text-center text-xs text-[#848E9C]">
              No symbols found for "{query}"
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
