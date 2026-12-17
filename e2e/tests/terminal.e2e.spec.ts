import { expect, test } from '@playwright/test';
import { authHeaders, createEphemeralUser, EphemeralUser } from '../fixtures/test-context';

let user: EphemeralUser;
const API_URL = process.env.ERANDIL_API_URL || 'http://localhost:8080';

test.describe.serial('Suite 2: Main Terminal, Research, Copilot & Prop UI E2E', () => {
  test.beforeAll(async ({ playwright }) => {
    const apiCtx = await playwright.request.newContext({ baseURL: API_URL });
    user = await createEphemeralUser(apiCtx);
    await apiCtx.put('/api/v1/profile/public', {
      headers: authHeaders(user.jwt),
      data: {
        handle: user.handle,
        display_name: 'UI E2E Quant',
        bio: 'E2E Verified',
        visible_segments: ['CRYPTO'],
      },
    });
    await apiCtx.dispose();
  });

  test('1. Auth & Terminal (/), Segment Switching & Order Preview', async ({ page }) => {
    await page.addInitScript((token) => {
      localStorage.setItem(
        'erandil.auth.tokens',
        JSON.stringify({ access_token: token, refresh_token: 'e2e' })
      );
    }, user.jwt);
    await page.goto('/');
    await expect(page.getByText(/Est\. Fees\/STT/i)).toBeVisible();
  });

  test('2. Backtest Research Tabs (Walk-Forward & Heatmap + Portfolio Basket)', async ({
    page,
  }) => {
    await page.addInitScript((token) => {
      localStorage.setItem(
        'erandil.auth.tokens',
        JSON.stringify({ access_token: token, refresh_token: 'e2e' })
      );
    }, user.jwt);

    await page.goto('/backtest');
    await page.getByRole('button', { name: /Walk-Forward & Heatmap/i }).click();
    await page.getByRole('button', { name: /Run WFA \+ 2D Grid/i }).click();
    await expect(page.getByText(/2D Parameter Sensitivity Plateau/i)).toBeVisible();

    await page.getByRole('button', { name: /Portfolio Basket/i }).click();
    await expect(page.getByText(/Multi-Asset Portfolio Basket/i)).toBeVisible();
  });

  test('3. Portfolio Copilot Drawer & Alerts Prop Sandbox', async ({ page }) => {
    await page.addInitScript((token) => {
      localStorage.setItem(
        'erandil.auth.tokens',
        JSON.stringify({ access_token: token, refresh_token: 'e2e' })
      );
    }, user.jwt);

    await page.goto('/portfolio');
    await page.getByRole('button', { name: /Ask Copilot/i }).click();
    await page.getByRole('button', { name: /Cost of Mistakes/i }).click();
    await expect(page.getByText(/Queried:/i).first()).toBeVisible();

    await page.goto('/alerts');
    await expect(page.getByText(/Prop-Firm Evaluation Sandbox/i)).toBeVisible();
    await page.getByRole('button', { name: /\$50K Crypto Perps/i }).click();
    await expect(page.getByText(/Daily Loss \(5% max\)/i)).toBeVisible();
  });

  test('4. Public Verified Tearsheet (/u/:handle/:segment) Without Auth', async ({ browser }) => {
    const anonCtx = await browser.newContext();
    const anonPage = await anonCtx.newPage();
    await anonPage.goto(`/u/${user.handle}/CRYPTO`);

    await expect(anonPage.getByText(/CRYPTOGRAPHICALLY VERIFIED/i)).toBeVisible();
    await anonPage.getByRole('button', { name: /Verify Ledger Integrity/i }).click();
    await expect(anonPage.getByText(/0 tampered records/i)).toBeVisible();
    await anonCtx.close();
  });
});
