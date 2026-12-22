export type SubSegment = 'EQUITY_IN' | 'EQUITY_US' | 'FNO_IN' | 'CRYPTO';
export type ReportingBasis = 'NORMALIZED' | 'INR' | 'USD';

export interface ProfileIdentity {
  user_id: string;
  email: string;
  handle: string | null;
  display_name: string | null;
  bio: string | null;
  visible_segments: string[];
  totp_enabled: boolean;
  timezone_mode: string;
  timezone_override: string;
  reporting_currency: 'INR' | 'USD';
  created_at: string;
}

export interface AccountSummaryItem {
  id: string;
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  currency: 'INR' | 'USD' | 'USDT';
  initial_capital: number;
  available_cash: number;
  blocked_margin: number;
  equity: number;
  return_pct: number;
  closed_trades: number;
  realized_pnl: number;
  updated_at: string;
}

export interface CurrencyFootprintCard {
  currency: 'INR' | 'USD' | 'USDT';
  initial_capital: number;
  equity: number;
  available_cash: number;
  blocked_margin: number;
  realized_pnl: number;
  return_pct: number;
  closed_trades: number;
  account_ids: string[];
}

export interface IndexedCurvePoint {
  date: string;
  equity_in: number;
  fno_in: number;
  equity_us: number;
  crypto: number;
  composite: number;
}

export interface SegmentBehavioralRow {
  segment: SubSegment;
  trades: number;
  win_rate: number;
  avg_r: number;
  avg_rating: number;
  mistake_rate: number;
  review_coverage: number;
  return_pct: number;
}

export interface RecentCrossSegmentTrade {
  trade_id: string;
  account_id: string;
  sub_segment: SubSegment;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  currency: 'INR' | 'USD' | 'USDT';
  symbol: string;
  direction: 'LONG' | 'SHORT';
  native_net_pnl: number;
  return_pct: number;
  r_multiple: number | null;
  execution_rating: number | null;
  setup_tags: string[];
  emotion_tags: string[];
  closed_at: string;
}

export interface ProfileOverviewResponse {
  identity: ProfileIdentity;
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  range: string;
  reporting_currency: 'INR' | 'USD';
  fx_rate_usdinr: number;
  fx_is_indicative: boolean;
  combined_nav_estimate: number;
  combined_initial_estimate: number;
  combined_return_pct: number;
  global_discipline_score: number;
  cross_segment_win_rate: number;
  avg_execution_rating: number;
  active_streak_days: number;
  active_challenges_count: number;
  currency_cards: CurrencyFootprintCard[];
  all_accounts: AccountSummaryItem[];
  indexed_curve: IndexedCurvePoint[];
  segment_health: SegmentBehavioralRow[];
  recent_trades: RecentCrossSegmentTrade[];
}

export interface IntegratedCurrencyDayPnl {
  currency: 'INR' | 'USD' | 'USDT';
  net_pnl: number;
  return_pct: number;
}

export interface IntegratedSegmentDayInfo {
  sub_segment: SubSegment;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  currency: 'INR' | 'USD' | 'USDT';
  net_pnl: number;
  return_pct: number;
  trade_count: number;
  has_pre_notes: boolean;
  has_post_notes: boolean;
}

export interface IntegratedCalendarDay {
  date: string;
  trade_count: number;
  win_count: number;
  win_rate: number;
  total_r: number;
  composite_return_pct: number;
  est_base_pnl: number;
  by_currency: IntegratedCurrencyDayPnl[];
  segments_traded: IntegratedSegmentDayInfo[];
  has_any_notes: boolean;
}

export interface IntegratedCalendarResponse {
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  month: string;
  timezone: string;
  reporting_currency: 'INR' | 'USD';
  fx_rate_usdinr: number;
  winning_days: number;
  losing_days: number;
  current_streak: number;
  total_trades: number;
  top_mistakes: Array<[string, number, number]>;
  days: IntegratedCalendarDay[];
}

export interface IntegratedDayTrade {
  trade_id: string;
  account_id: string;
  sub_segment: SubSegment;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  currency: 'INR' | 'USD' | 'USDT';
  symbol: string;
  direction: 'LONG' | 'SHORT';
  qty: string;
  entry_price: string;
  exit_price: string;
  native_net_pnl: number;
  return_pct: number;
  r_multiple: number | null;
  execution_rating: number | null;
  setup_tags: string[];
  emotion_tags: string[];
  opened_at: string;
  closed_at: string;
  segment_session_date: string;
}

export interface IntegratedIntradayPoint {
  time: string;
  cumulative_return_pct: number;
  cumulative_r: number;
  symbol: string;
  sub_segment: SubSegment;
}

export interface IntegratedDayResponse {
  mode: 'LIVE_PAPER' | 'REPLAY_SANDBOX';
  date: string;
  timezone: string;
  reporting_currency: 'INR' | 'USD';
  fx_rate_usdinr: number;
  total_trades: number;
  win_rate: number;
  total_r: number;
  avg_rating: number;
  by_currency: IntegratedCurrencyDayPnl[];
  intraday_curve: IntegratedIntradayPoint[];
  trades: IntegratedDayTrade[];
  sessions: import('./dailyJournal').DailySessionRecord[];
  linked_reports: import('./dailyJournal').LinkedCoachingReportSummary[];
}

export const SUB_SEGMENT_META: Record<
  SubSegment,
  { label: string; short: string; color: string; parent: 'EQUITY' | 'FNO' | 'CRYPTO' }
> = {
  EQUITY_IN: { label: 'Equity IN', short: 'EQ-IN', color: '#3B82F6', parent: 'EQUITY' },
  FNO_IN: { label: 'F&O IN', short: 'FNO', color: '#F59E0B', parent: 'FNO' },
  EQUITY_US: { label: 'Equity US', short: 'EQ-US', color: '#22D3EE', parent: 'EQUITY' },
  CRYPTO: { label: 'Crypto', short: 'CR', color: '#089981', parent: 'CRYPTO' },
};
