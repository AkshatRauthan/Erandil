from __future__ import annotations

from datetime import datetime
from typing import Any
from pydantic import BaseModel


class Bar(BaseModel):
    time: datetime
    symbol: str
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


class OrderResponse(BaseModel):
    id: str
    symbol_id: int
    side: str
    order_type: str
    qty: str
    status: str
    avg_fill_price: str | None = None


class OrderPreview(BaseModel):
    vwap_fill_price: str
    total_slippage_bps: float
    spread_cost_bps: float
    market_impact_bps: float
    total_fees: str


class Position(BaseModel):
    account_id: str
    symbol_id: int
    product_type: str
    net_qty: str
    avg_entry_price: str
    realized_pnl: str


class Fill(BaseModel):
    id: str
    order_id: str
    side: str
    qty: float
    price: float
    executed_at: datetime


class CoachSnapshot(BaseModel):
    segment: str
    total_trades: int
    net_pnl: str
    profit_factor: float
    cost_of_mistakes: dict[str, Any]
