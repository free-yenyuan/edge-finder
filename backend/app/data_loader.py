from __future__ import annotations

import io
from pathlib import Path
from typing import Any
import httpx
import numpy as np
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
L2_SUM_AGG_NAMES = {
    "ofi", "delta", "buy_vol", "sell_vol", "buy_volume", "sell_volume",
    "mbo_add_bid_vol", "mbo_add_ask_vol", "mbo_cancel_bid_vol", "mbo_cancel_ask_vol",
    "mbo_trade_buy_vol", "mbo_trade_sell_vol", "mbo_trade_count", "mbo_add_count",
    "mbo_cancel_count", "mbo_ofi", "mbo_delta",
}

MBO_COMPILED_COLS = {
    "mbo_add_bid_vol", "mbo_add_ask_vol", "mbo_cancel_bid_vol", "mbo_cancel_ask_vol",
    "mbo_trade_buy_vol", "mbo_trade_sell_vol", "mbo_trade_count", "mbo_add_count",
    "mbo_cancel_count", "mbo_ofi", "mbo_delta", "mbo_cancel_ratio", "mbo_bid_px", "mbo_ask_px",
}


def detect_mbo_raw_schema(columns: list[str]) -> bool:
    """Detect raw Market-By-Order (Level 3) event table (Databento/CME MBO)."""
    low = {str(c).strip().lower() for c in columns}
    has_ts = bool(low & {"ts_event", "ts_recv", "timestamp", "datetime", "time"})
    has_action = "action" in low
    has_side = "side" in low
    has_px_sz = ("price" in low) and bool(low & {"size", "qty", "quantity", "volume"})
    return has_ts and has_action and has_side and has_px_sz


OPTIONS_COLS = {
    "atm_iv",
    "iv_near",
    "iv_mid",
    "iv_far",
    "rr25",
    "call_wall",
    "put_wall",
    "net_gamma",
    "gex",
    "call_oi",
    "put_oi",
}


def detect_options_schema(columns: list[str]) -> bool:
    """Detect standardized Options microstructure / volatility radar dataset."""
    low = {str(c).strip().lower() for c in columns}
    return bool(low & {"atm_iv", "rr25", "call_wall", "put_wall", "net_gamma", "gex"})


def detect_mbo_compiled_schema(columns: list[str]) -> bool:
    low = {str(c).strip().lower() for c in columns}
    return bool(low & {"mbo_ofi", "mbo_delta", "mbo_add_bid_vol", "mbo_cancel_bid_vol"})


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
            or low in MBO_COMPILED_COLS
            or low in OPTIONS_COLS
            or low.startswith(("bid_", "ask_", "ofi", "obi", "l2_", "mbp_", "mbo_", "opt_"))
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
    # Filter out calendar spreads (e.g. "NQM5-NQU5") if raw symbol column is present
    sym_col = next((c for c in df.columns if str(c).strip().lower() == "symbol"), None)
    if sym_col is not None:
        sym_s = df[sym_col].astype(str)
        not_spread = ~sym_s.str.contains("-", regex=False, na=False).to_numpy()
        if np.any(not_spread) and not np.all(not_spread):
            df = df.loc[not_spread]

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


def _resample_ohlcv_fast(df: pd.DataFrame, timeframe: str) -> pd.DataFrame:
    """50x-100x faster pure NumPy `reduceat` resampling for 40M+ 1s MBO bars -> 1m/5m/15m/1h/4h/1d.

    - Zero Pandas `set_index().resample().agg()` overhead
    - Builds OHLC strictly from traded seconds (`volume > 0`) when present so zero-trade carry-over
      seconds never distort bar open/high/low
    - Recomputes `mbo_cancel_ratio` from aggregated totals instead of taking the last second's ratio
    """
    n = len(df)
    if n == 0:
        return df.copy()
    step_sec = TF_SECONDS.get(timeframe)
    if not step_sec:
        return df.copy()

    freq_ns = int(step_sec) * 1_000_000_000
    ts_ns = df["timestamp"].to_numpy(dtype="datetime64[ns]", copy=False).astype(np.int64, copy=False)
    b_keys = ts_ns // freq_ns

    if n > 1:
        breaks = np.flatnonzero(b_keys[1:] != b_keys[:-1])
        starts = np.empty(len(breaks) + 1, dtype=np.int64)
        starts[0] = 0
        starts[1:] = breaks + 1
        ends = np.empty(len(breaks) + 1, dtype=np.int64)
        ends[:-1] = breaks
        ends[-1] = n - 1
    else:
        starts = np.array([0], dtype=np.int64)
        ends = np.array([0], dtype=np.int64)

    n_bins = len(starts)
    out_ts = pd.to_datetime(b_keys[starts] * freq_ns, unit="ns")

    open_a = df["open"].to_numpy(dtype=np.float64, copy=False)
    high_a = df["high"].to_numpy(dtype=np.float64, copy=False)
    low_a = df["low"].to_numpy(dtype=np.float64, copy=False)
    close_a = df["close"].to_numpy(dtype=np.float64, copy=False)
    vol_a = df["volume"].to_numpy(dtype=np.float64, copy=False)

    out_vol = np.add.reduceat(vol_a, starts)
    has_zero_vol = bool(np.any(vol_a <= 0.0))

    if not has_zero_vol:
        out_open = open_a[starts]
        out_high = np.maximum.reduceat(high_a, starts)
        out_low = np.minimum.reduceat(low_a, starts)
        out_close = close_a[ends]
    else:
        # Build OHLC from actual traded seconds (volume > 0); empty buckets carry forward last close
        b_id = np.repeat(np.arange(n_bins, dtype=np.int32), np.diff(np.append(starts, n)))
        trd_pos = np.flatnonzero(vol_a > 0.0)
        out_open = np.full(n_bins, np.nan, dtype=np.float64)
        out_high = np.full(n_bins, -np.inf, dtype=np.float64)
        out_low = np.full(n_bins, np.inf, dtype=np.float64)
        out_close = np.full(n_bins, np.nan, dtype=np.float64)
        if len(trd_pos) > 0:
            bt = b_id[trd_pos]
            np.maximum.at(out_high, bt, high_a[trd_pos])
            np.minimum.at(out_low, bt, low_a[trd_pos])
            out_close[bt] = close_a[trd_pos]
            out_open[bt[::-1]] = open_a[trd_pos[::-1]]
            out_high[np.isneginf(out_high)] = np.nan
            out_low[np.isposinf(out_low)] = np.nan
        else:
            out_high[:] = np.nan
            out_low[:] = np.nan

        fallback_c = close_a[ends]
        no_trd = np.isnan(out_close)
        if np.any(no_trd):
            out_close[no_trd] = fallback_c[no_trd]
            out_open[no_trd] = out_close[no_trd]
            out_high[no_trd] = out_close[no_trd]
            out_low[no_trd] = out_close[no_trd]

    data: dict[str, Any] = {
        "timestamp": out_ts,
        "open": out_open,
        "high": out_high,
        "low": out_low,
        "close": out_close,
        "volume": out_vol,
    }
    for col in df.columns:
        if col in data:
            continue
        arr = df[col].to_numpy(copy=False)
        if col.lower() in L2_SUM_AGG_NAMES:
            data[col] = np.add.reduceat(arr.astype(np.float64, copy=False), starts)
        else:
            data[col] = arr[ends]

    # Recompute non-additive ratio columns accurately from aggregated sums
    if (
        "mbo_cancel_ratio" in data
        and "mbo_cancel_bid_vol" in data
        and "mbo_cancel_ask_vol" in data
        and "mbo_add_bid_vol" in data
        and "mbo_add_ask_vol" in data
    ):
        data["mbo_cancel_ratio"] = (data["mbo_cancel_bid_vol"] + data["mbo_cancel_ask_vol"]) / (
            data["mbo_add_bid_vol"] + data["mbo_add_ask_vol"] + 1.0
        )

    out = pd.DataFrame(data)
    return out.dropna(subset=["open", "close"]).reset_index(drop=True)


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
            df = _resample_ohlcv_fast(df, timeframe)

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
    """C-speed pure NumPy gap analyzer (zero Python `ts.dt.date` objects -> 1,500x faster on 40M+ rows)."""
    n = len(ts)
    if n < 2:
        return {
            "gap_count": 0,
            "missing_bars": 0,
            "largest_gap": "",
            "completeness_pct": 100.0,
            "top_gaps": [],
        }

    step = float(TF_SECONDS.get(timeframe, 3600))
    ts_ns = ts.to_numpy(dtype="datetime64[ns]", copy=False).astype(np.int64, copy=False)
    diffs = np.diff(ts_ns).astype(np.float64) * 1e-9

    if market_type == "crypto":
        is_gap = diffs > step * 1.5
    else:
        if step >= 86400:
            is_gap = diffs > 86400.0 * 4.0
        else:
            day_id = ts_ns // 86_400_000_000_000
            same_day = day_id[1:] == day_id[:-1]
            is_gap = (same_day & (diffs > step * 1.5)) | (diffs > 86400.0 * 4.0)

    gap_pos = np.flatnonzero(is_gap)
    gap_count = int(len(gap_pos))
    if gap_count == 0:
        return {
            "gap_count": 0,
            "missing_bars": 0,
            "largest_gap": "",
            "completeness_pct": 100.0,
            "top_gaps": [],
        }

    gap_durs = diffs[gap_pos]
    missing_bars = int(max(0, round(float(np.maximum((gap_durs / step) - 1.0, 1.0).sum()))))
    largest_sec = float(gap_durs.max())
    completeness = round(n / (n + missing_bars) * 100.0, 1) if (n + missing_bars) > 0 else 100.0

    # Top 5 largest gaps without sorting all gap indices
    k = min(5, gap_count)
    top_local = np.argpartition(gap_durs, -k)[-k:]
    top_local = top_local[np.argsort(gap_durs[top_local])[::-1]]
    top_gaps = []
    for li in top_local:
        idx = int(gap_pos[li]) + 1
        top_gaps.append({
            "start": str(pd.Timestamp(ts_ns[idx - 1])),
            "end": str(pd.Timestamp(ts_ns[idx])),
            "duration": _format_duration(float(gap_durs[li])),
        })

    return {
        "gap_count": gap_count,
        "missing_bars": missing_bars,
        "largest_gap": _format_duration(largest_sec),
        "completeness_pct": completeness,
        "top_gaps": top_gaps,
    }


