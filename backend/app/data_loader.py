from __future__ import annotations

import io
from pathlib import Path
from typing import Any
import httpx
import pandas as pd

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

KNOWN_INSTRUMENTS: dict[str, dict[str, Any]] = {
    "ES": {
        "symbol": "ES",
        "name": "E-mini S&P 500 Futures (CME)",
        "market_type": "futures",
        "point_value": 50.0,
        "tick_size": 0.25,
        "default_commission": 2.5,
        "default_slippage": 0.25,
    },
    "NQ": {
        "symbol": "NQ",
        "name": "E-mini Nasdaq-100 Futures (CME)",
        "market_type": "futures",
        "point_value": 20.0,
        "tick_size": 0.25,
        "default_commission": 2.5,
        "default_slippage": 0.50,
    },
    "GC": {
        "symbol": "GC",
        "name": "Gold Futures (COMEX/CME)",
        "market_type": "futures",
        "point_value": 100.0,
        "tick_size": 0.10,
        "default_commission": 2.5,
        "default_slippage": 0.10,
    },
    "BTCUSDT": {
        "symbol": "BTCUSDT",
        "name": "Bitcoin / USDT (Crypto)",
        "market_type": "crypto",
        "point_value": 1.0,
        "tick_size": 0.10,
        "default_commission": 0.0004,
        "default_slippage": 0.0002,
    },
    "ETHUSDT": {
        "symbol": "ETHUSDT",
        "name": "Ethereum / USDT (Crypto)",
        "market_type": "crypto",
        "point_value": 1.0,
        "tick_size": 0.05,
        "default_commission": 0.0004,
        "default_slippage": 0.0002,
    },
}

RESAMPLE_MAP = {
    "15m": "15min",
    "30m": "30min",
    "1h": "1h",
    "4h": "4h",
    "1d": "1D",
}


