import type { JournalTrade } from './workspaces';

export interface DailyScores {
  discipline?: number;
  risk_management?: number;
  execution?: number;
  emotional_control?: number;
}

export interface DailySessionRecord {
  id: string | null;
  account_id: string;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  session_date: string;
  market_tz: string;
  pre_market_notes: string;
  post_market_notes: string;
  rules_for_tomorrow: string[];
  scores_json: DailyScores;
  linked_report_id: string | null;
  version: number;
  updated_at: string | null;
}

export interface CalendarDaySummary {
  date: string;
  net_pnl: number;
  trades: number;
  wins: number;
  win_rate: number;
  has_pre_notes: boolean;
  has_post_notes: boolean;
  is_no_trade_day: boolean;
  avg_score: number | null;
}

export interface CalendarSummary {
  winning_days: number;
  losing_days: number;
  flat_days: number;
  current_streak: number;
  best_win_streak: number;
  month_net_pnl: number;
  total_trades: number;
  logged_days: number;
}

export interface JournalCalendarResponse {
  month: string;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  timezone: string;
  summary: CalendarSummary;
  days: CalendarDaySummary[];
}

export interface DailyKpis {
  net_pnl: number;
  total_trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  profit_factor: number;
  avg_win: number;
  avg_loss: number;
}

export interface IntradayPnlPoint {
  time: string;
  cumulative_pnl: number;
  trade_pnl: number;
  symbol: string;
}

export interface DayTradeItem extends JournalTrade {
  is_overnight_open: boolean;
}

export interface LinkedCoachingReportSummary {
  report_id: string;
  report_type: string;
  segment: string;
  period_start: string;
  markdown_body: string;
  action_items: unknown;
  created_at: string;
}

export interface JournalDayResponse {
  session_date: string;
  segment: 'EQUITY' | 'FNO' | 'CRYPTO';
  timezone: string;
  session: DailySessionRecord;
  kpis: DailyKpis;
  intraday_curve: IntradayPnlPoint[];
  trades: DayTradeItem[];
  linked_report: LinkedCoachingReportSummary | null;
}

export interface TimelineLeg {
  fill_id: string;
  order_id: string;
  executed_at: string;
  side: string;
  leg_type: 'ENTRY' | 'ADD' | 'PARTIAL_EXIT' | 'EXIT';
  qty: string;
  price: string;
  fee: string;
  running_net_qty: string;
  running_avg_price: string;
  leg_realized_pnl: string;
  cumulative_realized_pnl: string;
}

export interface TradeTimelineResponse {
  trade_id: string;
  symbol_id: number;
  total_fees: string;
  total_realized_pnl: string;
  legs: TimelineLeg[];
}

export interface VersionConflictError {
  error: 'VERSION_CONFLICT';
  server_session: DailySessionRecord;
}