def _read_parquet_meta_fast(path: Path) -> tuple[int, str, str] | None:
    """Instant O(1) Parquet footer reader for huge (>1M row) datasets: returns (bars, start_ts, end_ts) in ~1ms."""
    import pyarrow.parquet as pq

    ts_aliases = {"timestamp", "datetime", "date", "time", "open_time", "dt"}
    pf = pq.ParquetFile(path)
    md = pf.metadata
    if md is None or md.num_rows == 0 or md.num_row_groups == 0:
        return None
    ts_col_idx = next(
        (i for i, name in enumerate(pf.schema_arrow.names) if str(name).strip().lower() in ts_aliases),
        None,
    )
    if ts_col_idx is None:
        return None

    rg0_stat = md.row_group(0).column(ts_col_idx).statistics
    rg_last_stat = md.row_group(md.num_row_groups - 1).column(ts_col_idx).statistics
    if rg0_stat and rg_last_stat and rg0_stat.has_min_max and rg_last_stat.has_min_max:
        start_ts = str(pd.Timestamp(rg0_stat.min))[:19]
        end_ts = str(pd.Timestamp(rg_last_stat.max))[:19]
        return int(md.num_rows), start_ts, end_ts
    return None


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
    elif pd.api.types.is_datetime64_any_dtype(raw_ts):
        ts = raw_ts.dt.tz_localize(None) if getattr(raw_ts.dt, "tz", None) is not None else raw_ts
    else:
        ts = pd.to_datetime(raw_ts, utc=False)

    # Skip expensive O(N log N) sort + drop_duplicates if already monotonic increasing with no NaT
    if not ts.hasnans and ts.is_monotonic_increasing:
        return ts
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
            # Instant O(1) Parquet footer path for huge (>1M row) datasets so homepage loads in <50ms!
            fast_meta = (
                _read_parquet_meta_fast(path)
                if path.suffix.lower() == ".parquet" and stat.st_size > 20 * 1024 * 1024
                else None
            )
            if fast_meta is not None:
                bars, start_ts, end_ts = fast_meta
            else:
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
            if detect_mbo_compiled_schema(schema_cols) or detect_mbo_raw_schema(schema_cols):
                mbo_cols = [c for c in schema_cols if str(c).lower().startswith("mbo_")]
                l2_info = {
                    "data_level": "MBO",
                    "l2_depth": 0,
                    "l2_columns": len(mbo_cols),
                }
            elif detect_options_schema(schema_cols):
                opt_cols = [
                    c for c in schema_cols
                    if str(c).lower() in OPTIONS_COLS or str(c).lower().startswith("opt_")
                ]
                l2_info = {
                    "data_level": "OPT",
                    "l2_depth": 0,
                    "l2_columns": len(opt_cols),
                }
            else:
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


def _fast_char_array(series: pd.Series) -> np.ndarray:
    """Extract uppercase first-char array at C speed when already single-char (e.g. Databento MBO)."""
    arr = series.to_numpy()
    if len(arr) > 0:
        sample = arr[0]
        if isinstance(sample, str) and len(sample) == 1 and sample.isupper():
            return arr
        if isinstance(sample, bytes) and len(sample) == 1:
            return series.str.decode("ascii", errors="ignore").to_numpy()
    return series.astype(str).str.strip().str.upper().str[0].to_numpy()


