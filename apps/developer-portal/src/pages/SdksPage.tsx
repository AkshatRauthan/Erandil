import { useMemo, useState } from 'react';
import { Package, Search } from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';

const PY_CLIENT = `import asyncio
from erandil import AsyncErandilClient, ErandilStream

async def main():
    async with AsyncErandilClient(
        api_key="er_live_your_key",
        base_url="http://localhost:8080",
    ) as client:
        # 1. Pre-trade RMS & margin preview
        preview = await client.preview_order(
            symbol_id=101,
            side="BUY",
            qty="1",
            product_type="MIS",
        )
        print("Margin required:", preview)

        # 2. Place idempotent order (auto-attaches X-Idempotency-Key)
        order = await client.place_order(
            account_id="YOUR_ACCOUNT_UUID",
            symbol_id=101,
            side="BUY",
            qty="1",
            order_type="MARKET",
            product_type="MIS",
        )
        print("Order filled:", order)

        # 3. Real-time WebSocket stream
        stream = ErandilStream(api_key="er_live_your_key")
        async for event in stream.subscribe(["ticks.BINANCE:BTCUSDT", "orders.*"]):
            print("Event:", event)

asyncio.run(main())`;

const PY_STRATEGY = `from erandil import Strategy, StrategyContext, Bar

class EmaCrossoverStrategy(Strategy):
    def on_bar(self, ctx: StrategyContext, bar: Bar) -> None:
        if bar.close > bar.open and ctx.position_qty == 0:
            ctx.buy(qty="1", tag="breakout")
        elif bar.close < bar.open and ctx.position_qty > 0:
            ctx.close_all(tag="exit")`;

const TS_CLIENT = `import { ErandilClient, ErandilStream } from '@erandil/sdk';

const client = new ErandilClient({
  apiKey: 'er_live_your_key',
  baseUrl: 'http://localhost:8080',
  maxRetries: 3, // Automatic Retry-After backoff on HTTP 429
});

const rms = await client.getRmsStatus('CRYPTO');
const preview = await client.previewOrder({
  symbol_id: 101,
  side: 'BUY',
  qty: '0.01',
  product_type: 'MIS',
});

const order = await client.placeOrder({
  account_id: 'YOUR_ACCOUNT_UUID',
  symbol_id: 101,
  side: 'BUY',
  qty: '0.01',
  order_type: 'MARKET',
  product_type: 'MIS',
});

const stream = new ErandilStream({
  apiKey: 'er_live_your_key',
  wsUrl: 'ws://localhost:8080/ws/v1/stream',
});
stream.on('open', () => console.log('Connected'));
stream.on('message', (msg) => console.log('Tick/Order:', msg));
stream.connect();
stream.subscribe([{ channel: 'trades', segment: 'CRYPTO', symbol: 'BINANCE:BTCUSDT' }]);`;

const ERROR_MATRIX = [
  {
    http: 401,
    code: 'UNAUTHORIZED',
    layer: 'Auth Middleware',
    meaning: 'Missing, expired, or revoked Bearer JWT / X-Api-Key / webhook token.',
    remediation: 'Refresh your session JWT or rotate/re-create the API key in Apps & API Keys.',
  },
  {
    http: 403,
    code: 'KillSwitchLocked',
    layer: 'RMS Gatekeeper',
    meaning: 'Segment cooldown or global kill-switch is active on the account.',
    remediation: 'Wait for cooldown expiry via GET /api/v1/rms/status or clear risk lock in terminal.',
  },
  {
    http: 403,
    code: 'INSUFFICIENT_SCOPE',
    layer: 'RBAC',
    meaning: 'API key lacks required scope (e.g. trade:equity or trade:crypto) or segment.',
    remediation: 'Issue a key with the matching RBAC scope and allowed_segments entry.',
  },
  {
    http: 409,
    code: 'IDEMPOTENCY_IN_FLIGHT',
    layer: 'Idempotency Guard',
    meaning: 'Another request with the same X-Idempotency-Key is currently executing.',
    remediation: 'Wait briefly and retry with the same key; never mint a new key for an ambiguous submit.',
  },
  {
    http: 422,
    code: 'PriceBandBreach',
    layer: 'RMS Gatekeeper',
    meaning: 'Limit price deviates beyond the allowed band from reference LTP.',
    remediation: 'Fetch the latest quote/preview and clamp limit_price inside exchange price bands.',
  },
  {
    http: 422,
    code: 'FatFingerNotional',
    layer: 'RMS Gatekeeper',
    meaning: 'Single order notional exceeds max_order_notional configured on the account or webhook.',
    remediation: 'Split qty into smaller child orders or raise the limit in account risk settings.',
  },
  {
    http: 429,
    code: 'RATE_LIMITED',
    layer: 'Redis Token Bucket',
    meaning: 'API key exceeded its configured rate_limit_per_min quota.',
    remediation: 'Honor the Retry-After header; @erandil/sdk backs off automatically.',
  },
  {
    http: 503,
    code: 'StaleFeed',
    layer: 'Feed Health',
    meaning: 'Market data quote age exceeded safety threshold for realistic execution.',
    remediation: 'Verify feed connectivity in Segment & Fee Specs before submitting market orders.',
  },
];

