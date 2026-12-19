import type { PortalEnvironment, SampleLanguage } from '../types';

const JWT_KEY = 'erandil_dev_jwt';
const APIKEY_KEY = 'erandil_dev_apikey';
const ENV_KEY = 'erandil_dev_env';
const LANG_KEY = 'erandil_dev_lang';

export function getStoredJwt(): string {
  return localStorage.getItem(JWT_KEY) ?? '';
}

export function setStoredJwt(jwt: string): void {
  localStorage.setItem(JWT_KEY, jwt.trim());
}

export function getStoredApiKey(): string {
  return localStorage.getItem(APIKEY_KEY) ?? '';
}

export function setStoredApiKey(key: string): void {
  localStorage.setItem(APIKEY_KEY, key.trim());
}

export function getStoredEnv(): PortalEnvironment {
  const v = localStorage.getItem(ENV_KEY);
  return v === 'REPLAY_SANDBOX' ? 'REPLAY_SANDBOX' : 'LIVE_PAPER';
}

export function setStoredEnv(env: PortalEnvironment): void {
  localStorage.setItem(ENV_KEY, env);
}

export function getStoredLang(): SampleLanguage {
  const v = localStorage.getItem(LANG_KEY);
  if (v === 'python' || v === 'typescript' || v === 'curl') return v;
  return 'curl';
}

export function setStoredLang(lang: SampleLanguage): void {
  localStorage.setItem(LANG_KEY, lang);
}

export function getAuthHeaders(includeIdempotency = false): Record<string, string> {
  const token = getStoredJwt();
  const apiKey = getStoredApiKey();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (apiKey) headers['X-Api-Key'] = apiKey;
  if (includeIdempotency) headers['X-Idempotency-Key'] = crypto.randomUUID();
  return headers;
}

export interface RawApiResult {
  status: number;
  statusText: string;
  latencyMs: number;
  text: string;
  rateLimitRemaining: string | null;
  rateLimitLimit: string | null;
  idempotencyReplayed: string | null;
  contentType: string | null;
}

export async function devFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      ...getAuthHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${res.status}: ${text || res.statusText}`);
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export async function devRawRequest(
  method: string,
  path: string,
  body?: string,
  options?: { attachIdempotency?: boolean; idempotencyKey?: string }
): Promise<RawApiResult> {
  const headers = getAuthHeaders(false);
  if (options?.attachIdempotency) {
    headers['X-Idempotency-Key'] = options.idempotencyKey?.trim() || crypto.randomUUID();
  }
  const hasBody = ['POST', 'PATCH', 'PUT'].includes(method.toUpperCase()) && body !== undefined && body.trim() !== '';
  const t0 = performance.now();
  const res = await fetch(path, {
    method: method.toUpperCase(),
    headers,
    body: hasBody ? body : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    statusText: res.statusText,
    latencyMs: Math.round(performance.now() - t0),
    text,
    rateLimitRemaining: res.headers.get('X-RateLimit-Remaining'),
    rateLimitLimit: res.headers.get('X-RateLimit-Limit'),
    idempotencyReplayed: res.headers.get('X-Idempotency-Replayed'),
    contentType: res.headers.get('Content-Type'),
  };
}

export async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'Just now';
  const s = Math.floor(diffMs / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
