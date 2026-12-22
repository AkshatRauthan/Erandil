import { rawRequest } from './http';

export const developerApi = {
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
