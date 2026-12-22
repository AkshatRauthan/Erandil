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

  // F&O Scalper ATM Pack
  getFnoAtmPack: (underlying = 'NSE:NIFTY50') =>
    rawRequest<import('../types/workspaces').FnoAtmPackResponse>(
      `/api/v1/markets/fno/atm-pack?underlying=${encodeURIComponent(underlying)}`
    ),

  // Deep Trade Journal
  listJournalTrades: (params: {
    accountId: string;
    segment?: string;
    unreviewedOnly?: boolean;
    setupTag?: string;
    emotionTag?: string;
    minRating?: number;
  }) => {
    const qs = new URLSearchParams({ account_id: params.accountId });
    if (params.segment && params.segment !== 'ALL') qs.set('segment', params.segment);
    if (params.unreviewedOnly) qs.set('unreviewed_only', 'true');
    if (params.setupTag) qs.set('setup_tag', params.setupTag);
    if (params.emotionTag) qs.set('emotion_tag', params.emotionTag);
    if (params.minRating) qs.set('min_rating', String(params.minRating));
    return rawRequest<import('../types/workspaces').JournalTrade[]>(
      `/api/v1/journal/trades?${qs.toString()}`
    );
  },
  getTradeReplayContext: (tradeId: string, accountId: string, tf = '5m') =>
    rawRequest<import('../types/workspaces').TradeReplayContext>(
      `/api/v1/journal/trades/${encodeURIComponent(tradeId)}/replay-context?account_id=${accountId}&tf=${tf}`
    ),
  upsertJournalTrade: (
    tradeId: string,
    body: {
      account_id: string;
      symbol_id: number;
      instrument_key: string;
      side: string;
      setup_tags?: string[];
      emotion_tags?: string[];
      execution_rating?: number | null;
      planned_sl?: string | null;
      planned_tp?: string | null;
      markdown_notes?: string;
      study_snapshot_json?: unknown;
    }
  ) =>
    rawRequest<{ saved: boolean; trade_id: string }>(
      `/api/v1/journal/trades/${encodeURIComponent(tradeId)}`,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),
  getJournalAttribution: (accountId: string, segment?: string, tz?: string) => {
    const qs = new URLSearchParams({ account_id: accountId });
    if (segment && segment !== 'ALL') qs.set('segment', segment);
    if (tz) qs.set('tz', tz);
    return rawRequest<import('../types/workspaces').JournalAttributionResponse>(
      `/api/v1/journal/analytics/attribution?${qs.toString()}`
    );
  },

  // User Preferences (Timezone)
  getPreferences: () =>
    rawRequest<import('../utils/timezone').TimezonePreference>('/api/v1/settings/preferences'),
  updatePreferences: (body: Partial<import('../utils/timezone').TimezonePreference>) =>
    rawRequest<import('../utils/timezone').TimezonePreference>('/api/v1/settings/preferences', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  // Day-Wise Session Log & Execution Timeline
  getJournalCalendar: (params: {
    accountId: string;
    segment: string;
    month: string;
    tz: string;
  }) => {
    const qs = new URLSearchParams({
      account_id: params.accountId,
      segment: params.segment,
      month: params.month,
      tz: params.tz,
    });
    return rawRequest<import('../types/dailyJournal').JournalCalendarResponse>(
      `/api/v1/journal/calendar?${qs.toString()}`
    );
  },
  getJournalDay: (params: {
    date: string;
    accountId: string;
    segment: string;
    tz: string;
  }) => {
    const qs = new URLSearchParams({
      account_id: params.accountId,
      segment: params.segment,
      tz: params.tz,
    });
    return rawRequest<import('../types/dailyJournal').JournalDayResponse>(
      `/api/v1/journal/day/${encodeURIComponent(params.date)}?${qs.toString()}`
    );
  },
  putJournalDay: async (
    date: string,
    body: {
      account_id: string;
      segment: 'EQUITY' | 'FNO' | 'CRYPTO';
      market_tz: string;
      pre_market_notes: string;
      post_market_notes: string;
      rules_for_tomorrow: string[];
      scores_json: import('../types/dailyJournal').DailyScores;
      linked_report_id?: string | null;
      expected_version?: number;
      force?: boolean;
    }
  ): Promise<
    | { ok: true; session: import('../types/dailyJournal').DailySessionRecord }
    | { ok: false; conflict: true; server_session: import('../types/dailyJournal').DailySessionRecord }
  > => {
    const tokens = getStoredTokens();
    const res = await fetch(`/api/v1/journal/day/${encodeURIComponent(date)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(tokens?.access_token ? { Authorization: `Bearer ${tokens.access_token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (res.status === 409) {
      const data = (await res.json()) as import('../types/dailyJournal').VersionConflictError;
      return { ok: false, conflict: true, server_session: data.server_session };
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    const session = (await res.json()) as import('../types/dailyJournal').DailySessionRecord;
    return { ok: true, session };
  },
  getTradeTimeline: (tradeId: string, accountId: string) =>
    rawRequest<import('../types/dailyJournal').TradeTimelineResponse>(
      `/api/v1/journal/trades/${encodeURIComponent(tradeId)}/timeline?account_id=${accountId}`
    ),

  // Integrated Profile Dashboard & Cross-Segment Journal
  getProfileOverview: (params: {
    mode: string;
    range?: string;
    reportingCurrency?: 'INR' | 'USD';
  }) => {
    const qs = new URLSearchParams({ mode: params.mode });
    if (params.range) qs.set('range', params.range);
    if (params.reportingCurrency) qs.set('reporting_currency', params.reportingCurrency);
    return rawRequest<import('../types/profile').ProfileOverviewResponse>(
      `/api/v1/profile/overview?${qs.toString()}`
    );
  },
  getIntegratedCalendar: (params: {
    mode: string;
    month: string;
    tz: string;
    segments?: string[];
  }) => {
    const qs = new URLSearchParams({
      mode: params.mode,
      month: params.month,
      tz: params.tz,
    });
    if (params.segments && params.segments.length > 0) {
      qs.set('segments', params.segments.join(','));
    }
    return rawRequest<import('../types/profile').IntegratedCalendarResponse>(
      `/api/v1/journal/integrated/calendar?${qs.toString()}`
    );
  },
  getIntegratedDay: (params: {
    date: string;
    mode: string;
    tz: string;
    segments?: string[];
  }) => {
    const qs = new URLSearchParams({
      mode: params.mode,
      tz: params.tz,
    });
    if (params.segments && params.segments.length > 0) {
      qs.set('segments', params.segments.join(','));
    }
    return rawRequest<import('../types/profile').IntegratedDayResponse>(
      `/api/v1/journal/integrated/day/${encodeURIComponent(params.date)}?${qs.toString()}`
    );
  },

  // Strategy Backtester
  runBacktest: (body: {
    account_id: string;
    symbol_id: number;
    instrument_key: string;
    timeframe: string;
    lookback_bars?: number;
    entry_long: import('../types/workspaces').ConditionGroup;
    entry_short?: import('../types/workspaces').ConditionGroup;
    exit_rules?: import('../types/workspaces').ConditionGroup;
    risk: {
      initial_capital: number;
      sizing_mode: string;
      sizing_value: number;
      stop_loss_pct?: number;
      take_profit_pct?: number;
      trailing_sl?: boolean;
      max_hold_bars?: number;
    };
    cost: { slippage_bps: number; fee_bps: number };
  }) =>
    rawRequest<import('../types/workspaces').BacktestResult>('/api/v1/backtest/run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listBacktestStrategies: (accountId: string, segment?: string) => {
    const qs = new URLSearchParams({ account_id: accountId });
    if (segment) qs.set('segment', segment);
    return rawRequest<import('../types/workspaces').SavedStrategyRow[]>(
      `/api/v1/backtest/strategies?${qs.toString()}`
    );
  },
  saveBacktestStrategy: (body: {
    account_id: string;
    name: string;
    segment: string;
    spec_json: unknown;
  }) =>
    rawRequest<import('../types/workspaces').SavedStrategyRow>('/api/v1/backtest/strategies', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Alerts & Learning Challenges
  listAlerts: (accountId: string, segment?: string) => {
    const qs = new URLSearchParams({ account_id: accountId });
    if (segment) qs.set('segment', segment);
    return rawRequest<import('../types/workspaces').PriceAlertRow[]>(
      `/api/v1/alerts?${qs.toString()}`
    );
  },
  createAlert: (body: {
    account_id: string;
    symbol_id: number;
    instrument_key: string;
    segment: string;
    condition_category: 'PRICE' | 'MOVE' | 'INDICATOR';
    operator: string;
    threshold: string;
    timeframe?: string;
    frequency?: string;
    sound_tone?: string;
    auto_draw_line?: boolean;
    memo?: string;
  }) =>
    rawRequest<import('../types/workspaces').PriceAlertRow>('/api/v1/alerts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  patchAlert: (
    alertId: string,
    body: { account_id: string; threshold?: string; status?: string; memo?: string }
  ) =>
    rawRequest<import('../types/workspaces').PriceAlertRow>(`/api/v1/alerts/${alertId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteAlert: (alertId: string, accountId: string) =>
    rawRequest<void>(`/api/v1/alerts/${alertId}?account_id=${accountId}`, {
      method: 'DELETE',
    }),
  listAlertHistory: (accountId: string, segment?: string) => {
    const qs = new URLSearchParams({ account_id: accountId });
    if (segment) qs.set('segment', segment);
    return rawRequest<import('../types/workspaces').AlertTriggerRow[]>(
      `/api/v1/alerts/history?${qs.toString()}`
    );
  },
  getChallenges: (accountId: string, segment?: string) => {
    const qs = new URLSearchParams({ account_id: accountId });
    if (segment) qs.set('segment', segment);
    return rawRequest<import('../types/workspaces').ChallengesSummaryResponse>(
      `/api/v1/challenges?${qs.toString()}`
    );
  },
  enrollChallenge: (code: string, accountId: string, segment?: string) =>
    rawRequest<{ enrolled: boolean }>(
      `/api/v1/challenges/${code}/enroll?account_id=${accountId}${segment ? `&segment=${segment}` : ''}`,
      { method: 'POST' }
    ),
  resetChallenge: (code: string, accountId: string) =>
    rawRequest<{ reset: boolean }>(
      `/api/v1/challenges/${code}/reset?account_id=${accountId}`,
      { method: 'POST' }
    ),
  getEquityOverview: (region: 'IN' | 'US') =>
    rawRequest<import('../types/markets').EquityOverviewResponse>(
      `/api/v1/markets/equity/overview?region=${region}`
    ),
  getFnoCockpit: (underlying: string, expiry?: string) => {
    const qs = new URLSearchParams({ underlying });
    if (expiry) qs.set('expiry', expiry);
    return rawRequest<import('../types/markets').FnoCockpitResponse>(
      `/api/v1/markets/fno/cockpit?${qs.toString()}`
    );
  },
  getCryptoDerivatives: () =>
    rawRequest<import('../types/markets').CryptoDerivativesResponse>(
      '/api/v1/markets/crypto/derivatives'
    ),
  getQuantSummary: (accountId: string, segment: string, region?: string, range?: string) => {
    const qs = new URLSearchParams({ account_id: accountId, segment });
    if (region) qs.set('region', region);
    if (range) qs.set('range', range);
    return rawRequest<import('../types/portfolio').QuantSummaryResponse>(
      `/api/v1/analytics/quant-summary?${qs.toString()}`
    );
  },
  getEquityCurveAdvanced: (accountId: string, segment: string, region?: string, range?: string) => {
    const qs = new URLSearchParams({ account_id: accountId, segment });
    if (region) qs.set('region', region);
    if (range) qs.set('range', range);
    return rawRequest<import('../types/portfolio').AdvancedEquityCurveResponse>(
      `/api/v1/analytics/equity-curve-advanced?${qs.toString()}`
    );
  },
  getQuantAttribution: (accountId: string, segment: string, region?: string, range?: string) => {
    const qs = new URLSearchParams({ account_id: accountId, segment });
    if (region) qs.set('region', region);
    if (range) qs.set('range', range);
    return rawRequest<import('../types/portfolio').QuantAttributionResponse>(
      `/api/v1/analytics/attribution?${qs.toString()}`
    );
  },
  getFnoStress: (accountId: string, underlying: string) =>
    rawRequest<import('../types/portfolio').FnoStressResponse>(
      `/api/v1/analytics/fno-stress?account_id=${accountId}&underlying=${underlying}`
    ),
  getCryptoRisk: (accountId: string) =>
    rawRequest<import('../types/portfolio').CryptoRiskResponse>(
      `/api/v1/analytics/crypto-risk?account_id=${accountId}`
    ),
  // Live Strategy Deployments, Order Queue & Developer Platform
  deployStrategy: (body: {
    account_id: string;
    strategy_id?: string | null;
    strategy_name: string;
    mode: string;
    segment: string;
    instrument_key: string;
    timeframe: string;
    ast_snapshot_json: unknown;
    max_daily_loss?: number;
    max_open_positions?: number;
    max_orders_per_minute?: number;
    auto_journal_enabled?: boolean;
  }) =>
    rawRequest<import('../types/developer').StrategyDeploymentDto>(
      '/api/v1/strategies/deployments',
      { method: 'POST', body: JSON.stringify(body) }
    ),
  listDeployments: () =>
    rawRequest<import('../types/developer').StrategyDeploymentDto[]>(
      '/api/v1/strategies/deployments'
    ),
  patchDeploymentStatus: (id: string, status: 'RUNNING' | 'PAUSED' | 'KILLED') =>
    rawRequest<{ updated: boolean }>(`/api/v1/strategies/deployments/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  killAllStrategies: () =>
    rawRequest<{ killed: number }>('/api/v1/strategies/deployments/kill-all', {
      method: 'POST',
    }),
  listDeploymentLogs: (id: string) =>
    rawRequest<import('../types/developer').StrategyLogDto[]>(
      `/api/v1/strategies/deployments/${id}/logs`
    ),
  getOrderQueueTelemetry: () =>
    rawRequest<import('../types/developer').OrderQueueTelemetryResponse>(
      '/api/v1/orders/queue/telemetry'
    ),
  retryDlqOrder: (id: string) =>
    rawRequest<{ requeued: boolean }>(`/api/v1/orders/queue/dlq/${id}/retry`, {
      method: 'POST',
    }),
  getSystemTelemetry: () =>
    rawRequest<import('../types/developer').SystemTelemetryResponse>('/api/v1/system/telemetry'),
  listApiKeys: () =>
    rawRequest<import('../types/developer').ApiKeyDto[]>('/api/v1/developer/keys'),
  createApiKey: (body: {
    name: string;
    environment: string;
    scopes: string[];
    allowed_segments?: string[];
    ip_allowlist?: string[];
    rate_limit_per_min?: number;
  }) =>
    rawRequest<import('../types/developer').CreatedApiKeyResponse>('/api/v1/developer/keys', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  rotateApiKey: (id: string) =>
    rawRequest<import('../types/developer').CreatedApiKeyResponse>(
      `/api/v1/developer/keys/${id}/rotate`,
      { method: 'POST' }
    ),
  revokeApiKey: (id: string) =>
    rawRequest<{ revoked: boolean }>(`/api/v1/developer/keys/${id}`, { method: 'DELETE' }),
  getDeveloperTelemetry: () =>
    rawRequest<import('../types/developer').DeveloperTelemetryResponse>(
      '/api/v1/developer/telemetry'
    ),
  listWebhooks: () =>
    rawRequest<import('../types/developer').WebhookDto[]>('/api/v1/developer/webhooks'),
  createWebhook: (body: { name: string; target_url: string; subscribed_events: string[] }) =>
    rawRequest<import('../types/developer').WebhookDto>('/api/v1/developer/webhooks', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteWebhook: (id: string) =>
    rawRequest<{ deleted: boolean }>(`/api/v1/developer/webhooks/${id}`, { method: 'DELETE' }),
  pingWebhook: (id: string) =>
    rawRequest<{ http_status: number | null; latency_ms: number; status: string }>(
      `/api/v1/developer/webhooks/${id}/ping`,
      { method: 'POST' }
    ),
  listWebhookDeliveries: (id: string) =>
    rawRequest<import('../types/developer').WebhookDeliveryDto[]>(
      `/api/v1/developer/webhooks/${id}/deliveries`
    ),
  retryWebhookDelivery: (delivId: string) =>
    rawRequest<{ http_status: number | null; latency_ms: number; status: string }>(
      `/api/v1/developer/webhooks/deliveries/${delivId}/retry`,
      { method: 'POST' }
    ),
  listInboundWebhooks: () =>
    rawRequest<import('../types/developer').InboundWebhookDto[]>(
      '/api/v1/developer/inbound-webhooks'
    ),
  createInboundWebhook: (body: {
    account_id: string;
    name: string;
    allowed_segments?: string[];
    max_order_notional?: number;
  }) =>
    rawRequest<import('../types/developer').CreatedInboundWebhookResponse>(
      '/api/v1/developer/inbound-webhooks',
      { method: 'POST', body: JSON.stringify(body) }
    ),
  previewOrder: (body: {
    symbol_id: number;
    side: 'BUY' | 'SELL';
    qty: string;
    product_type: string;
    limit_price?: string;
  }) =>
    rawRequest<{
      vwap_fill_price: string;
      total_slippage_bps: number;
      spread_cost_bps: number;
      market_impact_bps: number;
      brokerage: string;
      exchange_fee: string;
      taxes: string;
      total_fees: string;
    }>('/api/v1/orders/preview', { method: 'POST', body: JSON.stringify(body) }),
  fetchRmsStatus: (segment: string) =>
    rawRequest<{
      segment: string;
      is_locked: boolean;
      reason: string | null;
      unlocks_at: string | null;
      consecutive_losses: number;
    }>(`/api/v1/rms/status?segment=${encodeURIComponent(segment)}`),
  activateCooldown: (segment: string, duration_mins = 15) =>
    rawRequest<{
      segment: string;
      is_locked: boolean;
      reason: string;
      unlocks_at: string;
    }>('/api/v1/rms/cooldown', {
      method: 'POST',
      body: JSON.stringify({ segment, duration_mins }),
    }),
  listCoachingReports: (segment: string, limit = 20) =>
    rawRequest<
      Array<{
        report_id: string;
        segment: string;
        report_type: string;
        period_start: string;
        period_end: string;
        markdown_body: string;
        action_items: string[];
        model_used: string;
        created_at: string;
      }>
    >(`/api/v1/coach/reports?segment=${encodeURIComponent(segment)}&limit=${limit}`),
  generateCoachingReport: (segment: string, report_type: 'DAILY_EOD' | 'WEEKLY_REVIEW' = 'DAILY_EOD') =>
    rawRequest<{
      report_id: string;
      segment: string;
      report_type: string;
      markdown_body: string;
      action_items: string[];
      created_at: string;
    }>('/api/v1/coach/reports/generate', {
      method: 'POST',
      body: JSON.stringify({ segment, report_type }),
    }),
  copilotChat: (message: string, segment: string, days = 30) =>
    rawRequest<{
      reply_markdown: string;
      tools_called: string[];
    }>('/api/v1/copilot/chat', {
      method: 'POST',
      body: JSON.stringify({ message, segment, days }),
    }),
  runWfa: (body: {
    symbol: string;
    anchored?: boolean;
    is_window_bars?: number;
    oos_window_bars?: number;
    objective?: string;
    param_axes?: Array<{ name: string; values: number[] }>;
  }) =>
    rawRequest<{
      windows: Array<{
        window_index: number;
        is_start: string;
        is_end: string;
        oos_start: string;
        oos_end: string;
        best_params: Record<string, number>;
        is_annualized_return: number;
        oos_annualized_return: number;
        is_sharpe: number;
        oos_sharpe: number;
        oos_trades: number;
      }>;
      stitched_oos_equity: Array<[string, number]>;
      stitched_is_equity: Array<[string, number]>;
      walk_forward_efficiency: number;
      oos_sharpe: number;
      oos_max_drawdown_pct: number;
      verdict: string;
    }>('/api/v1/backtest/wfa', { method: 'POST', body: JSON.stringify(body) }),
  runHeatmap2d: (body: {
    symbol: string;
    x_param?: string;
    y_param?: string;
    x_values: number[];
    y_values: number[];
  }) =>
    rawRequest<{
      x_param: string;
      y_param: string;
      x_values: number[];
      y_values: number[];
      cells: Array<{
        x_val: number;
        y_val: number;
        sharpe: number;
        net_return_pct: number;
        max_drawdown_pct: number;
        total_trades: number;
        plateau_score: number;
      }>;
      best_plateau_cell: {
        x_val: number;
        y_val: number;
        sharpe: number;
        plateau_score: number;
      } | null;
    }>('/api/v1/backtest/heatmap-2d', { method: 'POST', body: JSON.stringify(body) }),
  runPortfolioBacktest: (body: {
    segment: string;
    initial_capital: number;
    max_portfolio_drawdown_pct: number;
    legs: Array<{
      leg_id: string;
      strategy_name: string;
      symbol: string;
      weight_pct: number;
      params?: Record<string, number>;
    }>;
  }) =>
    rawRequest<{
      combined_equity_curve: Array<[string, number]>;
      capital_utilization_pct: Array<[string, number]>;
      leg_ids: string[];
      correlation_matrix: number[][];
      portfolio_sharpe: number;
      portfolio_max_drawdown_pct: number;
      portfolio_var_95_pct: number;
      portfolio_cvar_95_pct: number;
      diversification_ratio: number;
      rms_halt_event: {
        timestamp: string;
        drawdown_pct: number;
        equity_at_halt: number;
        reason: string;
      } | null;
    }>('/api/v1/backtest/portfolio', { method: 'POST', body: JSON.stringify(body) }),
  getPublicTearsheet: (handle: string, segment: string) =>
    rawRequest<{
      handle: string;
      display_name: string;
      bio: string;
      segment: string;
      chain_head_hash: string;
      total_entries_verified: number;
      total_trades: number;
      win_rate: number;
      profit_factor: number;
      sharpe_ratio: number;
      sortino_ratio: number;
      max_drawdown_pct: number;
      net_pnl: string;
      equity_curve: Array<[string, number]>;
      prop_badges: string[];
    }>(`/api/v1/public/tearsheet/${encodeURIComponent(handle)}/${encodeURIComponent(segment)}`),
  verifyPublicTearsheet: (handle: string, segment: string) =>
    rawRequest<{
      is_valid: boolean;
      total_entries_verified: number;
      chain_head_hash: string;
      broken_at_entry_id: number | null;
      verified_at: string;
    }>(`/api/v1/public/tearsheet/${encodeURIComponent(handle)}/${encodeURIComponent(segment)}/verify`),
  listPropChallenges: () =>
    rawRequest<
      Array<{
        challenge_id: string;
        segment: string;
        tier_name: string;
        starting_capital: string;
        current_equity: string;
        high_water_mark: string;
        day_start_equity: string;
        max_daily_loss_pct: string;
        max_total_drawdown_pct: string;
        profit_target_pct: string;
        min_trading_days: number;
        trading_days_completed: number;
        status: 'ACTIVE' | 'PASSED' | 'FAILED';
        failure_reason: string | null;
        started_at: string;
        completed_at: string | null;
      }>
    >('/api/v1/prop/challenges'),
  startPropChallenge: (body: {
    segment: string;
    tier_name: string;
    starting_capital: string;
  }) =>
    rawRequest<{ challenge_id: string; status: string }>('/api/v1/prop/challenges/start', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
