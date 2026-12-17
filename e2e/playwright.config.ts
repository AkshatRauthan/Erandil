import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  globalSetup: './global-setup.ts',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['junit', { outputFile: 'test-results/junit.xml' }],
  ],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'api',
      testMatch: /api\.e2e\.spec\.ts/,
      use: { baseURL: process.env.ERANDIL_API_URL || 'http://localhost:8080' },
    },
    {
      name: 'terminal-ui',
      testMatch: /terminal\.e2e\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env.ERANDIL_UI_URL || 'http://localhost:5173',
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'devportal-ui',
      testMatch: /devportal\.e2e\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env.ERANDIL_DEVPORTAL_URL || 'http://localhost:5174',
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
