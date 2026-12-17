export interface EquitySessionInfo {
  region: 'IN' | 'US';
  status: 'LIVE' | 'PRE_OPEN' | 'CLOSED';
  label: string;
  clock_local: string;
  cross_region_label: string;
  cross_region_chg_pct: number;
}

export interface SectorTile {
  sector: string;
  avg_chg_pct: number;
  adv: number;
  dec: number;
  count: number;
}

export interface IndexContributor {
  symbol_id: number;
  symbol: string;
  chg_pct: number;
  points_contrib: number;
}

export interface EquityScannerRow {
  symbol_id: number;
  symbol: string;
  exchange: string;
  sector: string;
  ltp: number;
  chg_pct: number;
  rvol: number;
  gap_pct: number;
  gap_status: 'Holding' | 'Filling' | 'Filled' | 'Flat';
  range_52w_pct: number;
  dist_52w_high_pct: number;
  high_52w: number;
  low_52w: number;
  above_ema20: boolean;
}

export interface EquityOverviewResponse {
  session: EquitySessionInfo;
  adv: number;
  dec: number;
  flat: number;
  ad_ratio: number;
  above_ema20_pct: number;
  session_turnover: number;
  median_rvol: number;
  gap_ups_count: number;
  gap_downs_count: number;
  sectors: SectorTile[];
  contributors: IndexContributor[];
  scanners: EquityScannerRow[];
}

export interface TermStructurePoint {
  label: string;
  symbol: string;
  ltp: number;
  basis_pts: number;
  basis_bps: number;
  annualized_carry_pct: number;
  oi: number;
  backwardation: boolean;
}

export interface FnoBuildupRow {
  symbol_id: number;
  symbol: string;
  ltp: number;
  chg_pct: number;
  oi: number;
  oi_delta_pct: number;
  quadrant: 'LONG_BUILDUP' | 'SHORT_BUILDUP' | 'SHORT_COVERING' | 'LONG_UNWINDING';
}

export interface FnoCockpitResponse {
  underlying: string;
  spot_key: string;
  spot_price: number;
  expiries: string[];
  active_expiry: string;
  dte: number;
  india_vix: number;
  pcr_total: number;
  pcr_delta_oi: number;
  max_pain_strike: number;
  max_ce_oi_strike: number;
  max_pe_oi_strike: number;
  atm_strike: number;
  atm_straddle: number;
  expected_move_pct: number;
  expected_low: number;
  expected_high: number;
  atm_iv: number;
  iv_rank: number;
  iv_percentile: number;
  rollover_pct: number;
  term_structure: TermStructurePoint[];
  buildups: FnoBuildupRow[];
}

export interface FundingRadarRow {
  symbol: string;
  mark_price: number;
  funding_8h_pct: number;
  annualized_carry_pct: number;
  next_funding_ms: number;
}

export interface SpotPerpBasisRow {
  base: string;
  spot_symbol_id: number;
  perp_symbol_id: number;
  spot_price: number;
  perp_price: number;
  basis_bps: number;
  regime: 'Contango' | 'Backwardation';
}

export interface CryptoVolatilityRow {
  symbol_id: number;
  symbol: string;
  ltp: number;
  atr_pct_1h: number;
  range_24h_pct: number;
  quote_vol_usd: number;
}

export interface CorrelationCell {
  a: string;
  b: string;
  r: number;
}

export interface CryptoDerivativesResponse {
  funding_countdown_secs: number;
  spot_quote_vol_usd: number;
  perp_quote_vol_usd: number;
  total_perp_oi_usd: number;
  oi_weighted_funding_8h_pct: number;
  alts_beating_btc_pct: number;
  funding_radar: FundingRadarRow[];
  basis_pairs: SpotPerpBasisRow[];
  volatility_movers: CryptoVolatilityRow[];
  correlation_symbols: string[];
  correlations: CorrelationCell[];
}
