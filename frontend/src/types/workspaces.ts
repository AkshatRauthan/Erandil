import type { Candle } from './api';

export interface JournalTrade {
  trade_id: string;
  symbol_id: number;
  instrument_key: string;
  exchange: string;
  symbol: string;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  direction: 'LONG' | 'SHORT';
  qty: string;
  entry_price: string;
  exit_price: string;
  gross_pnl: string;
  fees: string;
  net_pnl: string;
  return_pct: number;
  opened_at: string;
  closed_at: string;
  holding_secs: number;
  setup_tags: string[];
  emotion_tags: string[];
  execution_rating: number | null;
  planned_sl: string | null;
  planned_tp: string | null;
  r_multiple: number | null;
  markdown_notes: string;
  study_snapshot_json: unknown;
  reviewed: boolean;
  updated_at: string | null;
}

export interface TradeReplayContext {
  trade: JournalTrade;
  candles: Candle[];
  mfe_price: number | null;
  mae_price: number | null;
  mfe_pct: number | null;
  mae_pct: number | null;
}

export interface TagAttributionRow {
  tag_name: string;
  trades: number;
  win_rate: number;
  avg_win: number;
  avg_loss: number;
  profit_factor: number;
  expectancy: number;
  total_net_pnl: number;
  avg_rating: number;
}

export interface JournalAttributionResponse {
  timezone?: string;
  rule_followed_win_rate: number;
  mistake_win_rate: number;
  cost_of_mistakes: number;
  actual_net_pnl: number;
  mistake_adjusted_pnl: number;
  avg_execution_score: number;
  best_setup_name: string | null;
  best_setup_expectancy: number;
  reviewed_count: number;
  total_count: number;
  setup_attribution: TagAttributionRow[];
  emotion_attribution: TagAttributionRow[];
  rating_buckets: Array<{
    rating: number;
    trades: number;
    win_rate: number;
    expectancy: number;
    total_net_pnl: number;
  }>;
  hour_heatmap: Array<{
    hour_utc: number;
    hour_local?: number;
    trades: number;
    win_rate: number;
    total_net_pnl: number;
  }>;
}

export interface OperandSpec {
  kind: 'price' | 'ema' | 'sma' | 'rsi' | 'supertrend' | 'bb' | 'vwap' | 'volume' | 'constant';
  field?: 'close' | 'open' | 'high' | 'low' | 'upper' | 'middle' | 'lower';
  period?: number;
  multiplier?: number;
  value?: number;
}

export interface ConditionRule {
  left: OperandSpec;
  operator: 'crosses_above' | 'crosses_below' | 'gt' | 'lt' | 'eq' | 'is_bullish' | 'is_bearish';
  right?: OperandSpec;
}

export interface ConditionGroup {
  gate: 'ALL' | 'ANY';
  rules: ConditionRule[];
}

export interface BacktestResult {
  run_id: string;
  bars_scanned: number;
  initial_capital: number;
  final_equity: number;
  net_return_pct: number;
  buy_hold_return_pct: number;
  sharpe_ratio: number;
  sortino_ratio: number;
  max_drawdown_pct: number;
  profit_factor: number;
  win_rate_pct: number;
  payoff_ratio: number;
  total_trades: number;
  total_fees: number;
  equity_curve: Array<{
    time: string;
    strategy_equity: number;
    buy_hold_equity: number;
    drawdown_pct: number;
  }>;
  trades: Array<{
    idx: number;
    direction: string;
    entry_time: string;
    entry_price: number;
    exit_time: string;
    exit_price: number;
    qty: number;
    exit_reason: string;
    gross_pnl: number;
    fees: number;
    net_pnl: number;
    return_pct: number;
    mae_pct: number;
    mfe_pct: number;
    bars_held: number;
  }>;
  monthly_returns: Array<{
    year: number;
    month: number;
    net_pnl: number;
    return_pct: number;
    trades: number;
  }>;
  candles: Candle[];
}

export interface SavedStrategyRow {
  id: string;
  name: string;
  segment: string;
  spec_json: unknown;
  updated_at: string;
}

export interface PriceAlertRow {
  id: string;
  symbol_id: number;
  instrument_key: string;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  condition_category: 'PRICE' | 'MOVE' | 'INDICATOR';
  operator: string;
  threshold: string;
  timeframe: string;
  frequency: string;
  sound_tone: string;
  auto_draw_line: boolean;
  memo: string;
  status: 'ACTIVE' | 'PAUSED' | 'TRIGGERED' | 'EXPIRED';
  expires_at: string | null;
  last_triggered_at: string | null;
  created_at: string;
}

export interface AlertTriggerRow {
  id: string;
  alert_id: string;
  instrument_key: string;
  trigger_price: string;
  message: string;
  triggered_at: string;
}

export interface ChallengeView {
  code: string;
  title: string;
  description: string;
  segment: string;
  target: number;
  progress: number;
  violations: number;
  status: 'AVAILABLE' | 'ACTIVE' | 'PAUSED' | 'COMPLETED';
  enrolled: boolean;
  completed_at: string | null;
}

export interface ChallengesSummaryResponse {
  discipline_streak_days: number;
  completed_count: number;
  total_catalog: number;
  discipline_score: number;
  challenges: ChallengeView[];
}

export interface FnoAtmPackResponse {
  spot_key: string;
  future_key: string;
  atm_strike: number;
  ce_key: string;
  pe_key: string;
}
