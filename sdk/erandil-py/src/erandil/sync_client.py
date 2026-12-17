from __future__ import annotations

import asyncio
from typing import Any
from .client import AsyncErandilClient
from .models import Bar, CoachSnapshot, OrderPreview, OrderResponse, Position


class ErandilClient:
    """Synchronous wrapper around `AsyncErandilClient` for Jupyter Notebooks and scripts."""

    def __init__(self, api_key: str, base_url: str = "http://localhost:8080") -> None:
        self._async = AsyncErandilClient(api_key=api_key, base_url=base_url)

    def _run(self, coro: Any) -> Any:
        return asyncio.run(coro)

    def place_order(self, *args: Any, **kwargs: Any) -> OrderResponse:
        return self._run(self._async.place_order(*args, **kwargs))

    def preview_order(self, *args: Any, **kwargs: Any) -> OrderPreview:
        return self._run(self._async.preview_order(*args, **kwargs))

    def get_positions(self, account_id: str | None = None) -> list[Position]:
        return self._run(self._async.get_positions(account_id))

    def get_ohlcv(self, symbol_id: int, tf: str = "1m", limit: int = 500) -> list[Bar]:
        return self._run(self._async.get_ohlcv(symbol_id, tf, limit))

    def get_coach_snapshot(self, segment: str, days: int = 30) -> CoachSnapshot:
        return self._run(self._async.get_coach_snapshot(segment, days))
