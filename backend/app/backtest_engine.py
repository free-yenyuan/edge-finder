from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .data_loader import (
    OPTIONS_COLS,
    align_cross_symbol,
    detect_l2_schema,
    detect_mbo_compiled_schema,
    detect_options_schema,
    load_cross_symbol_data,
    load_market_data,
)


def _fast_rolling_mean(arr: np.ndarray, window: int) -> np.ndarray:
    """C-speed O(N) causal rolling mean using np.cumsum (10x faster than pd.Series.rolling on 40M+ rows)."""
    n = len(arr)
    if n == 0:
        return arr.copy()
    w = max(1, int(window))
    cs = np.empty(n + 1, dtype=np.float64)
    cs[0] = 0.0
    np.cumsum(arr, dtype=np.float64, out=cs[1:])
    out = np.empty(n, dtype=np.float64)
    if n > w:
        out[w:] = (cs[w + 1 :] - cs[1 : n - w + 1]) / float(w)
    head = min(n, w)
    out[:head] = cs[1 : head + 1] / np.arange(1, head + 1, dtype=np.float64)
    return out


_MBO_FEATURE_NAMES = (
    "mbo_ofi",
    "mbo_delta",
    "mbo_cvd",
    "mbo_cancel_ratio",
    "mbo_add_imbalance",
    "mbo_cancel_imbalance",
    "mbo_aggressor_ratio",
    "mbo_intensity",
    "mbo_spread",
    "mbo_absorption",
    "mbo_wall_refill",
    "mbo_spoof_pressure",
)


class _LazyMboFrame:
    """On-demand zero-copy MBO feature proxy for huge datasets (40M+ 1s bars).

    Behaves like a read-only DataFrame (`mbo["col"]`, `col in mbo`, `mbo.columns`, `len(mbo)`)
    but computes each feature column ONLY when accessed, avoiding 4GB+ RAM allocation for unused columns.
    """

    def __init__(self, df: pd.DataFrame) -> None:
        self._df = df
        self._cache: dict[str, pd.Series] = {}
        self.columns = pd.Index(_MBO_FEATURE_NAMES)
        self.index = df.index

    def __len__(self) -> int:
        return len(self._df)

    def __contains__(self, key: object) -> bool:
        return key in _MBO_FEATURE_NAMES

    def _col(self, name: str) -> np.ndarray:
        if name in self._df.columns:
            return self._df[name].to_numpy(dtype=np.float64, copy=False)
        return np.zeros(len(self._df), dtype=np.float64)

    def _wrap(self, arr: np.ndarray, name: str) -> pd.Series:
        s = pd.Series(arr, index=self._df.index, name=name, copy=False)
        self._cache[name] = s
        return s

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, list):
            return pd.DataFrame({k: self[k] for k in key}, index=self._df.index)
        if key in self._cache:
            return self._cache[key]
        if key not in _MBO_FEATURE_NAMES:
            raise KeyError(key)

        df = self._df
        # Fast-path zero-copy passthrough for precompiled columns already in df
        if key in ("mbo_ofi", "mbo_delta", "mbo_cancel_ratio") and key in df.columns:
            return self._wrap(df[key].to_numpy(dtype=np.float64, copy=False), key)

        if key == "mbo_ofi":
            arr = (self._col("mbo_add_bid_vol") - self._col("mbo_cancel_bid_vol")) - (
                self._col("mbo_add_ask_vol") - self._col("mbo_cancel_ask_vol")
            )
            return self._wrap(arr, key)
        if key == "mbo_delta":
            arr = self._col("mbo_trade_buy_vol") - self._col("mbo_trade_sell_vol")
            return self._wrap(arr, key)
        if key == "mbo_cvd":
            return self._wrap(np.cumsum(self["mbo_delta"].to_numpy(dtype=np.float64, copy=False)), key)
        if key == "mbo_cancel_ratio":
            add_tot = self._col("mbo_add_bid_vol") + self._col("mbo_add_ask_vol")
            cxl_tot = self._col("mbo_cancel_bid_vol") + self._col("mbo_cancel_ask_vol")
            return self._wrap(cxl_tot / np.maximum(add_tot, 1.0), key)
        if key == "mbo_add_imbalance":
            ab, aa = self._col("mbo_add_bid_vol"), self._col("mbo_add_ask_vol")
            return self._wrap((ab - aa) / np.maximum(ab + aa, 1e-12), key)
        if key == "mbo_cancel_imbalance":
            cb, ca = self._col("mbo_cancel_bid_vol"), self._col("mbo_cancel_ask_vol")
            return self._wrap((cb - ca) / np.maximum(cb + ca, 1e-12), key)
        if key == "mbo_aggressor_ratio":
            tb, ts = self._col("mbo_trade_buy_vol"), self._col("mbo_trade_sell_vol")
            return self._wrap((tb - ts) / np.maximum(tb + ts, 1e-12), key)
        if key == "mbo_intensity":
            arr = self._col("mbo_add_count") + self._col("mbo_cancel_count") + self._col("mbo_trade_count")
            return self._wrap(arr, key)
        if key == "mbo_spread":
            if "mbo_bid_px" in df.columns and "mbo_ask_px" in df.columns:
                bp, ap = self._col("mbo_bid_px"), self._col("mbo_ask_px")
                arr = np.where((bp > 0) & (ap > 0), np.maximum(0.0, ap - bp), 0.0)
            else:
                arr = np.zeros(len(df), dtype=np.float64)
            return self._wrap(arr, key)
        if key == "mbo_absorption":
            bar_range = np.maximum(self._col("high") - self._col("low"), 1e-9)
            body = np.abs(self._col("close") - self._col("open"))
            avg_range = _fast_rolling_mean(bar_range, 20)
            aggr_vol = self._col("mbo_trade_buy_vol") + self._col("mbo_trade_sell_vol")
            avg_aggr = _fast_rolling_mean(aggr_vol, 20)
            vol_ratio = aggr_vol / np.maximum(avg_aggr, 1.0)
            px_move_ratio = body / np.maximum(avg_range, 1e-9)
            aggr_ratio = self["mbo_aggressor_ratio"].to_numpy(dtype=np.float64, copy=False)
            return self._wrap(aggr_ratio * vol_ratio / (px_move_ratio + 0.25), key)
        if key == "mbo_wall_refill":
            tb, ts = self._col("mbo_trade_buy_vol"), self._col("mbo_trade_sell_vol")
            ab, aa = self._col("mbo_add_bid_vol"), self._col("mbo_add_ask_vol")
            cb, ca = self._col("mbo_cancel_bid_vol"), self._col("mbo_cancel_ask_vol")
            ask_refill = np.minimum(tb, np.maximum(0.0, aa - ca)) / np.maximum(tb + aa, 1.0)
            bid_refill = np.minimum(ts, np.maximum(0.0, ab - cb)) / np.maximum(ts + ab, 1.0)
            return self._wrap(bid_refill - ask_refill, key)
        if key == "mbo_spoof_pressure":
            ab, aa = self._col("mbo_add_bid_vol"), self._col("mbo_add_ask_vol")
            aggr_vol = self._col("mbo_trade_buy_vol") + self._col("mbo_trade_sell_vol")
            trade_share = aggr_vol / np.maximum(ab + aa + aggr_vol, 1.0)
            cr = self["mbo_cancel_ratio"].to_numpy(dtype=np.float64, copy=False)
            ci = self["mbo_cancel_imbalance"].to_numpy(dtype=np.float64, copy=False)
            return self._wrap(np.clip(cr, 0.0, 5.0) * (1.0 - trade_share) * ci, key)
        raise KeyError(key)

    def to_dataframe(self) -> pd.DataFrame:
        return pd.DataFrame({k: self[k] for k in _MBO_FEATURE_NAMES}, index=self._df.index)


def compute_mbo_features(df: pd.DataFrame) -> Any:
    """C-speed pure NumPy vectorized Level-3 MBO (Market-By-Order) microstructure features.

    For large datasets (>500k rows, e.g. 40M+ 1s MBO bars), returns a zero-copy lazy feature
    frame that computes each column on demand in milliseconds instead of eagerly allocating 4GB+ RAM.
    """
    if not detect_mbo_compiled_schema(list(df.columns)):
        raise ValueError("当前数据不含 MBO 订单流特征列（如 mbo_ofi / mbo_delta / mbo_add_bid_vol）。")

    lazy = _LazyMboFrame(df)
    if len(df) > 500_000:
        return lazy
    return lazy.to_dataframe()


def compute_l2_features(df: pd.DataFrame, levels: int = 10) -> pd.DataFrame:
    """C-speed pure NumPy vectorized Level 2 orderbook microstructure features (default 10 levels).

    Processes 1,000,000+ rows of 10-depth MBP-10 data in ~40-90ms with zero Python loops.
    Returns a DataFrame with: mid, spread, microprice, obi_1, obi_5, obi_10, obi_k, ofi_1,
    bid_depth, ask_depth, book_pressure.
    """
    l2 = detect_l2_schema(list(df.columns))
    n = len(df)
    if not l2["bid_px_cols"] or not l2["ask_px_cols"]:
        raise ValueError("当前数据不含 L2 买卖盘价格列（如 bid_px_00 / ask_px_00 或 bid1 / ask1）。")

    b0 = df[l2["bid_px_cols"][0]].to_numpy(dtype=np.float64, copy=False)
    a0 = df[l2["ask_px_cols"][0]].to_numpy(dtype=np.float64, copy=False)
    mid = (b0 + a0) * 0.5
    spread = np.maximum(0.0, a0 - b0)

    has_sz = bool(l2["bid_sz_cols"] and l2["ask_sz_cols"])
    if has_sz:
        bs0 = df[l2["bid_sz_cols"][0]].to_numpy(dtype=np.float64, copy=False)
        as0 = df[l2["ask_sz_cols"][0]].to_numpy(dtype=np.float64, copy=False)
        denom0 = np.maximum(bs0 + as0, 1e-12)
        microprice = (b0 * as0 + a0 * bs0) / denom0
        obi_1 = (bs0 - as0) / denom0

        max_avail = min(len(l2["bid_sz_cols"]), len(l2["ask_sz_cols"]))
        k = min(max(1, levels), max_avail)
        k5 = min(5, max_avail)
        k10 = min(10, max_avail)
        top_need = max(k, k5, k10)

        bid_cum = np.zeros(n, dtype=np.float64)
        ask_cum = np.zeros(n, dtype=np.float64)
        obi_5 = obi_1
        obi_10 = obi_1
        bid_depth = bs0
        ask_depth = as0

        for lvl in range(top_need):
            bid_cum += df[l2["bid_sz_cols"][lvl]].to_numpy(dtype=np.float64, copy=False)
            ask_cum += df[l2["ask_sz_cols"][lvl]].to_numpy(dtype=np.float64, copy=False)
            if lvl + 1 == k5:
                obi_5 = (bid_cum - ask_cum) / np.maximum(bid_cum + ask_cum, 1e-12)
            if lvl + 1 == k10:
                obi_10 = (bid_cum - ask_cum) / np.maximum(bid_cum + ask_cum, 1e-12)
            if lvl + 1 == k:
                bid_depth = bid_cum.copy()
                ask_depth = ask_cum.copy()

        obi_k = (bid_depth - ask_depth) / np.maximum(bid_depth + ask_depth, 1e-12)
        book_pressure = np.log((bid_depth + 1.0) / (ask_depth + 1.0))

        # Vectorized Cont-Kukanov-Stoikov Level-1 Order Flow Imbalance (OFI)
        ofi_1 = np.zeros(n, dtype=np.float64)
        dynamic_ofi_5 = np.zeros(n, dtype=np.float64)
        if n > 1:
            b_diff = b0[1:] - b0[:-1]
            a_diff = a0[1:] - a0[:-1]
            e_b = np.where(b_diff > 0, bs0[1:], np.where(b_diff < 0, -bs0[:-1], bs0[1:] - bs0[:-1]))
            e_a = np.where(a_diff > 0, -as0[:-1], np.where(a_diff < 0, as0[1:], as0[1:] - as0[:-1]))
            ofi_1[1:] = e_b - e_a

            # Multi-level dynamic OFI (top-5 inverse-level weighted)
            lvl_cap = min(5, len(l2["bid_px_cols"]), len(l2["ask_px_cols"]), max_avail)
            for lvl in range(lvl_cap):
                bp = df[l2["bid_px_cols"][lvl]].to_numpy(dtype=np.float64, copy=False)
                ap = df[l2["ask_px_cols"][lvl]].to_numpy(dtype=np.float64, copy=False)
                bs = df[l2["bid_sz_cols"][lvl]].to_numpy(dtype=np.float64, copy=False)
                a_s = df[l2["ask_sz_cols"][lvl]].to_numpy(dtype=np.float64, copy=False)
                bd = bp[1:] - bp[:-1]
                ad = ap[1:] - ap[:-1]
                eb = np.where(bd > 0, bs[1:], np.where(bd < 0, -bs[:-1], bs[1:] - bs[:-1]))
                ea = np.where(ad > 0, -a_s[:-1], np.where(ad < 0, a_s[1:], a_s[1:] - a_s[:-1]))
                dynamic_ofi_5[1:] += (eb - ea) / float(lvl + 1)

        # Dynamic wall refill vs consumption scores (pure NumPy, zero-lookahead)
        ask_refill_score = np.zeros(n, dtype=np.float64)
        bid_refill_score = np.zeros(n, dtype=np.float64)
        if n > 1:
            vol_arr = df["volume"].to_numpy(dtype=np.float64, copy=False) if "volume" in df.columns else np.ones(n)
            avg_vol = pd.Series(vol_arr).rolling(20, min_periods=1).mean().to_numpy(dtype=np.float64)
            vol_surge = np.clip(vol_arr / np.maximum(avg_vol, 1.0), 0.0, 5.0)
            ask_delta = ask_depth[1:] - ask_depth[:-1]
            bid_delta = bid_depth[1:] - bid_depth[:-1]
            # Ask wall persists/grows while price tries to push up on elevated volume
            up_push = (mid[1:] >= mid[:-1])
            dn_push = (mid[1:] <= mid[:-1])
            ask_refill_score[1:] = np.where(up_push & (ask_delta >= 0), vol_surge[1:] * (ask_delta / np.maximum(ask_depth[:-1], 1.0) + 0.5), 0.0)
            bid_refill_score[1:] = np.where(dn_push & (bid_delta >= 0), vol_surge[1:] * (bid_delta / np.maximum(bid_depth[:-1], 1.0) + 0.5), 0.0)
    else:
        microprice = mid
        obi_1 = np.zeros(n, dtype=np.float64)
        obi_5 = obi_1
        obi_10 = obi_1
        obi_k = obi_1
        bid_depth = np.zeros(n, dtype=np.float64)
        ask_depth = np.zeros(n, dtype=np.float64)
        book_pressure = np.zeros(n, dtype=np.float64)
        ofi_1 = np.zeros(n, dtype=np.float64)
        dynamic_ofi_5 = np.zeros(n, dtype=np.float64)
        ask_refill_score = np.zeros(n, dtype=np.float64)
        bid_refill_score = np.zeros(n, dtype=np.float64)

    return pd.DataFrame(
        {
            "mid": mid,
            "spread": spread,
            "microprice": microprice,
            "obi_1": obi_1,
            "obi_5": obi_5,
            "obi_10": obi_10,
            "obi_k": obi_k,
            "ofi_1": ofi_1,
            "dynamic_ofi_5": dynamic_ofi_5,
            "bid_depth": bid_depth,
            "ask_depth": ask_depth,
            "book_pressure": book_pressure,
            "ask_refill_score": ask_refill_score,
            "bid_refill_score": bid_refill_score,
        },
        index=df.index,
    )


