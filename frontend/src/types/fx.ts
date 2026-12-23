export type BaselineCurrency = 'INR' | 'USD' | 'EUR' | 'GBP' | 'AED' | 'SGD' | 'JPY';
export type FxUsdtMode = 'LIVE_PEG' | 'PARITY';
export type FxHedgeMode = 'UNHEDGED' | 'HEDGED_SIM';

export const BASELINE_CURRENCIES: Array<{
  code: BaselineCurrency;
  symbol: string;
  label: string;
}> = [
  { code: 'INR', symbol: '₹', label: 'INR · Indian Rupee (₹)' },
  { code: 'USD', symbol: '$', label: 'USD · US Dollar ($)' },
  { code: 'EUR', symbol: '€', label: 'EUR · Euro (€)' },
  { code: 'GBP', symbol: '£', label: 'GBP · British Pound (£)' },
  { code: 'AED', symbol: 'د.إ', label: 'AED · UAE Dirham (د.إ)' },
  { code: 'SGD', symbol: 'S$', label: 'SGD · Singapore Dollar (S$)' },
  { code: 'JPY', symbol: '¥', label: 'JPY · Japanese Yen (¥)' },
];

export function fxSymbol(code: string): string {
  return BASELINE_CURRENCIES.find((c) => c.code === code)?.symbol ?? `${code} `;
}

export function formatBaselineMoney(value: number, code: string, digits = 0): string {
  const sym = fxSymbol(code);
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  return `${sign}${sym}${abs.toLocaleString(code === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export interface FxRateItem {
  currency: string;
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
