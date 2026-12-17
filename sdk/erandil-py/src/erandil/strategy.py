from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from .client import AsyncErandilClient
from .models import Bar, Fill


@dataclass
class BacktestResult:
    initial_capital: float
    final_equity: float
    total_trades: int
    net_pnl: float
    equity_curve: list[float] = field(default_factory=list)


class StrategyContext:
    def __init__(self, initial_capital: float = 100_000.0) -> None:
        self.cash = initial_capital
        self.position_qty = 0.0
        self.avg_entry = 0.0
        self.total_trades = 0
        self.last_price = 0.0

    async def buy_market(self, qty: float) -> None:
        self._apply_fill(qty, self.last_price)

    async def sell_market(self, qty: float) -> None:
        self._apply_fill(-qty, self.last_price)

    def _apply_fill(self, signed_qty: float, price: float) -> None:
        if signed_qty == 0 or price <= 0:
            return
        self.total_trades += 1
        self.cash -= signed_qty * price
        new_qty = self.position_qty + signed_qty
        if self.position_qty == 0 or (self.position_qty > 0) == (signed_qty > 0):
            total_cost = self.position_qty * self.avg_entry + signed_qty * price
            self.avg_entry = total_cost / new_qty if new_qty != 0 else 0.0
        self.position_qty = new_qty

    def mark_to_market(self, price: float) -> float:
        return self.cash + self.position_qty * price


class Strategy(ABC):
    """Backtest-to-Live parity Strategy base class."""

    def __init__(self, segment: str, symbols: list[str]) -> None:
        self.segment = segment
        self.symbols = symbols

    @abstractmethod
    async def on_bar(self, bar: Bar, ctx: StrategyContext) -> None: ...

    async def on_fill(self, fill: Fill, ctx: StrategyContext) -> None:
        return None

    async def run_live(self, client: AsyncErandilClient) -> None:
        raise NotImplementedError("Attach to ErandilStream in production runner")

    def run_backtest(
        self, bars: list[Bar], initial_capital: float = 100_000.0
    ) -> BacktestResult:
        ctx = StrategyContext(initial_capital=initial_capital)
        curve: list[float] = []

        async def _exec() -> None:
            for bar in bars:
                ctx.last_price = bar.close
                await self.on_bar(bar, ctx)
                curve.append(ctx.mark_to_market(bar.close))

        asyncio.run(_exec())
        final_eq = curve[-1] if curve else initial_capital
        return BacktestResult(
            initial_capital=initial_capital,
            final_equity=final_eq,
            total_trades=ctx.total_trades,
            net_pnl=final_eq - initial_capital,
            equity_curve=curve,
        )
