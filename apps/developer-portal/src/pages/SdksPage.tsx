import { useMemo, useState } from 'react';
import { Code2, Package, Search, ShieldAlert } from 'lucide-react';
import { CodeBlock } from '../components/CodeBlock';

const PY_INSTALL = `pip install -e ./sdk/erandil-py`;

const PY_CLIENT = `import asyncio
from erandil import AsyncErandilClient, ErandilStream, Strategy, StrategyContext, Bar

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

const TS_INSTALL = `cd sdk/erandil-ts && npm install && npm run build`;

const TS_CLIENT = `import { ErandilClient, ErandilStream } from '@erandil/sdk';

const client = new ErandilClient({
  apiKey: 'er_live_your_key',
  baseUrl: 'http://localhost:8080',
  maxRetries: 3, // Automatic Retry-After backoff on HTTP 429
});

// Pre-trade preview + RMS check
const rms = await client.getRmsStatus('CRYPTO');
const preview = await client.previewOrder({
  symbol_id: 101,
  side: 'BUY',
  qty: '0.01',
  product_type: 'MIS',
});

// Idempotent order submission
const order = await client.placeOrder({
  account_id: 'YOUR_ACCOUNT_UUID',
  symbol_id: 101,
  side: 'BUY',
  qty: '0.01',
  order_type: 'MARKET',
  product_type: 'MIS',
});

// Real-time stream with exponential backoff reconnect
const stream = new ErandilStream({
  apiKey: 'er_live_your_key',
  wsUrl: 'ws://localhost:8080/ws/v1/stream',
});
stream.on('open', () => console.log('Connected'));
stream.on('message', (msg) => console.log('Tick/Order:', msg));
stream.connect();
stream.subscribe([{ channel: 'trades', segment: 'CRYPTO', symbol: 'BINANCE:BTCUSDT' }]);`;

interface ErrorCodeRow {
  http: number;
  code: string;
  layer: string;
  meaning: string;
  remediation: string;
}

const ERROR_MATRIX: ErrorCodeRow[] = [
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
    <div className="mx-auto max-w-[1380px] space-y-6 p-6">
      <div className="border-b border-[#1E2736] pb-4">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#F5B700]">
          <Package className="h-3.5 w-3.5" />
          Official Client Libraries
        </div>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#EAECEF]">
          SDKs &amp; Error Matrix
        </h1>
        <p className="mt-1 text-xs text-[#8B96A8]">
          Typed Python (<span className="mono text-[#EAECEF]">erandil-py</span>) and TypeScript (
          <span className="mono text-[#EAECEF]">@erandil/sdk</span>) wrappers with built-in
          idempotency keys, exponential WebSocket reconnects, and 429 Retry-After backoff.
        </p>
      </div>

      {/* Language Tabs */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setTab('python')}
          className={`inline-flex items-center gap-2 rounded-md border px-4 py-2 text-xs font-semibold transition-colors ${
            tab === 'python'
              ? 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
              : 'border-[#1E2736] bg-[#0E131B] text-[#8B96A8] hover:text-[#EAECEF]'
          }`}
        >
          <Code2 className="h-3.5 w-3.5" />
          Python (erandil-py)
        </button>
        <button
          type="button"
          onClick={() => setTab('typescript')}
          className={`inline-flex items-center gap-2 rounded-md border px-4 py-2 text-xs font-semibold transition-colors ${
            tab === 'typescript'
              ? 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
              : 'border-[#1E2736] bg-[#0E131B] text-[#8B96A8] hover:text-[#EAECEF]'
          }`}
        >
          <Code2 className="h-3.5 w-3.5" />
          TypeScript (@erandil/sdk)
        </button>
      </div>

      {tab === 'python' ? (
        <div className="space-y-4">
          <CodeBlock title="Install from workspace" language="bash" code={PY_INSTALL} />
          <CodeBlock
            title="AsyncErandilClient & ErandilStream"
            language="python"
            code={PY_CLIENT}
            showLineNumbers
            maxHeightClass="max-h-[420px]"
          />
          <CodeBlock
            title="Strategy Backtest / Live Parity Interface"
            language="python"
            code={PY_STRATEGY}
            showLineNumbers
          />
        </div>
      ) : (
        <div className="space-y-4">
          <CodeBlock title="Build from workspace" language="bash" code={TS_INSTALL} />
          <CodeBlock
            title="ErandilClient & ErandilStream"
            language="typescript"
            code={TS_CLIENT}
            showLineNumbers
            maxHeightClass="max-h-[420px]"
          />
        </div>
      )}

      {/* Searchable Error Code & RMS Rejection Matrix */}
      <section className="dev-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2736] bg-[#0A0F17] px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            <ShieldAlert className="h-4 w-4 text-[#F87171]" />
            Error Code &amp; RMS Rejection Matrix
          </div>
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#5D687B]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter code, status, or layer..."
              className="h-8 w-full rounded-md border border-[#1E2736] bg-[#080B10] pl-8 pr-3 text-xs text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>
        </div>
        <div className="table-wrapper" role="region" aria-label="Error code matrix" tabIndex={0}>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#1E2736] bg-[#0A0F17] text-[10.5px] uppercase tracking-wider text-[#8B96A8]">
                <th className="px-4 py-2.5">HTTP</th>
                <th className="px-3 py-2.5">Code</th>
                <th className="px-3 py-2.5">Layer</th>
                <th className="px-3 py-2.5">Meaning</th>
                <th className="px-4 py-2.5">Remediation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2736]">
              {filteredErrors.map((r) => (
                <tr key={`${r.http}-${r.code}`} className="bg-[#0E131B]">
                  <td className="px-4 py-2.5">
                    <span
                      className={`rounded px-1.5 py-0.5 mono text-[10.5px] font-bold ${
                        r.http >= 500
                          ? 'bg-[#F23645]/15 text-[#F87171]'
                          : r.http === 429
                          ? 'bg-[#F5B700]/15 text-[#F5B700]'
                          : 'bg-[#3B82F6]/15 text-[#93C5FD]'
                      }`}
                    >
                      {r.http}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 mono text-[11px] font-semibold text-[#EAECEF]">
                    {r.code}
                  </td>
                  <td className="px-3 py-2.5 text-[11px] text-[#94A3B8]">{r.layer}</td>
                  <td className="px-3 py-2.5 text-[11px] text-[#D6DCE5]">{r.meaning}</td>
                  <td className="px-4 py-2.5 text-[11px] text-[#8B96A8]">{r.remediation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
