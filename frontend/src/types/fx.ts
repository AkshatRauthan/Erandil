export type BaselineCurrency = string;
export type FxUsdtMode = 'LIVE_PEG' | 'PARITY';
export type FxHedgeMode = 'UNHEDGED' | 'HEDGED_SIM';

export function formatBaselineMoney(value: number, code: string, digits = 0): string {
  const safeCode = code === 'USDT' ? 'USD' : code;
  try {
    return new Intl.NumberFormat(code === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: safeCode,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    const abs = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    return `${sign}${code} ${abs.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })}`;
  }
}

export interface FxRateItem {
  currency: string;
  name: string;
  rate_per_usd: number;
  source: string;
  is_stale: boolean;
  updated_at: string;
}

export interface FxRatesResponse {
  base: string;
  market_status: 'LIVE' | 'WEEKEND_CARRY';
  as_of: string;
  rates: FxRateItem[];
}

export interface CurrencyFxBreakdown {
  currency: string;
  native_equity: number;
  native_initial: number;
  live_fx_to_baseline: number;
  start_fx_to_baseline: number;
  home_equity_now: number;
  asset_pnl_home: number;
  principal_fx_home: number;
  cross_term_home: number;
  idle_cash_fx_home: number;
  net_home_pnl: number;
  is_foreign: boolean;
  is_stale: boolean;
}

export interface FxAttributionResponse {
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  baseline_currency: BaselineCurrency;
  usdt_mode: FxUsdtMode;
  market_status: 'LIVE' | 'WEEKEND_CARRY';
  lookback_days: number;
  total_nav_home: number;
  total_initial_home: number;
  asset_pnl_home: number;
  principal_fx_home: number;
  cross_term_home: number;
  idle_cash_fx_home: number;
  net_home_pnl: number;
  asset_return_pct: number;
  fx_return_pct: number;
  cross_term_pct: number;
  idle_cash_fx_pct: number;
  net_home_return_pct: number;
  net_foreign_exposure_home: number;
  foreign_nav_share_pct: number;
  fx_sensitivity_1pct_home: number;
  usdt_usd_peg: number;
  insight: string;
  currencies: CurrencyFxBreakdown[];
}

export interface CrossMatrixCell {
  base: string;
  quote: string;
  spot: number;
  prev_spot: number;
  change_pct: number;
}

export interface UsdtPegInfo {
  usdt_to_usd: number;
  basis_bps: number;
  min_30d: number;
  max_30d: number;
  mode: string;
}

export interface StrengthPoint {
  ts: number;
  index: number;
  spot_vs_baseline: number;
}

export interface CurrencyStrengthSeries {
  currency: string;
  latest_index: number;
  points: StrengthPoint[];
}

export interface AccountExposureItem {
  account_id: string;
  label: string;
  currency: string;
  native_equity: number;
  spot_to_baseline: number;
  baseline_equity: number;
  is_foreign: boolean;
}

export interface FxMacroResponse {
  baseline: string;
  horizon: string;
  fx_market_status: 'LIVE' | 'WEEKEND_CARRY';
  as_of: string;
  currencies: string[];
  matrix: CrossMatrixCell[];
  usdt_peg: UsdtPegInfo;
  strength_series: CurrencyStrengthSeries[];
  account_exposures: AccountExposureItem[];
}
