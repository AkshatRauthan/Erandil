import type {
  AuthTokens,
  Candle,
  ClosedTrade,
  EquityPoint,
  Exchange,
  Fill,
  GttRule,
  InstrumentItem,
  LedgerEntry,
  MarketTick,
  OptionChainResponse,
  Order,
  PerformanceSummary,
  PlaceOrderBody,
  PortfolioGreeksExposure,
  Position,
  ReplaySessionInfo,
  SearchInstrumentRow,
  TotpSetupResponse,
  TradingAccount,
  UserProfile,
} from '../types/api';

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

async function rawRequest<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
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

export const api = {
  // Health
  health: () => rawRequest<{ status: string; service: string; version: string }>('/health'),

  // Auth
  register: (body: { email: string; password: string; phone?: string }) =>
    rawRequest<UserProfile>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  sendOtp: (email: string) =>
    rawRequest<{ status: string; message: string }>('/api/v1/auth/otp/send', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  verifyOtp: (email: string, code: string) =>
    rawRequest<{ verified: boolean }>('/api/v1/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  login: (body: { email: string; password: string; totp_code?: string }) =>
    rawRequest<AuthTokens>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: (refresh_token: string) =>
    rawRequest<void>('/api/v1/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refresh_token }),
    }),
  me: () => rawRequest<UserProfile>('/api/v1/auth/me'),
  totpSetup: () => rawRequest<TotpSetupResponse>('/api/v1/auth/mfa/totp/setup', { method: 'POST' }),
  totpEnable: (code: string) =>
    rawRequest<{ enabled: boolean }>('/api/v1/auth/mfa/totp/enable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  totpDisable: (code: string) =>
    rawRequest<{ enabled: boolean }>('/api/v1/auth/mfa/totp/disable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  // Market & Instruments
  listInstruments: () => rawRequest<InstrumentItem[]>('/api/v1/instruments'),
  searchInstruments: (q: string, exchange?: string, limit = 30) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    if (exchange && exchange !== 'ALL') params.set('exchange', exchange);
    return rawRequest<SearchInstrumentRow[]>(`/api/v1/instruments/search?${params.toString()}`);
  },
  resolveInstrument: (exchange: Exchange, symbol: string) =>
    rawRequest<InstrumentItem>('/api/v1/instruments/resolve', {
      method: 'POST',
      body: JSON.stringify({ exchange, symbol }),
    }),
  subscribeSymbol: (symbolId: number) =>
    rawRequest<{ subscribed: boolean }>(`/api/v1/symbols/${symbolId}/subscribe`, {
      method: 'POST',
    }),
  listQuotes: () => rawRequest<MarketTick[]>('/api/v1/quotes'),
  getCandles: (symbolId: number, interval = '1m', limit = 1000, before?: number) => {
    const qs = new URLSearchParams({
      symbol_id: String(symbolId),
      interval,
      limit: String(limit),
    });
    if (before !== undefined) qs.set('before', String(before));
    return rawRequest<Candle[]>(`/api/v1/candles?${qs.toString()}`);
  },
  getOptionChain: (underlying = 'NIFTY', expiry?: string) => {
    const params = new URLSearchParams({ underlying });
    if (expiry) params.set('expiry', expiry);
    return rawRequest<OptionChainResponse>(`/api/v1/option-chain?${params.toString()}`);
  },

  // Accounts & Positions
  getAccounts: () => rawRequest<TradingAccount[]>('/api/v1/accounts'),
  resetAccount: (accountId: string) =>
    rawRequest<TradingAccount>(`/api/v1/accounts/${accountId}/reset`, { method: 'POST' }),
  getPositions: (accountId?: string) =>
    rawRequest<Position[]>(
      accountId ? `/api/v1/positions?account_id=${accountId}` : '/api/v1/positions'
    ),
  exitPositions: (accountId: string, symbolId?: number) =>
    rawRequest<Order[]>('/api/v1/positions/exit', {
      method: 'POST',
      body: JSON.stringify({ account_id: accountId, symbol_id: symbolId ?? null }),
    }),
  reversePosition: (accountId: string, symbolId: number, productType: string) =>
    rawRequest<Order>('/api/v1/positions/reverse', {
      method: 'POST',
      body: JSON.stringify({
        account_id: accountId,
        symbol_id: symbolId,
        product_type: productType,
      }),
    }),
  getFills: (accountId?: string) =>
    rawRequest<Fill[]>(accountId ? `/api/v1/fills?account_id=${accountId}` : '/api/v1/fills'),
  getLedger: (accountId: string) => rawRequest<LedgerEntry[]>(`/api/v1/ledger/${accountId}`),

  // Orders & GTT
  getOrders: (accountId?: string) =>
    rawRequest<Order[]>(accountId ? `/api/v1/orders?account_id=${accountId}` : '/api/v1/orders'),
  placeOrder: (body: PlaceOrderBody) =>
    rawRequest<Order>('/api/v1/orders', {
      method: 'POST',
      body: JSON.stringify({
        ...body,
        idempotency_key: body.idempotency_key ?? crypto.randomUUID(),
      }),
    }),
  executeBasketOrder: (
    account_id: string,
    legs: Array<{
      symbol_id: number;
      side: string;
      order_type: string;
      product_type: string;
      qty: string;
      limit_price?: string | null;
      trigger_price?: string | null;
    }>
  ) =>
    rawRequest<{
      account_id: string;
      executed_legs: Order[];
      hedge_margin_relief_applied: boolean;
    }>('/api/v1/orders/basket', {
      method: 'POST',
      body: JSON.stringify({ account_id, legs }),
    }),
  cancelOrder: (orderId: string) =>
    rawRequest<Order>(`/api/v1/orders/${orderId}`, { method: 'DELETE' }),
  cancelAllOrders: (accountId: string) =>
    rawRequest<{ cancelled: number }>(`/api/v1/orders?account_id=${accountId}`, {
      method: 'DELETE',
    }),
  modifyOrder: (
    orderId: string,
    body: { qty?: string; limit_price?: string; trigger_price?: string }
  ) =>
    rawRequest<Order>(`/api/v1/orders/${orderId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  listGtt: (accountId?: string) =>
    rawRequest<GttRule[]>(accountId ? `/api/v1/gtt?account_id=${accountId}` : '/api/v1/gtt'),
  createGtt: (body: {
    account_id: string;
    symbol_id: number;
    side: string;
    order_type: string;
    product_type: string;
    qty: string;
    trigger_price: string;
    limit_price?: string | null;
    trigger_direction: 'ABOVE' | 'BELOW';
    expires_in_days?: number;
  }) =>
    rawRequest<GttRule>('/api/v1/gtt', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelGtt: (id: string) => rawRequest<void>(`/api/v1/gtt/${id}`, { method: 'DELETE' }),

  // Replay
  listReplays: () => rawRequest<ReplaySessionInfo[]>('/api/v1/replay/sessions'),
  startReplay: (symbolId: number, interval = '1m', limit = 300, speed = 1) =>
    rawRequest<ReplaySessionInfo>('/api/v1/replay/sessions', {
      method: 'POST',
      body: JSON.stringify({ symbol_id: symbolId, interval, limit, speed }),
    }),
  controlReplay: (
    sessionId: string,
    action: 'PLAY' | 'PAUSE' | 'STEP' | 'SPEED' | 'SEEK' | 'STOP',
    opts?: { speed?: number; seek_index?: number }
  ) =>
    rawRequest<ReplaySessionInfo>(`/api/v1/replay/sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ action, ...opts }),
    }),

  // Analytics
  getAnalyticsSummary: (accountId: string) =>
    rawRequest<PerformanceSummary>(`/api/v1/analytics/summary?account_id=${accountId}`),
  getAnalyticsEquityCurve: (accountId: string) =>
    rawRequest<EquityPoint[]>(`/api/v1/analytics/equity-curve?account_id=${accountId}`),
  getAnalyticsTrades: (accountId: string) =>
    rawRequest<ClosedTrade[]>(`/api/v1/analytics/trades?account_id=${accountId}`),
  getAnalyticsExposure: (accountId: string) =>
    rawRequest<PortfolioGreeksExposure>(`/api/v1/analytics/exposure?account_id=${accountId}`),
};
