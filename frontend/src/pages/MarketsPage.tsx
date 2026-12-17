import { Globe2 } from 'lucide-react';
import { useMarketStore } from '../stores/useMarketStore';
import { MARKET_SEGMENT_LABELS } from '../utils/segment';
import { EquityMarketsView } from '../components/markets/EquityMarketsView';
import { FnoMarketsView } from '../components/markets/FnoMarketsView';
import { CryptoMarketsView } from '../components/markets/CryptoMarketsView';

export function MarketsPage() {
  const marketSegment = useMarketStore((s) => s.marketSegment);

  return (
    <div className="h-full overflow-y-auto bg-[#0B0E14] p-4 text-[#EAECEF]">
      <div className="mx-auto max-w-[1640px] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2433] pb-3">
          <div className="flex items-center gap-2.5">
            <Globe2 className="h-5 w-5 text-[#3B82F6]" />
            <div>
              <h1 className="text-base font-bold tracking-tight text-[#EAECEF]">
                {MARKET_SEGMENT_LABELS[marketSegment]} Market Intelligence
              </h1>
              <p className="text-[11px] text-[#848E9C]">
                {marketSegment === 'EQUITY'
                  ? 'Region-isolated NSE/BSE & US NASDAQ/NYSE breadth, sectoral heatmap, RVOL, gaps, and 52W breakouts.'
                  : marketSegment === 'FNO'
                    ? 'Underlying-driven NFO derivatives cockpit: Max Pain, Straddle Expected Move, IVR/IVP, Term Structure & OI Buildup.'
                    : '24/7 Binance Spot & USDT-M Perpetuals: Funding carry, Spot-Perp basis, ATR% volatility & BTC correlation matrix.'}
              </p>
            </div>
          </div>

          <span className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2.5 py-1 mono text-[11px] font-semibold text-[#3B82F6]">
            {MARKET_SEGMENT_LABELS[marketSegment]} Segment
          </span>
        </div>

        {marketSegment === 'EQUITY' && <EquityMarketsView />}
        {marketSegment === 'FNO' && <FnoMarketsView />}
        {marketSegment === 'CRYPTO' && <CryptoMarketsView />}
      </div>
    </div>
  );
}
