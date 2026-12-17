import { APIRequestContext } from '@playwright/test';
import crypto from 'node:crypto';

export interface EphemeralUser {
  email: string;
  password: string;
  handle: string;
  jwt: string;
  accountId: string;
}

export async function createEphemeralUser(api: APIRequestContext): Promise<EphemeralUser> {
  const suffix = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const email = `e2e_${suffix}@erandil.test`;
  const password = `Erandil!${suffix}`;
  const handle = `e2e_${suffix.slice(-10)}`;

  const reg = await api.post('/api/v1/auth/register', {
    data: { email, password },
  });
  if (!reg.ok()) {
    throw new Error(`Register failed: ${reg.status()} ${await reg.text()}`);
  }

  const login = await api.post('/api/v1/auth/login', {
    data: { email, password },
  });
  if (!login.ok()) {
    throw new Error(`Login failed: ${login.status()} ${await login.text()}`);
  }
  const body = await login.json();
  const jwt: string = body.access_token || body.token;

  const accRes = await api.get('/api/v1/accounts', {
    headers: authHeaders(jwt),
  });
  if (!accRes.ok()) {
    throw new Error(`Accounts fetch failed: ${accRes.status()} ${await accRes.text()}`);
  }
  const accounts = (await accRes.json()) as Array<{ id: string; mode: string }>;
  const live = accounts.find((a) => a.mode === 'LIVE_PAPER') ?? accounts[0];
  if (!live) {
    throw new Error('No trading account provisioned for ephemeral user');
  }

  return { email, password, handle, jwt, accountId: live.id };
}

export function authHeaders(jwt: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${jwt}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}
