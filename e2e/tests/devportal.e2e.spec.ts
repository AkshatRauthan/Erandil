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

  test('1. Overview, API Keys RBAC, OpenAPI Explorer, Streams, Webhooks, TradingView & Ops', async ({ page }) => {
    await page.goto('/');
    await page.getByPlaceholder(/Paste Bearer JWT/i).fill(user.jwt);

    // 0. Overview landing page
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // 1. API Keys & RBAC
    await page.getByRole('button', { name: /Apps & API Keys/i }).click();
    await page.getByPlaceholder(/NFO Scalper Bot/i).fill('E2E Crypto Bot');
    await page.getByRole('button', { name: /Generate Scoped Key/i }).click();
    await expect(page.getByText(/Copy your API secret now/i)).toBeVisible();

    // 2. OpenAPI Explorer
    await page.getByRole('button', { name: /OpenAPI Explorer/i }).click();
    await expect(page.getByText(/Interactive OpenAPI 3\.1 Explorer/i)).toBeVisible();
    await page.getByRole('button', { name: /Try It/i }).click();
    await expect(page.getByText(/HTTP 200|HTTP 400/i)).toBeVisible();

    // 3. WebSocket Inspector
    await page.getByRole('button', { name: /WebSocket Inspector/i }).click();
    await expect(page.getByText(/ws\/v1\/stream/i).first()).toBeVisible();

    // 4. Webhooks & DLQ
    await page.getByRole('button', { name: /Webhooks & DLQ/i }).click();
    await expect(page.getByText(/HMAC-SHA256 Verification/i)).toBeVisible();

    // 5. TradingView PineScript Bridge (real backend path)
    await page.getByRole('button', { name: /TradingView Bridge/i }).click();
    await expect(page.getByText(/"symbol": "\{\{ticker\}\}"/)).toBeVisible();
    await expect(page.getByText(/\/api\/v1\/webhooks\/inbound\//).first()).toBeVisible();

    // 6. Deployed Algos
    await page.getByRole('button', { name: /Deployed Algos/i }).click();
    await expect(page.getByRole('button', { name: 'KILL ALL ALGOS', exact: true })).toBeVisible();

    // 7. Order Queue & DLQ
    await page.getByRole('button', { name: /Order Queue & DLQ/i }).click();
    await expect(page.getByText(/p99 Latency/i)).toBeVisible();

    // 8. SDKs & Error Matrix
    await page.getByRole('button', { name: /SDKs & Error Matrix/i }).click();
    await expect(page.getByText(/Error Code & RMS Rejection Matrix/i)).toBeVisible();

    // 9. Segment & Fee Specs
    await page.getByRole('button', { name: /Segment & Fee Specs/i }).click();
    await expect(page.getByText(/MIS Square-Off at 15:15 IST/i)).toBeVisible();
  });
});
