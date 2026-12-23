export interface PnlWaterfall {
  gross_pnl: number;
  fees_and_taxes: number;
  est_slippage: number;
  funding_pnl: number;
  net_pnl: number;
  cost_drag_pct: number;
}

export interface QuantRatios {
  sharpe: number;
  sortino: number;
  calmar: number;
  omega: number;
  ulcer_index: number;
  recovery_factor: number;
}

export interface TailRiskMetrics {
  var_95_hist: number;
  var_95_param: number;
  var_99_hist: number;
  cvar_95: number;
  skewness: number;
  excess_kurtosis: number;
}

export interface KellyAudit {
  full_kelly_pct: number;
  half_kelly_pct: number;
  quarter_kelly_pct: number;
  actual_avg_risk_pct: number;
  status: 'OPTIMAL' | 'UNDER_SIZING' | 'OVER_SIZING';
}

export interface MonteCarloResult {
  steps: number[];
  p5: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  p95: number[];
  prob_dd_10: number;
  prob_dd_20: number;
  risk_of_ruin: number;
}

export interface QuantSummaryResponse {
  nav: number;
  initial_capital: number;
  peak_nav: number;
  roi_pct: number;
  benchmark_roi_pct: number;
  alpha_pct: number;
  beta: number;
  win_rate_pct: number;
  total_trades: number;
  winning_trades: number;
  losing_trades: number;
  profit_factor: number;
  expectancy: number;
  expectancy_r: number;
  max_drawdown_pct: number;
  current_drawdown_pct: number;
  underwater_days: number;
  waterfall: PnlWaterfall;
  ratios: QuantRatios;
  tail_risk: TailRiskMetrics;
  kelly: KellyAudit;
  monte_carlo: MonteCarloResult;
  risk_free_context?: {
    annual_rate_pct: number;
    benchmark_label: string;
    excess_return_pct: number;
    cash_opportunity_cost: number;
  };
}

export interface AdvancedEquityPoint {
  ts: number;
  portfolio_nav: number;
  benchmark_nav: number;
  mistake_adjusted_nav: number;
  drawdown_pct: number;
}

export interface AdvancedEquityCurveResponse {
  points: AdvancedEquityPoint[];
  cost_of_indiscipline_amount: number;
  cost_of_indiscipline_pct: number;
}

export interface AttributionBucketRow {
  label: string;
  trades: number;
  win_rate_pct: number;
  profit_factor: number;
  expectancy: number;
  net_pnl: number;
  avg_hold_mins: number;
  fees: number;
  alpha_decay_flag: boolean;
}

export interface SymbolAttributionRow {
  symbol_id: number;
  symbol_key: string;
  trades: number;
  win_rate_pct: number;
  long_pnl: number;
  short_pnl: number;
  fees: number;
  net_pnl: number;
}

export interface DailyCalendarCell {
  date: string;
  net_pnl: number;
  trades: number;
}

export interface MaeMfePoint {
  symbol: string;
  mae_r: number;
  mfe_r: number;
  realized_pnl: number;
}

export interface QuantAttributionResponse {
  by_strategy: AttributionBucketRow[];
  by_symbol: SymbolAttributionRow[];
  by_side: AttributionBucketRow[];
  by_hour: AttributionBucketRow[];
  by_duration: AttributionBucketRow[];
  by_rating: AttributionBucketRow[];
  daily_calendar: DailyCalendarCell[];
  mae_mfe_scatter: MaeMfePoint[];
}

export interface RupeeGreeks {
  net_delta_lots: number;
  delta_rupee_1pct: number;
  gamma_rupee: number;
  theta_daily: number;
  vega_1pct: number;
}

export interface PayoffPoint {
  spot: number;
  t0_pnl: number;
  expiry_pnl: number;
}

export interface FnoStressResponse {
  underlying: string;
  spot_price: number;
  rupee_greeks: RupeeGreeks;
  payoff_curve: PayoffPoint[];
  breakevens: number[];
  max_profit: number;
  max_loss: number;
  spot_shifts: number[];
  iv_shifts: number[];
  stress_grid: number[][];
  available_cash: number;
  blocked_margin: number;
  utilization_pct: number;
}

export interface CryptoSpotHolding {
  symbol_id: number;
  symbol: string;
  qty: number;
  avg_entry: number;
  mark_price: number;
  notional_usd: number;
  upnl_usd: number;
}

export interface CryptoPerpRiskRow {
  symbol_id: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  leverage: number;
  qty: number;
  entry_price: number;
  mark_price: number;
  notional_usd: number;
  liq_price: number;
  dist_to_liq_pct: number;
  est_next_funding_usdt: number;
  upnl_usd: number;
}

export interface CryptoRiskResponse {
  effective_leverage: number;
  margin_ratio_pct: number;
  cumulative_funding_usdt: number;
  price_alpha_pnl_usdt: number;
  btc_equiv_notional: number;
  correlation_warning: string | null;
  spot_holdings: CryptoSpotHolding[];
  perp_positions: CryptoPerpRiskRow[];
}
