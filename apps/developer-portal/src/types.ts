export type PortalEnvironment = 'LIVE_PAPER' | 'REPLAY_SANDBOX';
export type SampleLanguage = 'curl' | 'python' | 'typescript';
export type PortalTheme = 'light' | 'dark';

export type PortalRoute =
  | 'home'
  | 'docs'
  | 'explorer'
  | 'sdks'
  | 'recipes'
  | 'changelogs'
  | 'overview'
  | 'keys'
  | 'streams'
  | 'webhooks'
  | 'tradingview'
  | 'strategies'
  | 'queue'
  | 'reference';

export interface ApiKeyDto {
  id: string;
  name: string;
  environment: PortalEnvironment | string;
  key_prefix: string;
  scopes: string[];
  allowed_segments: string[];
  ip_allowlist: string[];
  rate_limit_per_min: number;
  status: string;
  last_used_at: string | null;
  created_at: string;
}

export interface CreatedApiKeyResponse {
  key: ApiKeyDto;
  plaintext_secret: string;
}

export interface ApiRequestLogDto {
  id: number;
  ts: string;
  key_prefix: string | null;
  method: string;
  path: string;
  status_code: number;
  latency_ms: number;
  rate_limit_remaining: number | null;
}

export interface DeveloperTelemetryResponse {
  total_requests_24h: number;
  success_rate_pct: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  active_keys: number;
  recent_logs: ApiRequestLogDto[];
}

export interface SystemTelemetryResponse {
  active_strategies: number;
  queued_orders: number;
  quotes_active: number;
  db_pool_size: number;
  db_pool_idle: number;
  ws_connected: boolean;
}

export interface StrategyDeploymentDto {
  id: string;
  account_id: string;
  strategy_name: string;
  mode: string;
  segment: string;
  instrument_key: string;
  timeframe: string;
  status: string;
  max_daily_loss: number;
  max_open_positions: number;
  indicator_state_json: unknown;
  last_bar_ts: string | null;
  last_signal_ts: string | null;
  last_signal_side: string | null;
  daily_realized_pnl: number;
  total_realized_pnl: number;
  total_trades: number;
  winning_trades: number;
  last_error: string | null;
  created_at: string;
}

export interface StrategyLogDto {
  id: number;
  level: string;
  message: string;
  meta_json: unknown;
  ts: string;
}

export interface OrderQueueEventDto {
  id: string;
  idempotency_key: string;
  segment: string;
  source: string;
  status: string;
  reject_reason: string | null;
  latency_us: number | null;
  enqueued_at: string;
}

export interface OrderQueueTelemetryResponse {
  queued_count: number;
  filled_count: number;
  rejected_count: number;
  p50_latency_us: number;
  p95_latency_us: number;
  p99_latency_us: number;
  recent_events: OrderQueueEventDto[];
}

export interface WebhookDto {
  id: string;
  name: string;
  target_url: string;
  signing_secret: string;
  subscribed_events: string[];
  is_active: boolean;
  consecutive_failures: number;
  last_delivery_at: string | null;
}

export interface WebhookDeliveryDto {
  id: string;
  event_type: string;
  http_status: number | null;
  response_time_ms: number | null;
  status: string;
  payload_json: unknown;
  created_at: string;
}

export interface InboundWebhookDto {
  id: string;
  account_id: string;
  name: string;
  allowed_segments: string[];
  max_order_notional: number;
  is_active: boolean;
  last_triggered_at: string | null;
  created_at: string;
}

export interface CreatedInboundWebhookResponse {
  webhook: InboundWebhookDto;
  trigger_url: string;
}

export interface TradingAccountDto {
  id: string;
  user_id: string;
  mode: string;
  currency: string;
  initial_capital: string;
  available_cash: string;
  blocked_margin: string;
}

export interface EndpointField {
  name: string;
  in: 'header' | 'query' | 'path' | 'body';
  type: string;
  required: boolean;
  description: string;
  enumValues?: string[];
  example?: string;
}

export interface EndpointDoc {
  id: string;
  category:
    | 'Execution'
    | 'RMS & Prop'
    | 'Market Data'
    | 'Portfolio & Quant'
    | 'AI Coach'
    | 'Strategy Runner'
    | 'Developer'
    | 'Webhooks';
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  description: string;
  auth: 'Public' | 'Bearer JWT' | 'JWT or X-Api-Key' | 'Webhook Token';
  scope?: string;
  rateLimitNote: string;
  idempotent?: boolean;
  fields: EndpointField[];
  sampleBody?: Record<string, unknown>;
  sampleResponse: Record<string, unknown>;
  errorHint?: string;
}
