import { expect, test } from '@playwright/test';
import { createEphemeralUser, EphemeralUser } from '../fixtures/test-context';

let user: EphemeralUser;
const API_URL = process.env.ERANDIL_API_URL || 'http://localhost:8080';

test.describe.serial('Suite 3: Standalone Developer Portal UI E2E', () => {
  test.beforeAll(async ({ playwright }) => {
    const apiCtx = await playwright.request.newContext({ baseURL: API_URL });
    user = await createEphemeralUser(apiCtx);
    await apiCtx.dispose();
  });

  test('1. Coinbase-style Docs, API Reference, SDKs, Recipes, Changelogs & Dev Portal Console', async ({ page }) => {
    await page.goto('/');

    // 0. Landing page
    await expect(page.getByRole('heading', { name: /Erandil Developer Docs/i })).toBeVisible();

    // 1. Docs guide + TOC + Quickstart
    await page.getByRole('button', { name: 'Get started' }).click();
    await expect(page.getByRole('heading', { name: 'Quickstart' })).toBeVisible();
    await expect(page.getByText('On this page')).toBeVisible();

    // 2. API Reference + live Try it
    await page.getByRole('button', { name: 'API Reference', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Try it' })).toBeVisible();
    await page.getByRole('button', { name: 'Try it' }).click();
    await expect(page.getByText(/HTTP 200|HTTP 400/i).first()).toBeVisible();

    // 3. SDKs & Error Matrix
    await page.getByRole('button', { name: 'SDKs', exact: true }).click();
    await expect(page.getByText(/Error Code & RMS Rejection Matrix/i)).toBeVisible();

    // 4. Recipes & Changelogs
    await page.getByRole('button', { name: 'Recipes', exact: true }).click();
    await expect(page.getByRole('main').getByText(/EMA 9\/21 Momentum Bot/i)).toBeVisible();
    await page.getByRole('button', { name: 'Changelogs', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Platform & API Updates/i })).toBeVisible();

    // 5. Enter Dev portal Console
    await page.getByRole('button', { name: /Dev portal/i }).click();
    await page.getByPlaceholder(/Paste Bearer JWT/i).fill(user.jwt);

    // 6. Apps & API Keys
    await page.getByRole('button', { name: 'API Keys', exact: true }).click();
    await page.getByPlaceholder(/NFO Scalper Bot/i).fill('E2E Crypto Bot');
    await page.getByRole('button', { name: /Generate Scoped Key/i }).click();
    await expect(page.getByText(/Copy your API secret now/i)).toBeVisible();

    // 7. WebSocket Inspector
    await page.getByRole('button', { name: 'WebSockets', exact: true }).click();
    await expect(page.getByText(/\/ws\/v1\/stream/i).first()).toBeVisible();

    // 8. Webhooks & DLQ
    await page.getByRole('button', { name: 'Webhooks', exact: true }).click();
    await expect(page.getByText(/HMAC-SHA256 Verification/i)).toBeVisible();

    // 9. TradingView Bridge
    await page.getByRole('button', { name: 'TradingView', exact: true }).click();
    await expect(page.getByText(/"symbol": "\{\{ticker\}\}"/)).toBeVisible();
    await expect(page.getByText(/\/api\/v1\/webhooks\/inbound\//).first()).toBeVisible();

    // 10. Deployed Algos
    await page.getByRole('button', { name: 'Algos', exact: true }).click();
    await expect(page.getByRole('button', { name: 'KILL ALL ALGOS', exact: true })).toBeVisible();

    // 11. Order Queue & DLQ
    await page.getByRole('button', { name: 'Queue', exact: true }).click();
    await expect(page.getByText(/p99 Latency/i)).toBeVisible();

    // 12. Segment & Fee Specs
    await page.getByRole('button', { name: 'Fees & Health', exact: true }).click();
    await expect(page.getByText(/MIS Square-Off at 15:15 IST/i)).toBeVisible();
  });
});
