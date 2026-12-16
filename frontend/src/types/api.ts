export type Exchange = 'NSE' | 'NFO' | 'BSE' | 'NASDAQ' | 'NYSE' | 'BINANCE';
export type AssetClass = 'EQUITY' | 'FUTURE' | 'OPTION' | 'CRYPTO';
export type Side = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'SL' | 'SL_M' | 'TRAILING_SL';
export type ProductType = 'CNC' | 'MIS' | 'NRML' | 'SPOT' | 'PERP';
export type TimeInForce = 'DAY' | 'IOC' | 'FOK' | 'GTC';
export type OrderStatus =
  | 'PENDING_RMS'
  | 'OPEN'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELLED'
  | 'REJECTED';

export interface UserProfile {
  id: string;
  email: string;
  phone?: string | null;
  email_verified: boolean;
  totp_enabled: boolean;
  created_at: string;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  user: UserProfile;
}

export interface TotpSetupResponse {
  secret_base32: string;
  otpauth_uri: string;
}

export interface InstrumentItem {
  symbol_id: number;
  instrument_key: string;
}

export interface SearchInstrumentRow {
  symbol_id: number;
  instrument_key: string;
  exchange: Exchange;
  symbol: string;
  asset_class: AssetClass;
  lot_size: string;
  tick_size: string;
  expiry?: string | null;
  strike?: string | null;
  option_type?: 'CE' | 'PE' | null;
}

export interface MarketTick {
  symbol_id: number;
  ltp: string;
  bid: string;
  ask: string;
  bid_qty: string;
  ask_qty: string;
  last_qty: string;
  volume_24h?: string | null;
  open_interest?: number | null;
  timestamp: string;
  ingest_ts_ns: number;
}

export interface Candle {
  symbol_id: number;
  time: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  open_interest?: number | null;
}

export interface TradingAccount {
  id: string;
  user_id: string;
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  currency: 'INR' | 'USD' | 'USDT';
  initial_capital: string;
  available_cash: string;
  blocked_margin: string;
  updated_at: string;
}

export interface PlaceOrderBody {
  account_id: string;
  symbol_id: number;
  idempotency_key?: string;
  side: Side;
  order_type: OrderType;
  product_type: ProductType;
  qty: string;
  limit_price?: string | null;
  trigger_price?: string | null;
  time_in_force?: TimeInForce;
  post_only?: boolean;
  reduce_only?: boolean;
  trail_offset?: string | null;
  trail_is_percent?: boolean;
  disclosed_qty?: string | null;
  bracket_target_price?: string | null;
  bracket_sl_price?: string | null;
  leverage?: string | null;
}

export interface Order {
  id: string;
  account_id: string;
  symbol_id: number;
  idempotency_key: string;
  side: Side;
  order_type: OrderType;
  product_type: ProductType;
  qty: string;
  filled_qty: string;
  limit_price?: string | null;
  trigger_price?: string | null;
  avg_fill_price?: string | null;
  time_in_force: TimeInForce;
  post_only: boolean;
  reduce_only: boolean;
  trail_offset?: string | null;
  trail_is_percent: boolean;
  high_water_mark?: string | null;
  disclosed_qty?: string | null;
  parent_order_id?: string | null;
  oco_group_id?: string | null;
  leg_role?: string | null;
  leverage?: string | null;
  status: OrderStatus;
  reject_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Fill {
  id: string;
  order_id: string;
  account_id: string;
  symbol_id: number;
  side: Side;
  qty: string;
  price: string;
  brokerage: string;
  exchange_fee: string;
  taxes: string;
  executed_at: string;
}

export interface Position {
  account_id: string;
  symbol_id: number;
  product_type: ProductType;
  net_qty: string;
  avg_entry_price: string;
  realized_pnl: string;
  blocked_margin: string;
  updated_at: string;
}

export interface GttRule {
  id: string;
  account_id: string;
  symbol_id: number;
  side: Side;
  order_type: OrderType;
  product_type: ProductType;
  qty: string;
  trigger_price: string;
  limit_price?: string | null;
  trigger_direction: 'ABOVE' | 'BELOW';
  status: 'ACTIVE' | 'TRIGGERED' | 'CANCELLED';
  triggered_order_id?: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface LedgerEntry {
  id: number;
  account_id: string;
  ref_order_id?: string | null;
  ref_fill_id?: string | null;
  entry_type: string;
  amount: string;
  balance_after: string;
  created_at: string;
}

export interface OptionGreeks {
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export interface OptionChainLeg {
  symbol_id: number;
  instrument_key: string;
  ltp?: string | null;
  bid?: string | null;
  ask?: string | null;
  open_interest?: number | null;
  greeks?: OptionGreeks | null;
}

export interface OptionChainRow {
  strike: number;
  ce: OptionChainLeg;
  pe: OptionChainLeg;
}

export interface OptionChainResponse {
  underlying: string;
  spot_price?: string | null;
  expiry: string;
  strikes: OptionChainRow[];
}

export interface ReplaySessionInfo {
  id: string;
  symbol_id: number;
  interval: string;
  speed: number;
  status: string;
  current_index: number;
  total_candles: number;
  current_time?: string | null;
}

export interface PerformanceSummary {
  account_id: string;
  initial_capital: string;
  cash_balance: string;
  net_equity: string;
  realized_pnl: string;
  unrealized_pnl: string;
  total_roi_pct: number;
  total_closed_trades: number;
  winning_trades: number;
  losing_trades: number;
  win_rate_pct: number;
  profit_factor: number;
  expectancy: number;
  max_drawdown_pct: number;
  sharpe_ratio: number;
  sortino_ratio: number;
  calmar_ratio: number;
}

export interface EquityPoint {
  timestamp: string;
  equity: number;
  drawdown_pct: number;
}

export interface ClosedTrade {
  symbol_id: number;
  direction: 'LONG' | 'SHORT';
  qty: string;
  entry_price: string;
  exit_price: string;
  gross_pnl: string;
  fees_and_taxes: string;
  net_pnl: string;
  return_pct: number;
  holding_seconds: number;
  opened_at: string;
  closed_at: string;
}

export interface AssetClassExposure {
  asset_class: string;
  gross_notional: number;
  net_notional: number;
}

export interface ExchangeExposure {
  exchange: string;
  gross_notional: number;
}

export interface PortfolioGreeksExposure {
  net_delta: number;
  net_gamma: number;
  net_theta: number;
  net_vega: number;
  total_gross_notional: number;
  total_net_notional: number;
  by_asset_class: AssetClassExposure[];
  by_exchange: ExchangeExposure[];
}

export type WsInboundMessage =
  | { type: 'ticks'; data: MarketTick[] }
  | { type: 'order_update'; order: Order };