def _compile_mbo_batch(
    chunk: pd.DataFrame,
    freq: str,
    dominant_sym: str | None = None,
    dominant_iid: Any | None = None,
) -> pd.DataFrame:
    """Vectorized compilation of one 1M-row MBO batch into target-timeframe OHLCV + L3 microstructure bars."""
    # Filter out Databento F_SNAPSHOT (bit 32) rows which carry stale historical ts_event timestamps
    flags_col = next((c for c in chunk.columns if str(c).strip().lower() == "flags"), None)
    if flags_col is not None:
        fl = pd.to_numeric(chunk[flags_col], errors="coerce").fillna(0).to_numpy(dtype=np.int64)
        not_snap = (fl & 32) == 0
        if not np.any(not_snap):
            return pd.DataFrame()
        if not np.all(not_snap):
            chunk = chunk.loc[not_snap]

    # Filter to dominant front-month outright contract (supports both `symbol` and `contract` columns)
    sym_col = next((c for c in chunk.columns if str(c).strip().lower() in {"symbol", "contract"}), None)
    iid_col = next((c for c in chunk.columns if str(c).strip().lower() == "instrument_id"), None)
    if dominant_sym is not None and sym_col is not None:
        mask = (chunk[sym_col].astype(str) == dominant_sym).to_numpy()
        if not np.any(mask):
            return pd.DataFrame()
        chunk = chunk.loc[mask]
    elif dominant_iid is not None and iid_col is not None:
        mask = (chunk[iid_col] == dominant_iid).to_numpy()
        if not np.any(mask):
            return pd.DataFrame()
        chunk = chunk.loc[mask]
    elif sym_col is not None:
        sym_s = chunk[sym_col].astype(str)
        not_spread = ~sym_s.str.contains("-", regex=False, na=False).to_numpy()
        if np.any(not_spread) and not np.all(not_spread):
            chunk = chunk.loc[not_spread]

    col_map: dict[str, str] = {}
    for col in chunk.columns:
        low = str(col).strip().lower()
        if low in {"ts_event", "ts_recv", "timestamp", "datetime", "time", "date"} and "timestamp" not in col_map.values():
            col_map[col] = "timestamp"
        elif low == "action":
            col_map[col] = "action"
        elif low == "side":
            col_map[col] = "side"
        elif low == "price":
            col_map[col] = "price"
        elif low in {"size", "qty", "quantity", "volume"} and "size" not in col_map.values():
            col_map[col] = "size"

    df = chunk.rename(columns=col_map)
    ts = df["timestamp"]
    if pd.api.types.is_datetime64_any_dtype(ts):
        ts_dt = ts.dt.tz_localize(None) if getattr(ts.dt, "tz", None) is not None else ts
    elif pd.api.types.is_numeric_dtype(ts):
        ts_num = ts.to_numpy(copy=False)
        sample_ts = float(ts_num[0]) if len(ts_num) > 0 and not np.isnan(ts_num[0]) else float(ts.dropna().median() if len(ts.dropna()) > 0 else 0.0)
        unit = "ns" if sample_ts > 1e16 else ("us" if sample_ts > 1e13 else ("ms" if sample_ts > 1e11 else "s"))
        ts_dt = pd.Series(pd.to_datetime(ts_num, unit=unit, utc=False))
    else:
        ts_dt = pd.to_datetime(ts, utc=False)
        if getattr(ts_dt.dt, "tz", None) is not None:
            ts_dt = ts_dt.dt.tz_localize(None)

    px = (
        df["price"].to_numpy(dtype=np.float64, copy=True)
        if pd.api.types.is_numeric_dtype(df["price"])
        else pd.to_numeric(df["price"], errors="coerce").to_numpy(dtype=np.float64)
    )
    # Detect Databento fixed-point 1e-9 integer price encoding (fast sample check)
    sample_px = px[: min(4096, len(px))]
    valid_px = sample_px[(sample_px > 0) & (sample_px < 1e17)]
    if len(valid_px) > 0 and float(np.median(valid_px)) > 1e9:
        px = px / 1e9

    sz = (
        df["size"].to_numpy(dtype=np.float64, copy=False)
        if pd.api.types.is_numeric_dtype(df["size"])
        else pd.to_numeric(df["size"], errors="coerce").fillna(0.0).to_numpy(dtype=np.float64)
    )
    act = _fast_char_array(df["action"])
    side = _fast_char_array(df["side"])

    # Filter out invalid/sentinel prices (e.g. UNDEF_PRICE)
    good = (px > 0) & (px < 1e8) & (~pd.isna(ts_dt).to_numpy())
    if not np.any(good):
        return pd.DataFrame()

    if not np.all(good):
        ts_dt = ts_dt[good]
        px = px[good]
        sz = sz[good]
        act = act[good]
        side = side[good]

    is_add = act == "A"
    is_cancel = act == "C"
    # In Databento CME MBO, 'T' is the aggressor trade (side B=buy, A=sell); 'F' is the passive opposite fill
    has_t = bool(np.any(act == "T"))
    is_trade = (act == "T") if has_t else (act == "F")
    is_bid = side == "B"
    is_ask = side == "A"

    # Trade price for OHLC (fallback to all valid prices if batch has no trades)
    trade_px = np.where(is_trade, px, np.nan)
    # Best bid = highest bid trade/order; Best ask = lowest ask trade/order
    bid_px = np.where(is_trade & is_ask, px, np.nan)
    ask_px = np.where(is_trade & is_bid, px, np.nan)

    bucket = ts_dt.dt.floor(freq)
    work = pd.DataFrame({
        "bucket": bucket.to_numpy(),
        "px_any": px,
        "trade_px": trade_px,
        "trade_vol": np.where(is_trade, sz, 0.0),
        "mbo_add_bid_vol": np.where(is_add & is_bid, sz, 0.0),
        "mbo_add_ask_vol": np.where(is_add & is_ask, sz, 0.0),
        "mbo_cancel_bid_vol": np.where(is_cancel & is_bid, sz, 0.0),
        "mbo_cancel_ask_vol": np.where(is_cancel & is_ask, sz, 0.0),
        "mbo_trade_buy_vol": np.where(is_trade & is_bid, sz, 0.0),
        "mbo_trade_sell_vol": np.where(is_trade & is_ask, sz, 0.0),
        "mbo_trade_count": is_trade.astype(np.float64),
        "mbo_add_count": is_add.astype(np.float64),
        "mbo_cancel_count": is_cancel.astype(np.float64),
        "mbo_bid_px": bid_px,
        "mbo_ask_px": ask_px,
    })

    g = work.groupby("bucket", sort=True)
    # Use actual executed trade prices for OHLC so deep-book stub limit orders (e.g. 10x away from BBO)
    # never distort bar high/low/close; zero-trade bars inherit the previous trade close after final merge.
    agg = pd.DataFrame({
        "open": g["trade_px"].first(),
        "high": g["trade_px"].max(),
        "low": g["trade_px"].min(),
        "close": g["trade_px"].last(),
        "volume": g["trade_vol"].sum(),
        "mbo_add_bid_vol": g["mbo_add_bid_vol"].sum(),
        "mbo_add_ask_vol": g["mbo_add_ask_vol"].sum(),
        "mbo_cancel_bid_vol": g["mbo_cancel_bid_vol"].sum(),
        "mbo_cancel_ask_vol": g["mbo_cancel_ask_vol"].sum(),
        "mbo_trade_buy_vol": g["mbo_trade_buy_vol"].sum(),
        "mbo_trade_sell_vol": g["mbo_trade_sell_vol"].sum(),
        "mbo_trade_count": g["mbo_trade_count"].sum(),
        "mbo_add_count": g["mbo_add_count"].sum(),
        "mbo_cancel_count": g["mbo_cancel_count"].sum(),
        "mbo_bid_px": g["mbo_bid_px"].last(),
        "mbo_ask_px": g["mbo_ask_px"].last(),
    }).reset_index().rename(columns={"bucket": "timestamp"})
    return agg


