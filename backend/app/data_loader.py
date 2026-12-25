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
    "VIX": {
        "symbol": "VIX",
        "name": "CBOE Volatility Index (VIX / 恐慌指数)",
        "market_type": "futures",
        "point_value": 1000.0,
        "tick_size": 0.05,
        "default_commission": 2.25,
        "default_slippage": 0.05,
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
    "1s": "1s",
    "5s": "5s",
    "15s": "15s",
    "30s": "30s",
    "1m": "1min",
    "3m": "3min",
    "5m": "5min",
    "15m": "15min",
    "30m": "30min",
    "1h": "1h",
    "4h": "4h",
    "1d": "1D",
}

TF_SECONDS = {
    "1s": 1,
    "5s": 5,
    "15s": 15,
    "30s": 30,
    "1m": 60,
    "3m": 180,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
}

BINANCE_INTERVALS = {"1s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"}


import re

L2_BID_PX_RE = re.compile(r"^(?:bid_px_(\d+)|bid_price_?(\d+)|bid(\d+)|b_px_(\d+))$")
L2_ASK_PX_RE = re.compile(r"^(?:ask_px_(\d+)|ask_price_?(\d+)|ask(\d+)|a_px_(\d+))$")
L2_BID_SZ_RE = re.compile(r"^(?:bid_sz_(\d+)|bid_size_?(\d+)|bid_qty_?(\d+)|bid_vol_?(\d+)|b_sz_(\d+))$")
L2_ASK_SZ_RE = re.compile(r"^(?:ask_sz_(\d+)|ask_size_?(\d+)|ask_qty_?(\d+)|ask_vol_?(\d+)|a_sz_(\d+))$")
L2_EXTRA_NAMES = {
    "spread", "mid", "mid_price", "microprice", "ofi", "obi", "imbalance",
    "order_imbalance", "book_imbalance", "delta", "cvd", "buy_vol", "sell_vol",
    "buy_volume", "sell_volume", "bid_depth", "ask_depth", "vwap",
}
L2_SUM_AGG_NAMES = {"ofi", "delta", "buy_vol", "sell_vol", "buy_volume", "sell_volume"}


def detect_l2_schema(columns: list[str]) -> dict[str, Any]:
    """Detect Level 2 orderbook depth columns & microstructure columns from any schema."""
    bid_px: list[tuple[int, str]] = []
    ask_px: list[tuple[int, str]] = []
    bid_sz: list[tuple[int, str]] = []
    ask_sz: list[tuple[int, str]] = []
    extra: list[str] = []

    core = {"timestamp", "open", "high", "low", "close", "volume"}
    for col in columns:
        low = str(col).strip().lower()
        if low in core:
            continue
        m = L2_BID_PX_RE.match(low)
        if m:
            idx = int(next(g for g in m.groups() if g is not None))
            bid_px.append((idx, col))
            continue
        m = L2_ASK_PX_RE.match(low)
        if m:
            idx = int(next(g for g in m.groups() if g is not None))
            ask_px.append((idx, col))
            continue
        m = L2_BID_SZ_RE.match(low)
        if m:
            idx = int(next(g for g in m.groups() if g is not None))
            bid_sz.append((idx, col))
            continue
        m = L2_ASK_SZ_RE.match(low)
        if m:
            idx = int(next(g for g in m.groups() if g is not None))
            ask_sz.append((idx, col))
            continue
        if (
            low in L2_EXTRA_NAMES
            or low.startswith(("bid_", "ask_", "ofi", "obi", "l2_", "mbp_"))
        ):
            extra.append(col)

    bid_px.sort(key=lambda x: x[0])
    ask_px.sort(key=lambda x: x[0])
    bid_sz.sort(key=lambda x: x[0])
    ask_sz.sort(key=lambda x: x[0])

    depth = max(len(bid_px), len(ask_px), len(bid_sz), len(ask_sz))
    all_l2 = [c for _, c in bid_px + ask_px + bid_sz + ask_sz] + extra
    return {
        "is_l2": depth > 0 or len(extra) > 0,
        "depth_levels": depth,
        "bid_px_cols": [c for _, c in bid_px],
        "ask_px_cols": [c for _, c in ask_px],
        "bid_sz_cols": [c for _, c in bid_sz],
        "ask_sz_cols": [c for _, c in ask_sz],
        "extra_cols": extra,
        "all_l2_cols": all_l2,
    }


