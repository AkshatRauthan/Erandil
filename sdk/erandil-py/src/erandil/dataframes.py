from __future__ import annotations

from typing import Any
from .models import Bar


def ohlcv_to_pandas(bars: list[Bar]) -> Any:
    import pandas as pd

    rows = [b.model_dump() for b in bars]
    df = pd.DataFrame(rows)
    if not df.empty and "time" in df.columns:
        df["time"] = pd.to_datetime(df["time"], utc=True)
    return df


def ohlcv_to_polars(bars: list[Bar]) -> Any:
    import polars as pl

    rows = [b.model_dump() for b in bars]
    return pl.DataFrame(rows)