def normalize_ohlcv_df(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize arbitrary CSV/Parquet OHLCV column names into standard schema."""
    col_map: dict[str, str] = {}
    for col in df.columns:
        low = str(col).strip().lower()
        if low in {"timestamp", "datetime", "date", "time", "open_time", "dt"} and "timestamp" not in col_map.values():
            col_map[col] = "timestamp"
        elif low in {"open", "o"}:
            col_map[col] = "open"
        elif low in {"high", "h"}:
            col_map[col] = "high"
        elif low in {"low", "l"}:
            col_map[col] = "low"
        elif low in {"close", "c", "adj close", "adj_close"} and "close" not in col_map.values():
            col_map[col] = "close"
        elif low in {"volume", "vol", "v"} and "volume" not in col_map.values():
            col_map[col] = "volume"

    df = df.rename(columns=col_map)
    required = ["timestamp", "open", "high", "low", "close"]
    missing = [c for c in required if c not in df.columns]
    if missing:
        raise ValueError(f"数据文件缺少必要列: {missing}（需要 timestamp/date, open, high, low, close）")

    if "volume" not in df.columns:
        df["volume"] = 0.0

    # Parse timestamp (handle epoch ms, epoch s, or ISO string)
    ts = df["timestamp"]
    if pd.api.types.is_numeric_dtype(ts):
        unit = "ms" if ts.dropna().median() > 1e11 else "s"
        df["timestamp"] = pd.to_datetime(ts, unit=unit, utc=False)
    else:
        df["timestamp"] = pd.to_datetime(ts, utc=False)

    for col in ["open", "high", "low", "close", "volume"]:
        df[col] = pd.to_numeric(df[col], errors="coerce")

    df = df[["timestamp", "open", "high", "low", "close", "volume"]].dropna(subset=["timestamp", "open", "high", "low", "close"])
    df = df.sort_values("timestamp").drop_duplicates(subset=["timestamp"]).reset_index(drop=True)
    return df


def _find_data_file(symbol: str, timeframe: str) -> Path | None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sym = symbol.upper()
    candidates = [
        DATA_DIR / f"{sym}_{timeframe}.parquet",
        DATA_DIR / f"{sym}_{timeframe}.csv",
        DATA_DIR / f"{sym}.parquet",
        DATA_DIR / f"{sym}.csv",
        DATA_DIR / f"{sym}_1h.parquet",
        DATA_DIR / f"{sym}_1h.csv",
    ]
    for path in candidates:
        if path.exists():
            return path
    # Fallback: match any file starting with symbol_
    for path in sorted(DATA_DIR.glob(f"{sym}_*")):
        if path.suffix.lower() in {".csv", ".parquet"}:
            return path
    return None


def load_market_data(
    symbol: str,
    timeframe: str = "1h",
    start_date: str | None = None,
    end_date: str | None = None,
) -> pd.DataFrame:
    path = _find_data_file(symbol, timeframe)
    if path is None:
        raise FileNotFoundError(
            f"未找到 {symbol} 的本地行情数据。请将 {symbol}_1h.csv 放入 backend/data/ 目录或在界面中上传 CSV/Parquet 文件。"
        )

    if path.suffix.lower() == ".parquet":
        raw_df = pd.read_parquet(path)
    else:
        raw_df = pd.read_csv(path)

    df = normalize_ohlcv_df(raw_df)

    # Resample if requested timeframe is coarser than the loaded file
    file_tf = path.stem.split("_")[-1] if "_" in path.stem else "1h"
    if timeframe in RESAMPLE_MAP and timeframe != file_tf:
        df = (
            df.set_index("timestamp")
            .resample(RESAMPLE_MAP[timeframe])
            .agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
            .dropna(subset=["open", "close"])
            .reset_index()
        )

    if start_date:
        df = df[df["timestamp"] >= pd.to_datetime(start_date)]
    if end_date:
        df = df[df["timestamp"] <= pd.to_datetime(end_date)]

    if len(df) < 30:
        raise ValueError(f"筛选后的行情数据仅有 {len(df)} 根 K 线，至少需要 30 根 K 线才能进行回测。")
    return df.reset_index(drop=True)


def list_datasets() -> list[dict[str, Any]]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    datasets: list[dict[str, Any]] = []
    for path in sorted(DATA_DIR.iterdir()):
        if path.suffix.lower() not in {".csv", ".parquet"}:
            continue
        stem = path.stem
        parts = stem.split("_")
        symbol = parts[0].upper()
        timeframe = parts[1] if len(parts) > 1 else "1h"
        try:
            df = pd.read_parquet(path) if path.suffix.lower() == ".parquet" else pd.read_csv(path)
            df = normalize_ohlcv_df(df)
            start_ts = str(df["timestamp"].iloc[0])
            end_ts = str(df["timestamp"].iloc[-1])
            bars = len(df)
        except Exception:
            start_ts, end_ts, bars = "", "", 0

        meta = KNOWN_INSTRUMENTS.get(symbol, {})
        datasets.append({
            "filename": path.name,
            "symbol": symbol,
            "name": meta.get("name", f"{symbol} Custom Data"),
            "market_type": meta.get("market_type", "crypto" if symbol.endswith("USDT") else "futures"),
            "timeframe": timeframe,
            "bars": bars,
            "start": start_ts,
            "end": end_ts,
            "size_kb": round(path.stat().st_size / 1024, 1),
        })
    return datasets


def save_uploaded_dataset(symbol: str, timeframe: str, filename: str, content: bytes) -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sym = symbol.upper().strip()
    ext = Path(filename).suffix.lower()
    if ext == ".parquet":
        df = pd.read_parquet(io.BytesIO(content))
    elif ext == ".csv":
        df = pd.read_csv(io.BytesIO(content))
    else:
        raise ValueError("仅支持 .csv 或 .parquet 格式的行情文件。")

    df = normalize_ohlcv_df(df)
    target = DATA_DIR / f"{sym}_{timeframe}.csv"
    df.to_csv(target, index=False)
    return {
        "filename": target.name,
        "symbol": sym,
        "timeframe": timeframe,
        "bars": len(df),
        "start": str(df["timestamp"].iloc[0]),
        "end": str(df["timestamp"].iloc[-1]),
    }


async def sync_binance_klines(symbol: str, timeframe: str = "1h", limit: int = 1000) -> dict[str, Any]:
    """Fetch public OHLCV klines from Binance REST API for crypto symbols."""
    sym = symbol.upper().strip()
    interval = timeframe if timeframe in {"15m", "30m", "1h", "4h", "1d"} else "1h"
    url = "https://api.binance.com/api/v3/klines"
    params = {"symbol": sym, "interval": interval, "limit": min(limit, 1000)}
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url, params=params)
        resp.raise_for_status()
        rows = resp.json()

    if not rows:
        raise ValueError(f"Binance 未返回 {sym} 的 K 线数据。")

    df = pd.DataFrame(
        [
            {
                "timestamp": pd.to_datetime(int(r[0]), unit="ms"),
                "open": float(r[1]),
                "high": float(r[2]),
                "low": float(r[3]),
                "close": float(r[4]),
                "volume": float(r[5]),
            }
            for r in rows
        ]
    )
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    target = DATA_DIR / f"{sym}_{interval}.csv"
    df.to_csv(target, index=False)
    return {
        "filename": target.name,
        "symbol": sym,
        "timeframe": interval,
        "bars": len(df),
        "start": str(df["timestamp"].iloc[0]),
        "end": str(df["timestamp"].iloc[-1]),
    }
