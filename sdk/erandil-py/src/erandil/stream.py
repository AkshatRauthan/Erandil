from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import Any
import websockets


class ErandilStream:
    def __init__(
        self,
        api_key: str,
        ws_url: str = "ws://localhost:8080/ws/v1/stream",
        reconnect_delay_s: float = 1.0,
    ) -> None:
        self.api_key = api_key
        self.ws_url = ws_url
        self.reconnect_delay_s = reconnect_delay_s
        self._subscriptions: list[dict[str, Any]] = []
        self._stopped = False

    def subscribe(self, channels: list[dict[str, Any]]) -> None:
        self._subscriptions.extend(channels)

    def stop(self) -> None:
        self._stopped = True

    async def listen(self, on_message: Callable[[dict[str, Any]], Awaitable[None]]) -> None:
        delay = self.reconnect_delay_s
        while not self._stopped:
            try:
                async with websockets.connect(
                    f"{self.ws_url}?api_key={self.api_key}",
                    ping_interval=20,
                    ping_timeout=20,
                ) as ws:
                    delay = self.reconnect_delay_s
                    if self._subscriptions:
                        await ws.send(
                            json.dumps({"op": "subscribe", "channels": self._subscriptions})
                        )
                    async for raw in ws:
                        if self._stopped:
                            break
                        data = json.loads(raw)
                        await on_message(data)
            except Exception:
                if self._stopped:
                    break
                await asyncio.sleep(delay)
                delay = min(delay * 2.0, 30.0)
