import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Clock, Database, RefreshCw, Wifi } from 'lucide-react';
import type { SystemTelemetryResponse } from '../types';

export function ReferencePage() {
  const [telemetry, setTelemetry] = useState<SystemTelemetryResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/system/telemetry');
      if (res.ok) {
        setTelemetry((await res.json()) as SystemTelemetryResponse);
      }
    } catch {
      setTelemetry(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  return (
    <div className="mx-auto max-w-[1380px] space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2736] pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#3B82F6]">
            <BookOpen className="h-3.5 w-3.5" />
            Exchange Microstructure &amp; Costs
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#EAECEF]">
            Segment &amp; Fee Specifications
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Statutory charges, trading hours, auto-square-off windows, and live feed telemetry
            powering Erandil&apos;s simulated execution engine.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHealth()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 text-xs font-medium text-[#EAECEF] hover:border-[#3B82F6]/60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Poll Health
        </button>
      </div>

      {/* Live Feed & Engine Health Card */}
      <div className="dev-card grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-9 w-9 items-center justify-center rounded-lg ${
              telemetry?.ws_connected
                ? 'bg-[#00C896]/15 text-[#00C896]'
                : 'bg-[#F23645]/15 text-[#F87171]'
            }`}
          >
            <Wifi className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[10.5px] uppercase tracking-wider text-[#8B96A8]">Live Feed WS</div>
            <div className="mono text-sm font-bold text-[#EAECEF]">
              {telemetry ? (telemetry.ws_connected ? 'CONNECTED' : 'DEGRADED') : 'OFFLINE'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#3B82F6]/15 text-[#3B82F6]">
            <Database className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[10.5px] uppercase tracking-wider text-[#8B96A8]">DB Pool</div>
            <div className="mono text-sm font-bold text-[#EAECEF]">
              {telemetry ? `${telemetry.db_pool_size - telemetry.db_pool_idle}/${telemetry.db_pool_size} active` : '—'}
            </div>
          </div>
        </div>
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-[#8B96A8]">Active Quotes</div>
          <div className="mt-0.5 mono text-lg font-bold text-[#EAECEF]">
            {telemetry?.quotes_active ?? 0}
          </div>
        </div>
        <div>
          <div className="text-[10.5px] uppercase tracking-wider text-[#8B96A8]">
            Queued Orders / Algos
          </div>
          <div className="mt-0.5 mono text-lg font-bold text-[#EAECEF]">
            {telemetry ? `${telemetry.queued_orders} / ${telemetry.active_strategies}` : '—'}
          </div>
        </div>
      </div>

      {/* Three Segment Specification Cards */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* India NSE/BSE/NFO */}
        <section className="dev-card flex flex-col p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#EAECEF]">India Equity &amp; NFO (INR)</h2>
            <span className="rounded bg-[#3B82F6]/15 px-2 py-0.5 mono text-[10px] font-bold text-[#93C5FD]">
              NSE / NFO
            </span>
          </div>
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-[#F5B700]">
            <Clock className="h-3.5 w-3.5" />
            <span>09:15–15:30 IST · MIS Square-Off at 15:15 IST</span>
          </div>
          <div className="mt-4 flex-1 space-y-2.5 text-xs">
            {[
              ['Brokerage (Intraday / F&O)', '₹20 flat or 0.03% (lower)'],
              ['STT (Delivery)', '0.1% buy & sell'],
              ['STT (Intraday Equity)', '0.025% sell side'],
              ['STT (Options / Futures)', '0.0625% / 0.0125% sell'],
              ['SEBI Turnover Charge', '₹10 per ₹1 Cr'],
              ['GST', '18% on brokerage + txn fees'],
              ['Stamp Duty', '0.015% deliv / 0.003% intra'],
              ['Product Types', 'CNC, MIS, NRML'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between border-b border-[#1E2736] pb-1.5">
                <span className="text-[#8B96A8]">{k}</span>
                <span className="mono text-[11px] text-[#EAECEF]">{v}</span>
              </div>
            ))}
          </div>
        </section>

        {/* US Equities */}
        <section className="dev-card flex flex-col p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#EAECEF]">US Equities (USD)</h2>
            <span className="rounded bg-[#00C896]/15 px-2 py-0.5 mono text-[10px] font-bold text-[#00C896]">
              NASDAQ / NYSE
            </span>
          </div>
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-[#8B96A8]">
            <Clock className="h-3.5 w-3.5" />
            <span>09:30–16:00 EST (IEX Real-Time Feed)</span>
          </div>
          <div className="mt-4 flex-1 space-y-2.5 text-xs">
            {[
              ['Commission', '$0.00 paper commission'],
              ['Regulatory Pass-Through', 'SEC & TAF modeled on sell'],
              ['Market Data Venue', 'Alpaca IEX L1 quotes'],
              ['Slippage Model', 'Spread-half + depth impact'],
              ['Settlement Cycle', 'T+1 simulated settlement'],
              ['Shorting Rules', 'Reg-T 150% margin check'],
              ['Currency', 'USD ($)'],
              ['Product Types', 'CNC, MIS'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between border-b border-[#1E2736] pb-1.5">
                <span className="text-[#8B96A8]">{k}</span>
                <span className="mono text-[11px] text-[#EAECEF]">{v}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Crypto Spot & Perpetuals */}
        <section className="dev-card flex flex-col p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#EAECEF]">Crypto Spot &amp; Perps (USDT)</h2>
            <span className="rounded bg-[#F5B700]/15 px-2 py-0.5 mono text-[10px] font-bold text-[#F5B700]">
              BINANCE
            </span>
          </div>
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-[#00C896]">
            <Clock className="h-3.5 w-3.5" />
            <span>24/7/365 UTC · Funding every 8h</span>
          </div>
          <div className="mt-4 flex-1 space-y-2.5 text-xs">
            {[
              ['Spot Maker / Taker', '0.10% / 0.10%'],
              ['USDT-M Perp Maker', '0.02%'],
              ['USDT-M Perp Taker', '0.05%'],
              ['Funding Schedule (UTC)', '00:00, 08:00, 16:00'],
              ['Quote Currency', 'USDT (24h rolling vol)'],
              ['Historical Candles', '1m / 5m / 15m / 1h / 1d'],
              ['Mark Price Basis', 'Binance premiumIndex'],
              ['Rate Limit Bucket', 'Redis token bucket / key'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between border-b border-[#1E2736] pb-1.5">
                <span className="text-[#8B96A8]">{k}</span>
                <span className="mono text-[11px] text-[#EAECEF]">{v}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
