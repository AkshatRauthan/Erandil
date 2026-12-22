import type { AuthTokens } from '../types/api';

const TOKEN_STORAGE_KEY = 'erandil.auth.tokens';

export function getStoredTokens(): { access_token: string; refresh_token: string } | null {
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function setStoredTokens(tokens: { access_token: string; refresh_token: string } | null) {
  if (!tokens) {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } else {
    localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(tokens));
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function rawRequest<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const tokens = getStoredTokens();
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body && typeof init.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (tokens?.access_token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${tokens.access_token}`);
  }

  const res = await fetch(path, { ...init, headers });

  if (res.status === 401 && retry && tokens?.refresh_token && !path.includes('/auth/refresh')) {
    const refreshed = await tryRefreshToken(tokens.refresh_token);
    if (refreshed) {
      return rawRequest<T>(path, init, false);
    }
  }

  if (!res.ok) {
    const text = await res.text();
    throw new ApiError(res.status, text || `HTTP ${res.status}`);
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return res.json() as Promise<T>;
  }
  return (await res.text()) as unknown as T;
}

async function tryRefreshToken(refreshToken: string): Promise<boolean> {
  try {
    const res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) {
      setStoredTokens(null);
      return false;
    }
    const data = (await res.json()) as AuthTokens;
    setStoredTokens({ access_token: data.access_token, refresh_token: data.refresh_token });
    return true;
  } catch {
    return false;
  }
}

