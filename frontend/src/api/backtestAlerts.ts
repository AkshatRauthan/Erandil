import { rawRequest } from './http';

export const backtestAlertsApi = {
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
};