_FREQ_NS_MAP: dict[str, int] = {
    "1s": 1_000_000_000,
    "1m": 60_000_000_000,
    "5m": 300_000_000_000,
    "15m": 900_000_000_000,
    "1h": 3_600_000_000_000,
    "4h": 14_400_000_000_000,
    "1d": 86_400_000_000_000,
}


def _aggregate_mbo_arrays_fast(
    ts_ns: np.ndarray,
    px: np.ndarray,
    sz: np.ndarray,
    is_add: np.ndarray,
    is_cancel: np.ndarray,
    is_trade: np.ndarray,
    is_bid: np.ndarray,
    is_ask: np.ndarray,
    freq_ns: int,
) -> pd.DataFrame:
    """Zero-Pandas C-speed NumPy bincount/at aggregation for one MBO batch."""
    if len(ts_ns) == 0:
        return pd.DataFrame()

    b_key = ts_ns // freq_ns
    b_min = int(b_key.min())
    b_max = int(b_key.max())
    span = b_max - b_min + 1

    if span <= 2_000_000:
        idx = (b_key - b_min).astype(np.int32, copy=False)
        counts = np.bincount(idx, minlength=span)
        present = counts > 0
        out_buckets = (np.flatnonzero(present).astype(np.int64) + b_min) * freq_ns
        n_bins = span
    else:
        uniq, idx = np.unique(b_key, return_inverse=True)
        idx = idx.astype(np.int32, copy=False)
        present = np.ones(len(uniq), dtype=bool)
        out_buckets = uniq.astype(np.int64) * freq_ns
        n_bins = len(uniq)

    # All volume & count sums in C-speed bincount (only compute on masked subsets when sparse!)
    sz_f = sz.astype(np.float64, copy=False)

    def _bc_sum(mask: np.ndarray) -> np.ndarray:
        if not np.any(mask):
            return np.zeros(n_bins, dtype=np.float64)
        return np.bincount(idx[mask], weights=sz_f[mask], minlength=n_bins)

    def _bc_cnt(mask: np.ndarray) -> np.ndarray:
        if not np.any(mask):
            return np.zeros(n_bins, dtype=np.float64)
        return np.bincount(idx[mask], minlength=n_bins).astype(np.float64)

    add_b = is_add & is_bid
    add_a = is_add & is_ask
    cxl_b = is_cancel & is_bid
    cxl_a = is_cancel & is_ask
    trd_b = is_trade & is_bid
    trd_a = is_trade & is_ask

    mbo_add_bid_vol = _bc_sum(add_b)
    mbo_add_ask_vol = _bc_sum(add_a)
    mbo_cancel_bid_vol = _bc_sum(cxl_b)
    mbo_cancel_ask_vol = _bc_sum(cxl_a)
    mbo_trade_buy_vol = _bc_sum(trd_b)
    mbo_trade_sell_vol = _bc_sum(trd_a)
    trade_vol = mbo_trade_buy_vol + mbo_trade_sell_vol

    mbo_trade_count = _bc_cnt(is_trade)
    mbo_add_count = _bc_cnt(is_add)
    mbo_cancel_count = _bc_cnt(is_cancel)

    # OHLC & top-of-book trade quotes: only touch ~1.5% trade rows!
    open_arr = np.full(n_bins, np.nan, dtype=np.float64)
    high_arr = np.full(n_bins, -np.inf, dtype=np.float64)
    low_arr = np.full(n_bins, np.inf, dtype=np.float64)
    close_arr = np.full(n_bins, np.nan, dtype=np.float64)
    bid_arr = np.full(n_bins, np.nan, dtype=np.float64)
    ask_arr = np.full(n_bins, np.nan, dtype=np.float64)

    trd_pos = np.flatnonzero(is_trade)
    if len(trd_pos) > 0:
        t_idx = idx[trd_pos]
        t_px = px[trd_pos]
        np.maximum.at(high_arr, t_idx, t_px)
        np.minimum.at(low_arr, t_idx, t_px)
        close_arr[t_idx] = t_px
        open_arr[t_idx[::-1]] = t_px[::-1]
        high_arr[np.isneginf(high_arr)] = np.nan
        low_arr[np.isposinf(low_arr)] = np.nan
    else:
        high_arr[:] = np.nan
        low_arr[:] = np.nan

    ta_pos = np.flatnonzero(trd_a)
    if len(ta_pos) > 0:
        bid_arr[idx[ta_pos]] = px[ta_pos]
    tb_pos = np.flatnonzero(trd_b)
    if len(tb_pos) > 0:
        ask_arr[idx[tb_pos]] = px[tb_pos]

    return pd.DataFrame({
        "timestamp": pd.to_datetime(out_buckets, unit="ns"),
        "open": open_arr[present],
        "high": high_arr[present],
        "low": low_arr[present],
        "close": close_arr[present],
        "volume": trade_vol[present],
        "mbo_add_bid_vol": mbo_add_bid_vol[present],
        "mbo_add_ask_vol": mbo_add_ask_vol[present],
        "mbo_cancel_bid_vol": mbo_cancel_bid_vol[present],
        "mbo_cancel_ask_vol": mbo_cancel_ask_vol[present],
        "mbo_trade_buy_vol": mbo_trade_buy_vol[present],
        "mbo_trade_sell_vol": mbo_trade_sell_vol[present],
        "mbo_trade_count": mbo_trade_count[present],
        "mbo_add_count": mbo_add_count[present],
        "mbo_cancel_count": mbo_cancel_count[present],
        "mbo_bid_px": bid_arr[present],
        "mbo_ask_px": ask_arr[present],
    })


def _extract_ascii_u8(arr: Any) -> np.ndarray | None:
    """Zero-copy single-char ASCII uint8 view from a PyArrow string/binary array (14x faster than pc.equal)."""
    import pyarrow as pa

    if arr.null_count != 0:
        return None
    if not (pa.types.is_string(arr.type) or pa.types.is_large_string(arr.type) or pa.types.is_binary(arr.type)):
        return None
    bufs = arr.buffers()
    if len(bufs) < 3 or bufs[2] is None:
        return None
    data = np.frombuffer(bufs[2], dtype=np.uint8)
    # Fast O(1) check: if total byte length == row count and no nulls, every element is strictly 1 ASCII byte
    if len(data) == len(arr):
        return data
    return None