def normalize_ohlcv_df(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize arbitrary CSV/Parquet OHLCV + Level 2 orderbook columns into standard schema."""
    col_map: dict[str, str] = {}
    for col in df.columns:
        low = str(col).strip().lower()
        if low in {"timestamp", "datetime", "date", "time", "open_time", "dt", "ts_event", "ts_recv"} and "timestamp" not in col_map.values():
            col_map[col] = "timestamp"
        elif low in {"open", "o"} and "open" not in col_map.values():
            col_map[col] = "open"
        elif low in {"high", "h"} and "high" not in col_map.values():
            col_map[col] = "high"
        elif low in {"low", "l"} and "low" not in col_map.values():
            col_map[col] = "low"
        elif low in {"close", "c", "adj close", "adj_close", "price", "last"} and "close" not in col_map.values():
            col_map[col] = "close"
        elif low in {"volume", "vol", "v", "size"} and "volume" not in col_map.values():
            col_map[col] = "volume"

    df = df.rename(columns=col_map)
    if "timestamp" not in df.columns:
        raise ValueError("数据文件缺少时间列（需要 timestamp / datetime / date / ts_event）")

    l2 = detect_l2_schema(list(df.columns))

    # Pure Level 2 file without OHLC: synthesize mid-price from best bid/ask
    if any(c not in df.columns for c in ("open", "high", "low", "close")):
        if l2["bid_px_cols"] and l2["ask_px_cols"]:
            b0 = pd.to_numeric(df[l2["bid_px_cols"][0]], errors="coerce")
            a0 = pd.to_numeric(df[l2["ask_px_cols"][0]], errors="coerce")
            mid = (b0 + a0) * 0.5
            for c in ("open", "high", "low", "close"):
                if c not in df.columns:
                    df[c] = mid
        elif "close" in df.columns:
            for c in ("open", "high", "low"):
                if c not in df.columns:
                    df[c] = df["close"]
        else:
            missing = [c for c in ("open", "high", "low", "close") if c not in df.columns]
            raise ValueError(
                f"数据文件缺少必要价格列: {missing}（需要 open/high/low/close 或 L2 盘口 bid_px_00 & ask_px_00）"
            )

    if "volume" not in df.columns:
        if l2["bid_sz_cols"] and l2["ask_sz_cols"]:
            df["volume"] = (
                pd.to_numeric(df[l2["bid_sz_cols"][0]], errors="coerce").fillna(0)
                + pd.to_numeric(df[l2["ask_sz_cols"][0]], errors="coerce").fillna(0)
            )
        else:
            df["volume"] = 0.0

    # Parse timestamp (handle epoch ns, epoch ms, epoch s, or ISO string)
    ts = df["timestamp"]
    if pd.api.types.is_numeric_dtype(ts):
        med = float(ts.dropna().median()) if len(ts.dropna()) > 0 else 0.0
        unit = "ns" if med > 1e16 else ("us" if med > 1e13 else ("ms" if med > 1e11 else "s"))
        df["timestamp"] = pd.to_datetime(ts, unit=unit, utc=False)
    else:
        df["timestamp"] = pd.to_datetime(ts, utc=False)

    core_cols = ["timestamp", "open", "high", "low", "close", "volume"]
    for col in core_cols[1:]:
        df[col] = pd.to_numeric(df[col], errors="coerce")

    # Preserve all numeric L2 / microstructure columns cleanly
    kept_l2: list[str] = []
    for col in l2["all_l2_cols"]:
        if col in df.columns and col not in core_cols:
            if not pd.api.types.is_numeric_dtype(df[col]):
                df[col] = pd.to_numeric(df[col], errors="coerce")
            kept_l2.append(col)

    df = df[core_cols + kept_l2].dropna(subset=["timestamp", "open", "high", "low", "close"])
    df = df.sort_values("timestamp").drop_duplicates(subset=["timestamp"]).reset_index(drop=True)
    return df


def _find_data_file(symbol: str, timeframe: str) -> Path | None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sym = symbol.upper()
    # 1. Exact timeframe match (prefer parquet over csv)
    for ext in (".parquet", ".csv"):
        exact = DATA_DIR / f"{sym}_{timeframe}{ext}"
        if exact.exists():
            return exact

    # 2. Best finer timeframe that can be aggregated up to requested timeframe
    target_sec = TF_SECONDS.get(timeframe, 3600)
    finer_candidates: list[tuple[int, int, Path]] = []
    for path in sorted(DATA_DIR.glob(f"{sym}_*")):
        if path.suffix.lower() not in {".csv", ".parquet"}:
            continue
        parts = path.stem.split("_")
        file_tf = parts[1] if len(parts) > 1 else "1h"
        file_sec = TF_SECONDS.get(file_tf)
        if file_sec is not None and file_sec < target_sec:
            # Prefer the coarsest finer timeframe (fastest to resample), then parquet over csv
            ext_rank = 1 if path.suffix.lower() == ".parquet" else 0
            finer_candidates.append((file_sec, ext_rank, path))

    if finer_candidates:
        finer_candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
        return finer_candidates[0][2]

    # 3. Generic symbol file without timeframe suffix
    for ext in (".parquet", ".csv"):
        generic = DATA_DIR / f"{sym}{ext}"
        if generic.exists():
            return generic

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

    stat = path.stat()
    cache_key = f"{path}|{timeframe}"
    cached = _DF_CACHE.get(cache_key)
    if cached and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
        df = cached[2]
    else:
        if path.suffix.lower() == ".parquet":
            raw_df = pd.read_parquet(path)
        else:
            raw_df = pd.read_csv(path)

        df = raw_df if _is_already_normalized(raw_df) else normalize_ohlcv_df(raw_df)

        # Resample only if requested timeframe is coarser than the loaded file
        file_tf = path.stem.split("_")[-1] if "_" in path.stem else "1h"
        if (
            timeframe in RESAMPLE_MAP
            and timeframe != file_tf
            and TF_SECONDS.get(timeframe, 0) > TF_SECONDS.get(file_tf, 0)
        ):
            agg_dict: dict[str, str] = {
                "open": "first",
                "high": "max",
                "low": "min",
                "close": "last",
                "volume": "sum",
            }
            for col in df.columns:
                if col not in agg_dict and col != "timestamp":
                    agg_dict[col] = "sum" if col.lower() in L2_SUM_AGG_NAMES else "last"
            df = (
                df.set_index("timestamp")
                .resample(RESAMPLE_MAP[timeframe])
                .agg(agg_dict)
                .dropna(subset=["open", "close"])
                .reset_index()
            )

        # Keep at most 4 large DataFrames in RAM
        if len(_DF_CACHE) >= 4:
            _DF_CACHE.pop(next(iter(_DF_CACHE)))
        _DF_CACHE[cache_key] = (stat.st_mtime_ns, stat.st_size, df)

    if start_date or end_date:
        if start_date:
            df = df[df["timestamp"] >= pd.to_datetime(start_date)]
        if end_date:
            df = df[df["timestamp"] <= pd.to_datetime(end_date)]
        df = df.reset_index(drop=True)

    if len(df) < 30:
        raise ValueError(f"筛选后的行情数据仅有 {len(df)} 根 K 线，至少需要 30 根 K 线才能进行回测。")
    return df


def _format_duration(seconds: float) -> str:
    sec = int(round(seconds))
    if sec < 60:
        return f"{sec}s"
    if sec < 3600:
        m, s = divmod(sec, 60)
        return f"{m}m{s}s" if s else f"{m}m"
    if sec < 86400:
        h, rem = divmod(sec, 3600)
        m = rem // 60
        return f"{h}h{m}m" if m else f"{h}h"
    d, rem = divmod(sec, 86400)
    h = rem // 3600
    return f"{d}d{h}h" if h else f"{d}d"


def _analyze_gaps(ts: pd.Series, timeframe: str, market_type: str) -> dict[str, Any]:
    if len(ts) < 2:
        return {
            "gap_count": 0,
            "missing_bars": 0,
            "largest_gap": "",
            "completeness_pct": 100.0,
            "top_gaps": [],
        }

    step = TF_SECONDS.get(timeframe, 3600)
    diffs = ts.diff().dt.total_seconds()

    if market_type == "crypto":
        is_gap = diffs > step * 1.5
    else:
        if step >= 86400:
            # Daily futures: ignore weekends and 3-day holiday weekends
            is_gap = diffs > 86400 * 4
        else:
            # Intraday futures: flag intraday gaps (same calendar day) OR multi-day gaps (> 4 days)
            same_day = ts.dt.date == ts.shift(1).dt.date
            is_gap = (same_day & (diffs > step * 1.5)) | (diffs > 86400 * 4)

    gap_indices = diffs[is_gap].index
    gap_count = int(len(gap_indices))
    if gap_count == 0:
        return {
            "gap_count": 0,
            "missing_bars": 0,
            "largest_gap": "",
            "completeness_pct": 100.0,
            "top_gaps": [],
        }

    gap_durations = diffs.loc[gap_indices]
    missing_bars = int(max(0, round(((gap_durations / step) - 1).clip(lower=1).sum())))
    largest_sec = float(gap_durations.max())
    completeness = round(len(ts) / (len(ts) + missing_bars) * 100.0, 1) if (len(ts) + missing_bars) > 0 else 100.0

    top_idx = gap_durations.nlargest(5).index
    top_gaps = []
    for idx in top_idx:
        prev_ts = ts.iloc[idx - 1]
        curr_ts = ts.iloc[idx]
        dur = float(diffs.iloc[idx])
        top_gaps.append({
            "start": str(prev_ts),
            "end": str(curr_ts),
            "duration": _format_duration(dur),
        })

    return {
        "gap_count": gap_count,
        "missing_bars": missing_bars,
        "largest_gap": _format_duration(largest_sec),
        "completeness_pct": completeness,
        "top_gaps": top_gaps,
    }


def _read_timestamps_fast(path: Path) -> pd.Series:
    ts_aliases = {"timestamp", "datetime", "date", "time", "open_time", "dt"}
    if path.suffix.lower() == ".parquet":
        import pyarrow.parquet as pq

        schema_names = pq.read_schema(path).names
        ts_col = next((c for c in schema_names if str(c).strip().lower() in ts_aliases), None)
        if ts_col is not None:
            raw_ts = pd.read_parquet(path, columns=[ts_col])[ts_col]
        else:
            df = normalize_ohlcv_df(pd.read_parquet(path))
            return df["timestamp"]
    else:
        header = pd.read_csv(path, nrows=0).columns
        ts_col = next((c for c in header if str(c).strip().lower() in ts_aliases), None)
        if ts_col is not None:
            raw_ts = pd.read_csv(path, usecols=[ts_col])[ts_col]
        else:
            df = normalize_ohlcv_df(pd.read_csv(path))
            return df["timestamp"]

    if pd.api.types.is_numeric_dtype(raw_ts):
        unit = "ms" if raw_ts.dropna().median() > 1e11 else "s"
        ts = pd.to_datetime(raw_ts, unit=unit, utc=False)
    else:
        ts = pd.to_datetime(raw_ts, utc=False)
    return ts.dropna().sort_values().drop_duplicates().reset_index(drop=True)


_DATASET_META_CACHE: dict[str, tuple[int, int, dict[str, Any]]] = {}
_DF_CACHE: dict[str, tuple[int, int, pd.DataFrame]] = {}


def _is_already_normalized(df: pd.DataFrame) -> bool:
    cols = set(df.columns)
    if not {"timestamp", "open", "high", "low", "close", "volume"}.issubset(cols):
        return False
    return (
        pd.api.types.is_datetime64_any_dtype(df["timestamp"])
        and pd.api.types.is_numeric_dtype(df["open"])
        and pd.api.types.is_numeric_dtype(df["close"])
    )


def load_cross_symbol_data(
    symbol: str,
    timeframe: str | None = None,
) -> tuple[pd.DataFrame, str]:
    """Load auxiliary symbol data for cross-instrument signals.

    If `timeframe` is given, tries exact/finer aggregation first; if none exists,
    falls back to the finest available local file for that symbol (e.g. VIX_1d.csv
    used as a regime filter for NQ_1m). Returns (df, effective_timeframe).
    """
    sym = symbol.upper().strip()
    if timeframe:
        path = _find_data_file(sym, timeframe)
        if path is not None:
            return load_market_data(sym, timeframe), timeframe

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    candidates: list[tuple[int, int, Path, str]] = []
    for path in sorted(DATA_DIR.glob(f"{sym}_*")):
        if path.suffix.lower() not in {".csv", ".parquet"}:
            continue
        parts = path.stem.split("_")
        file_tf = parts[1] if len(parts) > 1 else "1d"
        sec = TF_SECONDS.get(file_tf, 86400)
        ext_rank = 1 if path.suffix.lower() == ".parquet" else 0
        candidates.append((sec, -ext_rank, path, file_tf))

    if candidates:
        candidates.sort(key=lambda x: (x[0], x[1]))
        _, _, _, best_tf = candidates[0]
        return load_market_data(sym, best_tf), best_tf

    for ext in (".parquet", ".csv"):
        generic = DATA_DIR / f"{sym}{ext}"
        if generic.exists():
            return load_market_data(sym, "1d"), "1d"

    raise FileNotFoundError(
        f"未找到跨品种数据 {sym}。请在「本地数据源」中上传 {sym} 的 CSV/Parquet 行情文件（如 {sym}_1d.csv 或 {sym}_1h.parquet）。"
    )


def align_cross_symbol(
    primary_df: pd.DataFrame,
    symbol: str,
    timeframe: str | None = None,
    prefix: str | None = None,
    shift_daily: bool = True,
) -> pd.DataFrame:
    """Align an auxiliary symbol onto `primary_df['timestamp']` with strict backward merge_asof (zero lookahead).

    When aligning daily (1d) data onto intraday bars and `shift_daily=True`, shifts the
    auxiliary OHLCV by 1 bar so intraday bars only see the previous completed day's close.
    Returns a DataFrame indexed identically to `primary_df` with columns:
    `{p}_open`, `{p}_high`, `{p}_low`, `{p}_close`, `{p}_volume`.
    """
    aux_df, aux_tf = load_cross_symbol_data(symbol, timeframe)
    aux = aux_df[["timestamp", "open", "high", "low", "close", "volume"]].copy()

    if shift_daily and aux_tf == "1d" and len(primary_df) >= 2:
        med_step_s = float(primary_df["timestamp"].diff().dropna().dt.total_seconds().median())
        if med_step_s < 43200:
            for col in ("open", "high", "low", "close", "volume"):
                aux[col] = aux[col].shift(1)

    p = (prefix or symbol).strip().lower()
    aux = aux.rename(
        columns={
            "open": f"{p}_open",
            "high": f"{p}_high",
            "low": f"{p}_low",
            "close": f"{p}_close",
            "volume": f"{p}_volume",
        }
    )

    left = pd.DataFrame({"timestamp": pd.to_datetime(primary_df["timestamp"]).astype("datetime64[ns]")})
    aux["timestamp"] = pd.to_datetime(aux["timestamp"]).astype("datetime64[ns]")
    aux = aux.sort_values("timestamp").reset_index(drop=True)

    merged = pd.merge_asof(left, aux, on="timestamp", direction="backward")
    return merged.drop(columns=["timestamp"])


def list_datasets() -> list[dict[str, Any]]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    datasets: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    for path in sorted(DATA_DIR.iterdir()):
        if path.suffix.lower() not in {".csv", ".parquet"}:
            continue
        stat = path.stat()
        cache_key = str(path)
        seen_keys.add(cache_key)
        cached = _DATASET_META_CACHE.get(cache_key)
        if cached and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
            datasets.append(cached[2])
            continue

        stem = path.stem
        parts = stem.split("_")
        symbol = parts[0].upper()
        timeframe = parts[1] if len(parts) > 1 else "1h"
        meta = KNOWN_INSTRUMENTS.get(symbol, {})
        market_type = meta.get("market_type", "crypto" if symbol.endswith("USDT") else "futures")

        gap_info = {
            "gap_count": 0,
            "missing_bars": 0,
            "largest_gap": "",
            "completeness_pct": 100.0,
            "top_gaps": [],
        }
        try:
            ts = _read_timestamps_fast(path)
            start_ts = str(ts.iloc[0]) if len(ts) > 0 else ""
            end_ts = str(ts.iloc[-1]) if len(ts) > 0 else ""
            bars = len(ts)
            gap_info = _analyze_gaps(ts, timeframe, market_type)
        except Exception:
            start_ts, end_ts, bars = "", "", 0

        l2_info = {"data_level": "L1", "l2_depth": 0, "l2_columns": 0}
        try:
            if path.suffix.lower() == ".parquet":
                import pyarrow.parquet as pq
                schema_cols = pq.read_schema(path).names
            else:
                schema_cols = list(pd.read_csv(path, nrows=0).columns)
            l2_det = detect_l2_schema(schema_cols)
            if l2_det["is_l2"]:
                l2_info = {
                    "data_level": "L2",
                    "l2_depth": l2_det["depth_levels"],
                    "l2_columns": len(l2_det["all_l2_cols"]),
                }
        except Exception:
            pass

        entry = {
            "filename": path.name,
            "symbol": symbol,
            "name": meta.get("name", f"{symbol} Custom Data"),
            "market_type": market_type,
            "timeframe": timeframe,
            "bars": bars,
            "start": start_ts,
            "end": end_ts,
            "size_kb": round(stat.st_size / 1024, 1),
            **l2_info,
            **gap_info,
        }
        _DATASET_META_CACHE[cache_key] = (stat.st_mtime_ns, stat.st_size, entry)
        datasets.append(entry)

    # Prune deleted files from cache
    for k in list(_DATASET_META_CACHE.keys()):
        if k not in seen_keys:
            _DATASET_META_CACHE.pop(k, None)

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
    if ext == ".parquet":
        target = DATA_DIR / f"{sym}_{timeframe}.parquet"
        df.to_parquet(target, index=False)
        stale_csv = DATA_DIR / f"{sym}_{timeframe}.csv"
        if stale_csv.exists():
            stale_csv.unlink()
    else:
        target = DATA_DIR / f"{sym}_{timeframe}.csv"
        df.to_csv(target, index=False)
        stale_parquet = DATA_DIR / f"{sym}_{timeframe}.parquet"
        if stale_parquet.exists():
            stale_parquet.unlink()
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
    interval = timeframe if timeframe in BINANCE_INTERVALS else "1h"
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
