import asyncio
import httpx
from erandil.client import AsyncErandilClient


def test_idempotency_and_429_retry():
    calls = {"count": 0, "idem_keys": []}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        calls["idem_keys"].append(request.headers.get("X-Idempotency-Key"))
        if calls["count"] == 1:
            return httpx.Response(429, headers={"Retry-After": "0.05"})
        return httpx.Response(
            201,
            json={
                "id": "ord-1",
                "symbol_id": 1,
                "side": "BUY",
                "order_type": "MARKET",
                "qty": "10",
                "status": "OPEN",
            },
        )

    async def _run():
        transport = httpx.MockTransport(handler)
        async with AsyncErandilClient(api_key="ek_test", transport=transport) as client:
            ord_res = await client.place_order(
                account_id="acc-1", symbol_id=1, side="BUY", qty=10
            )
            assert ord_res.id == "ord-1"
            assert calls["count"] == 2
            assert calls["idem_keys"][0] is not None
            assert calls["idem_keys"][0] == calls["idem_keys"][1]

    asyncio.run(_run())
