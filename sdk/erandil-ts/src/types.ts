export type Segment = 'EQUITY_IN' | 'EQUITY_US' | 'FNO_IN' | 'CRYPTO';
export type Side = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'SL' | 'SL_M' | 'TRAILING_SL';
export type ProductType = 'CNC' | 'MIS' | 'NRML' | 'SPOT' | 'PERP';

export interface PlaceOrderRequest {
  account_id: string;
  symbol_id: number;
  side: Side;
  order_type: OrderType;
  product_type: ProductType;
  qty: string;
  limit_price?: string;
}

export interface OrderResponse {
  id: string;
  symbol_id: number;
  side: Side;
  order_type: OrderType;
  qty: string;
  status: string;
  avg_fill_price?: string | null;
}

export interface OrderPreview {
  vwap_fill_price: string;
  total_slippage_bps: number;
  spread_cost_bps: number;
  market_impact_bps: number;
  total_fees: string;
}

export interface RmsStatus {
  segment: string;
  is_locked: boolean;
  reason: string | null;
  unlocks_at: string | null;
  consecutive_losses: number;
}