def _compile_mbo_parquet_arrow(
    raw_path: Path,
    timeframe: str,
    progress_cb: Any | None = None,
    use_threads: bool = True,
) -> pd.DataFrame:
    """Ultra-fast Zero-Copy PyArrow + Single-Pass 6-Channel NumPy bincount MBO Parquet compiler.

    - Zero `to_pandas()` on raw ticks
    - Zero `tbl.filter()` full-table copies
    - Zero-copy `uint8` ASCII buffers for `action`/`side`
    - Single-pass `idx * 6 + cat` `np.bincount` for all 6 volume & 3 count channels
    """
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.parquet as pq

    freq_ns = _FREQ_NS_MAP.get(timeframe, 1_000_000_000)
    pf = pq.ParquetFile(raw_path)
    total_rows = int(pf.metadata.num_rows) if pf.metadata else 0

    col_lookup = {str(c).strip().lower(): c for c in pf.schema.names}
    ts_col = next((col_lookup[k] for k in ("ts_event", "ts_recv", "timestamp", "datetime", "time", "date") if k in col_lookup), None)
    act_col = col_lookup.get("action")
    side_col = col_lookup.get("side")
    px_col = col_lookup.get("price")
    sz_col = next((col_lookup[k] for k in ("size", "qty", "quantity", "volume") if k in col_lookup), None)
    sym_col = col_lookup.get("contract") or col_lookup.get("symbol")
    iid_col = col_lookup.get("instrument_id")
    flags_col = col_lookup.get("flags")

    if not all((ts_col, act_col, side_col, px_col, sz_col)):
        raise ValueError("MBO Parquet 缺少必要列（ts_event/action/side/price/size）。")

    use_cols = list(dict.fromkeys(
        c for c in (ts_col, act_col, side_col, px_col, sz_col, sym_col, iid_col, flags_col) if c is not None
    ))

    # Stream in 2.5M-row batches (constant ~150MB RAM per worker -> zero OS pagefile thrashing under 12x parallelism!)
    dominant_sym: str | None = None
    dominant_iid: Any | None = None
    fixed_point_scale: float | None = None
    partials: list[pd.DataFrame] = []
    rows_processed = 0
    bars_so_far = 0

    for rb in pf.iter_batches(batch_size=2_500_000, columns=use_cols):
        n_rb = rb.num_rows
        rows_processed += n_rb
        if n_rb == 0:
            continue

        # Lock dominant outright contract once from the first batch with enough trades
        if dominant_sym is None and dominant_iid is None:
            if sym_col is not None:
                c_arr = rb.column(sym_col)
                non_spread = pc.invert(pc.fill_null(pc.match_substring(c_arr, "-"), False))
                trd_m = pc.equal(rb.column(act_col), "T")
                cand = pc.filter(c_arr, pc.and_kleene(non_spread, trd_m))
                if len(cand) < 50:
                    cand = pc.filter(c_arr, non_spread)
                if len(cand) > 0:
                    vc = pc.value_counts(cand).to_pylist()
                    dominant_sym = str(max(vc, key=lambda x: x["counts"])["values"])
            elif iid_col is not None:
                vc = pc.value_counts(rb.column(iid_col)).to_pylist()
                if len(vc) > 1:
                    dominant_iid = max(vc, key=lambda x: x["counts"])["values"]

        if fixed_point_scale is None:
            first_px = pc.cast(rb.column(px_col), pa.float64()).to_numpy(zero_copy_only=False)
            sample_px = first_px[: min(4096, len(first_px))]
            valid_s = sample_px[(sample_px > 0) & (sample_px < 1e17)]
            fixed_point_scale = 1e-9 if (len(valid_s) > 0 and float(np.median(valid_s)) > 1e9) else 1.0

        # Build lightweight boolean mask (NO tbl.filter() full-table copy!)
        valid = np.ones(n_rb, dtype=bool)
        if flags_col is not None:
            fl_np = rb.column(flags_col).to_numpy(zero_copy_only=False)
            valid &= (fl_np & 32) == 0
        if dominant_sym is not None and sym_col is not None:
            m_sym = pc.fill_null(pc.equal(rb.column(sym_col), dominant_sym), False).to_numpy(zero_copy_only=False)
            valid &= m_sym
        elif dominant_iid is not None and iid_col is not None:
            m_iid = pc.fill_null(pc.equal(rb.column(iid_col), dominant_iid), False).to_numpy(zero_copy_only=False)
            valid &= m_iid

        if not np.any(valid):
            if progress_cb:
                progress_cb(rows_processed, total_rows, bars_so_far)
            continue

        # Zero-copy int64 nanosecond timestamps
        ts_a = rb.column(ts_col)
        if pa.types.is_timestamp(ts_a.type):
            ts_ns = pc.cast(ts_a, pa.timestamp("ns")).cast(pa.int64()).to_numpy(zero_copy_only=False)
        elif pa.types.is_integer(ts_a.type):
            raw_t = ts_a.cast(pa.int64()).to_numpy(zero_copy_only=False)
            med_t = float(raw_t[0]) if len(raw_t) > 0 else 0.0
            scale = 1 if med_t > 1e16 else (1_000 if med_t > 1e13 else (1_000_000 if med_t > 1e11 else 1_000_000_000))
            ts_ns = raw_t * scale
        else:
            ts_ns = pd.to_datetime(ts_a.to_pandas(), utc=True).dt.tz_localize(None).astype("int64").to_numpy()

        px = rb.column(px_col).to_numpy(zero_copy_only=False)
        if px.dtype != np.float64:
            px = px.astype(np.float64, copy=False)
        if fixed_point_scale != 1.0:
            px = px * fixed_point_scale

        valid &= (px > 0.0) & (px < 1e8) & np.isfinite(px)
        if not np.any(valid):
            if progress_cb:
                progress_cb(rows_processed, total_rows, bars_so_far)
            continue

        # Zero-copy 1-byte ASCII extraction for action & side (~2ms vs 369ms!)
        act_a = rb.column(act_col)
        side_a = rb.column(side_col)
        a_u8 = _extract_ascii_u8(act_a)
        s_u8 = _extract_ascii_u8(side_a)

        if a_u8 is not None and s_u8 is not None:
            is_add = a_u8 == 65      # 'A'
            is_cancel = a_u8 == 67   # 'C'
            is_trade = a_u8 == 84    # 'T'
            if not np.any(is_trade & valid):
                is_trade = a_u8 == 70  # 'F' fallback
            is_bid = s_u8 == 66      # 'B'
            is_ask = s_u8 == 65      # 'A'
        else:
            is_add = pc.fill_null(pc.equal(act_a, "A"), False).to_numpy(zero_copy_only=False).astype(bool, copy=False)
            is_cancel = pc.fill_null(pc.equal(act_a, "C"), False).to_numpy(zero_copy_only=False).astype(bool, copy=False)
            is_trade = pc.fill_null(pc.equal(act_a, "T"), False).to_numpy(zero_copy_only=False).astype(bool, copy=False)
            if not np.any(is_trade & valid):
                is_trade = pc.fill_null(pc.equal(act_a, "F"), False).to_numpy(zero_copy_only=False).astype(bool, copy=False)
            is_bid = pc.fill_null(pc.equal(side_a, "B"), False).to_numpy(zero_copy_only=False).astype(bool, copy=False)
            is_ask = pc.fill_null(pc.equal(side_a, "A"), False).to_numpy(zero_copy_only=False).astype(bool, copy=False)

        # Map (action, side) into 6 channels (0..5) and discard M/F/N/R/invalid rows BEFORE bincount!
        cat = np.full(n_rb, 6, dtype=np.int8)
        cat[is_add & is_bid] = 0
        cat[is_add & is_ask] = 1
        cat[is_cancel & is_bid] = 2
        cat[is_cancel & is_ask] = 3
        cat[is_trade & is_bid] = 4
        cat[is_trade & is_ask] = 5

        keep = valid & (cat < 6)
        if not np.any(keep):
            if progress_cb:
                progress_cb(rows_processed, total_rows, bars_so_far)
            continue

        k_ts = ts_ns[keep]
        k_cat = cat[keep].astype(np.int32, copy=False)
        k_sz = rb.column(sz_col).to_numpy(zero_copy_only=False)[keep].astype(np.float64, copy=False)
        k_px = px[keep]

        b_key = k_ts // freq_ns
        b_min = int(b_key.min())
        b_max = int(b_key.max())
        span = b_max - b_min + 1

        if span <= 2_000_000:
            idx = (b_key - b_min).astype(np.int32, copy=False)
            n_bins = span
        else:
            uniq, idx = np.unique(b_key, return_inverse=True)
            idx = idx.astype(np.int32, copy=False)
            n_bins = len(uniq)

        # Single-pass 6-channel C-level bincount for ALL volumes and counts!
        flat_idx = idx * 6 + k_cat
        vol_6 = np.bincount(flat_idx, weights=k_sz, minlength=n_bins * 6).reshape(n_bins, 6)
        cnt_6 = np.bincount(flat_idx, minlength=n_bins * 6).reshape(n_bins, 6)
        present = cnt_6.sum(axis=1) > 0

        if span <= 2_000_000:
            out_buckets = (np.flatnonzero(present).astype(np.int64) + b_min) * freq_ns
        else:
            out_buckets = uniq[present].astype(np.int64) * freq_ns

        # OHLC & top-of-book quotes (touching ONLY ~1.5% trade rows!)
        open_arr = np.full(n_bins, np.nan, dtype=np.float64)
        high_arr = np.full(n_bins, -np.inf, dtype=np.float64)
        low_arr = np.full(n_bins, np.inf, dtype=np.float64)
        close_arr = np.full(n_bins, np.nan, dtype=np.float64)
        bid_arr = np.full(n_bins, np.nan, dtype=np.float64)
        ask_arr = np.full(n_bins, np.nan, dtype=np.float64)

        trd_mask = k_cat >= 4
        if np.any(trd_mask):
            t_idx = idx[trd_mask]
            t_px = k_px[trd_mask]
            np.maximum.at(high_arr, t_idx, t_px)
            np.minimum.at(low_arr, t_idx, t_px)
            close_arr[t_idx] = t_px
            open_arr[t_idx[::-1]] = t_px[::-1]
            high_arr[np.isneginf(high_arr)] = np.nan
            low_arr[np.isposinf(low_arr)] = np.nan

            tb_m = k_cat == 4
            ta_m = k_cat == 5
            if np.any(ta_m):
                bid_arr[idx[ta_m]] = k_px[ta_m]
            if np.any(tb_m):
                ask_arr[idx[tb_m]] = k_px[tb_m]
        else:
            high_arr[:] = np.nan
            low_arr[:] = np.nan

        v_p = vol_6[present]
        c_p = cnt_6[present]
        part = pd.DataFrame({
            "timestamp": pd.to_datetime(out_buckets, unit="ns"),
            "open": open_arr[present],
            "high": high_arr[present],
            "low": low_arr[present],
            "close": close_arr[present],
            "volume": v_p[:, 4] + v_p[:, 5],
            "mbo_add_bid_vol": v_p[:, 0],
            "mbo_add_ask_vol": v_p[:, 1],
            "mbo_cancel_bid_vol": v_p[:, 2],
            "mbo_cancel_ask_vol": v_p[:, 3],
            "mbo_trade_buy_vol": v_p[:, 4],
            "mbo_trade_sell_vol": v_p[:, 5],
            "mbo_trade_count": (c_p[:, 4] + c_p[:, 5]).astype(np.float64),
            "mbo_add_count": (c_p[:, 0] + c_p[:, 1]).astype(np.float64),
            "mbo_cancel_count": (c_p[:, 2] + c_p[:, 3]).astype(np.float64),
            "mbo_bid_px": bid_arr[present],
            "mbo_ask_px": ask_arr[present],
        })
        partials.append(part)
        bars_so_far += len(part)
        if progress_cb:
            progress_cb(rows_processed, total_rows, bars_so_far)

    if not partials:
        raise ValueError("MBO Parquet 中未解析出有效订单事件。")

    if len(partials) == 1:
        out = partials[0].copy()
    else:
        combined = pd.concat(partials, ignore_index=True)
        g = combined.groupby("timestamp", sort=True)
        out = pd.DataFrame({
            "open": g["open"].first(),
            "high": g["high"].max(),
            "low": g["low"].min(),
            "close": g["close"].last(),
            "volume": g["volume"].sum(),
            "mbo_add_bid_vol": g["mbo_add_bid_vol"].sum(),
            "mbo_add_ask_vol": g["mbo_add_ask_vol"].sum(),
            "mbo_cancel_bid_vol": g["mbo_cancel_bid_vol"].sum(),
            "mbo_cancel_ask_vol": g["mbo_cancel_ask_vol"].sum(),
            "mbo_trade_buy_vol": g["mbo_trade_buy_vol"].sum(),
            "mbo_trade_sell_vol": g["mbo_trade_sell_vol"].sum(),
            "mbo_trade_count": g["mbo_trade_count"].sum(),
            "mbo_add_count": g["mbo_add_count"].sum(),
            "mbo_cancel_count": g["mbo_cancel_count"].sum(),
            "mbo_bid_px": g["mbo_bid_px"].last(),
            "mbo_ask_px": g["mbo_ask_px"].last(),
        }).reset_index()

    out["close"] = out["close"].ffill().bfill()
    out["open"] = out["open"].fillna(out["close"])
    out["high"] = out["high"].fillna(out["close"])
    out["low"] = out["low"].fillna(out["close"])
    out["mbo_bid_px"] = out["mbo_bid_px"].ffill().fillna(out["close"])
    out["mbo_ask_px"] = out["mbo_ask_px"].ffill().fillna(out["close"])
    out["mbo_ofi"] = (out["mbo_add_bid_vol"] - out["mbo_cancel_bid_vol"]) - (
        out["mbo_add_ask_vol"] - out["mbo_cancel_ask_vol"]
    )
    out["mbo_delta"] = out["mbo_trade_buy_vol"] - out["mbo_trade_sell_vol"]
    out["mbo_cancel_ratio"] = (out["mbo_cancel_bid_vol"] + out["mbo_cancel_ask_vol"]) / (
        out["mbo_add_bid_vol"] + out["mbo_add_ask_vol"] + 1.0
    )
    out = out.dropna(subset=["timestamp", "open", "high", "low", "close"]).reset_index(drop=True)
    if len(out) > 20:
        med_close = float(out["close"].median())
        if med_close > 0:
            out = out[(out["close"] > med_close * 0.5) & (out["close"] < med_close * 1.5)].reset_index(drop=True)
    return out