def compute_volume_profile_features(
    df: pd.DataFrame,
    window: int = 240,
    bins: int = 24,
    value_area_pct: float = 0.70,
) -> pd.DataFrame:
    """Strictly causal rolling Volume Profile (POC / VAH / VAL / HVN distance / Acceptance / Rejection).

    Uses strided causal checkpoints so even 1,000,000+ rows finish in < 80ms with zero lookahead.
    """
    n = len(df)
    close = df["close"].to_numpy(dtype=np.float64, copy=False)
    high = df["high"].to_numpy(dtype=np.float64, copy=False)
    low = df["low"].to_numpy(dtype=np.float64, copy=False)
    vol = (
        df["volume"].to_numpy(dtype=np.float64, copy=False)
        if "volume" in df.columns
        else np.ones(n, dtype=np.float64)
    )

    if n == 0:
        empty = np.array([], dtype=np.float64)
        return pd.DataFrame(
            {
                "vp_poc": empty,
                "vp_vah": empty,
                "vp_val": empty,
                "vp_hvn_dist": empty,
                "vp_in_va": empty,
                "vp_acceptance": empty,
                "vp_rejection": empty,
            },
            index=df.index,
        )

    w = max(10, int(window))
    b = max(6, min(64, int(bins)))
    va_pct = max(0.3, min(0.95, float(value_area_pct)))
    # Cap checkpoints to <= 4000 so 1M+ bars still run in ~40ms while remaining strictly causal
    step = max(1, min(max(1, w // 12), max(1, n // 4000)))

    poc = np.empty(n, dtype=np.float64)
    vah = np.empty(n, dtype=np.float64)
    val = np.empty(n, dtype=np.float64)

    # Warm-up initial fill
    poc[0] = close[0]
    vah[0] = high[0]
    val[0] = low[0]

    for i in range(0, n, step):
        start = max(0, i - w + 1)
        end = i + 1
        c_win = close[start:end]
        v_win = vol[start:end]
        lo = float(np.min(low[start:end]))
        hi = float(np.max(high[start:end]))
        if hi <= lo + 1e-12 or len(c_win) < 2:
            p_val = float(close[i])
            vah_val = hi
            val_val = lo
        else:
            edges = np.linspace(lo, hi, b + 1)
            idx_bins = np.clip(np.searchsorted(edges, c_win, side="right") - 1, 0, b - 1)
            hist = np.bincount(idx_bins, weights=np.maximum(v_win, 0.0), minlength=b)
            total_v = float(hist.sum())
            if total_v <= 0.0:
                p_val = float(close[i])
                vah_val = hi
                val_val = lo
            else:
                poc_idx = int(np.argmax(hist))
                p_val = float((edges[poc_idx] + edges[poc_idx + 1]) * 0.5)
                # Expand Value Area around POC until va_pct of volume is covered
                left = poc_idx
                right = poc_idx
                cum_v = float(hist[poc_idx])
                target_v = total_v * va_pct
                while cum_v < target_v and (left > 0 or right < b - 1):
                    v_left = float(hist[left - 1]) if left > 0 else -1.0
                    v_right = float(hist[right + 1]) if right < b - 1 else -1.0
                    if v_right >= v_left and right < b - 1:
                        right += 1
                        cum_v += float(hist[right])
                    elif left > 0:
                        left -= 1
                        cum_v += float(hist[left])
                    else:
                        break
                val_val = float(edges[left])
                vah_val = float(edges[right + 1])

        nxt = min(n, i + step)
        poc[i:nxt] = p_val
        vah[i:nxt] = vah_val
        val[i:nxt] = val_val

    # Vectorized per-bar distance, value area occupancy, acceptance, and rejection
    tr = np.maximum(high - low, 1e-9)
    atr = pd.Series(tr).rolling(20, min_periods=1).mean().to_numpy(dtype=np.float64)
    vp_hvn_dist = (close - poc) / np.maximum(atr, 1e-9)
    vp_in_va = ((close >= val) & (close <= vah)).astype(np.int8)

    above_vah = (close > vah).astype(np.int8)
    below_val = (close < val).astype(np.int8)
    # 3-bar consecutive hold outside Value Area = Acceptance
    acc_up = pd.Series(above_vah).rolling(3, min_periods=3).sum().to_numpy(dtype=np.float64) >= 3
    acc_dn = pd.Series(below_val).rolling(3, min_periods=3).sum().to_numpy(dtype=np.float64) >= 3
    vp_acceptance = np.where(acc_up, 1, np.where(acc_dn, -1, 0)).astype(np.int8)

    # Wick pierces VAH/VAL but closes back inside = Rejection
    rej_up = (high > vah) & (close < vah)
    rej_dn = (low < val) & (close > val)
    vp_rejection = np.where(rej_up, -1, np.where(rej_dn, 1, 0)).astype(np.int8)

    return pd.DataFrame(
        {
            "vp_poc": poc,
            "vp_vah": vah,
            "vp_val": val,
            "vp_hvn_dist": vp_hvn_dist,
            "vp_in_va": vp_in_va,
            "vp_acceptance": vp_acceptance,
            "vp_rejection": vp_rejection,
        },
        index=df.index,
    )


def compute_options_features(
    df: pd.DataFrame,
    opt_symbol: str,
    timeframe: str | None = None,
    shift_daily: bool = True,
) -> pd.DataFrame:
    """Zero-lookahead Options Radar features aligned via backward merge_asof.

    Returns: opt_atm_iv, opt_iv_term_slope, opt_rr25, opt_call_wall_dist,
    opt_put_wall_dist, opt_gamma_regime.
    """
    aux_df, aux_tf = load_cross_symbol_data(opt_symbol, timeframe)
    col_map = {str(c).strip().lower(): c for c in aux_df.columns}
    keep_cols = ["timestamp"] + [
        c for c in aux_df.columns
        if str(c).strip().lower() in OPTIONS_COLS or str(c).strip().lower().startswith("opt_")
    ]
    if len(keep_cols) <= 1 and not detect_options_schema(list(aux_df.columns)):
        raise ValueError(
            f"标的 {opt_symbol} 不含期权微结构列（如 atm_iv / iv_near / iv_far / rr25 / call_wall / put_wall / net_gamma）。"
        )

    aux = aux_df[keep_cols].copy()
    aux.columns = [str(c).strip().lower() for c in aux.columns]

    if shift_daily and aux_tf == "1d" and len(df) >= 2:
        med_step_s = float(df["timestamp"].diff().dropna().dt.total_seconds().median())
        if med_step_s < 43200:
            for c in aux.columns:
                if c != "timestamp":
                    aux[c] = aux[c].shift(1)

    left = pd.DataFrame({"timestamp": pd.to_datetime(df["timestamp"]).astype("datetime64[ns]")})
    aux["timestamp"] = pd.to_datetime(aux["timestamp"]).astype("datetime64[ns]")
    aux = aux.sort_values("timestamp").reset_index(drop=True)
    merged = pd.merge_asof(left, aux, on="timestamp", direction="backward")

    n = len(df)
    close = df["close"].to_numpy(dtype=np.float64, copy=False)
    safe_close = np.maximum(close, 1e-9)

    def _mcol(name: str, alt: str | None = None, default: float = 0.0) -> np.ndarray:
        if name in merged.columns:
            return pd.to_numeric(merged[name], errors="coerce").fillna(default).to_numpy(dtype=np.float64)
        if alt and alt in merged.columns:
            return pd.to_numeric(merged[alt], errors="coerce").fillna(default).to_numpy(dtype=np.float64)
        return np.full(n, default, dtype=np.float64)

    atm_iv = _mcol("atm_iv", "opt_atm_iv", 0.0)
    iv_near = _mcol("iv_near", "opt_iv_near", 0.0)
    iv_far = _mcol("iv_far", "opt_iv_far", 0.0)
    iv_term_slope = np.where((iv_near > 0) & (iv_far > 0), iv_near - iv_far, 0.0)
    rr25 = _mcol("rr25", "opt_rr25", 0.0)

    call_wall = _mcol("call_wall", "opt_call_wall", 0.0)
    put_wall = _mcol("put_wall", "opt_put_wall", 0.0)
    call_wall_dist = np.where(call_wall > 0, (call_wall - close) / safe_close, 0.0)
    put_wall_dist = np.where(put_wall > 0, (close - put_wall) / safe_close, 0.0)

    net_gamma = _mcol("net_gamma", "gex", 0.0)
    gamma_regime = np.where(net_gamma > 0, 1, np.where(net_gamma < 0, -1, 0)).astype(np.int8)

    return pd.DataFrame(
        {
            "opt_atm_iv": atm_iv,
            "opt_iv_term_slope": iv_term_slope,
            "opt_rr25": rr25,
            "opt_call_wall_dist": call_wall_dist,
            "opt_put_wall_dist": put_wall_dist,
            "opt_gamma_regime": gamma_regime,
        },
        index=df.index,
    )


REGIME_KEYS = (
    "bull_trend",
    "bull_chop",
    "low_vol_squeeze",
    "high_vol_chop",
    "bear_chop",
    "bear_trend",
)
REGIME_LABELS = {
    "bull_trend": "强单边上涨",
    "bull_chop": "震荡偏多",
    "low_vol_squeeze": "低波窄幅盘整",
    "high_vol_chop": "高波宽幅震荡",
    "bear_chop": "震荡偏空",
    "bear_trend": "强单边下跌",
}


def _regime_window_for_timeframe(timeframe: str, n: int) -> int:
    """Adapt macro regime lookback window to bar timeframe (A+C multi-scale design)."""
    tf = (timeframe or "1h").strip().lower()
    mapping = {
        "1s": 600,   # 10 min macro structure
        "1m": 240,   # 4 hours
        "5m": 96,    # 8 hours
        "15m": 64,   # 16 hours (~1 session)
        "1h": 48,    # 2 days
        "4h": 30,    # 5 days
        "1d": 20,    # ~1 trading month
    }
    base = mapping.get(tf, 48)
    return max(16, min(base, max(16, n // 4)))


def _classify_market_regimes(
    close: np.ndarray,
    high: np.ndarray,
    low: np.ndarray,
    timeframe: str = "1h",
) -> tuple[np.ndarray, np.ndarray, int]:
    """Strictly causal A+C Market Regime classifier (pure NumPy/Pandas, O(N)).

    Combines:
    1. Timeframe-adaptive macro lookback window W.
    2. Standard Wilder True Range (includes overnight/session gaps).
    3. Scale-invariant rolling OLS linear regression R^2 of log(close) vs time + ATR-normalized drift.
    4. Donchian channel structural guard (allows normal pullbacks in chop, exits on breakdown).
    5. Causal log-volatility z-score (removes right-skew bias between Low-Vol Squeeze vs High-Vol Chop).
    """
    n = len(close)
    w = _regime_window_for_timeframe(timeframe, n)
    vol_win = max(60, min(w * 4, max(60, n // 2)))
    atr_win = max(14, min(28, w // 2))

    # 1. Standard Wilder True Range (handles gaps accurately)
    prev_c = np.empty(n, dtype=np.float64)
    if n > 0:
        prev_c[0] = close[0]
    if n > 1:
        prev_c[1:] = close[:-1]
    tr = np.maximum(
        high - low,
        np.maximum(np.abs(high - prev_c), np.abs(low - prev_c)),
    )
    tr = np.maximum(tr, 1e-9)
    atr = pd.Series(tr).rolling(atr_win, min_periods=1).mean().to_numpy(dtype=np.float64)
    safe_atr = np.maximum(atr, np.maximum(close * 1e-4, 1e-9))

    # 2. Scale-invariant rolling OLS R^2 of log(close) vs time (window-invariant across 1s..1d)
    y_ser = pd.Series(np.log(np.maximum(close, 1e-12)))
    x_ser = pd.Series(np.arange(n, dtype=np.float64))
    min_p = max(5, w // 4)
    r = y_ser.rolling(w, min_periods=min_p).corr(x_ser).fillna(0.0).to_numpy(dtype=np.float64)
    r = np.clip(np.nan_to_num(r, nan=0.0), -1.0, 1.0)
    r2 = r * r

    net_move = np.zeros(n, dtype=np.float64)
    if n > w:
        net_move[w:] = close[w:] - close[:-w]
        net_move[:w] = close[:w] - close[0]
    elif n > 0:
        net_move[:] = close - close[0]
    dir_z = net_move / (safe_atr * math.sqrt(float(w)))

    # 3. Donchian structure guard (prevents EMA-like lag while tolerating normal pullbacks)
    dc_w = max(12, w // 2)
    roll_hi = pd.Series(high).rolling(dc_w, min_periods=1).max().to_numpy(dtype=np.float64)
    roll_lo = pd.Series(low).rolling(dc_w, min_periods=1).min().to_numpy(dtype=np.float64)
    dc_span = np.maximum(roll_hi - roll_lo, safe_atr)
    pos_dc = (2.0 * (close - roll_lo) / dc_span) - 1.0  # in [-1, 1]

    # 4. Causal log-volatility z-score (Gaussianized so spikes don't inflate squeeze bucket)
    log_vol = np.log(np.maximum(safe_atr / np.maximum(close, 1e-9), 1e-8))
    lv_ser = pd.Series(log_vol)
    lv_mean = lv_ser.rolling(vol_win, min_periods=1).mean().to_numpy(dtype=np.float64)
    lv_std = lv_ser.rolling(vol_win, min_periods=2).std().fillna(1e-9).to_numpy(dtype=np.float64)
    vol_z = (log_vol - lv_mean) / np.maximum(lv_std, 1e-9)

    # 0=bull_trend, 1=bull_chop, 2=low_vol_squeeze, 3=high_vol_chop, 4=bear_chop, 5=bear_trend
    codes = np.where(vol_z < -0.50, 2, 3).astype(np.int8)

    # Directional chop (tolerates normal pullback up to lower/upper third of Donchian channel)
    codes[(dir_z > 0.35) & (r > 0.20) & (pos_dc > -0.25)] = 1
    codes[(dir_z < -0.35) & (r < -0.20) & (pos_dc < 0.25)] = 4

    # High-purity directional trend (scale-invariant R^2 >= 0.50 + meaningful drift + structural hold)
    codes[(r > 0) & (r2 >= 0.50) & (dir_z >= 0.90) & (pos_dc > 0.15)] = 0
    codes[(r < 0) & (r2 >= 0.50) & (dir_z <= -0.90) & (pos_dc < -0.15)] = 5

    return codes, safe_atr, w


def _classify_market_regimes_fast(
    close: np.ndarray,
    high: np.ndarray,
    low: np.ndarray,
    timeframe: str = "1h",
) -> tuple[np.ndarray, np.ndarray, int, int]:
    """280x-faster causal macro-block wrapper around `_classify_market_regimes` for 40M+ 1s bars.

    When `n > 250_000`, aggregates `(close, high, low)` into causal non-overlapping macro blocks
    of size `stride` (reducing 40.5M rows to ~200k blocks in ~15ms), runs the exact R^2 + Log-Vol
    classifier in ~25ms, and returns `(macro_codes, macro_atr, orig_w, stride)` so trade lookups
    index `macro_codes[max(0, entry_idx // stride - 1)]` (strictly causal, zero 40M-row allocation!).
    """
    n = len(close)
    orig_w = _regime_window_for_timeframe(timeframe, n)
    if n <= 250_000:
        codes, atr, w = _classify_market_regimes(close, high, low, timeframe=timeframe)
        return codes, atr, w, 1

    stride = max(1, n // 200_000)
    m = n // stride
    trim = m * stride
    c_blk = close[:trim].reshape(m, stride)[:, -1].copy()
    h_blk = high[:trim].reshape(m, stride).max(axis=1)
    l_blk = low[:trim].reshape(m, stride).min(axis=1)

    # Scale macro window proportionally to stride
    eff_w = max(16, min(max(16, orig_w // stride), max(16, m // 4)))
    # Temporarily compute with effective window on the ~200k macro blocks
    vol_win = max(60, min(eff_w * 4, max(60, m // 2)))
    atr_win = max(14, min(28, eff_w // 2))

    prev_c = np.empty(m, dtype=np.float64)
    prev_c[0] = c_blk[0]
    if m > 1:
        prev_c[1:] = c_blk[:-1]
    tr = np.maximum(h_blk - l_blk, np.maximum(np.abs(h_blk - prev_c), np.abs(l_blk - prev_c)))
    tr = np.maximum(tr, 1e-9)
    atr_blk = _fast_rolling_mean(tr, atr_win)
    safe_atr_blk = np.maximum(atr_blk, np.maximum(c_blk * 1e-4, 1e-9))

    y_ser = pd.Series(np.log(np.maximum(c_blk, 1e-12)))
    x_ser = pd.Series(np.arange(m, dtype=np.float64))
    r = y_ser.rolling(eff_w, min_periods=max(5, eff_w // 4)).corr(x_ser).fillna(0.0).to_numpy(dtype=np.float64)
    r = np.clip(np.nan_to_num(r, nan=0.0), -1.0, 1.0)
    r2 = r * r

    net_move = np.zeros(m, dtype=np.float64)
    if m > eff_w:
        net_move[eff_w:] = c_blk[eff_w:] - c_blk[:-eff_w]
        net_move[:eff_w] = c_blk[:eff_w] - c_blk[0]
    dir_z = net_move / (safe_atr_blk * math.sqrt(float(eff_w)))

    dc_w = max(12, eff_w // 2)
    roll_hi = pd.Series(h_blk).rolling(dc_w, min_periods=1).max().to_numpy(dtype=np.float64)
    roll_lo = pd.Series(l_blk).rolling(dc_w, min_periods=1).min().to_numpy(dtype=np.float64)
    dc_span = np.maximum(roll_hi - roll_lo, safe_atr_blk)
    pos_dc = (2.0 * (c_blk - roll_lo) / dc_span) - 1.0

    log_vol = np.log(np.maximum(safe_atr_blk / np.maximum(c_blk, 1e-9), 1e-8))
    lv_ser = pd.Series(log_vol)
    lv_mean = _fast_rolling_mean(log_vol, vol_win)
    lv_std = lv_ser.rolling(vol_win, min_periods=2).std().fillna(1e-9).to_numpy(dtype=np.float64)
    vol_z = (log_vol - lv_mean) / np.maximum(lv_std, 1e-9)

    codes = np.where(vol_z < -0.50, 2, 3).astype(np.int8)
    codes[(dir_z > 0.35) & (r > 0.20) & (pos_dc > -0.25)] = 1
    codes[(dir_z < -0.35) & (r < -0.20) & (pos_dc < 0.25)] = 4
    codes[(r > 0) & (r2 >= 0.50) & (dir_z >= 0.90) & (pos_dc > 0.15)] = 0
    codes[(r < 0) & (r2 >= 0.50) & (dir_z <= -0.90) & (pos_dc < -0.15)] = 5

    # Convert block-level ATR back to approximate per-bar ATR for 1R risk sizing
    per_bar_atr = safe_atr_blk / math.sqrt(float(stride))
    return codes, per_bar_atr, orig_w, stride


def _build_counterfactual_diagnostics_vec(
    e_idx: np.ndarray,
    x_idx: np.ndarray,
    sides: np.ndarray,
    e_px: np.ndarray,
    x_px: np.ndarray,
    qty_arr: np.ndarray,
    net_pnl_arr: np.ndarray,
    tail_trades: list[dict[str, Any]],
    close: np.ndarray,
    high: np.ndarray,
    low: np.ndarray,
    regime_codes: np.ndarray,
    atr: np.ndarray,
    market_type: str,
    point_value: float,
    horizon: int = 15,
    regime_stride: int = 1,
) -> dict[str, Any]:
    """Ultra-fast vectorized Net R + 6-Regime Breakdown (all trades) + Counterfactual Action Review."""
    n = len(close)
    total = len(e_idx)
    if total == 0:
        return {
            "net_r_total": 0.0,
            "expectancy_r": 0.0,
            "avg_win_r": 0.0,
            "avg_loss_r": 0.0,
            "avg_mae_r": 0.0,
            "avg_mfe_r": 0.0,
            "capture_ratio_pct": 0.0,
            "stop_hunt_rate_pct": 0.0,
            "breakout_trap_rate_pct": 0.0,
            "premature_exit_r": 0.0,
            "counterfactual_horizon": horizon,
            "regime_breakdown": [
                {
                    "regime": rk,
                    "label": REGIME_LABELS[rk],
                    "trades": 0,
                    "win_rate_pct": 0.0,
                    "net_pnl": 0.0,
                    "expectancy_r": 0.0,
                    "profit_factor": 0.0,
                }
                for rk in REGIME_KEYS
            ],
            "weakness_summary": ["样本内未产生任何已平仓交易，请放宽入场阈值或检查信号逻辑。"],
        }

    max_reg_i = len(regime_codes) - 1
    if regime_stride > 1:
        r_idx = np.clip((e_idx // regime_stride) - 1, 0, max_reg_i)
    else:
        r_idx = np.clip(e_idx, 0, max_reg_i)

    risk_px = np.maximum(np.maximum(atr[r_idx] * 1.5, np.abs(e_px) * 0.002), 1e-9)
    if market_type == "futures":
        risk_usd = risk_px * point_value * qty_arr
    else:
        risk_usd = risk_px * np.maximum(qty_arr, 1e-9)

    r_mult = np.clip(net_pnl_arr / np.maximum(risk_usd, 1e-9), -25.0, 50.0)
    reg_id = regime_codes[r_idx].astype(np.int32, copy=False)
    is_win = net_pnl_arr > 0.0

    # Exact 6-regime aggregation across ALL trades in C-speed bincount (~1ms for 362k trades!)
    n_reg = len(REGIME_KEYS)
    reg_cnt = np.bincount(reg_id, minlength=n_reg)
    reg_wins = np.bincount(reg_id[is_win], minlength=n_reg) if np.any(is_win) else np.zeros(n_reg, dtype=np.int64)
    reg_gp = np.bincount(reg_id[is_win], weights=net_pnl_arr[is_win], minlength=n_reg) if np.any(is_win) else np.zeros(n_reg)
    is_loss = ~is_win
    reg_gl = np.bincount(reg_id[is_loss], weights=np.abs(net_pnl_arr[is_loss]), minlength=n_reg) if np.any(is_loss) else np.zeros(n_reg)
    reg_net = np.bincount(reg_id, weights=net_pnl_arr, minlength=n_reg)
    reg_r_sum = np.bincount(reg_id, weights=r_mult, minlength=n_reg)

    regime_breakdown: list[dict[str, Any]] = []
    worst_regime: dict[str, Any] | None = None
    best_regime: dict[str, Any] | None = None
    for i, rk in enumerate(REGIME_KEYS):
        cnt = int(reg_cnt[i])
        gp = float(reg_gp[i])
        gl = float(reg_gl[i])
        pf = (gp / gl) if gl > 0 else (9.99 if gp > 0 else 0.0)
        net_p = float(reg_net[i])
        exp_r = (float(reg_r_sum[i]) / cnt) if cnt > 0 else 0.0
        row = {
            "regime": rk,
            "label": REGIME_LABELS[rk],
            "trades": cnt,
            "win_rate_pct": round((int(reg_wins[i]) / cnt * 100.0) if cnt > 0 else 0.0, 1),
            "net_pnl": round(net_p, 2),
            "expectancy_r": round(exp_r, 2),
            "profit_factor": round(pf, 2),
        }
        regime_breakdown.append(row)
        if cnt >= 3:
            if worst_regime is None or net_p < worst_regime["net_pnl"]:
                worst_regime = row
            if best_regime is None or net_p > best_regime["net_pnl"]:
                best_regime = row

    # Counterfactual MAE/MFE/Stop-Hunt/Breakout-Trap on all trades (or strided 2,500 sample if >3,000 trades)
    if total <= 3000:
        sample_indices = np.arange(total, dtype=np.int64)
    else:
        sample_indices = np.linspace(0, total - 1, 2500, dtype=np.int64)

    mae_list: list[float] = []
    mfe_list: list[float] = []
    capture_list: list[float] = []
    loss_sampled = 0
    stop_hunt_count = 0
    breakout_trap_count = 0
    premature_ext_list: list[float] = []

    for j in sample_indices:
        ei = int(e_idx[j])
        xi = int(x_idx[j])
        sd = int(sides[j])
        ep = float(e_px[j])
        xp = float(x_px[j])
        rp = float(risk_px[j])
        npnl = float(net_pnl_arr[j])
        rm = float(r_mult[j])

        hi_s = high[ei : xi + 1]
        lo_s = low[ei : xi + 1]
        if sd > 0:
            adv_px = max(0.0, ep - float(np.min(lo_s)))
            fav_px = max(0.0, float(np.max(hi_s)) - ep)
        else:
            adv_px = max(0.0, float(np.max(hi_s)) - ep)
            fav_px = max(0.0, ep - float(np.min(lo_s)))

        mae_r = -adv_px / rp
        mfe_r = fav_px / rp
        mae_list.append(mae_r)
        mfe_list.append(mfe_r)

        if npnl > 0:
            if mfe_r > 0.15:
                capture_list.append(min(1.5, max(0.0, rm / mfe_r)))
        else:
            loss_sampled += 1
            early_end = min(xi + 1, ei + 5)
            if early_end > ei:
                early_adv = (
                    max(0.0, ep - float(np.min(low[ei:early_end])))
                    if sd > 0
                    else max(0.0, float(np.max(high[ei:early_end])) - ep)
                )
                if early_adv >= 0.75 * rp:
                    breakout_trap_count += 1

        post_start = xi + 1
        post_end = min(n, xi + 1 + horizon)
        if post_start < post_end:
            if npnl < 0:
                post_fav = (
                    float(np.max(high[post_start:post_end])) - xp
                    if sd > 0
                    else xp - float(np.min(low[post_start:post_end]))
                )
                if post_fav >= 1.0 * rp:
                    stop_hunt_count += 1
            elif npnl > 0:
                post_ext = (
                    max(0.0, float(np.max(high[post_start:post_end])) - xp)
                    if sd > 0
                    else max(0.0, xp - float(np.min(low[post_start:post_end])))
                )
                premature_ext_list.append(post_ext / rp)

    # Annotate the last <=500 trades shown in the UI table with exact r_multiple, mae_r, mfe_r, entry_regime
    tail_offset = total - len(tail_trades)
    for k, t in enumerate(tail_trades):
        j = tail_offset + k
        ei = int(e_idx[j])
        xi = int(x_idx[j])
        sd = int(sides[j])
        ep = float(e_px[j])
        rp = float(risk_px[j])
        hi_s = high[ei : xi + 1]
        lo_s = low[ei : xi + 1]
        if sd > 0:
            adv_px = max(0.0, ep - float(np.min(lo_s)))
            fav_px = max(0.0, float(np.max(hi_s)) - ep)
        else:
            adv_px = max(0.0, float(np.max(hi_s)) - ep)
            fav_px = max(0.0, ep - float(np.min(lo_s)))
        t["r_multiple"] = round(float(r_mult[j]), 2)
        t["mae_r"] = round(-adv_px / rp, 2)
        t["mfe_r"] = round(fav_px / rp, 2)
        t["entry_regime"] = REGIME_KEYS[int(reg_id[j])]

    net_r_total = float(r_mult.sum())
    expectancy_r = net_r_total / total
    avg_win_r = float(r_mult[is_win].mean()) if np.any(is_win) else 0.0
    avg_loss_r = float(r_mult[is_loss].mean()) if np.any(is_loss) else 0.0
    n_samp = len(sample_indices)
    avg_mae_r = (sum(mae_list) / n_samp) if n_samp else 0.0
    avg_mfe_r = (sum(mfe_list) / n_samp) if n_samp else 0.0
    capture_ratio_pct = (sum(capture_list) / len(capture_list) * 100.0) if capture_list else 0.0
    stop_hunt_rate_pct = (stop_hunt_count / loss_sampled * 100.0) if loss_sampled > 0 else 0.0
    breakout_trap_rate_pct = (breakout_trap_count / n_samp * 100.0) if n_samp > 0 else 0.0
    premature_exit_r = (sum(premature_ext_list) / len(premature_ext_list)) if premature_ext_list else 0.0

    weaknesses: list[str] = []
    if worst_regime and worst_regime["net_pnl"] < 0:
        weaknesses.append(
            f"体制磨损：在「{worst_regime['label']}」下交易 {worst_regime['trades']} 笔、净亏 ${abs(worst_regime['net_pnl']):,.0f}（期望 {worst_regime['expectancy_r']:+.2f}R），建议增加趋势/波动率过滤避开该体制。"
        )
    if best_regime and best_regime["net_pnl"] > 0:
        weaknesses.append(
            f"核心优势体制：在「{best_regime['label']}」下表现最佳（{best_regime['trades']} 笔，胜率 {best_regime['win_rate_pct']}%，期望 {best_regime['expectancy_r']:+.2f}R）。"
        )
    if stop_hunt_rate_pct >= 35.0:
        weaknesses.append(
            f"扫损反转偏高：{stop_hunt_rate_pct:.1f}% 的亏损单在平仓后 {horizon} 根 K 线内朝原方向走出 >=1R，说明止损过紧或出场过急，可尝试改用 ATR 宽止损或微结构吸收过滤。"
        )
    if breakout_trap_rate_pct >= 28.0:
        weaknesses.append(
            f"追高/杀跌被套风险：{breakout_trap_rate_pct:.1f}% 的交易在入场前 5 根 K 线即遭遇 >=0.75R 回撤并最终亏损，建议叠加 Volume Profile 价值区接受（vp_acceptance）或动态 OFI 过滤假突破。"
        )
    if premature_exit_r >= 0.85:
        weaknesses.append(
            f"提前止盈错失尾部利润：盈利单平仓后 {horizon} 根 K 线平均继续延伸 +{premature_exit_r:.2f}R（当前捕获率 {capture_ratio_pct:.0f}%），可考虑分批止盈或移动止损。"
        )
    if not weaknesses:
        weaknesses.append(
            f"整体执行结构均衡：净累计 {net_r_total:+.2f}R（期望 {expectancy_r:+.2f}R），建议直接进入 OOS 样本外盲测验证泛化能力。"
        )

    return {
        "net_r_total": round(net_r_total, 2),
        "expectancy_r": round(expectancy_r, 2),
        "avg_win_r": round(avg_win_r, 2),
        "avg_loss_r": round(avg_loss_r, 2),
        "avg_mae_r": round(avg_mae_r, 2),
        "avg_mfe_r": round(avg_mfe_r, 2),
        "capture_ratio_pct": round(capture_ratio_pct, 1),
        "stop_hunt_rate_pct": round(stop_hunt_rate_pct, 1),
        "breakout_trap_rate_pct": round(breakout_trap_rate_pct, 1),
        "premature_exit_r": round(premature_exit_r, 2),
        "counterfactual_horizon": horizon,
        "regime_breakdown": regime_breakdown,
        "weakness_summary": weaknesses,
    }


def _build_counterfactual_diagnostics(
    trades: list[dict[str, Any]],
    trade_spans: list[tuple[int, int, int, float, float, float]],
    close: np.ndarray,
    high: np.ndarray,
    low: np.ndarray,
    regime_codes: np.ndarray,
    atr: np.ndarray,
    market_type: str,
    point_value: float,
    horizon: int = 15,
    regime_stride: int = 1,
) -> dict[str, Any]:
    """Compute Net R, MAE/MFE, Counterfactual Action Review, and 5-Regime Slicing."""
    n = len(close)
    regime_buckets: dict[str, list[dict[str, Any]]] = {k: [] for k in REGIME_KEYS}

    r_list: list[float] = []
    win_r: list[float] = []
    loss_r: list[float] = []
    mae_list: list[float] = []
    mfe_list: list[float] = []
    capture_list: list[float] = []

    loss_count = 0
    stop_hunt_count = 0
    breakout_trap_count = 0
    premature_ext_list: list[float] = []

    max_reg_i = len(regime_codes) - 1
    for t, (e_idx, x_idx, side, e_px, x_px, qty_val) in zip(trades, trade_spans):
        # Strictly causal block lookup when regime_stride > 1 (uses completed prior block)
        r_idx = (
            min(max_reg_i, max(0, (e_idx // regime_stride) - 1))
            if regime_stride > 1
            else e_idx
        )
        risk_px = max(float(atr[r_idx]) * 1.5, abs(e_px) * 0.002, 1e-9)
        risk_usd = (
            risk_px * point_value * qty_val
            if market_type == "futures"
            else risk_px * max(qty_val, 1e-9)
        )
        r_mult = float(t["net_pnl"]) / max(risk_usd, 1e-9)
        r_mult = max(-25.0, min(50.0, r_mult))

        hi_slice = high[e_idx : x_idx + 1]
        lo_slice = low[e_idx : x_idx + 1]
        if side > 0:
            adv_px = max(0.0, e_px - float(np.min(lo_slice)))
            fav_px = max(0.0, float(np.max(hi_slice)) - e_px)
        else:
            adv_px = max(0.0, float(np.max(hi_slice)) - e_px)
            fav_px = max(0.0, e_px - float(np.min(lo_slice)))

        mae_r = -adv_px / risk_px
        mfe_r = fav_px / risk_px
        reg_key = REGIME_KEYS[int(regime_codes[r_idx])]

        t["r_multiple"] = round(r_mult, 2)
        t["mae_r"] = round(mae_r, 2)
        t["mfe_r"] = round(mfe_r, 2)
        t["entry_regime"] = reg_key

        r_list.append(r_mult)
        mae_list.append(mae_r)
        mfe_list.append(mfe_r)
        regime_buckets[reg_key].append(t)

        if t["net_pnl"] > 0:
            win_r.append(r_mult)
            if mfe_r > 0.15:
                capture_list.append(min(1.5, max(0.0, r_mult / mfe_r)))
        else:
            loss_r.append(r_mult)
            loss_count += 1

        # Early breakout trap check (immediate adverse move within first 5 bars ending in loss)
        early_end = min(x_idx + 1, e_idx + 5)
        if t["net_pnl"] < 0 and early_end > e_idx:
            early_adv = (
                max(0.0, e_px - float(np.min(low[e_idx:early_end])))
                if side > 0
                else max(0.0, float(np.max(high[e_idx:early_end])) - e_px)
            )
            if early_adv >= 0.75 * risk_px:
                breakout_trap_count += 1

        # Counterfactual post-exit replay over next `horizon` bars
        post_start = x_idx + 1
        post_end = min(n, x_idx + 1 + horizon)
        if post_start < post_end:
            if t["net_pnl"] < 0:
                post_fav = (
                    float(np.max(high[post_start:post_end])) - x_px
                    if side > 0
                    else x_px - float(np.min(low[post_start:post_end]))
                )
                if post_fav >= 1.0 * risk_px:
                    stop_hunt_count += 1
            elif t["net_pnl"] > 0:
                post_ext = (
                    max(0.0, float(np.max(high[post_start:post_end])) - x_px)
                    if side > 0
                    else max(0.0, x_px - float(np.min(low[post_start:post_end])))
                )
                premature_ext_list.append(post_ext / risk_px)

    total = len(trades)
    net_r_total = sum(r_list)
    expectancy_r = (net_r_total / total) if total > 0 else 0.0
    avg_win_r = (sum(win_r) / len(win_r)) if win_r else 0.0
    avg_loss_r = (sum(loss_r) / len(loss_r)) if loss_r else 0.0
    avg_mae_r = (sum(mae_list) / total) if total > 0 else 0.0
    avg_mfe_r = (sum(mfe_list) / total) if total > 0 else 0.0
    capture_ratio_pct = (sum(capture_list) / len(capture_list) * 100.0) if capture_list else 0.0
    stop_hunt_rate_pct = (stop_hunt_count / loss_count * 100.0) if loss_count > 0 else 0.0
    breakout_trap_rate_pct = (breakout_trap_count / total * 100.0) if total > 0 else 0.0
    premature_exit_r = (sum(premature_ext_list) / len(premature_ext_list)) if premature_ext_list else 0.0

    regime_breakdown: list[dict[str, Any]] = []
    worst_regime: dict[str, Any] | None = None
    best_regime: dict[str, Any] | None = None
    for rk in REGIME_KEYS:
        bucket = regime_buckets[rk]
        cnt = len(bucket)
        w_cnt = sum(1 for item in bucket if item["net_pnl"] > 0)
        gp = sum(item["net_pnl"] for item in bucket if item["net_pnl"] > 0)
        gl = abs(sum(item["net_pnl"] for item in bucket if item["net_pnl"] <= 0))
        pf = (gp / gl) if gl > 0 else (9.99 if gp > 0 else 0.0)
        net_p = sum(item["net_pnl"] for item in bucket)
        exp_r = (sum(item.get("r_multiple", 0.0) for item in bucket) / cnt) if cnt > 0 else 0.0
        row = {
            "regime": rk,
            "label": REGIME_LABELS[rk],
            "trades": cnt,
            "win_rate_pct": round((w_cnt / cnt * 100.0) if cnt > 0 else 0.0, 1),
            "net_pnl": round(net_p, 2),
            "expectancy_r": round(exp_r, 2),
            "profit_factor": round(pf, 2),
        }
        regime_breakdown.append(row)
        if cnt >= 3:
            if worst_regime is None or net_p < worst_regime["net_pnl"]:
                worst_regime = row
            if best_regime is None or net_p > best_regime["net_pnl"]:
                best_regime = row

    weaknesses: list[str] = []
    if total == 0:
        weaknesses.append("样本内未产生任何已平仓交易，请放宽入场阈值或检查信号逻辑。")
    else:
        if worst_regime and worst_regime["net_pnl"] < 0:
            weaknesses.append(
                f"体制磨损：在「{worst_regime['label']}」下交易 {worst_regime['trades']} 笔、净亏 ${abs(worst_regime['net_pnl']):,.0f}（期望 {worst_regime['expectancy_r']:+.2f}R），建议增加趋势/波动率过滤避开该体制。"
            )
        if best_regime and best_regime["net_pnl"] > 0:
            weaknesses.append(
                f"核心优势体制：在「{best_regime['label']}」下表现最佳（{best_regime['trades']} 笔，胜率 {best_regime['win_rate_pct']}%，期望 {best_regime['expectancy_r']:+.2f}R）。"
            )
        if stop_hunt_rate_pct >= 35.0:
            weaknesses.append(
                f"扫损反转偏高：{stop_hunt_rate_pct:.1f}% 的亏损单在平仓后 {horizon} 根 K 线内朝原方向走出 >=1R，说明止损过紧或出场过急，可尝试改用 ATR 宽止损或微结构吸收过滤。"
            )
        if breakout_trap_rate_pct >= 28.0:
            weaknesses.append(
                f"追高/杀跌被套风险：{breakout_trap_rate_pct:.1f}% 的交易在入场前 5 根 K 线即遭遇 >=0.75R 回撤并最终亏损，建议叠加 Volume Profile 价值区接受（vp_acceptance）或动态 OFI 过滤假突破。"
            )
        if premature_exit_r >= 0.85:
            weaknesses.append(
                f"提前止盈错失尾部利润：盈利单平仓后 {horizon} 根 K 线平均继续延伸 +{premature_exit_r:.2f}R（当前捕获率 {capture_ratio_pct:.0f}%），可考虑分批止盈或移动止损。"
            )
        if not weaknesses:
            weaknesses.append(
                f"整体执行结构均衡：净累计 {net_r_total:+.2f}R（期望 {expectancy_r:+.2f}R），建议直接进入 OOS 样本外盲测验证泛化能力。"
            )

    return {
        "net_r_total": round(net_r_total, 2),
        "expectancy_r": round(expectancy_r, 2),
        "avg_win_r": round(avg_win_r, 2),
        "avg_loss_r": round(avg_loss_r, 2),
        "avg_mae_r": round(avg_mae_r, 2),
        "avg_mfe_r": round(avg_mfe_r, 2),
        "capture_ratio_pct": round(capture_ratio_pct, 1),
        "stop_hunt_rate_pct": round(stop_hunt_rate_pct, 1),
        "breakout_trap_rate_pct": round(breakout_trap_rate_pct, 1),
        "premature_exit_r": round(premature_exit_r, 2),
        "counterfactual_horizon": horizon,
        "regime_breakdown": regime_breakdown,
        "weakness_summary": weaknesses,
    }


def _walk_l2_book(
    idx: int,
    qty: float,
    px_arrays: list[np.ndarray],
    sz_arrays: list[np.ndarray],
    fallback_px: float,
) -> float:
    """Compute realistic VWAP execution price by walking the L2 book at a single trade bar."""
    if not px_arrays:
        return fallback_px
    if not sz_arrays or qty <= 0:
        px0 = float(px_arrays[0][idx])
        return px0 if px0 > 0 else fallback_px

    rem = qty
    notional = 0.0
    filled = 0.0
    levels = min(len(px_arrays), len(sz_arrays))
    for lvl in range(levels):
        px = float(px_arrays[lvl][idx])
        sz = float(sz_arrays[lvl][idx])
        if px <= 0 or sz <= 0:
            continue
        take = rem if rem <= sz else sz
        notional += take * px
        filled += take
        rem -= take
        if rem <= 1e-9:
            break
    if rem > 1e-9 and filled > 0:
        last_px = float(px_arrays[min(levels - 1, len(px_arrays) - 1)][idx])
        notional += rem * (last_px if last_px > 0 else fallback_px)
        filled += rem
    return (notional / filled) if filled > 0 else fallback_px


# =============================================================================
# Engine 1: FastVectorEngine (Pure NumPy — 100x-500x faster than Backtrader)
# Handles 3,800,000+ bars in ~0.15s - 0.5s with zero subprocess/disk overhead.
# =============================================================================
def _run_vectorized_backtest(
    df: pd.DataFrame,
    code: str,
    strategy: dict[str, Any],
    split_meta: dict[str, Any],
    progress_cb: Any | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    if progress_cb:
        progress_cb(35, f"执行策略信号 generate_signals(df)（{len(df):,} bars）...")

    def _load_symbol(sym: str, timeframe: str | None = None) -> pd.DataFrame:
        aux_df, _ = load_cross_symbol_data(sym, timeframe or strategy["timeframe"])
        return aux_df.copy()

    def _align_symbol(
        primary_df: pd.DataFrame,
        sym: str,
        timeframe: str | None = None,
        prefix: str | None = None,
        shift_daily: bool = True,
    ) -> pd.DataFrame:
        return align_cross_symbol(
            primary_df,
            sym,
            timeframe=timeframe,
            prefix=prefix,
            shift_daily=shift_daily,
        )

    namespace: dict[str, Any] = {
        "np": np,
        "pd": pd,
        "math": math,
        "load_symbol": _load_symbol,
        "align_symbol": _align_symbol,
        "compute_l2_features": compute_l2_features,
        "compute_mbo_features": compute_mbo_features,
        "compute_volume_profile_features": compute_volume_profile_features,
        "compute_options_features": compute_options_features,
    }
    # Ensure repo root is on sys.path so strategies importing `backend.app.*` work even when uvicorn runs from `backend/`
    _repo_root = str(Path(__file__).resolve().parents[2])
    if _repo_root not in sys.path:
        sys.path.insert(0, _repo_root)

    exec(compile(code, "<strategy.py>", "exec"), namespace)

    gen_fn = namespace.get("generate_signals")
    if not callable(gen_fn):
        raise ValueError("策略代码中未找到 `generate_signals(df)` 函数。")

    # Zero-copy shallow view: preserves ALL OHLCV + Level 2 columns at ~0.05ms cost
    work_df = df.copy(deep=False)
    work_df.attrs = dict(work_df.attrs)
    work_df.attrs.pop("trade_annotations", None)
    work_df.attrs.pop("bracket_trades", None)
    raw_sig = gen_fn(work_df)
    if progress_cb:
        progress_cb(62, "向量化盘口撮合与净值计算...")

    trade_annotations: dict[int, dict[str, Any]] = {}
    bracket_trades: list[tuple[int, int, int, float, float, str]] | None = None
    if isinstance(raw_sig, dict) and "signal" in raw_sig:
        ann = raw_sig.get("trade_annotations")
        if isinstance(ann, dict):
            trade_annotations = ann
        bt = raw_sig.get("bracket_trades")
        if isinstance(bt, list):
            bracket_trades = bt
        raw_sig = raw_sig["signal"]
    else:
        if isinstance(work_df.attrs.get("trade_annotations"), dict):
            trade_annotations = work_df.attrs["trade_annotations"]
        if isinstance(work_df.attrs.get("bracket_trades"), list):
            bracket_trades = work_df.attrs["bracket_trades"]

    if isinstance(raw_sig, pd.DataFrame):
        if "signal" in raw_sig.columns:
            sig = raw_sig["signal"].to_numpy(dtype=np.float64)
        else:
            sig = raw_sig.iloc[:, 0].to_numpy(dtype=np.float64)
    elif isinstance(raw_sig, pd.Series):
        sig = raw_sig.to_numpy(dtype=np.float64)
    else:
        sig = np.asarray(raw_sig, dtype=np.float64)

    n = len(df)
    if len(sig) != n:
        raise ValueError(f"generate_signals 返回长度 ({len(sig)}) 与行情 K 线数 ({n}) 不一致。")

    # Clean NaN/inf; preserve custom signed contract sizing (e.g. ±2, ±3) when strategy emits non-unit magnitudes
    sig = np.nan_to_num(sig, nan=0.0, posinf=1.0, neginf=-1.0)
    nz = np.abs(sig) > 1e-9
    has_custom_size = bool(np.any(nz & (np.abs(np.abs(sig) - 1.0) > 1e-9)))
    if has_custom_size:
        sig_val = sig.astype(np.float64, copy=False)
    else:
        sig_val = np.sign(sig).astype(np.float64)

    # Shift signal by 1 bar to strictly prevent lookahead bias (signal at close[t-1] fills at open[t])
    pos = np.empty(n, dtype=np.float64)
    pos[0] = 0.0
    pos[1:] = sig_val[:-1]

    close = df["close"].to_numpy(dtype=np.float64)
    open_p = df["open"].to_numpy(dtype=np.float64)
    ts_arr = df["timestamp"].to_numpy()

    initial_capital = float(strategy["initial_capital"])
    market_type = strategy["market_type"]
    commission = float(strategy["commission"])
    slippage = float(strategy["slippage"])
    point_value = float(strategy["point_value"])
    position_size = float(strategy["position_size"])

    l2_schema = detect_l2_schema(list(df.columns))
    is_mbo = detect_mbo_compiled_schema(list(df.columns))
    has_l2_book = bool(l2_schema["bid_px_cols"] and l2_schema["ask_px_cols"])
    avg_spread = 0.0

    # Fast exact intrabar Limit-TP / Stop-SL bracket execution path (strictly validated & $0.00 reconciled)
    queue_fill_sensitivity: dict[str, Any] | None = None
    if bracket_trades is not None and market_type == "futures":
        high_b = df["high"].to_numpy(dtype=np.float64, copy=False)
        low_b = df["low"].to_numpy(dtype=np.float64, copy=False)
        base_contracts = max(0.01, float(position_size))
        net_bar_pnl = np.zeros(n, dtype=np.float64)
        e_idx_l: list[int] = []
        x_idx_l: list[int] = []
        sides_l: list[int] = []
        e_px_l: list[float] = []
        x_px_l: list[float] = []
        qty_l: list[float] = []
        gross_l: list[float] = []
        comm_l: list[float] = []
        prev_exit_bar = -1
        entry_unit_cost = commission + slippage * point_value
        mkt_exit_unit_cost = commission + slippage * point_value
        lmt_exit_unit_cost = commission  # Limit TP executes at limit price without market slippage
        tick_sz = 0.25 if str(strategy.get("symbol", "NQ")).upper() in ("NQ", "ES", "MNQ", "MES") else 0.10
        tp_total_cnt = 0
        tp_exact_touch_cnt = 0
        tp_exact_touch_risk_pnl = 0.0

        for item in bracket_trades:
            e_bar = int(item[0])
            x_bar = int(item[1])
            side = 1 if int(item[2]) > 0 else -1
            raw_qty = float(item[3])
            raw_ex_px = float(item[4])
            ex_kind = str(item[5]) if len(item) > 5 else "time"
            if e_bar <= prev_exit_bar or e_bar <= 0 or x_bar < e_bar or x_bar >= n or raw_qty <= 0.0:
                continue
            qty = raw_qty * base_contracts
            e_px = float(open_p[e_bar])
            if ex_kind == "time":
                ex_px = float(open_p[x_bar])
                ex_unit_cost = mkt_exit_unit_cost
            else:
                lo_x, hi_x = float(low_b[x_bar]), float(high_b[x_bar])
                ex_px = min(hi_x, max(lo_x, raw_ex_px))
                ex_unit_cost = lmt_exit_unit_cost if ex_kind == "tp" else mkt_exit_unit_cost
                if ex_kind == "tp":
                    tp_total_cnt += 1
                    penetrated = (hi_x >= raw_ex_px + tick_sz - 1e-9) if side == 1 else (lo_x <= raw_ex_px - tick_sz + 1e-9)
                    if not penetrated:
                        tp_exact_touch_cnt += 1
                        # Measure adverse difference + extra market-exit slippage if missed limit queue and exited at bar close
                        alt_px = float(close[x_bar])
                        tp_exact_touch_risk_pnl += max(0.0, (ex_px - alt_px) * side * qty * point_value) + slippage * point_value * qty

            c_entry = qty * entry_unit_cost
            c_exit = qty * ex_unit_cost
            mult = side * qty * point_value

            if e_bar == x_bar:
                net_bar_pnl[e_bar] += (ex_px - e_px) * mult - (c_entry + c_exit)
            else:
                net_bar_pnl[e_bar] += (float(close[e_bar]) - e_px) * mult - c_entry
                if x_bar > e_bar + 1:
                    net_bar_pnl[e_bar + 1 : x_bar] += (close[e_bar + 1 : x_bar] - close[e_bar : x_bar - 1]) * mult
                net_bar_pnl[x_bar] += (ex_px - float(close[x_bar - 1])) * mult - c_exit

            gross = (ex_px - e_px) * mult
            total_c = c_entry + c_exit
            e_idx_l.append(e_bar)
            x_idx_l.append(x_bar)
            sides_l.append(side)
            e_px_l.append(e_px)
            x_px_l.append(ex_px)
            qty_l.append(qty)
            gross_l.append(gross)
            comm_l.append(total_c)
            prev_exit_bar = x_bar

        equity = initial_capital + np.cumsum(net_bar_pnl)
        n_closed = len(e_idx_l)
        e_idx_arr = np.asarray(e_idx_l, dtype=np.int64)
        x_idx_arr = np.asarray(x_idx_l, dtype=np.int64)
        sides_arr = np.asarray(sides_l, dtype=np.int8)
        e_px_arr = np.asarray(e_px_l, dtype=np.float64)
        x_px_arr = np.asarray(x_px_l, dtype=np.float64)
        bars_held_arr = np.maximum(1, x_idx_arr - e_idx_arr + 1) if n_closed > 0 else np.empty(0, dtype=np.int64)
        qty_arr = np.asarray(qty_l, dtype=np.float64)
        gross_arr = np.asarray(gross_l, dtype=np.float64)
        comm_arr = np.asarray(comm_l, dtype=np.float64)
        net_arr = gross_arr - comm_arr
        queue_fill_sensitivity = {
            "tick_size": tick_sz,
            "tp_total": tp_total_cnt,
            "tp_penetrated": tp_total_cnt - tp_exact_touch_cnt,
            "tp_exact_touch": tp_exact_touch_cnt,
            "exact_touch_pct": round(100.0 * tp_exact_touch_cnt / tp_total_cnt, 1) if tp_total_cnt > 0 else 0.0,
            "conservative_50pct_pnl_drag": round(0.5 * tp_exact_touch_risk_pnl, 2),
            "conservative_50pct_net_pnl": round(float(net_arr.sum()) - 0.5 * tp_exact_touch_risk_pnl, 2),
        }
    else:
        # Detect exact bar indices where position changes
        pos_prev = np.empty(n, dtype=np.float64)
        pos_prev[0] = 0.0
        pos_prev[1:] = pos[:-1]
        delta_pos = pos - pos_prev
        change_idx = np.flatnonzero(np.abs(delta_pos) > 1e-9)

        # Detect genuine Level 2 orderbook columns (bid_px_00..09 / ask_px_00..09) for depth-walk execution.
        # Compiled MBO datasets without full L2 depth use the strategy's configured slippage so 1m/5m/1h
        # strategies match L1 execution semantics without cross-bar (close - open) phantom slippage.
        bid_px_arrs = [df[c].to_numpy(dtype=np.float64, copy=False) for c in l2_schema["bid_px_cols"]]
        ask_px_arrs = [df[c].to_numpy(dtype=np.float64, copy=False) for c in l2_schema["ask_px_cols"]]
        bid_sz_arrs = [df[c].to_numpy(dtype=np.float64, copy=False) for c in l2_schema["bid_sz_cols"]]
        ask_sz_arrs = [df[c].to_numpy(dtype=np.float64, copy=False) for c in l2_schema["ask_sz_cols"]]

        avg_spread = (
            float(np.nanmean(np.maximum(0.0, ask_px_arrs[0] - bid_px_arrs[0])))
            if has_l2_book
            else 0.0
        )

        # Exact two-segment open[t] mark-to-market (eliminates 2-bar delay so equity & trades reconcile to $0.00!)
        # Segment 1 (close[t-1] -> open[t]): held with old position pos_prev[t]
        # Segment 2 (open[t] -> close[t]):   held with new position pos[t]
        gap_diff = np.empty(n, dtype=np.float64)
        gap_diff[0] = 0.0
        if n > 1:
            gap_diff[1:] = open_p[1:] - close[:-1]
        body_diff = close - open_p

        # Precompute L2 fill prices & same-timestamp mid quotes ONCE on trade event bars
        fill_prices_at_change: np.ndarray | None = None
        l2_mid_at_change: np.ndarray | None = None
        if has_l2_book and len(change_idx) > 0:
            d_ch = delta_pos[change_idx]
            is_buy = d_ch > 0
            fallback_mid = np.where(change_idx > 0, open_p[change_idx], close[change_idx])
            ask0_ch = ask_px_arrs[0][change_idx]
            bid0_ch = bid_px_arrs[0][change_idx]
            valid_ba = (bid0_ch > 0) & (ask0_ch >= bid0_ch)
            mid_ch = np.where(valid_ba, 0.5 * (bid0_ch + ask0_ch), fallback_mid)
            fill_ch = np.where(is_buy, np.where(ask0_ch > 0, ask0_ch, mid_ch), np.where(bid0_ch > 0, bid0_ch, mid_ch))

            if bid_sz_arrs and ask_sz_arrs and market_type == "futures":
                contracts = max(0.01, float(position_size))
                qty_ch = np.abs(d_ch).astype(np.float64) * contracts
                top_sz = np.where(is_buy, ask_sz_arrs[0][change_idx], bid_sz_arrs[0][change_idx])
                sweep_pos = np.flatnonzero(qty_ch > top_sz)
                for k_idx in sweep_pos:
                    bar_i = int(change_idx[k_idx])
                    if is_buy[k_idx]:
                        fill_ch[k_idx] = _walk_l2_book(bar_i, float(qty_ch[k_idx]), ask_px_arrs, ask_sz_arrs, float(mid_ch[k_idx]))
                    else:
                        fill_ch[k_idx] = _walk_l2_book(bar_i, float(qty_ch[k_idx]), bid_px_arrs, bid_sz_arrs, float(mid_ch[k_idx]))
            fill_prices_at_change = fill_ch
            l2_mid_at_change = mid_ch

        if market_type == "futures":
            base_contracts = max(0.01, float(position_size))
            bar_pnl = (pos_prev * gap_diff + pos * body_diff) * (point_value * base_contracts)
            traded_contracts = np.abs(delta_pos) * base_contracts
            if has_l2_book and fill_prices_at_change is not None and l2_mid_at_change is not None:
                l2_impact = np.zeros(n, dtype=np.float64)
                d_ch = delta_pos[change_idx]
                slip_pts = np.where(d_ch > 0, fill_prices_at_change - l2_mid_at_change, l2_mid_at_change - fill_prices_at_change)
                l2_impact[change_idx] = np.maximum(0.0, slip_pts) * np.abs(d_ch) * base_contracts * point_value
                tx_cost = traded_contracts * commission + l2_impact
            else:
                tx_cost = traded_contracts * (commission + slippage * point_value)
            net_bar_pnl = bar_pnl - tx_cost
            equity = initial_capital + np.cumsum(net_bar_pnl)
        else:
            frac = position_size if 0 < position_size <= 1.0 else 0.95
            gap_ret = np.empty(n, dtype=np.float64)
            gap_ret[0] = 0.0
            if n > 1:
                gap_ret[1:] = (open_p[1:] / np.maximum(close[:-1], 1e-12)) - 1.0
            body_ret = (close / np.maximum(open_p, 1e-12)) - 1.0
            gross_ret = (
                (1.0 + pos_prev * frac * gap_ret)
                * (1.0 + pos * frac * body_ret)
                - 1.0
            )
            turnover = np.abs(delta_pos) * frac
            if has_l2_book and fill_prices_at_change is not None and l2_mid_at_change is not None:
                l2_slip_ret = np.zeros(n, dtype=np.float64)
                d_ch = delta_pos[change_idx]
                safe_mid = np.maximum(l2_mid_at_change, 1e-12)
                slip_pct = np.where(d_ch > 0, (fill_prices_at_change - safe_mid) / safe_mid, (safe_mid - fill_prices_at_change) / safe_mid)
                l2_slip_ret[change_idx] = np.maximum(0.0, slip_pct) * np.abs(d_ch) * frac
                strat_ret = gross_ret - turnover * commission - l2_slip_ret
            else:
                strat_ret = gross_ret - turnover * (commission + slippage)
            strat_ret = np.clip(strat_ret, -0.99, 10.0)
            equity = initial_capital * np.cumprod(1.0 + strat_ret)

        # Trade extraction: vectorized fast path for unit {-1,0,1}; exact lifecycle aggregation for partial exits / scale-ins
        if len(change_idx) > 0 and not has_custom_size:
            fill_all = (
                fill_prices_at_change
                if fill_prices_at_change is not None
                else np.where(change_idx > 0, open_p[change_idx], close[change_idx])
            )
            pos_ch = pos[change_idx]
            pos_prev_ch = pos_prev[change_idx]
            sign_ch = np.sign(pos_ch)
            sign_prev_ch = np.sign(pos_prev_ch)
            entry_pos_ch = np.flatnonzero((sign_ch != 0) & (sign_ch != sign_prev_ch))
            exit_pos_ch = np.flatnonzero((sign_prev_ch != 0) & (sign_ch != sign_prev_ch))
            n_closed = min(len(entry_pos_ch), len(exit_pos_ch))
            entry_pos_ch = entry_pos_ch[:n_closed]
            exit_pos_ch = exit_pos_ch[:n_closed]

            e_idx_arr = change_idx[entry_pos_ch]
            x_idx_arr = change_idx[exit_pos_ch]
            sides_arr = sign_ch[entry_pos_ch].astype(np.int8)
            e_px_arr = fill_all[entry_pos_ch]
            x_px_arr = fill_all[exit_pos_ch]
            bars_held_arr = np.maximum(1, x_idx_arr - e_idx_arr)

            if market_type == "futures":
                base_contracts = max(0.01, float(position_size))
                qty_arr = np.abs(pos_ch[entry_pos_ch]) * base_contracts
                gross_arr = (x_px_arr - e_px_arr) * sides_arr * point_value * qty_arr
                comm_unit = commission if has_l2_book else (commission + slippage * point_value)
                comm_arr = 2.0 * qty_arr * comm_unit
            else:
                frac = position_size if 0 < position_size <= 1.0 else 0.95
                eq_entry = np.where(e_idx_arr > 0, equity[np.maximum(0, e_idx_arr - 1)], initial_capital)
                qty_arr = np.maximum(0.0, (eq_entry * np.abs(pos_ch[entry_pos_ch]) * frac) / np.maximum(e_px_arr, 1e-12))
                gross_arr = (x_px_arr - e_px_arr) * sides_arr * qty_arr
                comm_rate = commission if has_l2_book else (commission + slippage)
                comm_arr = (e_px_arr + x_px_arr) * qty_arr * comm_rate

            net_arr = gross_arr - comm_arr
        elif len(change_idx) > 0:
            # Exact full-lifecycle accounting for partial exits (e.g. ±2 -> ±1 -> 0) and pyramiding
            fill_all = (
                fill_prices_at_change
                if fill_prices_at_change is not None
                else np.where(change_idx > 0, open_p[change_idx], close[change_idx])
            )
            pos_ch = pos[change_idx]
            is_fut = market_type == "futures"
            scale_unit = max(0.01, float(position_size)) if is_fut else (position_size if 0 < position_size <= 1.0 else 0.95)
            comm_unit = (commission if has_l2_book else (commission + slippage * point_value)) if is_fut else (commission if has_l2_book else (commission + slippage))

            e_idx_l: list[int] = []
            x_idx_l: list[int] = []
            sides_l: list[int] = []
            e_px_l: list[float] = []
            x_px_l: list[float] = []
            qty_l: list[float] = []
            gross_l: list[float] = []
            comm_l: list[float] = []

            cur_side = 0
            cur_qty = 0.0
            avg_entry = 0.0
            entry_bar = 0
            peak_qty = 0.0
            real_gross = 0.0
            real_comm = 0.0
            w_exit_num = 0.0
            closed_tot = 0.0

            for k in range(len(change_idx)):
                bar_i = int(change_idx[k])
                px = float(fill_all[k])
                new_p = float(pos_ch[k])
                new_side = 1 if new_p > 1e-9 else (-1 if new_p < -1e-9 else 0)
                if is_fut:
                    new_qty = abs(new_p) * scale_unit
                else:
                    eq_prev = float(equity[bar_i - 1]) if bar_i > 0 else initial_capital
                    new_qty = max(0.0, (eq_prev * abs(new_p) * scale_unit) / max(px, 1e-12))

                # 1) Closing or flipping existing position
                if cur_side != 0 and (new_side != cur_side):
                    q_close = cur_qty
                    real_gross += (px - avg_entry) * cur_side * (point_value if is_fut else 1.0) * q_close
                    real_comm += (q_close * comm_unit) if is_fut else (px * q_close * comm_unit)
                    w_exit_num += px * q_close
                    closed_tot += q_close

                    e_idx_l.append(entry_bar)
                    x_idx_l.append(bar_i)
                    sides_l.append(cur_side)
                    e_px_l.append(avg_entry)
                    x_px_l.append(w_exit_num / max(closed_tot, 1e-12))
                    qty_l.append(peak_qty)
                    gross_l.append(real_gross)
                    comm_l.append(real_comm)

                    cur_side = 0
                    cur_qty = 0.0

                # 2) Opening fresh position (from flat or after flip)
                if cur_side == 0 and new_side != 0:
                    cur_side = new_side
                    cur_qty = new_qty
                    avg_entry = px
                    entry_bar = bar_i
                    peak_qty = new_qty
                    real_gross = 0.0
                    real_comm = (new_qty * comm_unit) if is_fut else (px * new_qty * comm_unit)
                    w_exit_num = 0.0
                    closed_tot = 0.0
                elif cur_side != 0 and new_side == cur_side:
                    if new_qty > cur_qty + 1e-9:
                        # Same-side scale-in
                        q_add = new_qty - cur_qty
                        avg_entry = (avg_entry * cur_qty + px * q_add) / new_qty
                        cur_qty = new_qty
                        peak_qty = max(peak_qty, cur_qty)
                        real_comm += (q_add * comm_unit) if is_fut else (px * q_add * comm_unit)
                    elif new_qty < cur_qty - 1e-9:
                        # Same-side partial exit (e.g. 1:2R half TP leaving runner)
                        q_close = cur_qty - new_qty
                        real_gross += (px - avg_entry) * cur_side * (point_value if is_fut else 1.0) * q_close
                        real_comm += (q_close * comm_unit) if is_fut else (px * q_close * comm_unit)
                        w_exit_num += px * q_close
                        closed_tot += q_close
                        cur_qty = new_qty

            n_closed = len(e_idx_l)
            e_idx_arr = np.asarray(e_idx_l, dtype=np.int64)
            x_idx_arr = np.asarray(x_idx_l, dtype=np.int64)
            sides_arr = np.asarray(sides_l, dtype=np.int8)
            e_px_arr = np.asarray(e_px_l, dtype=np.float64)
            x_px_arr = np.asarray(x_px_l, dtype=np.float64)
            bars_held_arr = np.maximum(1, x_idx_arr - e_idx_arr) if n_closed > 0 else np.empty(0, dtype=np.int64)
            qty_arr = np.asarray(qty_l, dtype=np.float64)
            gross_arr = np.asarray(gross_l, dtype=np.float64)
            comm_arr = np.asarray(comm_l, dtype=np.float64)
            net_arr = gross_arr - comm_arr
        else:
            n_closed = 0
            e_idx_arr = np.empty(0, dtype=np.int64)
            x_idx_arr = np.empty(0, dtype=np.int64)
            sides_arr = np.empty(0, dtype=np.int8)
            e_px_arr = np.empty(0, dtype=np.float64)
            x_px_arr = np.empty(0, dtype=np.float64)
            bars_held_arr = np.empty(0, dtype=np.int64)
            qty_arr = np.empty(0, dtype=np.float64)
            gross_arr = np.empty(0, dtype=np.float64)
            comm_arr = np.empty(0, dtype=np.float64)
            net_arr = np.empty(0, dtype=np.float64)

    # Materialize Python dicts for up to the last 5,000 trades returned to UI (prevents 500-trade truncation on t-stat/verdict)
    tail_start = max(0, n_closed - 5000)
    tail_trades: list[dict[str, Any]] = []
    for i in range(tail_start, n_closed):
        e_bar = int(e_idx_arr[i])
        tr_item: dict[str, Any] = {
            "entry_time": str(pd.Timestamp(ts_arr[e_bar]))[:19],
            "exit_time": str(pd.Timestamp(ts_arr[int(x_idx_arr[i])]))[:19],
            "side": "LONG" if int(sides_arr[i]) > 0 else "SHORT",
            "qty": round(float(qty_arr[i]), 6),
            "entry_price": round(float(e_px_arr[i]), 4),
            "exit_price": round(float(x_px_arr[i]), 4),
            "gross_pnl": round(float(gross_arr[i]), 2),
            "commission": round(float(comm_arr[i]), 2),
            "net_pnl": round(float(net_arr[i]), 2),
            "bars_held": int(bars_held_arr[i]),
        }
        if trade_annotations:
            ann_obj = trade_annotations.get(e_bar - 1) or trade_annotations.get(e_bar)
            if isinstance(ann_obj, dict):
                if ann_obj.get("note"):
                    tr_item["note"] = str(ann_obj["note"])
                if isinstance(ann_obj.get("overlays"), list) and ann_obj["overlays"]:
                    tr_item["overlays"] = ann_obj["overlays"]
        tail_trades.append(tr_item)

    if progress_cb:
        progress_cb(82, f"市场体制分类与反事实复盘诊断（{n_closed:,} 笔交易）...")

    # Adaptive A+C Market Regime classification (280x-faster macro-block path for 40M+ 1s bars)
    high_arr = df["high"].to_numpy(dtype=np.float64, copy=False)
    low_arr = df["low"].to_numpy(dtype=np.float64, copy=False)
    regime_codes, atr_arr, regime_window, regime_stride = _classify_market_regimes_fast(
        close, high_arr, low_arr, timeframe=str(strategy.get("timeframe", "1h"))
    )
    diagnostics = _build_counterfactual_diagnostics_vec(
        e_idx=e_idx_arr,
        x_idx=x_idx_arr,
        sides=sides_arr,
        e_px=e_px_arr,
        x_px=x_px_arr,
        qty_arr=qty_arr,
        net_pnl_arr=net_arr,
        tail_trades=tail_trades,
        close=close,
        high=high_arr,
        low=low_arr,
        regime_codes=regime_codes,
        atr=atr_arr,
        market_type=market_type,
        point_value=point_value,
        regime_stride=regime_stride,
    )
    diagnostics["regime_window"] = regime_window

    if progress_cb:
        progress_cb(94, "汇总统计指标与降采样净值曲线...")

    # Drawdown (all vectorized in NumPy; benchmark computed only on downsampled curve points to save 320MB RAM)
    first_price = float(close[0])
    cum_max = np.maximum(initial_capital, np.maximum.accumulate(equity))
    dd_abs_arr = equity - cum_max
    dd_pct_arr = (dd_abs_arr / np.maximum(cum_max, 1e-12)) * 100.0

    final_equity = float(equity[-1])
    net_pnl = final_equity - initial_capital
    total_return_pct = (net_pnl / initial_capital) * 100.0 if initial_capital > 0 else 0.0
    benchmark_return_pct = ((float(close[-1]) / max(first_price, 1e-12)) - 1.0) * 100.0
    max_dd_pct = float(dd_pct_arr.min())
    max_dd_abs = float(dd_abs_arr.min())

    # 50x-faster pure NumPy daily & monthly resampling (avoids Pandas DatetimeIndex.resample on 40M rows!)
    ts_ns = ts_arr.astype("datetime64[ns]").astype(np.int64, copy=False)
    day_ids = ts_ns // 86_400_000_000_000
    if n > 1:
        day_breaks = np.flatnonzero(day_ids[1:] != day_ids[:-1])
        day_ends = np.empty(len(day_breaks) + 1, dtype=np.int64)
        day_ends[:-1] = day_breaks
        day_ends[-1] = n - 1
    else:
        day_ends = np.array([0], dtype=np.int64)

    daily_eq = equity[day_ends]
    daily_ts = pd.DatetimeIndex(ts_arr[day_ends])
    daily = pd.Series(daily_eq, index=daily_ts)
    # Include Day-0 return relative to initial_capital; futures use simple return on initial_capital
    # (immune to negative equity sign-flip), crypto uses geometric equity return.
    prev_daily = np.empty_like(daily_eq)
    prev_daily[0] = initial_capital
    if len(daily_eq) > 1:
        prev_daily[1:] = daily_eq[:-1]
    if market_type == "futures":
        daily_ret_arr = (daily_eq - prev_daily) / max(initial_capital, 1e-12)
    else:
        daily_ret_arr = (daily_eq - prev_daily) / np.maximum(prev_daily, 1e-12)
    ann_factor = 365.0 if market_type == "crypto" else 252.0

    if len(daily_ret_arr) > 2 and float(np.std(daily_ret_arr, ddof=1)) > 0:
        mean_d = float(np.mean(daily_ret_arr))
        std_d = float(np.std(daily_ret_arr, ddof=1))
        sharpe = float((mean_d / std_d) * math.sqrt(ann_factor))
        # Standard institutional Sortino Ratio: RMS downside deviation over ALL days (sqrt(mean(min(0, r)^2)))
        down_dev = math.sqrt(float(np.mean(np.minimum(daily_ret_arr, 0.0) ** 2)))
        sortino = float((mean_d / down_dev) * math.sqrt(ann_factor)) if down_dev > 1e-12 else sharpe
    else:
        sharpe = 0.0
        sortino = 0.0

    days_span = max((float(ts_ns[-1] - ts_ns[0]) / 86_400_000_000_000.0), 1.0)
    years = max(days_span / 365.25, 1.0 / 365.25)
    cagr_pct = (
        ((final_equity / initial_capital) ** (1.0 / years) - 1.0) * 100.0
        if final_equity > 0 and initial_capital > 0
        else -100.0
    )
    calmar = (cagr_pct / abs(max_dd_pct)) if max_dd_pct < 0 else 0.0

    # Vectorized trade stats (pure NumPy, ~0.5ms for 362k trades)
    total_trades = n_closed
    if total_trades > 0:
        win_mask = net_arr > 0.0
        loss_mask = ~win_mask
        n_wins = int(win_mask.sum())
        n_losses = total_trades - n_wins
        win_rate = (n_wins / total_trades) * 100.0
        gross_profit = float(net_arr[win_mask].sum()) if n_wins > 0 else 0.0
        gross_loss = float(np.abs(net_arr[loss_mask]).sum()) if n_losses > 0 else 0.0
        profit_factor = (
            (gross_profit / gross_loss)
            if gross_loss > 0
            else (9.99 if gross_profit > 0 else 0.0)
        )
        avg_win = (gross_profit / n_wins) if n_wins > 0 else 0.0
        avg_loss = (float(net_arr[loss_mask].sum()) / n_losses) if n_losses > 0 else 0.0
        expectancy = float(net_arr.mean())
        long_trades = int((sides_arr > 0).sum())
        short_trades = total_trades - long_trades
        avg_bars = float(bars_held_arr.mean())
    else:
        win_rate = 0.0
        profit_factor = 0.0
        avg_win = 0.0
        avg_loss = 0.0
        expectancy = 0.0
        long_trades = 0
        short_trades = 0
        avg_bars = 0.0

    # Monthly returns computed from ~500 daily points (0.2ms instead of 500ms on 40M rows!)
    monthly = daily.resample("ME").last().dropna()
    monthly_prev = monthly.shift(1)
    if len(monthly_prev) > 0:
        monthly_prev.iloc[0] = initial_capital
    if market_type == "futures":
        # Fixed-contract futures: simple return on initial_capital (sums exactly to total_return_pct, immune to negative equity)
        m_rets = ((monthly - monthly_prev) / max(initial_capital, 1e-12)) * 100.0
    else:
        safe_prev = monthly_prev.where(monthly_prev > 1e-9, initial_capital)
        m_rets = ((monthly - monthly_prev) / safe_prev) * 100.0
    monthly_returns = [
        {"month": idx.strftime("%Y-%m"), "return_pct": round(float(val), 2)}
        for idx, val in m_rets.items()
        if not math.isnan(float(val))
    ]

    # Downsample curves to <= 450 points
    step = max(1, n // 450)
    idx_list = list(range(0, n, step))
    if idx_list[-1] != n - 1:
        idx_list.append(n - 1)

    bench_scale = initial_capital / max(first_price, 1e-12)
    equity_curve = [
        {
            "timestamp": str(pd.Timestamp(ts_arr[i]))[:19],
            "equity": round(float(equity[i]), 2),
            "benchmark": round(float(close[i]) * bench_scale, 2),
            "price": round(float(close[i]), 4),
        }
        for i in idx_list
    ]
    drawdown_curve = [
        {
            "timestamp": str(pd.Timestamp(ts_arr[i]))[:19],
            "drawdown_pct": round(float(dd_pct_arr[i]), 2),
        }
        for i in idx_list
    ]

    # Institutional validation: Deflated Sharpe Ratio (DSR) + CPCV (Purged & Embargoed) + daily PnL map
    from . import database as _db, quant_validation as _qv

    n_trials_est = 1
    try:
        strat_id = strategy.get("id")
        if strat_id:
            n_trials_est = max(1, len(_db.list_backtest_runs(str(strat_id))) + 1)
    except Exception:
        n_trials_est = 1

    dsr_stats = _qv.compute_deflated_sharpe(daily_ret_arr, n_trials=n_trials_est, periods_per_year=ann_factor)
    cpcv_stats = _qv.compute_cpcv_validation(
        daily_ret_arr, n_groups=6, k_test=2, purge_days=2, embargo_days=2, periods_per_year=ann_factor
    )
    daily_pnl_map = {
        str(ts_d)[:10]: round(float(eq_now - eq_prev), 2)
        for ts_d, eq_now, eq_prev in zip(daily_ts, daily_eq, prev_daily)
    }

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    metrics = {
        "initial_capital": round(initial_capital, 2),
        "final_equity": round(final_equity, 2),
        "net_pnl": round(net_pnl, 2),
        "total_return_pct": round(total_return_pct, 2),
        "benchmark_return_pct": round(benchmark_return_pct, 2),
        "cagr_pct": round(cagr_pct, 2),
        "sharpe_ratio": round(sharpe, 2),
        "sortino_ratio": round(sortino, 2),
        "calmar_ratio": round(calmar, 2),
        "max_drawdown_pct": round(max_dd_pct, 2),
        "max_drawdown_abs": round(max_dd_abs, 2),
        "total_trades": total_trades,
        "win_rate_pct": round(win_rate, 2),
        "profit_factor": round(profit_factor, 2),
        "avg_win": round(avg_win, 2),
        "avg_loss": round(avg_loss, 2),
        "expectancy": round(expectancy, 2),
        "long_trades": long_trades,
        "short_trades": short_trades,
        "avg_bars_held": round(avg_bars, 1),
        "bars_count": n,
        "start_date": str(pd.Timestamp(ts_arr[0]))[:19],
        "end_date": str(pd.Timestamp(ts_arr[-1]))[:19],
        "engine": (
            f"FastVector MBO ({elapsed_ms:.0f}ms)"
            if is_mbo
            else (
                f"FastVector L2 ({elapsed_ms:.0f}ms)"
                if l2_schema["is_l2"]
                else f"FastVector ({elapsed_ms:.0f}ms)"
            )
        ),
        "data_level": "MBO" if is_mbo else ("L2" if l2_schema["is_l2"] else "L1"),
        "l2_depth": l2_schema["depth_levels"],
        "avg_spread": round(avg_spread, 4),
        "diagnostics": diagnostics,
        "validation": {
            "dsr": dsr_stats,
            "cpcv": cpcv_stats,
            "queue_fill": queue_fill_sensitivity,
        },
        "daily_pnl": daily_pnl_map,
        **split_meta,
    }

    return {
        "status": "success",
        "metrics": metrics,
        "equity_curve": equity_curve,
        "drawdown_curve": drawdown_curve,
        "trades": tail_trades,
        "monthly_returns": monthly_returns,
    }


# =============================================================================
# Engine 2: Backtrader Turbo (Backward-compatible fallback for bt.Strategy)
# Uses strided EquityCurveAnalyzer (1000x fewer analyzer calls) + Parquet IPC.
# =============================================================================
RUNNER_SCRIPT = r'''
import inspect
import json
import math
import sys
import time
import traceback
from pathlib import Path

import backtrader as bt
import numpy as np
import pandas as pd


class StridedEquityCurveAnalyzer(bt.Analyzer):
    params = (("stride", 1),)

    def start(self):
        self.records = []
        self._i = 0
        self._stride = max(1, int(self.p.stride))

    def next(self):
        if self._i % self._stride == 0:
            dt = self.strategy.datas[0].datetime.datetime(0)
            val = float(self.strategy.broker.getvalue())
            price = float(self.strategy.datas[0].close[0])
            self.records.append((dt, val, price))
        self._i += 1

    def stop(self):
        # Always capture the very last bar
        try:
            dt = self.strategy.datas[0].datetime.datetime(0)
            val = float(self.strategy.broker.getvalue())
            price = float(self.strategy.datas[0].close[0])
            if not self.records or self.records[-1][0] != dt:
                self.records.append((dt, val, price))
        except Exception:
            pass

    def get_analysis(self):
        return self.records


class TradeLogAnalyzer(bt.Analyzer):
    def start(self):
        self.trades = []
        self._open_meta = {}

    def notify_trade(self, trade):
        if trade.justopened:
            dt_open = bt.num2date(trade.dtopen)
            self._open_meta[trade.ref] = {
                "entry_time": dt_open.strftime("%Y-%m-%d %H:%M:%S"),
                "side": "LONG" if trade.size > 0 else "SHORT",
                "qty": abs(float(trade.size)),
                "entry_price": float(trade.price),
            }
        if trade.isclosed:
            meta = self._open_meta.pop(trade.ref, None)
            dt_open = bt.num2date(trade.dtopen)
            dt_close = bt.num2date(trade.dtclose)
            entry_price = meta["entry_price"] if meta else float(trade.price)
            qty = meta["qty"] if meta else abs(float(trade.history[0].event.size)) if trade.history else 1.0
            side = meta["side"] if meta else ("LONG" if trade.long else "SHORT")
            gross_pnl = float(trade.pnl)
            net_pnl = float(trade.pnlcomm)
            commission = gross_pnl - net_pnl
            exit_price = entry_price
            if trade.history:
                try:
                    exit_price = float(trade.history[-1].event.price)
                except Exception:
                    exit_price = entry_price
            self.trades.append({
                "entry_time": meta["entry_time"] if meta else dt_open.strftime("%Y-%m-%d %H:%M:%S"),
                "exit_time": dt_close.strftime("%Y-%m-%d %H:%M:%S"),
                "side": side,
                "qty": round(qty, 6),
                "entry_price": round(entry_price, 4),
                "exit_price": round(exit_price, 4),
                "gross_pnl": round(gross_pnl, 2),
                "commission": round(commission, 2),
                "net_pnl": round(net_pnl, 2),
                "bars_held": int(trade.barlen),
            })

    def get_analysis(self):
        return self.trades


class CryptoPercentSizer(bt.Sizer):
    params = (("fraction", 0.95),)

    def _getsizing(self, comminfo, cash, data, isbuy):
        position = self.broker.getposition(data)
        if position.size != 0:
            return abs(position.size)
        price = float(data.close[0])
        if price <= 0 or cash <= 0:
            return 0.0
        return round((cash * self.p.fraction) / price, 6)


def compute_metrics(records, trades, initial_capital, market_type, total_bars, elapsed_ms):
    if not records:
        raise ValueError("回测未产生任何 K 线净值记录，请检查策略指标周期是否超出数据长度。")

    df_eq = pd.DataFrame(records, columns=["timestamp", "equity", "price"])
    df_eq["ts"] = pd.to_datetime(df_eq["timestamp"])
    first_price = float(df_eq["price"].iloc[0])
    df_eq["benchmark"] = initial_capital * (df_eq["price"] / first_price)
    df_eq["cum_max"] = df_eq["equity"].cummax()
    df_eq["drawdown_abs"] = df_eq["equity"] - df_eq["cum_max"]
    df_eq["drawdown_pct"] = (df_eq["drawdown_abs"] / df_eq["cum_max"]) * 100.0

    final_equity = float(df_eq["equity"].iloc[-1])
    net_pnl = final_equity - initial_capital
    total_return_pct = (net_pnl / initial_capital) * 100.0 if initial_capital > 0 else 0.0
    benchmark_return_pct = ((float(df_eq["price"].iloc[-1]) / first_price) - 1.0) * 100.0
    max_dd_pct = float(df_eq["drawdown_pct"].min())
    max_dd_abs = float(df_eq["drawdown_abs"].min())

    daily = df_eq.set_index("ts")["equity"].resample("1D").last().dropna()
    if market_type == "futures":
        daily_ret = daily.diff().dropna() / max(initial_capital, 1e-12)
    else:
        daily_ret = daily.pct_change().dropna()
    ann_factor = 365.0 if market_type == "crypto" else 252.0

    if len(daily_ret) > 2 and float(daily_ret.std()) > 0:
        sharpe = float((daily_ret.mean() / daily_ret.std()) * math.sqrt(ann_factor))
    else:
        sharpe = 0.0

    downside = daily_ret[daily_ret < 0]
    if len(downside) > 1 and float(downside.std()) > 0:
        sortino = float((daily_ret.mean() / downside.std()) * math.sqrt(ann_factor))
    else:
        sortino = sharpe

    days_span = max((df_eq["ts"].iloc[-1] - df_eq["ts"].iloc[0]).total_seconds() / 86400.0, 1.0)
    years = max(days_span / 365.25, 1.0 / 365.25)
    cagr_pct = (
        ((final_equity / initial_capital) ** (1.0 / years) - 1.0) * 100.0
        if final_equity > 0 and initial_capital > 0
        else -100.0
    )
    calmar = (cagr_pct / abs(max_dd_pct)) if max_dd_pct < 0 else 0.0

    total_trades = len(trades)
    wins = [t["net_pnl"] for t in trades if t["net_pnl"] > 0]
    losses = [t["net_pnl"] for t in trades if t["net_pnl"] <= 0]
    win_rate = (len(wins) / total_trades * 100.0) if total_trades > 0 else 0.0
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    profit_factor = (
        (gross_profit / gross_loss)
        if gross_loss > 0
        else (9.99 if gross_profit > 0 else 0.0)
    )
    avg_win = (gross_profit / len(wins)) if wins else 0.0
    avg_loss = (sum(losses) / len(losses)) if losses else 0.0
    expectancy = (sum(t["net_pnl"] for t in trades) / total_trades) if total_trades > 0 else 0.0
    long_trades = sum(1 for t in trades if t["side"] == "LONG")
    short_trades = sum(1 for t in trades if t["side"] == "SHORT")
    avg_bars = (sum(t["bars_held"] for t in trades) / total_trades) if total_trades > 0 else 0.0

    monthly = df_eq.set_index("ts")["equity"].resample("ME").last().dropna()
    monthly_prev = monthly.shift(1)
    if len(monthly_prev) > 0:
        monthly_prev.iloc[0] = initial_capital
    if market_type == "futures":
        m_rets = ((monthly - monthly_prev) / max(initial_capital, 1e-12)) * 100.0
    else:
        safe_prev = monthly_prev.where(monthly_prev > 1e-9, initial_capital)
        m_rets = ((monthly - monthly_prev) / safe_prev) * 100.0
    monthly_returns = [
        {"month": idx.strftime("%Y-%m"), "return_pct": round(float(val), 2)}
        for idx, val in m_rets.items()
        if not math.isnan(float(val))
    ]

    step = max(1, len(df_eq) // 450)
    sampled = df_eq.iloc[::step].copy()
    if sampled.index[-1] != df_eq.index[-1]:
        sampled = pd.concat([sampled, df_eq.iloc[[-1]]])

    equity_curve = [
        {
            "timestamp": row["timestamp"].strftime("%Y-%m-%d %H:%M:%S")
            if hasattr(row["timestamp"], "strftime")
            else str(row["timestamp"]),
            "equity": round(float(row["equity"]), 2),
            "benchmark": round(float(row["benchmark"]), 2),
            "price": round(float(row["price"]), 4),
        }
        for _, row in sampled.iterrows()
    ]
    drawdown_curve = [
        {
            "timestamp": row["timestamp"].strftime("%Y-%m-%d %H:%M:%S")
            if hasattr(row["timestamp"], "strftime")
            else str(row["timestamp"]),
            "drawdown_pct": round(float(row["drawdown_pct"]), 2),
        }
        for _, row in sampled.iterrows()
    ]

    metrics = {
        "initial_capital": round(initial_capital, 2),
        "final_equity": round(final_equity, 2),
        "net_pnl": round(net_pnl, 2),
        "total_return_pct": round(total_return_pct, 2),
        "benchmark_return_pct": round(benchmark_return_pct, 2),
        "cagr_pct": round(cagr_pct, 2),
        "sharpe_ratio": round(sharpe, 2),
        "sortino_ratio": round(sortino, 2),
        "calmar_ratio": round(calmar, 2),
        "max_drawdown_pct": round(max_dd_pct, 2),
        "max_drawdown_abs": round(max_dd_abs, 2),
        "total_trades": total_trades,
        "win_rate_pct": round(win_rate, 2),
        "profit_factor": round(profit_factor, 2),
        "avg_win": round(avg_win, 2),
        "avg_loss": round(avg_loss, 2),
        "expectancy": round(expectancy, 2),
        "long_trades": long_trades,
        "short_trades": short_trades,
        "avg_bars_held": round(avg_bars, 1),
        "bars_count": total_bars,
        "start_date": str(df_eq["timestamp"].iloc[0])[:19],
        "end_date": str(df_eq["timestamp"].iloc[-1])[:19],
        "engine": f"Backtrader Turbo ({elapsed_ms / 1000:.1f}s)",
    }
    return metrics, equity_curve, drawdown_curve, monthly_returns


def main():
    t0 = time.perf_counter()
    cfg_path = Path(sys.argv[1])
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    df = pd.read_parquet(cfg["data_parquet"])
    df["timestamp"] = pd.to_datetime(df["timestamp"])
    df = df.set_index("timestamp")

    namespace = {"bt": bt, "backtrader": bt, "np": np, "pd": pd, "math": math}
    exec(compile(cfg["code"], "<strategy.py>", "exec"), namespace)

    strategy_cls = None
    if "UserStrategy" in namespace and inspect.isclass(namespace["UserStrategy"]) and issubclass(namespace["UserStrategy"], bt.Strategy):
        strategy_cls = namespace["UserStrategy"]
    else:
        for obj in namespace.values():
            if inspect.isclass(obj) and issubclass(obj, bt.Strategy) and obj is not bt.Strategy:
                strategy_cls = obj
                break

    if strategy_cls is None:
        raise ValueError("策略代码中未找到 `generate_signals(df)` 函数或继承自 `bt.Strategy` 的策略类。")

    cerebro = bt.Cerebro(stdstats=False)
    data_feed = bt.feeds.PandasData(
        dataname=df,
        open="open",
        high="high",
        low="low",
        close="close",
        volume="volume",
        openinterest=-1,
    )
    cerebro.adddata(data_feed, name=cfg["symbol"])
    cerebro.addstrategy(strategy_cls)

    initial_capital = float(cfg["initial_capital"])
    cerebro.broker.setcash(initial_capital)

    market_type = cfg["market_type"]
    commission = float(cfg["commission"])
    slippage = float(cfg["slippage"])
    point_value = float(cfg["point_value"])
    position_size = float(cfg["position_size"])

    if market_type == "futures":
        avg_price = float(df["close"].iloc[0])
        est_margin = max(1000.0, round(avg_price * point_value * 0.08, 2))
        cerebro.broker.setcommission(
            commission=commission,
            mult=point_value,
            margin=est_margin,
            commtype=bt.CommInfoBase.COMM_FIXED,
            stocklike=False,
        )
        if slippage > 0:
            cerebro.broker.set_slippage_fixed(slippage, slip_open=True, slip_limit=True, slip_match=True)
        cerebro.addsizer(bt.sizers.FixedSize, stake=max(1, int(round(position_size))))
    else:
        cerebro.broker.setcommission(
            commission=commission,
            commtype=bt.CommInfoBase.COMM_PERC,
            stocklike=True,
        )
        if slippage > 0:
            cerebro.broker.set_slippage_perc(slippage, slip_open=True, slip_limit=True, slip_match=True)
        frac = position_size if 0 < position_size <= 1.0 else 0.95
        cerebro.addsizer(CryptoPercentSizer, fraction=frac)

    stride = max(1, len(df) // 2500)
    cerebro.addanalyzer(StridedEquityCurveAnalyzer, _name="eq", stride=stride)
    cerebro.addanalyzer(TradeLogAnalyzer, _name="tradelog")

    results = cerebro.run(runonce=True)
    strat = results[0]
    records = strat.analyzers.eq.get_analysis()
    trades = strat.analyzers.tradelog.get_analysis()
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    metrics, equity_curve, drawdown_curve, monthly_returns = compute_metrics(
        records, trades, initial_capital, market_type, len(df), elapsed_ms
    )

    out = {
        "status": "success",
        "metrics": metrics,
        "equity_curve": equity_curve,
        "drawdown_curve": drawdown_curve,
        "trades": trades[-5000:],
        "monthly_returns": monthly_returns,
    }
    Path(cfg["output_json"]).write_text(json.dumps(out), encoding="utf-8")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        err = {
            "status": "error",
            "error_message": f"{type(exc).__name__}: {exc}\n{traceback.format_exc()}",
        }
        cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
        Path(cfg["output_json"]).write_text(json.dumps(err), encoding="utf-8")
        sys.exit(1)
'''


def run_backtest(
    strategy: dict[str, Any],
    code: str,
    start_date: str | None = None,
    end_date: str | None = None,
    split_mode: str = "is",
    is_ratio: float = 0.7,
    timeout_sec: int = 180,
    progress_cb: Any | None = None,
) -> dict[str, Any]:
    """Dual-Engine Backtester:
    1. FastVectorEngine (NumPy): if code defines `generate_signals(df)`, runs in-memory in ~0.1-0.5s on millions of bars.
    2. Backtrader Turbo: if code defines `bt.Strategy`, runs in isolated subprocess with strided analyzer & Parquet IPC.
    """
    if progress_cb:
        progress_cb(10, f"加载本地行情数据 {strategy['symbol']} ({strategy['timeframe']})...")

    full_df = load_market_data(
        symbol=strategy["symbol"],
        timeframe=strategy["timeframe"],
        start_date=start_date,
        end_date=end_date,
    )

    total_bars = len(full_df)
    if progress_cb:
        progress_cb(24, f"切分 {split_mode.upper()} 样本（总计 {total_bars:,} bars）...")
    ratio = max(0.5, min(0.9, float(is_ratio)))
    split_idx = max(30, min(total_bars - 30, int(total_bars * ratio)))
    split_date = str(full_df["timestamp"].iloc[split_idx])[:16]
    is_start = str(full_df["timestamp"].iloc[0])[:16]
    is_end = str(full_df["timestamp"].iloc[split_idx - 1])[:16]
    oos_start = str(full_df["timestamp"].iloc[split_idx])[:16]
    oos_end = str(full_df["timestamp"].iloc[-1])[:16]

    if split_mode == "is":
        df = full_df.iloc[:split_idx]
    elif split_mode == "oos":
        df = full_df.iloc[split_idx:].reset_index(drop=True)
    else:
        df = full_df

    if len(df) < 30:
        raise ValueError(
            f"{split_mode.upper()} 切分后仅有 {len(df)} 根 K 线，至少需要 30 根 K 线才能执行回测。"
        )

    split_meta = {
        "split_mode": split_mode,
        "is_ratio": ratio,
        "split_date": split_date,
        "is_start_date": is_start,
        "is_end_date": is_end,
        "oos_start_date": oos_start,
        "oos_end_date": oos_end,
        "is_bars": split_idx,
        "oos_bars": total_bars - split_idx,
    }

    # Route 1: FastVectorEngine (100x-500x faster!)
    if "def generate_signals" in code:
        try:
            out = _run_vectorized_backtest(df, code, strategy, split_meta, progress_cb=progress_cb)
            if progress_cb:
                progress_cb(100, "回测完成")
            return out
        except Exception as exc:
            return {"status": "error", "error_message": f"{type(exc).__name__}: {exc}"}

    if progress_cb:
        progress_cb(45, f"Backtrader 子进程沙箱回测中（{len(df):,} bars）...")

    # Route 2: Backtrader Turbo fallback for bt.Strategy code
    with tempfile.TemporaryDirectory(prefix="edgefinder_bt_") as tmpdir:
        tmp = Path(tmpdir)
        data_parquet = tmp / "market.parquet"
        runner_py = tmp / "runner.py"
        cfg_json = tmp / "config.json"
        output_json = tmp / "output.json"

        df.to_parquet(data_parquet, index=False)
        runner_py.write_text(RUNNER_SCRIPT, encoding="utf-8")
        cfg_json.write_text(
            json.dumps(
                {
                    "data_parquet": str(data_parquet),
                    "output_json": str(output_json),
                    "code": code,
                    "symbol": strategy["symbol"],
                    "market_type": strategy["market_type"],
                    "initial_capital": strategy["initial_capital"],
                    "commission": strategy["commission"],
                    "slippage": strategy["slippage"],
                    "point_value": strategy["point_value"],
                    "position_size": strategy["position_size"],
                }
            ),
            encoding="utf-8",
        )

        try:
            proc = subprocess.run(
                [sys.executable, str(runner_py), str(cfg_json)],
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        except subprocess.TimeoutExpired:
            return {
                "status": "error",
                "error_message": f"Backtrader 回测执行超时（>{timeout_sec}秒）。建议让 AI 将策略改写为 `generate_signals(df)` 向量化版本，百万级 K 线可在 1 秒内完成。",
            }

        if output_json.exists():
            parsed = json.loads(output_json.read_text(encoding="utf-8"))
            if isinstance(parsed, dict) and isinstance(parsed.get("metrics"), dict):
                parsed["metrics"].update(split_meta)
            return parsed

        return {
            "status": "error",
            "error_message": (proc.stderr or proc.stdout or "回测进程异常退出，未返回结果。").strip(),
        }
