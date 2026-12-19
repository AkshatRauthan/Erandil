import { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  ChevronRight,
  Code2,
  Cpu,
  KeyRound,
  Layers,
  ShieldCheck,
  Terminal,
  Webhook,
  Zap,
} from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';
import { RECIPES } from '../lib/docsContent';
import type { PortalRoute, SystemTelemetryResponse } from '../types';

interface HomeLandingPageProps {
  telemetry: SystemTelemetryResponse | null;
  onNavigate: (route: PortalRoute, targetId?: string) => void;
}

type SuiteFilter = 'Most popular' | 'Execution' | 'Market Data' | 'RMS & Prop' | 'Automation';

const SUITE_FILTERS: SuiteFilter[] = [
  'Most popular',
  'Execution',
  'Market Data',
  'RMS & Prop',
  'Automation',
];

const SUITE_CARDS: Array<{
  title: string;
  desc: string;
  icon: typeof Zap;
  filters: SuiteFilter[];
  route: PortalRoute;
  targetId?: string;
  previewTitle: string;
  previewLang: string;
  previewCode: string;
}> = [
  {
    title: 'Execution & L2 Preview',
    desc: 'Simulate market impact, spread cost, and statutory fees before placing orders.',
    icon: Zap,
    filters: ['Most popular', 'Execution'],
    route: 'explorer',
    targetId: 'orders-preview',
    previewTitle: 'POST /api/v1/orders/preview',
    previewLang: 'json',
    previewCode: `{
  "vwap_fill_price": "98421.35",
  "total_slippage_bps": 1.42,
  "brokerage": "0.00",
  "taxes": "0.00",
  "exchange_fee": "2.46",
  "rms_status": "PASS"
}`,
  },
  {
    title: 'Scoped API Keys & RBAC',
    desc: 'Mint segment-isolated X-Api-Key credentials with CIDR allowlists and rate caps.',
    icon: KeyRound,
    filters: ['Most popular', 'RMS & Prop'],
    route: 'keys',
    previewTitle: 'POST /api/v1/developer/keys',
    previewLang: 'json',
    previewCode: `{
  "name": "NFO Scalper Bot",
  "environment": "LIVE_PAPER",
  "scopes": ["read:market", "trade:fno"],
  "allowed_segments": ["FNO"],
  "rate_limit_per_min": 120
}`,
  },
  {
    title: 'WebSocket Streams',
    desc: 'Multiplex real-time L1/L2 ticks, order fills, and strategy signals on one socket.',
    icon: Activity,
    filters: ['Most popular', 'Market Data'],
    route: 'streams',
    previewTitle: 'ws://localhost:8080/ws/v1/stream',
    previewLang: 'json',
    previewCode: `{
  "op": "subscribe",
  "channels": [
    "ticks.BINANCE:BTCUSDT",
    "orders.*",
    "strategies.*"
  ]
}`,
  },
  {
    title: 'RMS Kill-Switch & Cooldowns',
    desc: 'Hard daily loss limits, fat-finger guards, and reduce_only safety exits.',
    icon: ShieldCheck,
    filters: ['RMS & Prop', 'Execution'],
    route: 'docs',
    targetId: 'rms-gatekeeper',
    previewTitle: 'GET /api/v1/rms/status?segment=CRYPTO',
    previewLang: 'json',
    previewCode: `{
  "segment": "CRYPTO",
  "kill_switch_active": false,
  "daily_drawdown_pct": 0.42,
  "max_order_notional": 500000
}`,
  },
  {
    title: 'Webhooks & TradingView Bridge',
    desc: 'HMAC-SHA256 signed outbound events and stateless PineScript v5 alert triggers.',
    icon: Webhook,
    filters: ['Automation'],
    route: 'tradingview',
    previewTitle: 'POST /api/v1/webhooks/inbound/{token}',
    previewLang: 'json',
    previewCode: `{
  "symbol": "{{ticker}}",
  "segment": "CRYPTO",
  "side": "BUY",
  "qty": "0.01",
  "order_type": "MARKET"
}`,
  },
  {
    title: 'Live Strategy Runner',
    desc: 'Deploy AST strategies directly onto live bars with pause, resume, and kill-all.',
    icon: Bot,
    filters: ['Automation', 'Execution'],
    route: 'strategies',
    previewTitle: 'GET /api/v1/strategies/deployments',
    previewLang: 'json',
    previewCode: `{
  "strategy_name": "EMA 9/21 Momentum",
  "status": "RUNNING",
  "timeframe": "5m",
  "total_realized_pnl": 14820.50
}`,
  },
];

