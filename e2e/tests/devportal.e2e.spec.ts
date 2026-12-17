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

  test('1. API Keys RBAC, OpenAPI Explorer, Webhooks & TradingView Wizard', async ({ page }) => {
    await page.goto('/');
    await page.getByPlaceholder(/Paste Bearer JWT/i).fill(user.jwt);

    // 1. API Keys & RBAC
    await page.getByPlaceholder(/NFO Scalper Bot/i).fill('E2E Crypto Bot');
    await page.getByRole('button', { name: /Generate Scoped Key/i }).click();
    await expect(page.getByText(/Copy your API secret now/i)).toBeVisible();

    // 2. OpenAPI Explorer
    await page.getByRole('button', { name: /OpenAPI Explorer/i }).click();
    await expect(page.getByText(/Interactive OpenAPI 3\.1 Explorer/i)).toBeVisible();
    await page.getByRole('button', { name: /Try It/i }).click();
    await expect(page.getByText(/HTTP 200|HTTP 400/i)).toBeVisible();

    // 3. Webhooks & DLQ
    await page.getByRole('button', { name: /Webhooks & DLQ/i }).click();
    await expect(page.getByText(/HMAC-SHA256 Verification/i)).toBeVisible();

    // 4. TradingView PineScript Bridge
    await page.getByRole('button', { name: /TradingView Bridge/i }).click();
    await expect(page.getByText(/"symbol": "\{\{ticker\}\}"/)).toBeVisible();
    await expect(page.getByText(/\/api\/v1\/developer\/inbound\//)).toBeVisible();
  });
});
