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
    <div className="mx-auto max-w-[1160px] space-y-8 px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div>
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            <BookOpen className="h-3.5 w-3.5" />
            EXCHANGE MICROSTRUCTURE &amp; HEALTH
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Segment &amp; Fee Specifications
          </h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
            Statutory charges, trading hours, auto-square-off windows, and live feed telemetry.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHealth()}
          className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors hover:opacity-80"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Poll Health
        </button>
      </div>

      {/* Live Feed & Engine Health */}
      <div
        className="grid gap-4 rounded-2xl border p-5 sm:grid-cols-2 lg:grid-cols-4"
        style={{
          backgroundColor: 'var(--bg-card)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl"
            style={{
              backgroundColor: telemetry?.ws_connected ? 'var(--bg-callout-success)' : 'var(--bg-callout-danger)',
              color: telemetry?.ws_connected ? 'var(--text-callout-success)' : 'var(--text-callout-danger)',
            }}
          >
            <Wifi className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Live Feed WS</div>
            <div className="mono text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              {telemetry ? (telemetry.ws_connected ? 'CONNECTED' : 'DEGRADED') : 'OFFLINE'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
          >
            <Database className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>DB Pool</div>
            <div className="mono text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              {telemetry ? `${telemetry.db_pool_size - telemetry.db_pool_idle}/${telemetry.db_pool_size} active` : '—'}
            </div>
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Active Quotes</div>
          <div className="mt-0.5 mono text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {telemetry?.quotes_active ?? 0}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            Queued Orders / Algos
          </div>
          <div className="mt-0.5 mono text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {telemetry ? `${telemetry.queued_orders} / ${telemetry.active_strategies}` : '—'}
          </div>
        </div>
      </div>

      {/* Three Segment Cards */}
      <div className="grid gap-5 lg:grid-cols-3">
        {[
          {
            title: 'India Equity & NFO (INR)',
            badge: 'NSE / NFO',
            hours: '09:15–15:30 IST · MIS Square-Off at 15:15 IST',
            rows: [
              ['Brokerage (Intraday / F&O)', '₹20 flat or 0.03%'],
              ['STT (Delivery)', '0.1% buy & sell'],
              ['STT (Intraday Equity)', '0.025% sell side'],
              ['STT (Options / Futures)', '0.0625% / 0.0125% sell'],
              ['SEBI Turnover Charge', '₹10 per ₹1 Cr'],
              ['GST', '18% on brokerage + fees'],
              ['Stamp Duty', '0.015% deliv / 0.003% intra'],
            ],
          },
          {
            title: 'US Equities (USD)',
            badge: 'NASDAQ / NYSE',
            hours: '09:30–16:00 EST · Alpaca IEX L1 Feed',
            rows: [
              ['Commission', '$0.00 paper commission'],
              ['Regulatory Pass-Through', 'SEC & TAF on sell'],
              ['Market Data Venue', 'Alpaca IEX L1 quotes'],
              ['Slippage Model', 'Spread-half + impact'],
              ['Settlement Cycle', 'T+1 simulated'],
              ['Shorting Rules', 'Reg-T 150% margin'],
              ['Product Types', 'CNC, MIS'],
            ],
          },
          {
            title: 'Crypto Spot & Perps (USDT)',
            badge: 'BINANCE',
            hours: '24/7/365 UTC · Funding every 8h',
            rows: [
              ['Spot Maker / Taker', '0.10% / 0.10%'],
              ['USDT-M Perp Maker', '0.02%'],
              ['USDT-M Perp Taker', '0.05%'],
              ['Funding Schedule (UTC)', '00:00, 08:00, 16:00'],
              ['Quote Currency', 'USDT (24h rolling)'],
              ['Historical Candles', '1m / 5m / 15m / 1h / 1d'],
              ['Rate Limit Bucket', 'Redis token bucket'],
            ],
          },
        ].map((card) => (
          <section
            key={card.title}
            className="flex flex-col rounded-2xl border p-5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                {card.title}
              </h2>
              <span
                className="rounded-md px-2 py-0.5 mono text-[10px] font-bold"
                style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
              >
                {card.badge}
              </span>
            </div>
            <div className="mt-2.5 flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--primary)' }}>
              <Clock className="h-3.5 w-3.5" />
              <span>{card.hours}</span>
            </div>
            <div className="mt-4 flex-1 divide-y text-xs" style={{ borderColor: 'var(--border-hairline)' }}>
              {card.rows.map(([k, v]) => (
                <div key={k} className="flex items-center justify-between py-2">
                  <span style={{ color: 'var(--text-secondary)' }}>{k}</span>
                  <span className="mono font-medium" style={{ color: 'var(--text-primary)' }}>
                    {v}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