type MarketTier = 'India NSE/NFO' | 'US Equities' | 'Crypto Spot & Perps';

const MARKET_TIERS: Record<
  MarketTier,
  { badge: string; hours: string; feeLine: string; detail: string; rows: Array<[string, string]> }
> = {
  'India NSE/NFO': {
    badge: 'INR · Angel One Feed',
    hours: '09:15–15:30 IST · MIS Square-Off at 15:15 IST',
    feeLine: '₹20 flat or 0.03% brokerage + STT, SEBI, GST, Stamp Duty',
    detail: 'Trade NIFTY, BANKNIFTY, Equity cash, and NFO Futures & Options with accurate Indian statutory charges.',
    rows: [
      ['STT Delivery', '0.1% buy & sell'],
      ['STT Intraday / Opt / Fut', '0.025% / 0.0625% / 0.0125% sell'],
      ['SEBI Turnover', '₹10 per ₹1 Cr'],
      ['GST', '18% on brokerage + txn fees'],
    ],
  },
  'US Equities': {
    badge: 'USD · Alpaca IEX Feed',
    hours: '09:30–16:00 EST · T+1 settlement',
    feeLine: '$0.00 paper commission with SEC/TAF regulatory modeling',
    detail: 'Practice intraday and swing execution on NASDAQ and NYSE leaders with Reg-T 150% short margin checks.',
    rows: [
      ['Commission', '$0.00'],
      ['Feed Venue', 'Alpaca IEX L1 quotes'],
      ['Shorting Margin', 'Reg-T 150%'],
      ['Product Types', 'CNC, MIS'],
    ],
  },
  'Crypto Spot & Perps': {
    badge: 'USDT · Binance Feed',
    hours: '24/7/365 UTC · Funding every 8h (00:00, 08:00, 16:00)',
    feeLine: 'Spot 0.10%/0.10% · USDT-M Perp 0.02% maker / 0.05% taker',
    detail: 'Build 24/7 algorithmic bots across BTC, ETH, SOL, and perpetual futures with mark-price funding simulations.',
    rows: [
      ['Spot Maker / Taker', '0.10% / 0.10%'],
      ['Perp Maker / Taker', '0.02% / 0.05%'],
      ['Funding Schedule', '00:00, 08:00, 16:00 UTC'],
      ['Candle History', '1m / 5m / 15m / 1h / 1d'],
    ],
  },
};