def compile_mbo_file_streaming(
    raw_path: Path,
    symbol: str,
    timeframe: str,
    progress_cb: Any | None = None,
) -> pd.DataFrame:
    """Stream a multi-GB (4GB+/day) MBO Parquet/CSV(.gz) file in batches and compile into OHLCV + L3 MBO bars."""
    name_low = raw_path.name.lower()
    if name_low.endswith(".parquet"):
        return _compile_mbo_parquet_arrow(raw_path, timeframe, progress_cb=progress_cb)

    freq = RESAMPLE_MAP.get(timeframe, "1s")
    partials: list[pd.DataFrame] = []
    rows_processed = 0
    bars_so_far = 0
    total_rows = 0

    for chunk in pd.read_csv(raw_path, chunksize=1_000_000, low_memory=False):
            rows_processed += len(chunk)
            part = _compile_mbo_batch(chunk, freq)
            if not part.empty:
                partials.append(part)
                bars_so_far += len(part)
            if progress_cb:
                progress_cb(rows_processed, total_rows, bars_so_far)

    if not partials:
        raise ValueError("MBO 文件中未解析出有效订单事件，请检查列（ts_event/timestamp, action, side, price, size）。")

    combined = pd.concat(partials, ignore_index=True)
    g = combined.groupby("timestamp", sort=True)
    out = pd.DataFrame({
        "open": g["open"].first(),
        "high": g["high"].max(),
        "low": g["low"].min(),
        "close": g["close"].last(),
        "volume": g["volume"].sum(),
        "mbo_add_bid_vol": g["mbo_add_bid_vol"].sum(),
        "mbo_add_ask_vol": g["mbo_add_ask_vol"].sum(),
        "mbo_cancel_bid_vol": g["mbo_cancel_bid_vol"].sum(),
        "mbo_cancel_ask_vol": g["mbo_cancel_ask_vol"].sum(),
        "mbo_trade_buy_vol": g["mbo_trade_buy_vol"].sum(),
        "mbo_trade_sell_vol": g["mbo_trade_sell_vol"].sum(),
        "mbo_trade_count": g["mbo_trade_count"].sum(),
        "mbo_add_count": g["mbo_add_count"].sum(),
        "mbo_cancel_count": g["mbo_cancel_count"].sum(),
        "mbo_bid_px": g["mbo_bid_px"].last(),
        "mbo_ask_px": g["mbo_ask_px"].last(),
    }).reset_index()

    # Zero-trade seconds inherit the previous actual trade close (never deep-book stub quotes)
    out["close"] = out["close"].ffill().bfill()
    out["open"] = out["open"].fillna(out["close"])
    out["high"] = out["high"].fillna(out["close"])
    out["low"] = out["low"].fillna(out["close"])

    out["mbo_bid_px"] = out["mbo_bid_px"].ffill().fillna(out["close"])
    out["mbo_ask_px"] = out["mbo_ask_px"].ffill().fillna(out["close"])
    out["mbo_ofi"] = (out["mbo_add_bid_vol"] - out["mbo_cancel_bid_vol"]) - (
        out["mbo_add_ask_vol"] - out["mbo_cancel_ask_vol"]
    )
    out["mbo_delta"] = out["mbo_trade_buy_vol"] - out["mbo_trade_sell_vol"]
    out["mbo_cancel_ratio"] = (out["mbo_cancel_bid_vol"] + out["mbo_cancel_ask_vol"]) / (
        out["mbo_add_bid_vol"] + out["mbo_add_ask_vol"] + 1.0
    )
    out = out.dropna(subset=["timestamp", "open", "high", "low", "close"]).reset_index(drop=True)
    # Remove any stray calendar-spread outlier bars (>50% away from dataset median price)
    if len(out) > 20:
        med_close = float(out["close"].median())
        if med_close > 0:
            out = out[(out["close"] > med_close * 0.5) & (out["close"] < med_close * 1.5)].reset_index(drop=True)
    return out


