import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMarketStore } from '../../stores/useMarketStore';

interface OrderBookPanelProps {
  symbolId: number;
  instrumentKey: string;
  onSelectPrice: (price: string) => void;
}

interface LadderRow {
  price: number;
  size: number;
  total: number;
}

export function OrderBookPanel({
  symbolId,
  instrumentKey,
  onSelectPrice,
}: OrderBookPanelProps) {
  const tick = useMarketStore((s) => s.ticks[symbolId]);
  const meta = useMarketStore((s) => s.instrumentMetaById[symbolId]);
  const [bookOpen, setBookOpen] = useState(false);
  const [spreadOpen, setSpreadOpen] = useState(false);

  const quoteCurrency = instrumentKey.startsWith('BINANCE:')
    ? 'USDT'
    : instrumentKey.startsWith('NASDAQ:') || instrumentKey.startsWith('NYSE:')
      ? 'USD'
      : 'INR';

  const decimals = tick && Number(tick.ltp) > 0 && Number(tick.ltp) < 10 ? 4 : 2;
  const tickSize = meta ? Math.max(0.0001, Number(meta.tick_size)) : decimals === 4 ? 0.0001 : 0.05;

  const { asks, bids, maxTotal, spread, spreadBps, bidPct, bestBid, bestAsk, totalBidSize, totalAskSize } = useMemo(() => {
    if (!tick) {
      return {
        asks: [] as LadderRow[],
        bids: [] as LadderRow[],
        maxTotal: 1,
        spread: 0,
        spreadBps: 0,
        bidPct: 50,
        bestBid: 0,
        bestAsk: 0,
        totalBidSize: 0,
        totalAskSize: 0,
      };
    }

    const ltp = Number(tick.ltp);
    const bBid = Number(tick.bid) > 0 ? Number(tick.bid) : ltp;
    const bAsk = Number(tick.ask) > 0 ? Number(tick.ask) : ltp + tickSize;
    const step = Math.max(tickSize, bAsk - bBid > 0 ? bAsk - bBid : tickSize);

    const baseBidQty = Number(tick.bid_qty) > 0 ? Number(tick.bid_qty) : 1.25;
    const baseAskQty = Number(tick.ask_qty) > 0 ? Number(tick.ask_qty) : 1.25;

    const askRows: LadderRow[] = [];
    let askCum = 0;
    const weights = [1, 1.45, 2.1, 1.75, 2.6];
    for (let i = 0; i < 5; i++) {
      const price = bAsk + i * step;
      const size = Number((baseAskQty * weights[i]).toFixed(decimals === 4 ? 2 : 3));
      askCum += size;
      askRows.push({ price, size, total: askCum });
    }
    // Display highest ask at top, best ask closest to spread
    askRows.reverse();

    const bidRows: LadderRow[] = [];
    let bidCum = 0;
    for (let i = 0; i < 5; i++) {
      const price = Math.max(0.0001, bBid - i * step);
      const size = Number((baseBidQty * weights[i]).toFixed(decimals === 4 ? 2 : 3));
      bidCum += size;
      bidRows.push({ price, size, total: bidCum });
    }

    const maxT = Math.max(askCum, bidCum, 0.0001);
    const sp = Math.max(0, bAsk - bBid);
    const mid = (bAsk + bBid) / 2;
    const bps = mid > 0 ? (sp / mid) * 10_000 : 0;
    const bPct = askCum + bidCum > 0 ? (bidCum / (askCum + bidCum)) * 100 : 50;

    return {
      asks: askRows,
      bids: bidRows,
      maxTotal: maxT,
      spread: sp,
      spreadBps: bps,
      bidPct: bPct,
      bestBid: bBid,
      bestAsk: bAsk,
      totalBidSize: bidCum,
      totalAskSize: askCum,
    };
  }, [tick, tickSize, decimals]);

  return (
    <div className="border-b border-[#1E2433]">
      {/* Section 1: Collapsible Order Book (always shows LTP, collapses 5+5 levels) */}
      <div className="p-3 pb-2">
        <button
          type="button"
          onClick={() => setBookOpen((v) => !v)}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="flex items-center gap-1 text-[11px] font-bold tracking-wide text-[#848E9C] hover:text-[#EAECEF]">
            {bookOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            ORDER BOOK
          </span>
          <span className="mono text-[11px] font-semibold text-[#EAECEF]">
            {tick ? `LTP ${Number(tick.ltp).toFixed(decimals)}` : 'No tick'}
          </span>
        </button>

        {bookOpen && (!tick ? (
          <div className="py-4 text-center text-xs text-[#848E9C]">Waiting for live ticks...</div>
        ) : (
          <div className="mt-2 space-y-1">
            {/* Column Headers */}
            <div className="grid grid-cols-3 text-[10px] font-medium text-[#848E9C] pb-0.5">
              <span>Price ({quoteCurrency})</span>
              <span className="text-right">Size</span>
              <span className="text-right">Total</span>
            </div>

            {/* Asks (5 levels) */}
            <div className="space-y-0.5">
              {asks.map((row, idx) => {
                const widthPct = Math.min(100, (row.total / maxTotal) * 100);
                const priceStr = row.price.toFixed(decimals);
                return (
                  <button
                    key={`ask-${idx}`}
                    type="button"
                    onClick={() => onSelectPrice(priceStr)}
                    title="Click to fill Limit Price"
                    className="relative grid w-full grid-cols-3 items-center rounded px-1 py-0.5 text-[11px] mono hover:bg-[#171C28] transition-colors"
                  >
                    <span
                      className="pointer-events-none absolute inset-y-0 right-0 rounded-r bg-[#F23645]/12"
                      style={{ width: `${widthPct}%` }}
                    />
                    <span className="relative text-left font-medium text-[#F23645]">{priceStr}</span>
                    <span className="relative text-right text-[#EAECEF]">{row.size.toFixed(2)}</span>
                    <span className="relative text-right text-[#848E9C]">{row.total.toFixed(2)}</span>
                  </button>
                );
              })}
            </div>

            {/* Bids (5 levels) */}
            <div className="space-y-0.5 pt-1">
              {bids.map((row, idx) => {
                const widthPct = Math.min(100, (row.total / maxTotal) * 100);
                const priceStr = row.price.toFixed(decimals);
                return (
                  <button
                    key={`bid-${idx}`}
                    type="button"
                    onClick={() => onSelectPrice(priceStr)}
                    title="Click to fill Limit Price"
                    className="relative grid w-full grid-cols-3 items-center rounded px-1 py-0.5 text-[11px] mono hover:bg-[#171C28] transition-colors"
                  >
                    <span
                      className="pointer-events-none absolute inset-y-0 right-0 rounded-r bg-[#089981]/12"
                      style={{ width: `${widthPct}%` }}
                    />
                    <span className="relative text-left font-medium text-[#089981]">{priceStr}</span>
                    <span className="relative text-right text-[#EAECEF]">{row.size.toFixed(2)}</span>
                    <span className="relative text-right text-[#848E9C]">{row.total.toFixed(2)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Section 2: Independently Collapsible Spread (always shows Spread value + imbalance bar) */}
      {tick && (
        <div className="border-t border-[#1E2433] px-3 py-2">
          <button
            type="button"
            onClick={() => setSpreadOpen((v) => !v)}
            className="w-full text-left space-y-1.5"
          >
            <div className="flex items-center justify-between text-[11px] mono">
              <span className="flex items-center gap-1 font-sans font-semibold text-[#848E9C] hover:text-[#EAECEF]">
                {spreadOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                Spread
              </span>
              <span className="font-semibold text-[#EAECEF]">
                {spread.toFixed(decimals)} ({spreadBps.toFixed(1)} bps)
              </span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#F23645]/40">
              <div className="h-full bg-[#089981]" style={{ width: `${bidPct}%` }} />
            </div>
          </button>

          {spreadOpen && (
            <div className="mt-2 grid grid-cols-2 gap-2 text-[10px] mono text-[#848E9C]">
              <div className="rounded bg-[#0B0E14] px-2 py-1 flex justify-between">
                <span>Bid ({bidPct.toFixed(0)}%)</span>
                <span className="text-[#089981] font-semibold">
                  {bestBid.toFixed(decimals)} · {totalBidSize.toFixed(1)}
                </span>
              </div>
              <div className="rounded bg-[#0B0E14] px-2 py-1 flex justify-between">
                <span>Ask ({(100 - bidPct).toFixed(0)}%)</span>
                <span className="text-[#F23645] font-semibold">
                  {bestAsk.toFixed(decimals)} · {totalAskSize.toFixed(1)}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
