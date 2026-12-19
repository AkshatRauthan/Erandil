import type { CodeTab } from '../components/CoinbaseCodeBlock';

export interface DocCallout {
  tone: 'info' | 'warn' | 'danger' | 'success';
  title?: string;
  body: string;
}

export interface DocStep {
  title: string;
  body: string;
  codeTabs?: CodeTab[];
}

export interface DocSection {
  id: string;
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  callout?: DocCallout;
  steps?: DocStep[];
  codeTabs?: CodeTab[];
  table?: {
    headers: string[];
    rows: string[][];
  };
}

export interface DocPage {
  id: string;
  category: 'GET STARTED' | 'CORE CONCEPTS' | 'TRADING & RMS' | 'REALTIME & WEBHOOKS' | 'VERIFICATION';
  title: string;
  lead: string;
  sections: DocSection[];
}

export const DOC_CATEGORIES: Array<DocPage['category']> = [
  'GET STARTED',
  'CORE CONCEPTS',
  'TRADING & RMS',
  'REALTIME & WEBHOOKS',
  'VERIFICATION',
];

export const DOC_PAGES: DocPage[] = [
  {
    id: 'quickstart',
    category: 'GET STARTED',
    title: 'Quickstart',
    lead: 'Go from zero to your first simulated L2-impact order preview, idempotent order submission, and live WebSocket tick stream across India NSE/NFO, US Equities, and Crypto in under five minutes.',
    sections: [
      {
        id: 'prerequisites',
        heading: 'Prerequisites',
        paragraphs: [
          'Before calling the Erandil API, confirm that your local stack is running and that you have an account in LIVE_PAPER or REPLAY_SANDBOX mode.',
        ],
        bullets: [
          'Erandil API server reachable at http://localhost:8080 (OpenAPI 3.1 schema at /api/v1/openapi.json).',
          'A valid Session Bearer JWT from signing in to the Erandil terminal, or a scoped X-Api-Key created inside Dev portal → Apps & API Keys.',
          'Python 3.10+ (for erandil-py) or Node 20+ (for @erandil/sdk), or cURL for direct REST testing.',
        ],
        callout: {
          tone: 'info',
          title: 'Paper capital isolation',
          body: 'All Erandil API keys are strictly bound to simulated LIVE_PAPER or REPLAY_SANDBOX trading accounts. No real funds are ever routed to live brokerages.',
        },
      },
      {
        id: 'steps',
        heading: 'Run your first trade workflow',
        steps: [
          {
            title: 'Create a scoped API key',
            body: 'Open Dev portal → Apps & API Keys, pick your environment (LIVE_PAPER or REPLAY_SANDBOX), select the minimum required RBAC scopes (for example read:market and trade:crypto), and store the plaintext secret shown once.',
            codeTabs: [
              {
                id: 'curl',
                label: 'cURL',
                language: 'bash',
                code: `curl --request POST \\
  --url http://localhost:8080/api/v1/developer/keys \\
  --header 'Authorization: Bearer <YOUR_JWT>' \\
  --header 'Content-Type: application/json' \\
  --data '{
    "name": "Quickstart Bot",
    "environment": "LIVE_PAPER",
    "scopes": ["read:market", "read:portfolio", "trade:crypto"],
    "allowed_segments": ["CRYPTO"],
    "rate_limit_per_min": 120
  }'`,
              },
              {
                id: 'python',
                label: 'main.py',
                language: 'python',
                code: `import os, httpx

res = httpx.post(
    "http://localhost:8080/api/v1/developer/keys",
    headers={"Authorization": f"Bearer {os.environ['ERANDIL_JWT']}"},
    json={
        "name": "Quickstart Bot",
        "environment": "LIVE_PAPER",
        "scopes": ["read:market", "read:portfolio", "trade:crypto"],
        "allowed_segments": ["CRYPTO"],
        "rate_limit_per_min": 120,
    },
)
print(res.json()["plaintext_secret"])`,
              },
            ],
          },
          {
            title: 'Dry-run an L2 slippage & fee preview',
            body: 'Always preview orders before executing. POST /api/v1/orders/preview walks the live L2 orderbook and returns VWAP fill price, spread cost, market impact, brokerage, STT/GST/exchange fees, and margin delta without touching your ledger.',
            codeTabs: [
              {
                id: 'curl',
                label: 'cURL',
                language: 'bash',
                code: `curl --request POST \\
  --url http://localhost:8080/api/v1/orders/preview \\
  --header 'Content-Type: application/json' \\
  --data '{
    "symbol_id": 1,
    "side": "BUY",
    "qty": "0.05",
    "product_type": "SPOT"
  }'`,
              },
              {
                id: 'python',
                label: 'main.py',
                language: 'python',
                code: `from erandil import AsyncErandilClient

async with AsyncErandilClient(api_key="er_live_...") as client:
    preview = await client.preview_order(
        symbol_id=1, side="BUY", qty="0.05", product_type="SPOT"
    )
    print("Expected VWAP:", preview)`,
              },
              {
                id: 'ts',
                label: 'index.ts',
                language: 'typescript',
                code: `import { ErandilClient } from '@erandil/sdk';

const client = new ErandilClient({ apiKey: 'er_live_...' });
const preview = await client.previewOrder({
  symbol_id: 1,
  side: 'BUY',
  qty: '0.05',
  product_type: 'MIS',
});
console.log(preview);`,
              },
            ],
          },
          {
            title: 'Submit an idempotent order',
            body: 'Pass a unique UUID in X-Idempotency-Key so network retries never double-fill. Erandil validates RMS rules (price band, fat-finger notional, cooldown/kill-switch) before queueing execution.',
            codeTabs: [
              {
                id: 'curl',
                label: 'cURL',
                language: 'bash',
                code: `curl --request POST \\
  --url http://localhost:8080/api/v1/orders \\
  --header 'X-Api-Key: er_live_...' \\
  --header 'X-Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000' \\
  --header 'Content-Type: application/json' \\
  --data '{
    "account_id": "<ACCOUNT_UUID>",
    "symbol_id": 1,
    "side": "BUY",
    "order_type": "MARKET",
    "product_type": "MIS",
    "qty": "0.01"
  }'`,
              },
            ],
          },
          {
            title: 'Stream live market & execution events',
            body: 'Subscribe to ticks, order updates, and strategy signals over a single multiplexed WebSocket connection.',
            codeTabs: [
              {
                id: 'ts',
                label: 'stream.ts',
                language: 'typescript',
                code: `import { ErandilStream } from '@erandil/sdk';

const stream = new ErandilStream({
  apiKey: 'er_live_...',
  wsUrl: 'ws://localhost:8080/ws/v1/stream',
});

stream.on('open', () => {
  stream.subscribe([
    { channel: 'trades', segment: 'CRYPTO', symbol: 'BINANCE:BTCUSDT' },
    { channel: 'orders', segment: 'CRYPTO' },
  ]);
});
stream.on('message', (msg) => console.log(msg));
stream.connect();`,
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'authentication',
    category: 'GET STARTED',
    title: 'Authentication & RBAC',
    lead: 'Erandil supports Session Bearer JWTs for interactive console workflows and segment-scoped X-Api-Key credentials for headless trading bots, backtest runners, and webhooks.',
    sections: [
      {
        id: 'auth-methods',
        heading: 'Authentication headers',
        table: {
          headers: ['Header', 'Prefix / Format', 'Intended Use'],
          rows: [
            ['Authorization', 'Bearer eyJhbGciOi...', 'Browser sessions, key management, and developer console routes.'],
            ['X-Api-Key', 'er_live_...', 'Automated trading bots, SDK clients, and WebSocket stream auth.'],
            ['Webhook token (path)', '/api/v1/webhooks/inbound/er_wh_...', 'Stateless inbound signals from TradingView PineScript alerts.'],
          ],
        },
        callout: {
          tone: 'warn',
          title: 'Plaintext secrets are shown once',
          body: 'Erandil stores only SHA-256 hashes of API keys and inbound webhook tokens in PostgreSQL. If a secret is lost, use Rotate in Dev portal → Apps & API Keys to issue a new secret immediately.',
        },
      },
      {
        id: 'rbac-scopes',
        heading: 'RBAC scopes & segment isolation',
        paragraphs: [
          'Every API key declares an explicit list of scopes, allowed market segments, optional CIDR IP allowlist entries, and a per-minute Redis token-bucket rate limit.',
        ],
        table: {
          headers: ['Scope', 'Category', 'Grants Access To'],
          rows: [
            ['read:market', 'Read', 'Quotes, historical candles, instrument catalog, option chain, OpenAPI schema.'],
            ['read:portfolio', 'Read', 'Trading accounts, positions, orders, fills, ledger audit, AI Coach snapshots.'],
            ['trade:equity', 'Trade', 'Place/cancel/modify orders across India NSE/BSE and US NASDAQ/NYSE.'],
            ['trade:fno', 'Trade', 'Place/cancel/modify orders across Indian NFO Futures & Options.'],
            ['trade:crypto', 'Trade', 'Place/cancel/modify orders across Binance Spot and USDT-M Perpetuals.'],
            ['webhooks:write', 'Admin', 'Create/delete outbound webhooks, trigger pings, retry DLQ deliveries.'],
          ],
        },
      },
    ],
  },
  {
    id: 'initial-setup',
    category: 'GET STARTED',
    title: 'Initial Setup & Base URLs',
    lead: 'Configure environment variables, base URLs, and trading account identifiers cleanly before deploying automated strategies.',
    sections: [
      {
        id: 'endpoints',
        heading: 'Service URLs',
        table: {
          headers: ['Service', 'Local Base URL', 'Protocol'],
          rows: [
            ['REST API Server', 'http://localhost:8080/api/v1', 'HTTP / JSON'],
            ['OpenAPI 3.1 Spec', 'http://localhost:8080/api/v1/openapi.json', 'HTTP / JSON'],
            ['WebSocket Gateway', 'ws://localhost:8080/ws/v1/stream', 'WebSocket / JSON'],
            ['Trading Terminal UI', 'http://localhost:5173', 'Web App'],
            ['Developer Docs & Portal', 'http://localhost:5174', 'Web App'],
          ],
        },
      },
      {
        id: 'env-vars',
        heading: 'Recommended environment variables',
        codeTabs: [
          {
            id: 'env',
            label: '.env',
            language: 'bash',
            code: `export ERANDIL_BASE_URL="http://localhost:8080"
export ERANDIL_WS_URL="ws://localhost:8080/ws/v1/stream"
export ERANDIL_API_KEY="er_live_replace_with_your_key"
export ERANDIL_ACCOUNT_ID="00000000-0000-0000-0000-000000000000"`,
          },
        ],
      },
    ],
  },
  {
    id: 'idempotency',
    category: 'CORE CONCEPTS',
    title: 'Idempotency',
    lead: 'Prevent duplicate order fills during network blips, worker restarts, or aggressive retries by attaching a client-generated X-Idempotency-Key.',
    sections: [
      {
        id: 'how-it-works',
        heading: 'How Erandil deduplicates requests',
        paragraphs: [
          'Include a UUIDv4 or deterministic string (such as strategy_id:bar_ts:side) in the X-Idempotency-Key header on POST /api/v1/orders.',
        ],
        bullets: [
          'First call: executes RMS checks, reserves the key, settles the order, and stores the response payload.',
          'Subsequent retry with the same key: returns the cached response immediately with X-Idempotency-Replayed: true — zero duplicate fills.',
          'Concurrent duplicate while the first request is still running: returns HTTP 409 IDEMPOTENCY_IN_FLIGHT. Wait briefly and retry with the same key.',
        ],
        callout: {
          tone: 'info',
          title: 'SDKs attach keys automatically',
          body: 'Both erandil-py and @erandil/sdk generate a UUID X-Idempotency-Key automatically on every mutating POST/PATCH/PUT call unless you supply your own deterministic key.',
        },
      },
    ],
  },
  {
    id: 'rate-limits-errors',
    category: 'CORE CONCEPTS',
    title: 'Rate Limits & Errors',
    lead: 'Understand Redis token-bucket rate limiting headers, exponential backoff semantics, and every RMS or auth rejection code returned by Erandil.',
    sections: [
      {
        id: 'rate-headers',
        heading: 'Rate limit response headers',
        paragraphs: [
          'Every authenticated API key request passes through a per-key Redis token bucket configured by rate_limit_per_min (default 120 req/min). Inspect these headers to throttle cleanly before hitting HTTP 429.',
        ],
        table: {
          headers: ['Header', 'Example', 'Meaning'],
          rows: [
            ['X-RateLimit-Limit', '120', 'Maximum requests allowed per rolling minute window for this key.'],
            ['X-RateLimit-Remaining', '114', 'Remaining tokens available right now.'],
            ['Retry-After', '2', 'Seconds to wait before retrying after receiving HTTP 429.'],
          ],
        },
      },
      {
        id: 'error-matrix',
        heading: 'Error Code & RMS Rejection Matrix',
        table: {
          headers: ['HTTP', 'Code', 'Layer', 'Meaning & Remediation'],
          rows: [
            ['401', 'UNAUTHORIZED', 'Auth Middleware', 'Missing, expired, or revoked JWT / X-Api-Key / webhook token. Refresh token or rotate key.'],
            ['403', 'KillSwitchLocked', 'RMS Gatekeeper', 'Segment cooldown or global kill-switch is active. Check GET /api/v1/rms/status (reduce_only still allowed).'],
            ['403', 'INSUFFICIENT_SCOPE', 'RBAC', 'API key lacks required scope (e.g., trade:equity, trade:crypto) or segment permission.'],
            ['409', 'IDEMPOTENCY_IN_FLIGHT', 'Idempotency Guard', 'Concurrent request using the same X-Idempotency-Key is still executing. Retry with same key.'],
            ['422', 'PriceBandBreach', 'RMS Gatekeeper', 'Limit price falls outside exchange price band vs reference LTP. Re-query quote and clamp price.'],
            ['422', 'FatFingerNotional', 'RMS Gatekeeper', 'Single order notional exceeds max_order_notional limit. Split order size or adjust cap.'],
            ['429', 'RATE_LIMITED', 'Redis Token Bucket', 'Per-minute API key quota exhausted. Honor Retry-After header (@erandil/sdk retries automatically).'],
            ['503', 'StaleFeed', 'Feed Health', 'Live quote age exceeded safety limit for realistic fills. Check feed health in Reference.'],
          ],
        },
      },
    ],
  },
  {
    id: 'order-lifecycle',
    category: 'TRADING & RMS',
    title: 'Order Lifecycle & Execution Realism',
    lead: 'Unlike naive paper brokers that fill instantly at LTP with zero fees, Erandil models L2 orderbook depth, square-root market impact, latency jitter, and statutory taxes.',
    sections: [
      {
        id: 'realism-pipeline',
        heading: 'Execution pipeline stages',
        steps: [
          {
            title: 'Pre-trade preview & validation',
            body: 'Check estimated VWAP, slippage bps, brokerage, and margin impact via POST /api/v1/orders/preview.',
          },
          {
            title: 'Hard RMS gatekeeper',
            body: 'Blocks new risk when a segment cooldown or kill-switch is active, rejects fat-finger notional spikes and price-band breaches, and always permits reduce_only exits.',
          },
          {
            title: 'Simulated L2 fill & market impact',
            body: 'Market orders walk live L2 depth bids/asks (plus half-spread and square-root impact) and record realistic execution latency in microseconds.',
          },
          {
            title: 'Double-entry settlement & SHA-256 ledger chain',
            body: 'Each fill updates positions, posts statutory taxes, creates a chained SHA-256 ledger entry, and syncs active prop challenge metrics.',
          },
        ],
      },
    ],
  },
  {
    id: 'rms-gatekeeper',
    category: 'TRADING & RMS',
    title: 'RMS Gatekeeper & Kill-Switch',
    lead: 'Protect algorithmic accounts with automated daily loss caps, tilt cooldowns, fat-finger guards, and emergency kill switches.',
    sections: [
      {
        id: 'cooldown',
        heading: 'Segment cooldowns & kill switches',
        paragraphs: [
          'Call GET /api/v1/rms/status?segment=CRYPTO to inspect current daily drawdown, open position risk, and cooldown expiration. Activate a forced discipline cooldown anytime via POST /api/v1/rms/cooldown.',
        ],
        callout: {
          tone: 'danger',
          title: 'Emergency stop for deployed strategies',
          body: 'Use Dev portal → Deployed Algos → KILL ALL ALGOS (or POST /api/v1/strategies/deployments/kill-all) to immediately halt every RUNNING strategy deployment.',
        },
      },
    ],
  },
  {
    id: 'segments-fees',
    category: 'TRADING & RMS',
    title: 'Market Segments & Fee Schedules',
    lead: 'Exact statutory charges, trading hours, auto-square-off windows, and settlement rules across India NSE/BSE/NFO, US Equities, and Binance Crypto.',
    sections: [
      {
        id: 'india',
        heading: 'India Equity & NFO (INR)',
        paragraphs: ['Trading hours: 09:15–15:30 IST. Intraday MIS Square-Off at 15:15 IST automatically.'],
        table: {
          headers: ['Charge Component', 'Rate / Formula'],
          rows: [
            ['Brokerage (Intraday / F&O)', '₹20 flat or 0.03% (whichever is lower)'],
            ['STT (Equity Delivery)', '0.1% on buy & sell'],
            ['STT (Intraday Equity)', '0.025% on sell side'],
            ['STT (Options / Futures)', '0.0625% / 0.0125% on sell side'],
            ['SEBI Turnover Charge', '₹10 per ₹1 Cr'],
            ['GST', '18% on brokerage + transaction fees'],
            ['Stamp Duty', '0.015% delivery / 0.003% intraday'],
          ],
        },
      },
      {
        id: 'us',
        heading: 'US Equities (USD)',
        paragraphs: ['Trading hours: 09:30–16:00 EST powered by real-time Alpaca IEX L1 quotes.'],
        table: {
          headers: ['Component', 'Specification'],
          rows: [
            ['Paper Commission', '$0.00'],
            ['Regulatory Pass-Through', 'SEC & TAF modeled on sell fills'],
            ['Shorting Margin', 'Reg-T 150% initial margin check'],
            ['Settlement Cycle', 'T+1 simulated settlement'],
          ],
        },
      },
      {
        id: 'crypto',
        heading: 'Crypto Spot & USDT-M Perpetuals (USDT)',
        paragraphs: ['24/7/365 UTC continuous market. Perpetual funding settles every 8h at 00:00, 08:00, and 16:00 UTC.'],
        table: {
          headers: ['Fee / Parameter', 'Rate / Value'],
          rows: [
            ['Spot Maker / Taker', '0.10% / 0.10%'],
            ['USDT-M Perp Maker', '0.02%'],
            ['USDT-M Perp Taker', '0.05%'],
            ['Mark Price Basis', 'Binance fapi/v1/premiumIndex'],
            ['Historical Candles', '1m / 5m / 15m / 1h / 1d (TimescaleDB)'],
          ],
        },
      },
    ],
  },
  {
    id: 'websocket-streams',
    category: 'REALTIME & WEBHOOKS',
    title: 'WebSocket Streams',
    lead: 'Stream low-latency market ticks, order state transitions, and live strategy signals over a single multiplexed WebSocket connection.',
    sections: [
      {
        id: 'ws-protocol',
        heading: 'Connection & subscription protocol',
        paragraphs: [
          'Connect to ws://localhost:8080/ws/v1/stream?api_key=<your_key> and send JSON control frames to subscribe, unsubscribe, or ping for RTT.',
        ],
        codeTabs: [
          {
            id: 'sub',
            label: 'subscribe.json',
            language: 'json',
            code: `{
  "op": "subscribe",
  "channels": [
    "ticks.BINANCE:BTCUSDT",
    "ticks.NSE:NIFTY50",
    "orders.*",
    "strategies.*"
  ]
}`,
          },
          {
            id: 'ping',
            label: 'ping.json',
            language: 'json',
            code: `{ "op": "ping" }`,
          },
        ],
      },
    ],
  },
  {
    id: 'webhooks-hmac',
    category: 'REALTIME & WEBHOOKS',
    title: 'Webhooks & HMAC Signatures',
    lead: 'Receive signed outbound HTTPS notifications for fills, rejections, RMS breaches, and strategy signals — and verify authenticity using HMAC-SHA256.',
    sections: [
      {
        id: 'events',
        heading: 'Supported outbound events',
        bullets: [
          'order.filled — Triggered when an order completes execution and settles in the ledger.',
          'order.rejected — Triggered on RMS rejection or execution failure.',
          'position.closed — Emitted with realized PnL when a position returns to flat.',
          'strategy.signal — Emitted when a StrategyRunner deployment evaluates a trade entry/exit.',
          'rms.breach — Fired immediately when a daily loss cap or kill-switch trips.',
          'webhook.ping — Synthetic health check triggered via Dev portal → Webhooks & DLQ.',
        ],
      },
      {
        id: 'verify',
        heading: 'Verify X-Erandil-Signature',
        paragraphs: [
          'Compute HMAC-SHA256 over the exact raw request body bytes using your webhook signing secret (whsec_...) and compare in constant time against the sha256= prefixed X-Erandil-Signature header.',
        ],
        codeTabs: [
          {
            id: 'py',
            label: 'verify.py',
            language: 'python',
            code: `import hmac, hashlib

def verify_erandil_signature(secret: str, raw_body: bytes, header_sig: str) -> bool:
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header_sig.removeprefix("sha256="))`,
          },
          {
            id: 'node',
            label: 'verify.js',
            language: 'typescript',
            code: `import crypto from 'node:crypto';

export function verifyErandilSignature(secret: string, rawBody: Buffer, headerSig: string) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = headerSig.replace(/^sha256=/, '');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}`,
          },
        ],
      },
    ],
  },
  {
    id: 'tradingview-integration',
    category: 'REALTIME & WEBHOOKS',
    title: 'TradingView PineScript Bridge',
    lead: 'Route TradingView alerts directly into Erandil paper execution via stateless inbound webhook tokens with built-in notional caps and segment isolation.',
    sections: [
      {
        id: 'tv-endpoint',
        heading: 'Inbound webhook format',
        paragraphs: [
          'Create an inbound bridge inside Dev portal → TradingView Bridge to mint a secret URL at POST /api/v1/webhooks/inbound/{token}. Paste the JSON template into your TradingView Alert Message box.',
        ],
        codeTabs: [
          {
            id: 'tv',
            label: 'alert.json',
            language: 'json',
            code: `{
  "symbol": "{{ticker}}",
  "segment": "CRYPTO",
  "side": "BUY",
  "qty": "0.01",
  "order_type": "MARKET",
  "product_type": "MIS"
}`,
          },
        ],
      },
    ],
  },
  {
    id: 'ledger-prop',
    category: 'VERIFICATION',
    title: 'SHA-256 Ledger Chain & Prop Challenges',
    lead: 'Every settled fill appends a cryptographically linked hash entry so public tearsheets and prop challenge evaluations are tamper-evident.',
    sections: [
      {
        id: 'hash-chain',
        heading: 'Verifying ledger integrity',
        paragraphs: [
          'Each chained ledger row hashes the previous entry hash together with its account, delta amount, fee breakdown, and timestamp. Call the public verification endpoint or inspect /u/:handle/:segment in the main Erandil terminal to confirm is_valid: true.',
        ],
        callout: {
          tone: 'success',
          title: 'Legacy row compatibility',
          body: 'Unchained legacy rows created before the hash-chain migration are safely skipped during chain verification so historical accounts validate cleanly.',
        },
      },
    ],
  },
  {
    id: 'troubleshooting',
    category: 'VERIFICATION',
    title: 'Troubleshooting',
    lead: 'Resolve common local setup, authentication, rate-limiting, and stale-feed issues quickly.',
    sections: [
      {
        id: 'common',
        heading: 'Common checks',
        bullets: [
          'Getting HTTP 401 on Console pages? Paste a fresh Bearer JWT in the Dev portal header or click Vault → Save & Verify.',
          'API Explorer returning 503 StaleFeed? Confirm live feeds are connected inside Dev portal → Segment & Fee Specs (Quotes Active > 0).',
          'Webhook deliveries failing? Inspect the exact HTTP status and raw payload inside Dev portal → Webhooks & DLQ and click Retry after fixing your endpoint.',
          'WebSocket disconnects immediately? Verify your X-Api-Key is ACTIVE and passed in the ?api_key= query string.',
        ],
      },
    ],
  },
];

export interface RecipeItem {
  id: string;
  title: string;
  summary: string;
  tags: string[];
  difficulty: 'Starter' | 'Intermediate' | 'Advanced';
  language: 'python' | 'typescript' | 'pinescript';
  code: string;
  steps: string[];
}

export const RECIPES: RecipeItem[] = [
  {
    id: 'ema-bot',
    title: 'EMA 9/21 Momentum Bot',
    summary: 'Backtest and deploy an identical Strategy class using erandil-py with automatic idempotency keys.',
    tags: ['Python', 'Strategy', 'Crypto'],
    difficulty: 'Starter',
    language: 'python',
    steps: [
      'Install the workspace SDK via pip install -e ./sdk/erandil-py.',
      'Implement Strategy.on_bar using ctx.buy() and ctx.close_all().',
      'Backtest historically in the terminal, then deploy to StrategyRunner.',
    ],
    code: `from erandil import Strategy, StrategyContext, Bar

class EmaCrossoverStrategy(Strategy):
    def on_bar(self, ctx: StrategyContext, bar: Bar) -> None:
        if bar.close > bar.open and ctx.position_qty == 0:
            ctx.buy(qty="0.01", tag="ema_momentum_entry")
        elif bar.close < bar.open and ctx.position_qty > 0:
            ctx.close_all(tag="ema_momentum_exit")`,
  },
  {
    id: 'tradingview-bridge',
    title: 'TradingView Alert Bridge',
    summary: 'Trigger paper orders on NSE, NFO, or Binance directly from PineScript v5 crossover alerts.',
    tags: ['TradingView', 'Webhooks', 'Automation'],
    difficulty: 'Starter',
    language: 'pinescript',
    steps: [
      'Mint an inbound token inside Dev portal → TradingView Bridge.',
      'Copy the generated POST /api/v1/webhooks/inbound/{token} URL into TradingView.',
      'Paste the PineScript strategy alert JSON and click Fire Test Signal to verify queueing.',
    ],
    code: `//@version=5
strategy("Erandil Webhook Bridge", overlay=true)
if ta.crossover(ta.ema(close, 9), ta.ema(close, 21))
    strategy.entry("Long", strategy.long, alert_message='{"symbol":"BINANCE:BTCUSDT","segment":"CRYPTO","side":"BUY","qty":"0.01","order_type":"MARKET","product_type":"MIS"}')`,
  },
  {
    id: 'l2-preview-guard',
    title: 'Pre-Trade L2 Slippage Guard',
    summary: 'Abort market orders when simulated L2 slippage exceeds your maximum bps budget.',
    tags: ['Execution', 'TypeScript', 'RMS'],
    difficulty: 'Intermediate',
    language: 'typescript',
    steps: [
      'Call client.previewOrder() before every aggressive entry.',
      'Compare total_slippage_bps against your execution threshold.',
      'Submit with client.placeOrder() only when slippage is acceptable.',
    ],
    code: `import { ErandilClient } from '@erandil/sdk';

const client = new ErandilClient({ apiKey: process.env.ERANDIL_API_KEY! });
const preview = await client.previewOrder({
  symbol_id: 1,
  side: 'BUY',
  qty: '0.05',
  product_type: 'MIS',
});

if (Number(preview.total_slippage_bps) > 15) {
  throw new Error(\`Slippage too high: \${preview.total_slippage_bps} bps\`);
}`,
  },
  {
    id: 'ws-multi-ticker',
    title: 'Live Multi-Symbol Tick Streamer',
    summary: 'Multiplex BTCUSDT, ETHUSDT, and NIFTY50 updates with exponential backoff reconnects.',
    tags: ['WebSocket', 'TypeScript', 'Realtime'],
    difficulty: 'Starter',
    language: 'typescript',
    steps: [
      'Create an ErandilStream instance with your active X-Api-Key.',
      'Subscribe to multiple instrument channels inside the open callback.',
      'Handle order fills and tick frames on the same socket.',
    ],
    code: `import { ErandilStream } from '@erandil/sdk';

const stream = new ErandilStream({ apiKey: 'er_live_...' });
stream.on('open', () => {
  stream.subscribe([
    { channel: 'trades', segment: 'CRYPTO', symbol: 'BINANCE:BTCUSDT' },
    { channel: 'trades', segment: 'CRYPTO', symbol: 'BINANCE:ETHUSDT' },
    { channel: 'orders', segment: 'CRYPTO' },
  ]);
});
stream.on('message', (ev) => console.log(ev));
stream.connect();`,
  },
  {
    id: 'hmac-verifier',
    title: 'Signed Webhook Receiver',
    summary: 'Verify X-Erandil-Signature in constant time before processing order.filled callbacks.',
    tags: ['Security', 'Webhooks', 'Python'],
    difficulty: 'Intermediate',
    language: 'python',
    steps: [
      'Read raw request body bytes before JSON parsing.',
      'Compute HMAC-SHA256 using your whsec_ signing secret.',
      'Compare with hmac.compare_digest() to prevent timing attacks.',
    ],
    code: `import hmac, hashlib
from fastapi import FastAPI, Request, HTTPException

app = FastAPI()
SECRET = "whsec_replace_me"

@app.post("/webhooks/erandil")
async def receive(request: Request):
    raw = await request.body()
    sig = request.headers.get("X-Erandil-Signature", "").removeprefix("sha256=")
    expected = hmac.new(SECRET.encode(), raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(status_code=401, detail="Invalid signature")
    return {"ok": True}`,
  },
  {
    id: 'retry-after-wrapper',
    title: 'Resilient Rate-Limit Client',
    summary: 'Safely burst market queries while honoring Redis token-bucket Retry-After headers.',
    tags: ['Rate Limits', 'Python', 'Production'],
    difficulty: 'Advanced',
    language: 'python',
    steps: [
      'Inspect X-RateLimit-Remaining on every response.',
      'On HTTP 429, sleep for Retry-After seconds with jitter.',
      'Always reuse the same X-Idempotency-Key when retrying mutating requests.',
    ],
    code: `import asyncio, httpx

async def fetch_with_backoff(client: httpx.AsyncClient, url: str):
    for attempt in range(4):
        resp = await client.get(url)
        if resp.status_code != 429:
            resp.raise_for_status()
            return resp.json()
        wait = float(resp.headers.get("Retry-After", 1))
        await asyncio.sleep(wait + 0.1 * attempt)
    raise RuntimeError("Rate limit retries exhausted")`,
  },
];

export interface ChangelogEntry {
  date: string;
  version: string;
  badge: 'NEW' | 'IMPROVED' | 'FIXED';
  title: string;
  items: string[];
}

export const CHANGELOGS: ChangelogEntry[] = [
  {
    date: 'December 2026',
    version: 'v1.4.0',
    badge: 'NEW',
    title: 'Coinbase-style Developer Docs & Live Console Redesign',
    items: [
      'Launched unified light/dark documentation portal with 3-column Guides, API Reference, SDKs, Recipes, and Changelogs.',
      'Added interactive Try it runner backed by real /api/v1/* endpoints, syntax-highlighted code blocks, and Ask Assistant.',
      'Aligned outbound webhook deliveries (/api/v1/developer/webhooks/{id}/deliveries) and inbound TradingView bridge (/api/v1/webhooks/inbound/{token}) strictly to Rust routes.',
    ],
  },
  {
    date: 'December 2026',
    version: 'v1.3.0',
    badge: 'NEW',
    title: 'End-to-End Pipeline Wiring & Playwright E2E Suite',
    items: [
      'Wired Redis token-bucket rate limiter, idempotency guard, and RMS gatekeeper directly into place_order.',
      'Connected SHA-256 ledger chaining into fill settlement and live prop challenge progress sync.',
      'Added 12-test Playwright E2E suite covering REST API realism, terminal UI, and standalone Developer Portal.',
    ],
  },
  {
    date: 'December 2026',
    version: 'v1.2.0',
    badge: 'IMPROVED',
    title: 'Quant Research Engine & Verified Tearsheets',
    items: [
      'Parallelized Walk-Forward Analysis (WFA) with rayon and added 2D Sharpe plateau heatmap selection.',
      'Added Portfolio Basket backtesting and public tamper-evident tearsheets (/u/:handle/:segment).',
    ],
  },
  {
    date: 'December 2026',
    version: 'v1.1.0',
    badge: 'NEW',
    title: 'RBAC API Keys, OpenAPI 3.1 & Workspace SDKs',
    items: [
      'Released segment-scoped API keys, CIDR allowlists, rotation, and live /api/v1/openapi.json spec.',
      'Published erandil-py (AsyncErandilClient, ErandilStream, Strategy) and @erandil/sdk (ErandilClient, ErandilStream).',
    ],
  },
  {
    date: 'December 2026',
    version: 'v1.0.0',
    badge: 'NEW',
    title: 'Execution Realism & Hard RMS Gatekeeper',
    items: [
      'Introduced L2 slippage modeling, square-root market impact, statutory Indian/US/Crypto fee engines, and TimescaleDB continuous aggregates.',
      'Added POST /api/v1/orders/preview and GET /api/v1/rms/status with kill-switch cooldown enforcement.',
    ],
  },
];