def _is_supported_market_file(name: str) -> bool:
    low = name.lower()
    return low.endswith(".parquet") or low.endswith(".csv") or low.endswith(".csv.gz")


def collect_local_market_files(local_path: Path) -> list[Path]:
    """Resolve a local file or directory (recursively skipping `_`-prefixed helper folders & manifests)
    into a sorted list of supported market data files.
    """
    if not local_path.exists():
        raise ValueError(f"本地路径不存在：{local_path}")
    if local_path.is_file():
        if not _is_supported_market_file(local_path.name):
            raise ValueError("仅支持 .parquet / .csv / .csv.gz 格式的行情文件。")
        return [local_path]

    def _is_metadata_file(p: Path) -> bool:
        low = p.name.lower()
        return any(tok in low for tok in ("manifest", "ledger", "readme", "condition"))

    files: list[Path] = []
    for p in local_path.rglob("*"):
        if not p.is_file():
            continue
        rel_parts = p.relative_to(local_path).parts
        # Skip hidden or underscore-prefixed auxiliary folders (_context, _batch_context, _replaced, _dbn, _meta)
        if any(part.startswith(("_", ".")) for part in rel_parts[:-1]):
            continue
        if _is_supported_market_file(p.name) and not _is_metadata_file(p):
            files.append(p)

    files.sort(key=lambda p: str(p.relative_to(local_path)))
    if not files:
        raise ValueError(f"目录下未找到 .parquet / .csv / .csv.gz 行情文件：{local_path}")
    return files