export function HomeLandingPage({ telemetry, onNavigate }: HomeLandingPageProps) {
  const [suiteFilter, setSuiteFilter] = useState<SuiteFilter>('Most popular');
  const [activeCardIdx, setActiveCardIdx] = useState(0);
  const [marketTier, setMarketTier] = useState<MarketTier>('India NSE/NFO');

  const visibleCards = SUITE_CARDS.filter((c) => c.filters.includes(suiteFilter));
  const activeCard = visibleCards[activeCardIdx] ?? visibleCards[0] ?? SUITE_CARDS[0];
  const tier = MARKET_TIERS[marketTier];

  return (
    <div className="mx-auto max-w-[1160px] space-y-16 px-6 py-12 lg:px-10">
      {/* Hero Section (Exact Coinbase CDP proportions) */}
      <section className="max-w-2xl space-y-5">
        <div
          className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              telemetry?.ws_connected ? 'bg-emerald-500' : telemetry ? 'bg-amber-500' : 'bg-rose-500'
            }`}
          />
          <span>
            {telemetry
              ? `Platform online · ${telemetry.quotes_active} live quotes · ${telemetry.active_strategies} active algos`
              : 'Erandil v1 API · India, US & Crypto'}
          </span>
        </div>

        <h1
          className="text-4xl font-bold tracking-tight sm:text-[42px] sm:leading-[1.12]"
          style={{ color: 'var(--text-primary)' }}
        >
          Erandil Developer Docs
        </h1>

        <p
          className="text-[17px] leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          Build, backtest, and automate trading strategies across India NSE/NFO, US Equities, and
          Binance Crypto with realistic L2 execution, hard RMS guardrails, WebSocket streams, and
          tamper-evident ledger verification.
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={() => onNavigate('docs', 'quickstart')}
            className="inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold text-white transition-colors"
            style={{ backgroundColor: 'var(--primary-cta)' }}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--primary-cta-hover)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'var(--primary-cta)')}
          >
            Get started
            <ArrowRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('explorer')}
            className="inline-flex h-10 items-center gap-2 rounded-full border px-5 text-sm font-semibold transition-colors hover:opacity-80"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Explore API Reference
          </button>
        </div>
      </section>

      {/* Product Suite Showcase ("Trading infrastructure all in one place") */}
      <section className="space-y-6">
        <div className="space-y-3">
          <h2 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Trading infrastructure all in one place
          </h2>
          <div className="flex flex-wrap gap-2">
            {SUITE_FILTERS.map((f) => {
              const active = suiteFilter === f;
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => {
                    setSuiteFilter(f);
                    setActiveCardIdx(0);
                  }}
                  className="rounded-full px-4 py-1.5 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--filter-active-bg)' : 'var(--bg-card)',
                    color: active ? 'var(--filter-active-text)' : 'var(--text-heading)',
                  }}
                >
                  {f}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left stacked cards */}
          <div className="space-y-3 lg:col-span-5">
            {visibleCards.map((card, idx) => {
              const Icon = card.icon;
              const selected = card.title === activeCard.title;
              return (
                <div
                  key={card.title}
                  onMouseEnter={() => setActiveCardIdx(idx)}
                  onClick={() => onNavigate(card.route, card.targetId)}
                  className="group flex cursor-pointer items-center gap-4 rounded-2xl border px-5 py-4 transition-all"
                  style={{
                    backgroundColor: selected ? 'var(--bg-surface)' : 'var(--bg-card)',
                    borderColor: selected ? 'var(--primary)' : 'transparent',
                  }}
                >
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                    style={{
                      backgroundColor: selected ? 'var(--bg-active-nav)' : 'var(--bg-surface)',
                      color: selected ? 'var(--primary)' : 'var(--text-heading)',
                    }}
                  >
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-sm font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {card.title}
                    </div>
                    <div
                      className="mt-0.5 text-xs leading-relaxed"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {card.desc}
                    </div>
                  </div>
                  <ChevronRight
                    className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                    style={{ color: 'var(--text-faint)' }}
                  />
                </div>
              );
            })}
          </div>

          {/* Right live interactive preview frame */}
          <div
            className="cdp-preview-frame flex min-w-0 flex-col justify-center rounded-2xl border p-6 lg:col-span-7"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
                  Live preview
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate(activeCard.route, activeCard.targetId)}
                  className="inline-flex items-center gap-1 text-xs font-semibold hover:underline"
                  style={{ color: 'var(--primary)' }}
                >
                  Open in portal
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <CoinbaseCodeBlock
                title={activeCard.previewTitle}
                language={activeCard.previewLang}
                code={activeCard.previewCode}
                compact
              />
            </div>
          </div>
        </div>
      </section>

      {/* Market Tiers Showcase ("Access Erandil markets") */}
      <section className="space-y-6">
        <div className="space-y-3">
          <h2 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Access Erandil markets
          </h2>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(MARKET_TIERS) as MarketTier[]).map((t) => {
              const active = marketTier === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setMarketTier(t)}
                  className="rounded-full px-4 py-1.5 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--filter-active-bg)' : 'var(--bg-card)',
                    color: active ? 'var(--filter-active-text)' : 'var(--text-heading)',
                  }}
                >
                  {t}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className="grid gap-6 rounded-2xl border p-6 lg:grid-cols-12"
          style={{
            backgroundColor: 'var(--bg-card)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="space-y-3 lg:col-span-6">
            <span
              className="inline-block rounded-md px-2 py-0.5 mono text-[11px] font-semibold"
              style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
            >
              {tier.badge}
            </span>
            <h3 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
              {marketTier}
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {tier.detail}
            </p>
            <div className="mono text-xs font-medium" style={{ color: 'var(--text-heading)' }}>
              {tier.hours}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {tier.feeLine}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('docs', 'segments-fees')}
              className="inline-flex items-center gap-1 pt-1 text-xs font-semibold hover:underline"
              style={{ color: 'var(--primary)' }}
            >
              Read full fee &amp; margin specs
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div
            className="divide-y rounded-xl border lg:col-span-6"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {tier.rows.map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between px-4 py-3 text-xs"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>{k}</span>
                <span className="mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {v}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Demo Apps / Recipes Grid ("Build an app within minutes") */}
      <section className="space-y-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Build an app within minutes
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('recipes')}
            className="inline-flex items-center gap-1 text-sm font-semibold hover:underline"
            style={{ color: 'var(--primary)' }}
          >
            See all
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-5 md:grid-cols-3">
          {RECIPES.slice(0, 3).map((recipe) => (
            <button
              key={recipe.id}
              type="button"
              onClick={() => onNavigate('recipes', recipe.id)}
              className="group flex flex-col overflow-hidden rounded-2xl border text-left transition-all hover:shadow-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div
                className="cdp-preview-frame h-[126px] overflow-hidden border-b p-4"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <pre
                  className="line-clamp-5 overflow-hidden mono text-[10.5px] leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {recipe.code}
                </pre>
              </div>
              <div className="flex flex-1 flex-col p-5">
                <div
                  className="text-sm font-bold group-hover:underline"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {recipe.title}
                </div>
                <p
                  className="mt-1.5 flex-1 text-xs leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {recipe.summary}
                </p>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {recipe.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        backgroundColor: 'var(--tag-warm-bg)',
                        color: 'var(--tag-warm-text)',
                      }}
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Quick Console Jump Strip */}
      <section className="grid gap-4 sm:grid-cols-3">
        {[
          { label: 'Developer Console', desc: 'Keys, telemetry & logs', icon: Terminal, route: 'overview' as PortalRoute },
          { label: 'Order Queue & DLQ', desc: 'p50/p95/p99 µs latency', icon: Layers, route: 'queue' as PortalRoute },
          { label: 'SDKs & Libraries', desc: 'erandil-py & @erandil/sdk', icon: Code2, route: 'sdks' as PortalRoute },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.label}
              type="button"
              onClick={() => onNavigate(item.route)}
              className="flex items-center gap-3 rounded-2xl border px-4 py-3.5 text-left transition-colors hover:opacity-85"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <Icon className="h-5 w-5 shrink-0" style={{ color: 'var(--primary)' }} />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {item.label}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {item.desc}
                </div>
              </div>
              <Cpu className="h-3.5 w-3.5 shrink-0 opacity-0" />
            </button>
          );
        })}
      </section>

      {/* Coinbase-style Footer */}
      <footer
        className="flex flex-wrap items-center justify-between gap-4 border-t pt-8 text-xs"
        style={{
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-muted)',
        }}
      >
        <div className="flex items-center gap-2">
          <img
            src="/erandil-logo.png"
            alt="Erandil"
            className="h-5 w-5 rounded object-cover"
          />
          <span className="font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            ERANDIL DOCS
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-5">
          <button type="button" onClick={() => onNavigate('reference')} className="hover:underline">
            System Status
          </button>
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="hover:underline">
            OpenAPI 3.1 Spec
          </a>
          <button type="button" onClick={() => onNavigate('changelogs')} className="hover:underline">
            Changelogs
          </button>
          <button type="button" onClick={() => onNavigate('overview')} className="hover:underline">
            Dev portal
          </button>
        </div>
      </footer>
    </div>
  );
}
