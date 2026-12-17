from datetime import datetime, timezone
from erandil.models import Bar
from erandil.strategy import Strategy, StrategyContext


class MomentumStrategy(Strategy):
    async def on_bar(self, bar: Bar, ctx: StrategyContext) -> None:
        if bar.close > bar.open and ctx.position_qty == 0:
            await ctx.buy_market(10)
        elif bar.close < bar.open and ctx.position_qty > 0:
            await ctx.sell_market(10)


def test_strategy_backtest_parity():
    t0 = datetime(2026, 12, 17, 9, 15, tzinfo=timezone.utc)
    bars = [
        Bar(time=t0, symbol="NIFTY", open=100, high=105, low=99, close=104),
        Bar(time=t0, symbol="NIFTY", open=104, high=112, low=103, close=110),
        Bar(time=t0, symbol="NIFTY", open=110, high=111, low=106, close=107),
    ]
    strat = MomentumStrategy(segment="EQUITY_IN", symbols=["NIFTY"])
    res = strat.run_backtest(bars, initial_capital=100_000.0)
    assert res.total_trades == 2
    assert res.net_pnl == 30.0  # bought 10 @ 104, sold 10 @ 107
    assert len(res.equity_curve) == 3
