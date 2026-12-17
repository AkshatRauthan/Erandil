import { expect, test } from '@playwright/test';
import crypto from 'node:crypto';
import { authHeaders, createEphemeralUser, EphemeralUser } from '../fixtures/test-context';

let user: EphemeralUser;
let btcSymbolId = 1;

test.describe.serial('Suite 1: Live Rust API & Execution Pipeline E2E', () => {
  test.beforeAll(async ({ request }) => {
    user = await createEphemeralUser(request);

    const instRes = await request.get('/api/v1/instruments');
    if (instRes.ok()) {
      const insts = (await instRes.json()) as Array<{
        symbol_id: number;
        instrument_key: string;
      }>;
      const btc = insts.find((i) => i.instrument_key === 'BINANCE:BTCUSDT');
      if (btc) btcSymbolId = btc.symbol_id;
    }
  });

  test('1. Auth & Account Isolation', async ({ request }) => {
    const res = await request.get('/api/v1/accounts', {
      headers: authHeaders(user.jwt),
    });
    expect(res.ok()).toBeTruthy();
    const accounts = (await res.json()) as Array<{ id: string; mode: string }>;
    expect(accounts.length).toBeGreaterThanOrEqual(1);
    expect(accounts.some((a) => a.id === user.accountId)).toBeTruthy();
  });

  test('2. Execution Realism Preview (L2 Slippage + Segment Fees)', async ({ request }) => {
    const res = await request.post('/api/v1/orders/preview', {
      headers: authHeaders(user.jwt),
      data: {
        symbol_id: btcSymbolId,
        side: 'BUY',
        qty: '0.01',
        product_type: 'SPOT',
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Number(body.vwap_fill_price)).toBeGreaterThan(0);
    expect(body.total_slippage_bps).toBeGreaterThanOrEqual(0);
    expect(Number(body.total_fees)).toBeGreaterThan(0);
  });

  test('3. Order Idempotency Replay & Ledger Integrity', async ({ request }) => {
    const idemKey = crypto.randomUUID();
    const payload = {
      account_id: user.accountId,
      symbol_id: btcSymbolId,
      idempotency_key: idemKey,
      side: 'BUY',
      order_type: 'MARKET',
      product_type: 'SPOT',
      qty: '0.001',
    };

    const first = await request.post('/api/v1/orders', {
      headers: authHeaders(user.jwt, { 'X-Idempotency-Key': idemKey }),
      data: payload,
    });
    expect(first.ok()).toBeTruthy();
    const firstOrder = await first.json();
    expect(firstOrder.id).toBeTruthy();

    // Replay exact same X-Idempotency-Key
    const second = await request.post('/api/v1/orders', {
      headers: authHeaders(user.jwt, { 'X-Idempotency-Key': idemKey }),
      data: payload,
    });
    expect(second.ok()).toBeTruthy();
    const secondOrder = await second.json();
    expect(secondOrder.id).toBe(firstOrder.id);
  });

  test('4. Prop Challenge & Hard RMS Kill-Switch (Blocks Open, Allows reduce_only)', async ({
    request,
  }) => {
    const propStart = await request.post('/api/v1/prop/challenges/start', {
      headers: authHeaders(user.jwt),
      data: {
        segment: 'CRYPTO',
        tier_name: '$50K Crypto Perps',
        starting_capital: '50000',
      },
    });
    expect(propStart.status()).toBe(201);
    const propBody = await propStart.json();
    expect(propBody.status).toBe('ACTIVE');

    // Activate 15-minute cooldown
    const cd = await request.post('/api/v1/rms/cooldown', {
      headers: authHeaders(user.jwt),
      data: { segment: 'CRYPTO', duration_mins: 15 },
    });
    expect(cd.ok()).toBeTruthy();
    const cdBody = await cd.json();
    expect(cdBody.is_locked).toBe(true);

    // Status reflects active lock
    const statusRes = await request.get('/api/v1/rms/status?segment=CRYPTO', {
      headers: authHeaders(user.jwt),
    });
    expect(statusRes.ok()).toBeTruthy();
    expect((await statusRes.json()).is_locked).toBe(true);

    // Opening order while locked must be rejected with 403
    const openAttempt = await request.post('/api/v1/orders', {
      headers: authHeaders(user.jwt),
      data: {
        account_id: user.accountId,
        symbol_id: btcSymbolId,
        side: 'BUY',
        order_type: 'MARKET',
        product_type: 'SPOT',
        qty: '0.001',
      },
    });
    expect(openAttempt.status()).toBe(403);

    // Reducing SELL order for existing 0.001 BTC position must succeed
    const closeAttempt = await request.post('/api/v1/orders', {
      headers: authHeaders(user.jwt),
      data: {
        account_id: user.accountId,
        symbol_id: btcSymbolId,
        side: 'SELL',
        order_type: 'MARKET',
        product_type: 'SPOT',
        qty: '0.001',
        reduce_only: true,
      },
    });
    expect(closeAttempt.ok()).toBeTruthy();
  });

  test('5. Quant Research Suite (WFA, 2D Heatmap, Portfolio Basket)', async ({ request }) => {
    const [wfa, hm, port] = await Promise.all([
      request.post('/api/v1/backtest/wfa', {
        headers: authHeaders(user.jwt),
        data: { symbol: 'BINANCE:BTCUSDT', is_window_bars: 100, oos_window_bars: 40 },
      }),
      request.post('/api/v1/backtest/heatmap-2d', {
        headers: authHeaders(user.jwt),
        data: { symbol: 'BINANCE:BTCUSDT', x_values: [5, 9], y_values: [21, 34] },
      }),
      request.post('/api/v1/backtest/portfolio', {
        headers: authHeaders(user.jwt),
        data: {
          segment: 'CRYPTO',
          initial_capital: 100000,
          max_portfolio_drawdown_pct: 0.1,
          legs: [
            { leg_id: 'l1', strategy_name: 'Mom', symbol: 'BINANCE:BTCUSDT', weight_pct: 0.5 },
            { leg_id: 'l2', strategy_name: 'MR', symbol: 'BINANCE:ETHUSDT', weight_pct: 0.5 },
          ],
        },
      }),
    ]);

    expect(wfa.ok()).toBeTruthy();
    const wfaBody = await wfa.json();
    expect(Number.isFinite(wfaBody.walk_forward_efficiency)).toBeTruthy();
    expect(wfaBody.verdict).toBeTruthy();

    expect(hm.ok()).toBeTruthy();
    const hmBody = await hm.json();
    expect(hmBody.cells.length).toBe(4);
    expect(hmBody.best_plateau_cell).toBeTruthy();

    expect(port.ok()).toBeTruthy();
    const portBody = await port.json();
    expect(portBody.correlation_matrix.length).toBe(2);
    expect(Number.isFinite(portBody.portfolio_var_95_pct)).toBeTruthy();
  });

  test('6. AI Coach Snapshot, Copilot Chat & OpenAPI 3.1', async ({ request }) => {
    const [snap, chat, spec] = await Promise.all([
      request.get('/api/v1/analytics/coach-snapshot?segment=CRYPTO&days=30', {
        headers: authHeaders(user.jwt),
      }),
      request.post('/api/v1/copilot/chat', {
        headers: authHeaders(user.jwt),
        data: { message: 'What is my Cost of Mistakes this month?', segment: 'CRYPTO', days: 30 },
      }),
      request.get('/api/v1/openapi.json'),
    ]);

    expect(snap.ok()).toBeTruthy();
    const snapBody = await snap.json();
    expect(snapBody.excursion_audit).toBeTruthy();
    expect(snapBody.kelly_efficiency).toBeTruthy();
    expect(snapBody.cost_of_mistakes).toBeTruthy();

    expect(chat.ok()).toBeTruthy();
    const chatBody = await chat.json();
    expect(chatBody.tools_called.length).toBeGreaterThan(0);

    expect(spec.ok()).toBeTruthy();
    expect((await spec.json()).openapi).toBe('3.1.0');
  });

  test('7. Verified Public Tearsheet & SHA-256 Chain Verification', async ({ request }) => {
    const profRes = await request.put('/api/v1/profile/public', {
      headers: authHeaders(user.jwt),
      data: {
        handle: user.handle,
        display_name: 'E2E Quant',
        bio: 'Automated verification profile',
        visible_segments: ['CRYPTO'],
      },
    });
    expect(profRes.ok()).toBeTruthy();

    // Public unauthenticated fetch
    const tsRes = await request.get(`/api/v1/public/tearsheet/${user.handle}/CRYPTO`);
    expect(tsRes.ok()).toBeTruthy();
    const tsBody = await tsRes.json();
    expect(tsBody.handle).toBe(user.handle);
    expect(tsBody.email).toBeUndefined();
    expect(tsBody.chain_head_hash).toHaveLength(64);

    // Tamper verification
    const verRes = await request.get(`/api/v1/public/tearsheet/${user.handle}/CRYPTO/verify`);
    expect(verRes.ok()).toBeTruthy();
    const verBody = await verRes.json();
    expect(verBody.is_valid).toBe(true);
    expect(verBody.broken_at_entry_id).toBeNull();
  });
});