export function SdksPage() {
  const [tab, setTab] = useState<'python' | 'typescript'>('python');
  const [query, setQuery] = useState('');

  const filteredErrors = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ERROR_MATRIX.filter(
      (r) =>
        !q ||
        String(r.http).includes(q) ||
        r.code.toLowerCase().includes(q) ||
        r.layer.toLowerCase().includes(q) ||
        r.meaning.toLowerCase().includes(q)
    );
  }, [query]);

  return (
    <div className="mx-auto max-w-[1040px] space-y-10 px-6 py-10">
      <header className="max-w-2xl space-y-3">
        <div
          className="inline-flex items-center gap-1.5 text-xs font-semibold"
          style={{ color: 'var(--primary)' }}
        >
          <Package className="h-3.5 w-3.5" />
          OFFICIAL SDKS
        </div>
        <h1 className="text-3xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          SDKs &amp; Error Matrix
        </h1>
        <p className="text-[15.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Typed Python (<span className="inline-code">erandil-py</span>) and TypeScript (
          <span className="inline-code">@erandil/sdk</span>) libraries with built-in idempotency
          keys, WebSocket reconnect backoff, and automatic 429 retries.
        </p>
      </header>

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['python', 'Python (erandil-py)'],
            ['typescript', 'TypeScript (@erandil/sdk)'],
          ] as const
        ).map(([id, label]) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className="rounded-full px-4 py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: active ? 'var(--filter-active-bg)' : 'var(--bg-card)',
                color: active ? 'var(--filter-active-text)' : 'var(--text-heading)',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {tab === 'python' ? (
        <div className="space-y-5">
          <CoinbaseCodeBlock title="Install from workspace" language="bash" code="pip install -e ./sdk/erandil-py" />
          <CoinbaseCodeBlock title="AsyncErandilClient & ErandilStream" language="python" code={PY_CLIENT} />
          <CoinbaseCodeBlock title="Strategy Parity Interface" language="python" code={PY_STRATEGY} />
        </div>
      ) : (
        <div className="space-y-5">
          <CoinbaseCodeBlock
            title="Build from workspace"
            language="bash"
            code="cd sdk/erandil-ts && npm install && npm run build"
          />
          <CoinbaseCodeBlock title="ErandilClient & ErandilStream" language="typescript" code={TS_CLIENT} />
        </div>
      )}

      {/* Searchable Error Code & RMS Rejection Matrix */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Error Code &amp; RMS Rejection Matrix
          </h2>
          <div
            className="flex w-full max-w-xs items-center gap-2 rounded-full border px-3 py-1.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <Search className="h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter code, status, or layer..."
              className="w-full bg-transparent text-xs focus:outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>
        </div>

        <div
          className="overflow-hidden rounded-2xl border"
          style={{ borderColor: 'var(--border-default)' }}
        >
          <div className="table-wrapper" role="region" aria-label="Error code matrix" tabIndex={0}>
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr>
                  {['HTTP', 'Code', 'Layer', 'Meaning', 'Remediation'].map((h) => (
                    <th
                      key={h}
                      className="border-b px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider"
                      style={{
                        borderColor: 'var(--border-default)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {filteredErrors.map((r) => (
                  <tr key={`${r.http}-${r.code}`} style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <td className="px-4 py-3">
                      <span
                        className="rounded-md px-2 py-0.5 mono text-[11px] font-bold"
                        style={{
                          backgroundColor:
                            r.http >= 500
                              ? 'var(--bg-callout-danger)'
                              : r.http === 429
                              ? 'var(--bg-callout-warn)'
                              : 'var(--bg-active-nav)',
                          color:
                            r.http >= 500
                              ? 'var(--text-callout-danger)'
                              : r.http === 429
                              ? 'var(--text-callout-warn)'
                              : 'var(--primary)',
                        }}
                      >
                        {r.http}
                      </span>
                    </td>
                    <td className="px-4 py-3 mono text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {r.code}
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {r.layer}
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-body)' }}>
                      {r.meaning}
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {r.remediation}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