def ingest_mbo_files_parallel(
    files: list[Path],
    symbol: str,
    timeframe: str,
    merge_mode: str = "merge",
    progress_cb: Any | None = None,
    max_workers: int | None = None,
) -> dict[str, Any]:
    """Compile multiple raw MBO Parquet files in parallel across CPU cores via ThreadPoolExecutor
    (streaming ~150MB RAM/worker, GIL-free PyArrow C++ zstd decode + NumPy bincount)
    and write the final merged Parquet ONCE.
    """
    import os
    import threading
    from concurrent.futures import ThreadPoolExecutor, as_completed
    import pyarrow.parquet as pq

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sym = symbol.upper().strip()

    # Fast metadata scan for total row count across all files
    file_rows: dict[str, int] = {}
    total_rows_all = 0
    for fp in files:
        try:
            nr = int(pq.ParquetFile(fp).metadata.num_rows)
        except Exception:
            nr = 0
        file_rows[fp.name] = nr
        total_rows_all += nr

    workers = max_workers or min(12, max(2, (os.cpu_count() or 4) - 4), len(files))
    lock = threading.Lock()
    state = {"files_done": 0, "rows_done": 0, "bars_done": 0}
    compiled_map: dict[int, pd.DataFrame] = {}

    def _compile_one(idx_fp: tuple[int, Path]) -> tuple[int, str, pd.DataFrame]:
        idx, fp = idx_fp
        df_day = _compile_mbo_parquet_arrow(fp, timeframe, use_threads=False)
        return idx, fp.name, df_day

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_compile_one, (i, fp)) for i, fp in enumerate(files)]
        for fut in as_completed(futs):
            idx, fname, df_day = fut.result()
            with lock:
                compiled_map[idx] = df_day
                state["files_done"] += 1
                state["rows_done"] += file_rows.get(fname, 0)
                state["bars_done"] += len(df_day)
                if progress_cb:
                    progress_cb(
                        state["files_done"],
                        len(files),
                        fname,
                        state["rows_done"],
                        total_rows_all,
                        state["bars_done"],
                    )

    parts = [compiled_map[i] for i in sorted(compiled_map.keys()) if not compiled_map[i].empty]
    if not parts:
        raise ValueError("所有 MBO 文件均未解析出有效 K 线。")

    target = DATA_DIR / f"{sym}_{timeframe}.parquet"
    stale_csv = DATA_DIR / f"{sym}_{timeframe}.csv"

    if merge_mode == "merge" and target.exists():
        try:
            existing = pd.read_parquet(target)
            if "timestamp" in existing.columns and len(existing) > 0:
                existing["timestamp"] = pd.to_datetime(existing["timestamp"], utc=False)
                if getattr(existing["timestamp"].dt, "tz", None) is not None:
                    existing["timestamp"] = existing["timestamp"].dt.tz_localize(None)
                parts.insert(0, existing)
        except Exception:
            pass

    df = (
        pd.concat(parts, ignore_index=True)
        .drop_duplicates(subset=["timestamp"], keep="last")
        .sort_values("timestamp")
        .reset_index(drop=True)
    )

    tmp_out = DATA_DIR / f".{sym}_{timeframe}.tmp.parquet"
    df.to_parquet(tmp_out, index=False)
    tmp_out.replace(target)
    if stale_csv.exists():
        stale_csv.unlink()

    mbo_cols = [c for c in df.columns if c in MBO_COMPILED_COLS]
    return {
        "filename": target.name,
        "symbol": sym,
        "timeframe": timeframe,
        "bars": len(df),
        "data_level": "MBO",
        "l2_depth": 0,
        "l2_columns": len(mbo_cols),
        "start": str(df["timestamp"].iloc[0]),
        "end": str(df["timestamp"].iloc[-1]),
    }


def ingest_file_from_disk(
    raw_path: Path,
    symbol: str,
    timeframe: str,
    original_filename: str,
    merge_mode: str = "merge",
    progress_cb: Any | None = None,
) -> dict[str, Any]:
    """Ingest a locally assembled or direct-disk CSV/Parquet file (L1, L2, or 4GB+/day raw MBO) into DATA_DIR.

    When `merge_mode == 'merge'` and a compiled dataset for `(symbol, timeframe)` already exists,
    merges the new day's bars into the existing Parquet (deduplicating by timestamp, sorted chronologically).
    """
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sym = symbol.upper().strip()
    name_low = original_filename.lower()
    if not _is_supported_market_file(name_low):
        raise ValueError("仅支持 .csv / .csv.gz / .parquet 格式的行情文件。")

    is_parquet = name_low.endswith(".parquet")
    # Peek schema columns with zero RAM overhead
    if is_parquet:
        import pyarrow.parquet as pq
        schema_cols = pq.read_schema(raw_path).names
    else:
        schema_cols = list(pd.read_csv(raw_path, nrows=0).columns)

    is_mbo = detect_mbo_raw_schema(schema_cols)
    if is_mbo:
        df = compile_mbo_file_streaming(raw_path, sym, timeframe, progress_cb=progress_cb)
    else:
        raw_df = pd.read_parquet(raw_path) if is_parquet else pd.read_csv(raw_path)
        if progress_cb:
            progress_cb(len(raw_df), len(raw_df), len(raw_df))
        df = normalize_ohlcv_df(raw_df)

    target = DATA_DIR / f"{sym}_{timeframe}.parquet"
    stale_csv = DATA_DIR / f"{sym}_{timeframe}.csv"

    # Incremental multi-day merge (critical for 4GB+/day MBO files!)
    if merge_mode == "merge" and target.exists():
        try:
            existing = pd.read_parquet(target)
            if "timestamp" in existing.columns and len(existing) > 0:
                existing["timestamp"] = pd.to_datetime(existing["timestamp"], utc=False)
                if getattr(existing["timestamp"].dt, "tz", None) is not None:
                    existing["timestamp"] = existing["timestamp"].dt.tz_localize(None)
                df = (
                    pd.concat([existing, df], ignore_index=True)
                    .drop_duplicates(subset=["timestamp"], keep="last")
                    .sort_values("timestamp")
                    .reset_index(drop=True)
                )
        except Exception:
            pass

    tmp_out = DATA_DIR / f".{sym}_{timeframe}.tmp.parquet"
    df.to_parquet(tmp_out, index=False)
    tmp_out.replace(target)
    if stale_csv.exists():
        stale_csv.unlink()

    l2_meta = detect_l2_schema(list(df.columns))
    mbo_cols = [c for c in df.columns if c in MBO_COMPILED_COLS]
    return {
        "filename": target.name,
        "symbol": sym,
        "timeframe": timeframe,
        "bars": len(df),
        "data_level": "MBO" if (is_mbo or bool(mbo_cols)) else ("L2" if l2_meta["is_l2"] else "L1"),
        "l2_depth": l2_meta["depth_levels"],
        "l2_columns": len(mbo_cols) if (is_mbo or bool(mbo_cols)) else len(l2_meta["l2_cols"]),
        "start": str(df["timestamp"].iloc[0]),
        "end": str(df["timestamp"].iloc[-1]),
    }


def save_uploaded_dataset(symbol: str, timeframe: str, filename: str, content: bytes) -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ext = Path(filename).suffix.lower()
    if ext not in {".csv", ".parquet"}:
        raise ValueError("仅支持 .csv 或 .parquet 格式的行情文件。")
    import tempfile
    with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tf:
        tf.write(content)
        tmp_path = Path(tf.name)
    try:
        return ingest_file_from_disk(tmp_path, symbol, timeframe, filename)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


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
