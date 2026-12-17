from __future__ import annotations

import asyncio
import uuid
from typing import Any
import httpx

from .models import Bar, CoachSnapshot, OrderPreview, OrderResponse, Position


class AsyncErandilClient:
    def __init__(
        self,
        api_key: str,
        base_url: str = "http://localhost:8080",
        max_retries: int = 3,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.max_retries = max_retries
        self._client = httpx.AsyncClient(
            base_url=self.base_url,
            headers={"X-Api-Key": self.api_key},
            timeout=15.0,
            transport=transport,
        )

    async def __aenter__(self) -> AsyncErandilClient:
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.close()

    async def close(self) -> None:
        await self._client.aclose()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> httpx.Response:
        headers: dict[str, str] = {}
        if method.upper() in {"POST", "PATCH", "PUT"}:
            headers["X-Idempotency-Key"] = idempotency_key or str(uuid.uuid4())

        for attempt in range(self.max_retries + 1):
            resp = await self._client.request(
                method,
                path,
                json=json_body,
                params=params,
                headers=headers,
            )
            if resp.status_code == 429 and attempt < self.max_retries:
                retry_after = float(resp.headers.get("Retry-After", "1"))
                await asyncio.sleep(max(0.05, retry_after))
                continue
            resp.raise_for_status()
            return resp
        raise RuntimeError("unreachable")

    async def place_order(
        self,
        account_id: str,
        symbol_id: int,
        side: str,
        qty: float,
        order_type: str = "MARKET",
        product_type: str = "MIS",
        limit_price: float | None = None,
        idempotency_key: str | None = None,
    ) -> OrderResponse:
        payload: dict[str, Any] = {
            "account_id": account_id,
            "symbol_id": symbol_id,
            "side": side.upper(),
            "order_type": order_type.upper(),
            "product_type": product_type.upper(),
            "qty": str(qty),
        }
        if limit_price is not None:
            payload["limit_price"] = str(limit_price)
        resp = await self._request(
            "POST",
            "/api/v1/orders",
            json_body=payload,
            idempotency_key=idempotency_key,
        )
        return OrderResponse.model_validate(resp.json())

    async def preview_order(
        self,
        symbol_id: int,
        side: str,
        qty: float,
        product_type: str = "MIS",
        limit_price: float | None = None,
    ) -> OrderPreview:
        payload: dict[str, Any] = {
            "symbol_id": symbol_id,
            "side": side.upper(),
            "qty": str(qty),
            "product_type": product_type.upper(),
        }
        if limit_price is not None:
            payload["limit_price"] = str(limit_price)
        resp = await self._request("POST", "/api/v1/orders/preview", json_body=payload)
        return OrderPreview.model_validate(resp.json())

    async def get_positions(self, account_id: str | None = None) -> list[Position]:
        params = {"account_id": account_id} if account_id else None
        resp = await self._request("GET", "/api/v1/positions", params=params)
        return [Position.model_validate(p) for p in resp.json()]

    async def get_ohlcv(
        self, symbol_id: int, tf: str = "1m", limit: int = 500
    ) -> list[Bar]:
        resp = await self._request(
            "GET",
            "/api/v1/candles",
            params={"symbol_id": symbol_id, "tf": tf, "limit": limit},
        )
        return [Bar.model_validate(b) for b in resp.json()]

    async def get_coach_snapshot(self, segment: str, days: int = 30) -> CoachSnapshot:
        resp = await self._request(
            "GET",
            "/api/v1/analytics/coach-snapshot",
            params={"segment": segment, "days": days},
        )
        return CoachSnapshot.model_validate(resp.json())
