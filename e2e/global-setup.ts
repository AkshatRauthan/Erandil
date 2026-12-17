import { request } from '@playwright/test';

export default async function globalSetup() {
  const ctx = await request.newContext();
  const targets = [
    {
      name: 'erandil-api',
      url: `${process.env.ERANDIL_API_URL || 'http://localhost:8080'}/api/v1/openapi.json`,
    },
    {
      name: 'frontend',
      url: process.env.ERANDIL_UI_URL || 'http://localhost:5173',
    },
    {
      name: 'developer-portal',
      url: process.env.ERANDIL_DEVPORTAL_URL || 'http://localhost:5174',
    },
  ];

  for (const t of targets) {
    const res = await ctx.get(t.url, { timeout: 5_000 });
    if (!res.ok()) {
      throw new Error(
        `Pre-flight failed: ${t.name} (${t.url}) returned HTTP ${res.status()}`
      );
    }
  }
  await ctx.dispose();
}
