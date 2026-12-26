"""
Pavlovic Orderflow Playbook & Backtesting Bootcamp — Audited High-Fidelity Engine (v3)
======================================================================================
Implements all 15 Pavlovic models (Baseline #00 + Trend #01-#08 + Range #09-#10 +
Daily Profile #11-#12 + Fusion #13-#14) over CME NQ MBO-compiled 1m / 5m bars.

Audited Engineering & Fidelity Guarantees (v3):
- Zero lookahead: IVB (09:30-10:00 ET) only published at minute >= 10:00 ET; Daily RTH
  Profiles strictly lagged (T-1 vs T-2) with holiday half-day exclusion & VA overlap filter;
  Anchored Swing VP truncated at impulse extremum (strictly <= t-1).
- Trigger v3 (Jointly Audited):
  1) Absorption Retest: split into 1-bar rejection (adaptive 1m/5m vol, MBO absorption
     with correct sign + wick/wall_refill) and 2-bar absorption-retest (high-vol absorption
     on t-1 + confirmation close above max(close[t-1], tp[t-1]) on t, day_id guarded).
  2) Wick on Wick Retest: strict wick-zone overlap (low[t] <= prev_body_low, sweeps
     <= 0.25*atr, recovers >= prev_body_low) + volume & selling-pressure exhaustion.
  3) 1min Value Shift: genuine 1-3 bar micro-value shift (prior negative delta test ->
     bullish delta acceptance closing above prior 2-bar body_high & tp, day_id guarded).
- Synchronized multi-bar key-level touch (low_1/low_2/low_3 <= level + tol with anti-chasing
  cap close <= level + 1.5*atr) + structural SL behind multi-bar swing low/high; skips
  overextended setups (raw_risk > max_risk) instead of silently clamping SL inside structure.
- Half-day / holiday EOD flat (t >= e - 2 or minute >= 950), no same-bar exit+reentry,
  and same-bar IVB Protection Level day_stopped update even when TP/SL triggers.
"""
from __future__ import annotations

from typing import Any
import math
import numpy as np
import pandas as pd

from backend.app.backtest_engine import compute_mbo_features


# ---------------------------------------------------------------------------
# 1. Core Causal Vectorized Primitives
# ---------------------------------------------------------------------------

def _rolling_mean_causal(arr: np.ndarray, window: int) -> np.ndarray:
    n = len(arr)
    out = np.empty(n, dtype=np.float64)
    if n == 0:
        return out
    w = max(1, int(window))
    cs = np.empty(n + 1, dtype=np.float64)
    cs[0] = 0.0
    np.cumsum(np.nan_to_num(arr, nan=0.0), out=cs[1:])
    idx = np.arange(n, dtype=np.int64)
    start = np.maximum(0, idx - w + 1)
    counts = (idx - start + 1).astype(np.float64)
    out[:] = (cs[idx + 1] - cs[start]) / counts
    return out


def _rolling_std_causal(arr: np.ndarray, window: int) -> np.ndarray:
    x = np.nan_to_num(arr, nan=0.0)
    mean = _rolling_mean_causal(x, window)
    mean_sq = _rolling_mean_causal(x * x, window)
    var = np.maximum(0.0, mean_sq - mean * mean)
    return np.sqrt(var)


def _compute_atr_causal(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    window: int = 14,
) -> np.ndarray:
    n = len(close)
    tr = np.empty(n, dtype=np.float64)
    if n == 0:
        return tr
    tr[0] = max(high[0] - low[0], 1e-6)
    prev_c = close[:-1]
    tr[1:] = np.maximum(
        high[1:] - low[1:],
        np.maximum(np.abs(high[1:] - prev_c), np.abs(low[1:] - prev_c)),
    )
    atr = _rolling_mean_causal(tr, window)
    return np.maximum(atr, 0.25)


def _infer_bar_minutes(ts: pd.DatetimeIndex) -> int:
    if len(ts) < 2:
        return 1
    ns = ts.asi8
    sample = ns[: min(len(ns), 5000)]
    diffs = np.diff(sample)
    pos = diffs[diffs > 0]
    if len(pos) == 0:
        return 1
    med_min = float(np.median(pos)) / 60e9
    return max(1, int(round(med_min)))


def _shift1(arr: np.ndarray, fill: float | bool = 0.0) -> np.ndarray:
    out = np.empty_like(arr)
    if len(arr) > 0:
        out[0] = fill
        out[1:] = arr[:-1]
    return out


def _shift2(arr: np.ndarray, fill: float | bool = 0.0) -> np.ndarray:
    out = np.empty_like(arr)
    if len(arr) > 0:
        out[: min(2, len(arr))] = fill
        if len(arr) > 2:
            out[2:] = arr[:-2]
    return out


def extract_ny_session_arrays(df: pd.DataFrame) -> dict[str, Any]:
    """Vectorized UTC -> America/New_York session decomposition (DST-aware)."""
    ts = pd.DatetimeIndex(df["timestamp"])
    bar_minutes = _infer_bar_minutes(ts)
    if ts.tz is None:
        ny = ts.tz_localize("UTC").tz_convert("America/New_York")
    else:
        ny = ts.tz_convert("America/New_York")

    day_id = (ny.year * 10000 + ny.month * 100 + ny.day).to_numpy(dtype=np.int32)
    minute_of_day = (ny.hour * 60 + ny.minute).to_numpy(dtype=np.int32)
    is_rth = (minute_of_day >= 570) & (minute_of_day < 960)        # 09:30 - 16:00 ET
    is_ivb = (minute_of_day >= 570) & (minute_of_day < 600)        # 09:30 - 10:00 ET
    is_post_ivb = (minute_of_day >= 600) & (minute_of_day < 955)   # 10:00 - 15:55 ET
    return {
        "bar_minutes": bar_minutes,
        "day_id": day_id,
        "minute_of_day": minute_of_day,
        "is_rth": is_rth,
        "is_ivb": is_ivb,
        "is_post_ivb": is_post_ivb,
    }


def _vp_from_slice(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    volume: np.ndarray,
    delta: np.ndarray | None = None,
    bins: int = 24,
    va_pct: float = 0.68,
) -> tuple[float, float, float, float, float, float]:
    """
    Pure-NumPy interval-distributed Volume Profile + masked Price-Level Delta Footprint.
    """
    if len(close) == 0:
        return (np.nan, np.nan, np.nan, 0.5, np.nan, np.nan)
    lo = float(np.min(low))
    hi = float(np.max(high))
    rng = hi - lo
    if rng <= 1e-9 or float(np.sum(volume)) <= 0.0:
        mid = float(close[-1])
        return (mid, mid, mid, 0.5, mid, mid)

    inv_step = bins / rng
    b_lo = np.clip(np.floor((low - lo) * inv_step).astype(np.int64), 0, bins - 1)
    b_hi = np.clip(np.floor((high - lo) * inv_step).astype(np.int64), 0, bins - 1)
    span = (b_hi - b_lo + 1).astype(np.float64)

    v_per = volume / span
    v_diff = np.zeros(bins + 1, dtype=np.float64)
    np.add.at(v_diff, b_lo, v_per)
    np.add.at(v_diff, b_hi + 1, -v_per)
    vol_hist = np.maximum(0.0, np.cumsum(v_diff[:-1]))

    total_vol = float(np.sum(vol_hist))
    if total_vol <= 0.0:
        mid = (lo + hi) * 0.5
        return (hi, mid, lo, 0.5, mid, mid)

    poc_bin = int(np.argmax(vol_hist))
    target_vol = total_vol * va_pct
    acc = float(vol_hist[poc_bin])
    l_idx = poc_bin
    r_idx = poc_bin
    prefer_right = True
    while acc < target_vol and (l_idx > 0 or r_idx < bins - 1):
        v_left = float(vol_hist[l_idx - 1]) if l_idx > 0 else -1.0
        v_right = float(vol_hist[r_idx + 1]) if r_idx < bins - 1 else -1.0
        if v_right > v_left or (v_right == v_left and prefer_right and r_idx < bins - 1):
            r_idx += 1
            acc += float(vol_hist[r_idx])
            prefer_right = False
        else:
            l_idx -= 1
            acc += float(vol_hist[l_idx])
            prefer_right = True

    step = rng / bins
    poc = lo + (poc_bin + 0.5) * step
    val = lo + l_idx * step
    vah = lo + (r_idx + 1) * step
    poc_rel_pos = (poc - lo) / rng

    if delta is not None and len(delta) == len(close):
        d_per = delta / span
        d_diff = np.zeros(bins + 1, dtype=np.float64)
        np.add.at(d_diff, b_lo, d_per)
        np.add.at(d_diff, b_hi + 1, -d_per)
        d_hist = np.cumsum(d_diff[:-1])

        non_empty = vol_hist > 1e-9
        if np.any(non_empty):
            d_pos = np.where(non_empty, d_hist, -np.inf)
            d_neg = np.where(non_empty, d_hist, np.inf)
            pos_bin = int(np.argmax(d_pos))
            neg_bin = int(np.argmin(d_neg))
            max_pos_delta_px = (lo + (pos_bin + 0.5) * step) if d_hist[pos_bin] > 0 else val
            max_neg_delta_px = (lo + (neg_bin + 0.5) * step) if d_hist[neg_bin] < 0 else vah
        else:
            max_pos_delta_px = val
            max_neg_delta_px = vah
    else:
        max_pos_delta_px = val
        max_neg_delta_px = vah

    return (vah, poc, val, poc_rel_pos, max_pos_delta_px, max_neg_delta_px)


# ---------------------------------------------------------------------------
# 2. Precomputed Daily Context (IVB + Lagged Daily RTH Profiles + Trigger v3)
# ---------------------------------------------------------------------------

def build_pavlovic_context(
    df: pd.DataFrame,
    ivb_proj_mult: float = 1.0,
) -> dict[str, Any]:
    """
    Build all strictly causal arrays shared across the 15 Pavlovic models (v3).
    """
    n = len(df)
    open_p = df["open"].to_numpy(dtype=np.float64)
    high = df["high"].to_numpy(dtype=np.float64)
    low = df["low"].to_numpy(dtype=np.float64)
    close = df["close"].to_numpy(dtype=np.float64)
    volume = df["volume"].to_numpy(dtype=np.float64)

    has_mbo = "mbo_delta" in df.columns
    if has_mbo:
        delta = df["mbo_delta"].to_numpy(dtype=np.float64)
        buy_vol = df["mbo_trade_buy_vol"].to_numpy(dtype=np.float64)
        sell_vol = df["mbo_trade_sell_vol"].to_numpy(dtype=np.float64)
        mbo = compute_mbo_features(df)
        absorption = np.asarray(mbo["mbo_absorption"], dtype=np.float64)
        wall_refill = np.asarray(mbo["mbo_wall_refill"], dtype=np.float64)
    else:
        body = close - open_p
        rng_bar = np.maximum(high - low, 1e-6)
        delta = volume * np.clip(body / rng_bar, -1.0, 1.0)
        buy_vol = np.maximum(0.0, (volume + delta) * 0.5)
        sell_vol = np.maximum(0.0, (volume - delta) * 0.5)
        absorption = np.zeros(n, dtype=np.float64)
        wall_refill = np.zeros(n, dtype=np.float64)

    sess = extract_ny_session_arrays(df)
    bar_min = int(sess["bar_minutes"])
    day_id = sess["day_id"]
    minute_of_day = sess["minute_of_day"]
    is_rth = sess["is_rth"]
    is_ivb = sess["is_ivb"]
    is_post_ivb = sess["is_post_ivb"]

    stat_win = max(12, int(round(30 / bar_min)))
    full_rth_bars = int(round(390 / bar_min))
    min_full_rth_bars = max(10, int(round(0.70 * full_rth_bars)))

    atr = _compute_atr_causal(high, low, close, window=14)
    vol_ma = np.maximum(_rolling_mean_causal(volume, stat_win), 1.0)
    buy_ma = np.maximum(_rolling_mean_causal(buy_vol, stat_win), 1.0)
    sell_ma = np.maximum(_rolling_mean_causal(sell_vol, stat_win), 1.0)
    delta_std = np.maximum(_rolling_std_causal(delta, stat_win), 1.0)
    abs_ma = np.maximum(_rolling_mean_causal(np.abs(absorption), stat_win), 1e-6)

    # ---- Day boundaries ----
    day_changes = np.flatnonzero(np.diff(day_id) != 0) + 1
    day_starts = np.concatenate(([0], day_changes))
    day_ends = np.concatenate((day_changes, [n]))

    # ---- Per-day IVB & Strictly Lagged Daily RTH Profiles ----
    ivb_high = np.full(n, np.nan, dtype=np.float64)
    ivb_low = np.full(n, np.nan, dtype=np.float64)
    ivb_vah = np.full(n, np.nan, dtype=np.float64)
    ivb_poc = np.full(n, np.nan, dtype=np.float64)
    ivb_val = np.full(n, np.nan, dtype=np.float64)
    ivb_proj_up = np.full(n, np.nan, dtype=np.float64)
    ivb_proj_dn = np.full(n, np.nan, dtype=np.float64)
    ivb_choppy = np.zeros(n, dtype=np.bool_)

    prev_vah = np.full(n, np.nan, dtype=np.float64)
    prev_poc = np.full(n, np.nan, dtype=np.float64)
    prev_val = np.full(n, np.nan, dtype=np.float64)
    prev_high = np.full(n, np.nan, dtype=np.float64)
    prev_low = np.full(n, np.nan, dtype=np.float64)
    prev_delta_def_long = np.full(n, np.nan, dtype=np.float64)
    prev_delta_def_short = np.full(n, np.nan, dtype=np.float64)
    daily_bias = np.zeros(n, dtype=np.int8)
    rth_cvd = np.zeros(n, dtype=np.float64)

    t1_prof: dict[str, float] | None = None
    t2_prof: dict[str, float] | None = None
    day_slices: list[tuple[int, int, int]] = []

    for s, e in zip(day_starts, day_ends):
        s_i, e_i = int(s), int(e)
        d_rth = is_rth[s_i:e_i]
        d_ivb = is_ivb[s_i:e_i]
        d_post = is_post_ivb[s_i:e_i]
        rth_idx = np.flatnonzero(d_rth)
        rth_start = (s_i + int(rth_idx[0])) if len(rth_idx) > 0 else s_i
        day_slices.append((s_i, e_i, rth_start))

        if t1_prof is not None:
            prev_vah[s_i:e_i] = t1_prof["vah"]
            prev_poc[s_i:e_i] = t1_prof["poc"]
            prev_val[s_i:e_i] = t1_prof["val"]
            prev_high[s_i:e_i] = t1_prof["hi"]
            prev_low[s_i:e_i] = t1_prof["lo"]
            prev_delta_def_long[s_i:e_i] = t1_prof["def_long"]
            prev_delta_def_short[s_i:e_i] = t1_prof["def_short"]
            if t2_prof is not None:
                v1_lo, v1_hi = t1_prof["val"], t1_prof["vah"]
                v2_lo, v2_hi = t2_prof["val"], t2_prof["vah"]
                inter = max(0.0, min(v1_hi, v2_hi) - max(v1_lo, v2_lo))
                min_w = max(min(v1_hi - v1_lo, v2_hi - v2_lo), 1e-6)
                if (inter / min_w) <= 0.60:
                    if v1_lo > v2_lo and v1_hi > v2_hi:
                        daily_bias[s_i:e_i] = 1
                    elif v1_lo < v2_lo and v1_hi < v2_hi:
                        daily_bias[s_i:e_i] = -1

        if len(rth_idx) > 0:
            rth_cvd[s_i + rth_idx] = np.cumsum(delta[s_i + rth_idx])

        ivb_idx = np.flatnonzero(d_ivb)
        post_idx = np.flatnonzero(d_post)
        if len(ivb_idx) >= max(3, int(round(15 / bar_min))) and len(post_idx) > 0:
            g_ivb = s_i + ivb_idx
            ih = float(np.max(high[g_ivb]))
            il = float(np.min(low[g_ivb]))
            ir = max(ih - il, 0.25)
            i_vah, i_poc, i_val, _, _, _ = _vp_from_slice(
                high[g_ivb], low[g_ivb], close[g_ivb], volume[g_ivb], bins=20
            )
            net_disp = abs(float(close[g_ivb[-1]] - open_p[g_ivb[0]]))
            choppy = (net_disp / ir) < 0.45

            g_post = s_i + post_idx
            ivb_high[g_post] = ih
            ivb_low[g_post] = il
            ivb_vah[g_post] = i_vah
            ivb_poc[g_post] = i_poc
            ivb_val[g_post] = i_val
            ivb_proj_up[g_post] = ih + ivb_proj_mult * ir
            ivb_proj_dn[g_post] = il - ivb_proj_mult * ir
            ivb_choppy[g_post] = choppy

        if len(rth_idx) >= min_full_rth_bars:
            g_rth = s_i + rth_idx
            vah, poc, val, _, _, _ = _vp_from_slice(
                high[g_rth], low[g_rth], close[g_rth], volume[g_rth], delta[g_rth], bins=32
            )
            hi_d = float(np.max(high[g_rth]))
            lo_d = float(np.min(low[g_rth]))
            va_w = max(vah - val, 1.0)
            tp_rth = (high[g_rth] + low[g_rth] + close[g_rth]) / 3.0
            near_val = np.abs(tp_rth - val) <= 0.25 * va_w
            near_vah = np.abs(tp_rth - vah) <= 0.25 * va_w
            if np.any(near_val):
                _, _, _, _, def_l, _ = _vp_from_slice(
                    high[g_rth[near_val]], low[g_rth[near_val]], close[g_rth[near_val]],
                    volume[g_rth[near_val]], delta[g_rth[near_val]], bins=12,
                )
            else:
                def_l = val
            if np.any(near_vah):
                _, _, _, _, _, def_s = _vp_from_slice(
                    high[g_rth[near_vah]], low[g_rth[near_vah]], close[g_rth[near_vah]],
                    volume[g_rth[near_vah]], delta[g_rth[near_vah]], bins=12,
                )
            else:
                def_s = vah

            t2_prof = t1_prof
            t1_prof = {
                "vah": vah, "poc": poc, "val": val,
                "hi": hi_d, "lo": lo_d,
                "def_long": def_l, "def_short": def_s,
            }

    # ---- Multi-Bar Day Guards & Structural Low/High Arrays ----
    same_day_1 = np.zeros(n, dtype=np.bool_)
    same_day_2 = np.zeros(n, dtype=np.bool_)
    if n > 1:
        same_day_1[1:] = (day_id[1:] == day_id[:-1])
    if n > 2:
        same_day_2[2:] = (day_id[2:] == day_id[:-2]) & same_day_1[2:]

    prev_low_1 = _shift1(low, low[0] if n > 0 else 0.0)
    prev_high_1 = _shift1(high, high[0] if n > 0 else 0.0)
    prev_low_2 = _shift2(low, low[0] if n > 0 else 0.0)
    prev_high_2 = _shift2(high, high[0] if n > 0 else 0.0)

    low_2 = np.where(same_day_1, np.minimum(low, prev_low_1), low)
    high_2 = np.where(same_day_1, np.maximum(high, prev_high_1), high)
    low_3 = np.where(same_day_2, np.minimum(low_2, prev_low_2), low_2)
    high_3 = np.where(same_day_2, np.maximum(high_2, prev_high_2), high_2)

    # ---- Three Canonical Pavlovic Entry Triggers (Jointly Audited v3) ----
    bar_rng = np.maximum(high - low, 0.25)
    body_low = np.minimum(open_p, close)
    body_high = np.maximum(open_p, close)
    lower_wick = body_low - low
    upper_wick = high - body_high
    close_pos = (close - low) / bar_rng
    tp_all = (high + low + close) / 3.0

    prev_body_low = _shift1(body_low, body_low[0] if n > 0 else 0.0)
    prev_body_high = _shift1(body_high, body_high[0] if n > 0 else 0.0)
    prev_body_low_2 = _shift2(body_low, body_low[0] if n > 0 else 0.0)
    prev_body_high_2 = _shift2(body_high, body_high[0] if n > 0 else 0.0)
    prev_close = _shift1(close, close[0] if n > 0 else 0.0)
    prev_tp = _shift1(tp_all, tp_all[0] if n > 0 else 0.0)
    prev_tp_2 = _shift2(tp_all, tp_all[0] if n > 0 else 0.0)
    prev_lw = _shift1(lower_wick, 0.0)
    prev_uw = _shift1(upper_wick, 0.0)
    prev_rng = _shift1(bar_rng, bar_rng[0] if n > 0 else 0.25)
    prev_vol = _shift1(volume, 0.0)
    prev_vol_ma = _shift1(vol_ma, 1.0)
    prev_delta = _shift1(delta, 0.0)
    prev_delta_2 = _shift2(delta, 0.0)
    prev_abs = _shift1(absorption, 0.0)
    prev_abs_ma = _shift1(abs_ma, 1e-6)
    prev_sell_vol = _shift1(sell_vol, 0.0)
    prev_sell_ma = _shift1(sell_ma, 1.0)
    prev_buy_vol = _shift1(buy_vol, 0.0)
    prev_buy_ma = _shift1(buy_ma, 1.0)

    # 1) Absorption Retest v3 (split into 1-bar rejection & 2-bar absorption+confirmation)
    #    Volume threshold adapts to 1m vs 5m (protects 5m midday U-shaped volume on #11)
    v_mult_1 = 1.05 if bar_min == 1 else 0.85
    v_mult_prev = 1.15 if bar_min == 1 else 0.95

    abs_bull_1 = (
        (volume >= v_mult_1 * vol_ma)
        & (
            (
                ((delta < -0.80 * delta_std) | (sell_vol > 1.35 * sell_ma))
                & (lower_wick >= 0.32 * bar_rng)
                & (lower_wick > upper_wick)
                & ((close >= open_p) | (close_pos >= 0.60))
            )
            | (
                (absorption < -1.0 * abs_ma)
                & (close_pos >= 0.52)
                & ((wall_refill >= 0.0) | (lower_wick >= 0.25 * bar_rng))
            )
        )
    )
    abs_bear_1 = (
        (volume >= v_mult_1 * vol_ma)
        & (
            (
                ((delta > 0.80 * delta_std) | (buy_vol > 1.35 * buy_ma))
                & (upper_wick >= 0.32 * bar_rng)
                & (upper_wick > lower_wick)
                & ((close <= open_p) | (close_pos <= 0.40))
            )
            | (
                (absorption > 1.0 * abs_ma)
                & (close_pos <= 0.48)
                & ((wall_refill <= 0.0) | (upper_wick >= 0.25 * bar_rng))
            )
        )
    )

    # 2-bar Absorption Retest: high-vol absorption on t-1, confirmation close on t
    abs_bull_2 = (
        same_day_1
        & (prev_vol >= v_mult_prev * prev_vol_ma)
        & (volume >= 0.70 * vol_ma)
        & ((prev_abs < -1.1 * prev_abs_ma) | (prev_sell_vol > 1.45 * prev_sell_ma))
        & (low >= prev_low_1 - 0.15 * atr)
        & (close > open_p)
        & (close > np.maximum(prev_close, prev_tp))
    )
    abs_bear_2 = (
        same_day_1
        & (prev_vol >= v_mult_prev * prev_vol_ma)
        & (volume >= 0.70 * vol_ma)
        & ((prev_abs > 1.1 * prev_abs_ma) | (prev_buy_vol > 1.45 * prev_buy_ma))
        & (high <= prev_high_1 + 0.15 * atr)
        & (close < open_p)
        & (close < np.minimum(prev_close, prev_tp))
    )

    abs_bull = abs_bull_1 | abs_bull_2
    abs_bear = abs_bear_1 | abs_bear_2

    # 2) Wick on Wick Retest v3: strict wick-zone overlap + volume & pressure exhaustion
    wow_bull = (
        same_day_1
        & (prev_lw >= 0.25 * prev_rng)
        & (lower_wick >= 0.28 * bar_rng)
        & (low <= prev_body_low)
        & (low >= prev_low_1 - 0.25 * atr)
        & (close >= prev_body_low)
        & ((close > open_p) | (close_pos >= 0.60))
        & (np.maximum(volume, prev_vol) >= 0.85 * vol_ma)
        & ((prev_delta < 0.0) | (delta < 0.0) | (prev_sell_vol >= 0.90 * prev_sell_ma))
        & ((delta > prev_delta) | (delta > 0.0))
    )
    wow_bear = (
        same_day_1
        & (prev_uw >= 0.25 * prev_rng)
        & (upper_wick >= 0.28 * bar_rng)
        & (high >= prev_body_high)
        & (high <= prev_high_1 + 0.25 * atr)
        & (close <= prev_body_high)
        & ((close < open_p) | (close_pos <= 0.40))
        & (np.maximum(volume, prev_vol) >= 0.85 * vol_ma)
        & ((prev_delta > 0.0) | (delta > 0.0) | (prev_buy_vol >= 0.90 * prev_buy_ma))
        & ((delta < prev_delta) | (delta < 0.0))
    )

    # 3) 1min Value Shift v3: 1-3 bar micro-value shift (replaces lagging 5/15 VWAP cross)
    vs_bull = (
        same_day_2
        & (np.minimum(prev_delta, prev_delta_2) < 0.0)
        & (delta > 0.30 * delta_std)
        & (volume >= 0.85 * vol_ma)
        & (close > open_p)
        & (close > np.maximum(prev_body_high, prev_body_high_2))
        & (close > np.maximum(prev_tp, prev_tp_2))
    )
    vs_bear = (
        same_day_2
        & (np.maximum(prev_delta, prev_delta_2) > 0.0)
        & (delta < -0.30 * delta_std)
        & (volume >= 0.85 * vol_ma)
        & (close < open_p)
        & (close < np.minimum(prev_body_low, prev_body_low_2))
        & (close < np.minimum(prev_tp, prev_tp_2))
    )

    # 4) Big Both-Sides Clash (Momentum & PF Big Trade 100 proxy; includes 2-bar PF absorption)
    prev_sell_big = same_day_1 & (prev_sell_vol >= 1.5 * prev_sell_ma)
    prev_buy_big = same_day_1 & (prev_buy_vol >= 1.5 * prev_buy_ma)

    big_both = (buy_vol >= 1.6 * buy_ma) & (sell_vol >= 1.6 * sell_ma)
    big_both_bull = (
        (big_both & (close > open_p) & (close_pos >= 0.60))
        | (prev_sell_big & (buy_vol >= 1.5 * buy_ma) & (close > prev_body_high) & (close > open_p))
    )
    big_both_bear = (
        (big_both & (close < open_p) & (close_pos <= 0.40))
        | (prev_buy_big & (sell_vol >= 1.5 * sell_ma) & (close < prev_body_low) & (close < open_p))
    )

    # 5) Intraday RTH CVD Divergence (5-bar lookback, strictly inside RTH)
    cvd_div_bull = np.zeros(n, dtype=np.bool_)
    cvd_div_bear = np.zeros(n, dtype=np.bool_)
    if n > 6:
        low_min_5 = np.minimum.reduce([low[6 - k : n - k] for k in range(1, 6)])
        high_max_5 = np.maximum.reduce([high[6 - k : n - k] for k in range(1, 6)])
        cvd_min_5 = np.minimum.reduce([rth_cvd[6 - k : n - k] for k in range(1, 6)])
        cvd_max_5 = np.maximum.reduce([rth_cvd[6 - k : n - k] for k in range(1, 6)])
        rth_ok = minute_of_day[6:] >= (570 + 6 * bar_min)
        cvd_div_bull[6:] = rth_ok & (low[6:] <= low_min_5) & (rth_cvd[6:] > cvd_min_5)
        cvd_div_bear[6:] = rth_ok & (high[6:] >= high_max_5) & (rth_cvd[6:] < cvd_max_5)

    return {
        "n": n, "bar_min": bar_min, "ts": df["timestamp"].to_numpy(),
        "open": open_p, "high": high, "low": low, "close": close,
        "low_2": low_2, "high_2": high_2, "low_3": low_3, "high_3": high_3,
        "volume": volume, "delta": delta, "buy_vol": buy_vol, "sell_vol": sell_vol,
        "absorption": absorption, "wall_refill": wall_refill, "atr": atr,
        "day_id": day_id, "minute_of_day": minute_of_day,
        "is_rth": is_rth, "is_ivb": is_ivb, "is_post_ivb": is_post_ivb,
        "day_slices": day_slices,
        "ivb_high": ivb_high, "ivb_low": ivb_low,
        "ivb_vah": ivb_vah, "ivb_poc": ivb_poc, "ivb_val": ivb_val,
        "ivb_proj_up": ivb_proj_up, "ivb_proj_dn": ivb_proj_dn,
        "ivb_choppy": ivb_choppy,
        "prev_vah": prev_vah, "prev_poc": prev_poc, "prev_val": prev_val,
        "prev_high": prev_high, "prev_low": prev_low,
        "prev_delta_def_long": prev_delta_def_long,
        "prev_delta_def_short": prev_delta_def_short,
        "daily_bias": daily_bias,
        "rth_cvd": rth_cvd,
        "abs_bull": abs_bull, "abs_bear": abs_bear,
        "abs_bull_1": abs_bull_1, "abs_bear_1": abs_bear_1,
        "abs_bull_2": abs_bull_2, "abs_bear_2": abs_bear_2,
        "wow_bull": wow_bull, "wow_bear": wow_bear,
        "vs_bull": vs_bull, "vs_bear": vs_bear,
        "big_both_bull": big_both_bull, "big_both_bear": big_both_bear,
        "cvd_div_bull": cvd_div_bull, "cvd_div_bear": cvd_div_bear,
    }


# ---------------------------------------------------------------------------
# 3. Synchronized Key-Level Touch & Structural SL Helpers (v3)
# ---------------------------------------------------------------------------

def _trigger_span_at(
    t: int,
    t1: np.ndarray,
    t2: np.ndarray | None = None,
    t3: np.ndarray | None = None,
) -> int:
    """
    Returns a 3-bit trigger span mask at index t:
      bit 0 (1): 1-bar trigger fired
      bit 1 (2): 2-bar trigger fired
      bit 2 (4): 3-bar trigger fired
    Returns 0 if no trigger fired. Allows _match_level_long/short to cascade 1 -> 2 -> 3
    without prematurely short-circuiting valid multi-bar touches.
    """
    mask = 1 if t1[t] else 0
    if t2 is not None and t2[t]:
        mask |= 2
    if t3 is not None and t3[t]:
        mask |= 4
    return mask


def _match_level_long(
    t: int,
    level: float,
    tol: float,
    span_mask: int,
    low: np.ndarray,
    low_2: np.ndarray,
    low_3: np.ndarray,
    close: np.ndarray,
    atr: np.ndarray,
    below_buf: float = 0.30,
    chase_cap: float = 1.50,
) -> tuple[bool, float]:
    """Cascading (1 -> 2 -> 3 bar) synchronized key-level touch check + structural SL wick."""
    if span_mask == 0:
        return False, 0.0
    if not ((level - below_buf * atr[t]) <= close[t] <= (level + chase_cap * atr[t])):
        return False, 0.0
    if (span_mask & 1) and low[t] <= level + tol:
        return True, float(low[t])
    if (span_mask & 2) and low_2[t] <= level + tol:
        return True, float(low_2[t])
    if (span_mask & 4) and low_3[t] <= level + tol:
        return True, float(low_3[t])
    return False, 0.0


def _match_level_short(
    t: int,
    level: float,
    tol: float,
    span_mask: int,
    high: np.ndarray,
    high_2: np.ndarray,
    high_3: np.ndarray,
    close: np.ndarray,
    atr: np.ndarray,
    above_buf: float = 0.30,
    chase_cap: float = 1.50,
) -> tuple[bool, float]:
    """Cascading (1 -> 2 -> 3 bar) synchronized key-level touch check + structural SL wick."""
    if span_mask == 0:
        return False, 0.0
    if not ((level - chase_cap * atr[t]) <= close[t] <= (level + above_buf * atr[t])):
        return False, 0.0
    if (span_mask & 1) and high[t] >= level - tol:
        return True, float(high[t])
    if (span_mask & 2) and high_2[t] >= level - tol:
        return True, float(high_2[t])
    if (span_mask & 4) and high_3[t] >= level - tol:
        return True, float(high_3[t])
    return False, 0.0


# ---------------------------------------------------------------------------
# 4. Shared Intraday Risk & Position Manager (v3 — Audited)
#    - Conservative order: EOD -> SL -> TP (2->1 Partial + same-bar BE) -> BE -> IVB Proj
#    - Always sets day_stopped when IVB Proj is reached (even if TP/SL closed on same bar!)
#    - Skips overextended entries (raw_risk > max_risk) instead of clamping SL inside structure
# ---------------------------------------------------------------------------

class _TradeState:
    __slots__ = (
        "pos", "init_qty", "entry_px", "sl", "tp", "be_trigger", "be_moved",
        "partial_taken", "runner_mode", "trades_today", "day_stopped",
        "risk_usd", "point_value", "contract_step", "max_contracts",
        "annotations",
    )

    def __init__(
        self,
        risk_usd: float | None = None,
        point_value: float = 20.0,
        contract_step: float = 0.1,
        max_contracts: float = 10.0,
    ) -> None:
        self.risk_usd = risk_usd
        self.point_value = float(point_value)
        self.contract_step = max(0.01, float(contract_step))
        self.max_contracts = max(self.contract_step, float(max_contracts))
        self.annotations: dict[int, dict[str, Any]] = {}
        self.reset_day()

    def reset_day(self) -> None:
        self.pos = 0.0
        self.init_qty = 0.0
        self.entry_px = 0.0
        self.sl = 0.0
        self.tp = 0.0
        self.be_trigger = 0.0
        self.be_moved = False
        self.partial_taken = False
        self.runner_mode = False
        self.trades_today = 0
        self.day_stopped = False

    def manage_bar(
        self,
        high_t: float,
        low_t: float,
        close_t: float,
        minute_t: int,
        is_session_end: bool = False,
        proj_up: float = np.nan,
        proj_dn: float = np.nan,
        ivb_dir: int = 0,
    ) -> bool:
        """Returns True if position was fully closed on this bar (blocks same-bar re-entry)."""
        exited = False
        was_in_pos = self.pos != 0.0

        # Check IVB Protection Level hit (state update never skipped by early exit!)
        proj_hit = False
        if not self.day_stopped and ivb_dir != 0:
            if ivb_dir == 1 and not np.isnan(proj_up) and high_t >= proj_up:
                proj_hit = True
            elif ivb_dir == -1 and not np.isnan(proj_dn) and low_t <= proj_dn:
                proj_hit = True

        # 1) Force flat before EOD or holiday half-day close
        if minute_t >= 950 or is_session_end:
            if was_in_pos:
                self.pos = 0.0
                exited = True
            if proj_hit:
                self.day_stopped = True
            return exited

        # 2) Manage open position (conservative SL-first order)
        if self.pos > 0:
            if low_t <= self.sl:
                self.pos = 0.0
                exited = True
            else:
                if not self.partial_taken and high_t >= self.tp:
                    if self.runner_mode:
                        self.pos = round(self.init_qty * 0.5, 6)
                        self.partial_taken = True
                        self.sl = max(self.sl, self.entry_px)
                        self.be_moved = True
                        if close_t <= self.sl:
                            self.pos = 0.0
                            exited = True
                    else:
                        self.pos = 0.0
                        exited = True
                if not exited and not self.be_moved and high_t >= self.be_trigger:
                    self.sl = self.entry_px
                    self.be_moved = True
        elif self.pos < 0:
            if high_t >= self.sl:
                self.pos = 0.0
                exited = True
            else:
                if not self.partial_taken and low_t <= self.tp:
                    if self.runner_mode:
                        self.pos = -round(self.init_qty * 0.5, 6)
                        self.partial_taken = True
                        self.sl = min(self.sl, self.entry_px)
                        self.be_moved = True
                        if close_t >= self.sl:
                            self.pos = 0.0
                            exited = True
                    else:
                        self.pos = 0.0
                        exited = True
                if not exited and not self.be_moved and low_t <= self.be_trigger:
                    self.sl = self.entry_px
                    self.be_moved = True

        # 3) Apply IVB Protection Level daily cutoff AFTER conservative SL/TP check
        if proj_hit:
            self.day_stopped = True
            if self.pos != 0.0:
                if (ivb_dir == 1 and self.pos > 0) or (ivb_dir == -1 and self.pos < 0):
                    self.pos = 0.0
                    exited = True

        return exited

    def _compute_qty(self, risk_pts: float, runner_mode: bool) -> float:
        if self.risk_usd is None or self.risk_usd <= 0.0:
            return 2.0 if runner_mode else 1.0
        # Fixed-dollar 1R sizing discretized to contract_step (e.g. 0.1 NQ = 1 MNQ).
        # For runner_mode, use 2 * step so 50% partial exit stays on exact contract_step!
        step = (2.0 * self.contract_step) if runner_mode else self.contract_step
        max_cap = max(step, math.floor(self.max_contracts / step + 1e-9) * step)
        raw_qty = self.risk_usd / max(risk_pts * self.point_value, 1e-6)
        discretized = round(raw_qty / step) * step
        qty = min(max_cap, max(step, discretized))
        return round(qty, 6)

    def open_trade(
        self,
        direction: int,
        entry_px: float,
        wick_px: float,
        atr_t: float,
        rr_target: float = 2.0,
        be_r: float = 1.0,
        custom_tp: float | None = None,
        runner_mode: bool = False,
        proj_cap: float = np.nan,
    ) -> bool:
        min_risk = max(0.6 * atr_t, 4.0)
        max_risk = max(3.5 * atr_t, 35.0)
        if direction == 1:
            raw_risk = entry_px - (wick_px - 0.5)
            if raw_risk > max_risk:
                return False  # Skip overextended chasing entry instead of fake clamped SL
            risk = max(raw_risk, min_risk)
            if not np.isnan(proj_cap) and (proj_cap - entry_px) < 0.8 * risk:
                return False
            init_size = self._compute_qty(risk, runner_mode)
            self.init_qty = init_size
            self.pos = init_size
            self.entry_px = entry_px
            self.sl = entry_px - risk
            self.be_trigger = entry_px + be_r * risk
            self.tp = custom_tp if (custom_tp is not None and custom_tp > entry_px + 0.8 * risk) else (entry_px + rr_target * risk)
        else:
            raw_risk = (wick_px + 0.5) - entry_px
            if raw_risk > max_risk:
                return False
            risk = max(raw_risk, min_risk)
            if not np.isnan(proj_cap) and (entry_px - proj_cap) < 0.8 * risk:
                return False
            init_size = self._compute_qty(risk, runner_mode)
            self.init_qty = init_size
            self.pos = -init_size
            self.entry_px = entry_px
            self.sl = entry_px + risk
            self.be_trigger = entry_px - be_r * risk
            self.tp = custom_tp if (custom_tp is not None and custom_tp < entry_px - 0.8 * risk) else (entry_px - rr_target * risk)
        self.be_moved = False
        self.partial_taken = False
        self.runner_mode = runner_mode
        self.trades_today += 1
        return True

    def record_annotation(
        self,
        t: int,
        ts_arr: np.ndarray,
        model_label: str,
        trigger_label: str = "",
        key_level: float | None = None,
        key_label: str = "",
        anchor_bar: int | None = None,
        zone: dict[str, Any] | None = None,
        proj_level: float | None = None,
        bias_val: int | None = None,
    ) -> None:
        """Record structured trade note + TradingView overlays (levels, zones, text) at signal bar t."""
        ts_t = str(pd.Timestamp(ts_arr[t]))[:19]
        anchor_ts = str(pd.Timestamp(ts_arr[anchor_bar]))[:19] if (anchor_bar is not None and 0 <= anchor_bar < len(ts_arr)) else ts_t
        side_str = "LONG" if self.pos > 0 else "SHORT"
        bias_str = ""
        if bias_val is not None:
            bias_str = " | Bias: " + ("Bullish" if bias_val > 0 else ("Bearish" if bias_val < 0 else "Neutral"))
        trig_str = f" | Trigger: {trigger_label}" if trigger_label else ""
        lvl_str = f" @ {key_label}={key_level:.2f}" if (key_level is not None and not np.isnan(key_level)) else ""
        note = (
            f"{model_label} ({side_str}){bias_str}{trig_str}{lvl_str} | "
            f"SL={self.sl:.2f}, TP={self.tp:.2f}, Qty={self.init_qty:g} NQ"
        )

        overlays: list[dict[str, Any]] = []
        if zone is not None:
            z_lo = zone.get("price_low")
            z_hi = zone.get("price_high")
            if z_lo is not None and z_hi is not None and not (np.isnan(z_lo) or np.isnan(z_hi)) and z_hi > z_lo:
                z_obj: dict[str, Any] = {
                    "id": f"auto-zone-{t}",
                    "type": "zone",
                    "price_low": round(float(z_lo), 4),
                    "price_high": round(float(z_hi), 4),
                    "label": str(zone.get("label", "Value Area")),
                    "color": str(zone.get("color", "#22c55e" if self.pos > 0 else "#ef4444")),
                    "source": "strategy",
                }
                z_mid = zone.get("mid_price")
                if z_mid is not None and not np.isnan(z_mid):
                    z_obj["mid_price"] = round(float(z_mid), 4)
                if zone.get("start_bar") is not None and 0 <= int(zone["start_bar"]) < len(ts_arr):
                    z_obj["start_time"] = str(pd.Timestamp(ts_arr[int(zone["start_bar"])]))[:19]
                overlays.append(z_obj)

        if key_level is not None and not np.isnan(key_level):
            overlays.append({
                "id": f"auto-key-{t}",
                "type": "level",
                "price": round(float(key_level), 4),
                "label": key_label or "Key Level",
                "color": "#38bdf8",
                "style": "solid",
                "start_time": anchor_ts,
                "source": "strategy",
            })

        overlays.append({
            "id": f"auto-sl-{t}",
            "type": "level",
            "price": round(float(self.sl), 4),
            "label": "SL",
            "color": "#ef4444",
            "style": "dashed",
            "start_time": ts_t,
            "source": "strategy",
        })
        overlays.append({
            "id": f"auto-tp-{t}",
            "type": "level",
            "price": round(float(self.tp), 4),
            "label": "TP 1:2R",
            "color": "#10b981",
            "style": "dashed",
            "start_time": ts_t,
            "source": "strategy",
        })
        if proj_level is not None and not np.isnan(proj_level):
            overlays.append({
                "id": f"auto-proj-{t}",
                "type": "level",
                "price": round(float(proj_level), 4),
                "label": "IVB Proj",
                "color": "#f59e0b",
                "style": "dotted",
                "start_time": ts_t,
                "source": "strategy",
            })
        if trigger_label:
            overlays.append({
                "id": f"auto-txt-{t}",
                "type": "text",
                "time": ts_t,
                "text": trigger_label,
                "color": "#f59e0b",
                "position": "belowBar" if self.pos > 0 else "aboveBar",
                "source": "strategy",
            })

        self.annotations[t] = {"note": note, "overlays": overlays}


def _update_ivb_dir(
    ivb_dir: int,
    pos: float,
    close_t: float,
    ih_t: float,
    il_t: float,
    atr_t: float,
) -> tuple[int, bool]:
    buf = 0.15 * atr_t
    if ivb_dir == 0:
        if close_t > ih_t + buf:
            return 1, True
        if close_t < il_t - buf:
            return -1, True
    elif pos == 0.0:
        if ivb_dir == 1 and close_t < il_t - buf:
            return -1, True
        if ivb_dir == -1 and close_t > ih_t + buf:
            return 1, True
    return ivb_dir, False


# ---------------------------------------------------------------------------
# 5. All 15 Audited Pavlovic Models (v3 — Synchronized Multi-Bar Triggers)
# ---------------------------------------------------------------------------

def run_model_0_ivb_baseline(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    both_sides: bool = True,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 0: Baseline IVB 30m Breakout (5m close breaks IVB High/Low, no retest)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)
            if not exited and not is_end and st.pos == 0.0 and not st.day_stopped and st.trades_today == 0 and mins[t] <= 870:
                if close[t] > ih[t]:
                    ivb_dir = 1
                    st.open_trade(1, close[t], max(il[t], low[t]), atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t])
                elif both_sides and close[t] < il[t]:
                    ivb_dir = -1
                    st.open_trade(-1, close[t], min(ih[t], high[t]), atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t])
            sig[t] = st.pos
    return sig


def run_model_1_ivb_retest(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 1 (Trend #1): IVB Retest — IVB activation -> pull away -> retest IVB High/Low -> Absorption v3."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        pulled_away = False
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
                pulled_away = False
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and pulled_away and t > act_idx
                and mins[t] <= 900
            ):
                tol = 0.45 * atr[t]
                if ivb_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b)
                    ok, sl_w = _match_level_long(t, ih[t], tol, sp, low, low_2, low_3, close, atr, below_buf=0.25)
                    if ok:
                        st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t])
                elif ivb_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s)
                    ok, sl_w = _match_level_short(t, il[t], tol, sp, high, high_2, high_3, close, atr, above_buf=0.25)
                    if ok:
                        st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t])

            # Update pulled_away AFTER entry check (fixes P2 same-bar pull-away + retest)
            if not just_act and ivb_dir != 0 and t > act_idx:
                if ivb_dir == 1 and low[t] > ih[t] + 0.15 * atr[t]:
                    pulled_away = True
                elif ivb_dir == -1 and high[t] < il[t] - 0.15 * atr[t]:
                    pulled_away = True

            sig[t] = st.pos
    return sig


def run_model_2_open_range_value_retest(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    choppy_only: bool = False,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 2 (Trend #2 / Bootcamp #1): Open Range / IVB Value Retest (1m, v3 triggers)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    ivah, ival = ctx["ivb_vah"], ctx["ivb_val"]
    pu, pd_, choppy = ctx["ivb_proj_up"], ctx["ivb_proj_dn"], ctx["ivb_choppy"]
    ab1_b, ab2_b, vs_b = ctx["abs_bull_1"], ctx["abs_bull_2"], ctx["vs_bull"]
    ab1_s, ab2_s, vs_s = ctx["abs_bear_1"], ctx["abs_bear_2"], ctx["vs_bear"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and ivb_dir != 0 and t > act_idx
                and mins[t] <= 900
                and (not choppy_only or choppy[t])
            ):
                tol = 0.45 * atr[t]
                if ivb_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b, vs_b)
                    ok, sl_w = _match_level_long(t, ivah[t], tol, sp, low, low_2, low_3, close, atr)
                    if ok and st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t]):
                        t_lbl = "1-bar Absorption" if (sp & 1) else ("2-bar Absorption" if (sp & 2) else "1m Value Shift")
                        st.record_annotation(
                            t, ctx["ts"], "Open Range #02", t_lbl,
                            key_level=ivah[t], key_label="IVB VAH", anchor_bar=act_idx,
                            zone={"price_low": ival[t], "price_high": ivah[t], "mid_price": ctx["ivb_poc"][t], "label": "IVB Value Area", "color": "#22c55e", "start_bar": max(s, act_idx - 30)},
                            proj_level=pu[t],
                        )
                elif ivb_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s, vs_s)
                    ok, sl_w = _match_level_short(t, ival[t], tol, sp, high, high_2, high_3, close, atr)
                    if ok and st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t]):
                        t_lbl = "1-bar Absorption" if (sp & 1) else ("2-bar Absorption" if (sp & 2) else "1m Value Shift")
                        st.record_annotation(
                            t, ctx["ts"], "Open Range #02", t_lbl,
                            key_level=ival[t], key_label="IVB VAL", anchor_bar=act_idx,
                            zone={"price_low": ival[t], "price_high": ivah[t], "mid_price": ctx["ivb_poc"][t], "label": "IVB Value Area", "color": "#ef4444", "start_bar": max(s, act_idx - 30)},
                            proj_level=pd_[t],
                        )
            sig[t] = st.pos
    df.attrs["trade_annotations"] = st.annotations
    return sig


def run_model_3_ivb_pb(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 3 (Trend #3 / Bootcamp #3): IVB p-b Model (v3 synchronized Absorption)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    bar_min = ctx["bar_min"]
    min_post_bars = max(4, int(round(10 / bar_min)))
    lb_bars = max(6, int(round(30 / bar_min)))

    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, vol, atr = ctx["high"], ctx["low"], ctx["close"], ctx["volume"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, rth_s in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        anchor_idx = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
                lb = max(rth_s, t - lb_bars)
                anchor_idx = (lb + int(np.argmin(low[lb : t + 1]))) if ivb_dir == 1 else (lb + int(np.argmax(high[lb : t + 1])))
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and ivb_dir != 0 and anchor_idx >= 0
                and (t - act_idx) >= min_post_bars
                and mins[t] <= 900
            ):
                sp = _trigger_span_at(t, ab1_b, ab2_b) if ivb_dir == 1 else _trigger_span_at(t, ab1_s, ab2_s)
                if sp > 0:
                    vah, poc, val, poc_pos, _, _ = _vp_from_slice(
                        high[anchor_idx:t], low[anchor_idx:t], close[anchor_idx:t], vol[anchor_idx:t], bins=20
                    )
                    tol = 0.45 * atr[t]
                    if ivb_dir == 1 and poc_pos >= 0.62 and val >= ih[t] - 0.15 * atr[t]:
                        ok, sl_w = _match_level_long(t, val, tol, sp, low, low_2, low_3, close, atr)
                        if ok and st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t]):
                            t_lbl = "1-bar Absorption" if (sp & 1) else "2-bar Absorption"
                            st.record_annotation(
                                t, ctx["ts"], "IVB p-b #03 (p-shape)", t_lbl,
                                key_level=val, key_label="p-shape VAL", anchor_bar=anchor_idx,
                                zone={"price_low": val, "price_high": vah, "mid_price": poc, "label": "p-shape VA", "color": "#22c55e", "start_bar": anchor_idx},
                                proj_level=pu[t],
                            )
                    elif ivb_dir == -1 and poc_pos <= 0.38 and vah <= il[t] + 0.15 * atr[t]:
                        ok, sl_w = _match_level_short(t, vah, tol, sp, high, high_2, high_3, close, atr)
                        if ok and st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t]):
                            t_lbl = "1-bar Absorption" if (sp & 1) else "2-bar Absorption"
                            st.record_annotation(
                                t, ctx["ts"], "IVB p-b #03 (b-shape)", t_lbl,
                                key_level=vah, key_label="b-shape VAH", anchor_bar=anchor_idx,
                                zone={"price_low": val, "price_high": vah, "mid_price": poc, "label": "b-shape VA", "color": "#ef4444", "start_bar": anchor_idx},
                                proj_level=pd_[t],
                            )
            sig[t] = st.pos
    df.attrs["trade_annotations"] = st.annotations
    return sig


def run_model_4_c_swing_trend(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    swing_lb_min: int = 45,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 4 (Trend #4 / Bootcamp #2): C Swing / Trend Model (v3 synchronized 3-trigger suite)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    bar_min = ctx["bar_min"]
    swing_lb = max(8, int(round(swing_lb_min / bar_min)))
    min_post = max(4, int(round(12 / bar_min)))
    min_sw = max(4, int(round(6 / bar_min)))

    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, vol, atr = ctx["high"], ctx["low"], ctx["close"], ctx["volume"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    t1_b, t2_b, t3_b = ctx["abs_bull_1"], ctx["abs_bull_2"] | ctx["wow_bull"], ctx["vs_bull"]
    t1_s, t2_s, t3_s = ctx["abs_bear_1"], ctx["abs_bear_2"] | ctx["wow_bear"], ctx["vs_bear"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and ivb_dir != 0 and (t - act_idx) >= min_post
                and mins[t] <= 900
            ):
                sp = _trigger_span_at(t, t1_b, t2_b, t3_b) if ivb_dir == 1 else _trigger_span_at(t, t1_s, t2_s, t3_s)
                if sp > 0:
                    w_start = max(act_idx, t - swing_lb)
                    if ivb_dir == 1:
                        sw_start = w_start + int(np.argmin(low[w_start:t]))
                        if t - sw_start >= min_sw:
                            sw_end = sw_start + int(np.argmax(high[sw_start:t])) + 1
                            if sw_end - sw_start >= min_sw and sw_end < t:
                                vah, poc, val, _, _, _ = _vp_from_slice(
                                    high[sw_start:sw_end], low[sw_start:sw_end],
                                    close[sw_start:sw_end], vol[sw_start:sw_end], bins=20
                                )
                                tol = 0.45 * atr[t]
                                ok, sl_w = _match_level_long(t, val, tol, sp, low, low_2, low_3, close, atr)
                                if ok and close[t] > ih[t]:
                                    st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t])
                    else:
                        sw_start = w_start + int(np.argmax(high[w_start:t]))
                        if t - sw_start >= min_sw:
                            sw_end = sw_start + int(np.argmin(low[sw_start:t])) + 1
                            if sw_end - sw_start >= min_sw and sw_end < t:
                                vah, poc, val, _, _, _ = _vp_from_slice(
                                    high[sw_start:sw_end], low[sw_start:sw_end],
                                    close[sw_start:sw_end], vol[sw_start:sw_end], bins=20
                                )
                                tol = 0.45 * atr[t]
                                ok, sl_w = _match_level_short(t, vah, tol, sp, high, high_2, high_3, close, atr)
                                if ok and close[t] < il[t]:
                                    st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t])
            sig[t] = st.pos
    return sig


def run_model_5_stair(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    box_len_min: int = 15,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 5 (Trend #5): Stair Model (v3 synchronized Absorption on VAH & VAL)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    bar_min = ctx["bar_min"]
    box_len = max(5, int(round(box_len_min / bar_min)))
    max_age = max(8, int(round(25 / bar_min)))

    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, vol, atr = ctx["high"], ctx["low"], ctx["close"], ctx["volume"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, rth_s in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        box_vah = np.nan
        box_val = np.nan
        box_broken_dir = 0
        box_age = 0
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, _ = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if ivb_dir != 0 and box_broken_dir == 0 and (t - rth_s) > box_len + 2:
                b_hi = float(np.max(high[t - box_len - 1 : t - 1]))
                b_lo = float(np.min(low[t - box_len - 1 : t - 1]))
                if (b_hi - b_lo) <= 5.5 * atr[t]:
                    if ivb_dir == 1 and close[t - 1] > b_hi:
                        vah, _, val, _, _, _ = _vp_from_slice(
                            high[t - box_len - 1 : t - 1], low[t - box_len - 1 : t - 1],
                            close[t - box_len - 1 : t - 1], vol[t - box_len - 1 : t - 1], bins=16
                        )
                        box_vah, box_val, box_broken_dir, box_age = vah, val, 1, 1
                    elif ivb_dir == -1 and close[t - 1] < b_lo:
                        vah, _, val, _, _, _ = _vp_from_slice(
                            high[t - box_len - 1 : t - 1], low[t - box_len - 1 : t - 1],
                            close[t - box_len - 1 : t - 1], vol[t - box_len - 1 : t - 1], bins=16
                        )
                        box_vah, box_val, box_broken_dir, box_age = vah, val, -1, 1
            elif box_broken_dir != 0:
                box_age += 1
                if box_age > max_age:
                    box_broken_dir = 0

            if (
                not exited and not is_end
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and box_broken_dir != 0
                and mins[t] <= 900
            ):
                tol = 0.45 * atr[t]
                if box_broken_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b)
                    ok1, sl1 = _match_level_long(t, box_vah, tol, sp, low, low_2, low_3, close, atr)
                    ok2, sl2 = _match_level_long(t, box_val, tol, sp, low, low_2, low_3, close, atr)
                    if ok1 or ok2:
                        if st.open_trade(1, close[t], sl1 if ok1 else sl2, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t]):
                            box_broken_dir = 0
                elif box_broken_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s)
                    ok1, sl1 = _match_level_short(t, box_val, tol, sp, high, high_2, high_3, close, atr)
                    ok2, sl2 = _match_level_short(t, box_vah, tol, sp, high, high_2, high_3, close, atr)
                    if ok1 or ok2:
                        if st.open_trade(-1, close[t], sl1 if ok1 else sl2, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t]):
                            box_broken_dir = 0
            sig[t] = st.pos
    return sig


def run_model_6_momentum(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 6 (Trend #6): Momentum Model — big clash candle -> retest winner candle (v3)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    max_age = max(6, int(round(20 / ctx["bar_min"])))
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    bb_b, bb_s = ctx["big_both_bull"], ctx["big_both_bear"]
    t1_b, t2_b = ctx["abs_bull_1"], ctx["abs_bull_2"] | ctx["wow_bull"]
    t1_s, t2_s = ctx["abs_bear_1"], ctx["abs_bear_2"] | ctx["wow_bear"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        clash_px = np.nan
        clash_dir = 0
        clash_age = 0
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, _ = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if clash_dir != 0:
                clash_age += 1
                if clash_age > max_age:
                    clash_dir = 0

            if (
                not exited and not is_end
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and clash_dir != 0 and clash_age >= 1
                and mins[t] <= 900
            ):
                tol = 0.45 * atr[t]
                if clash_dir == 1:
                    sp = _trigger_span_at(t, t1_b, t2_b)
                    ok, sl_w = _match_level_long(t, clash_px, tol, sp, low, low_2, low_3, close, atr, below_buf=0.25)
                    if ok:
                        if st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t]):
                            clash_dir = 0
                elif clash_dir == -1:
                    sp = _trigger_span_at(t, t1_s, t2_s)
                    ok, sl_w = _match_level_short(t, clash_px, tol, sp, high, high_2, high_3, close, atr, above_buf=0.25)
                    if ok:
                        if st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t]):
                            clash_dir = 0

            if ivb_dir == 1 and bb_b[t]:
                clash_px = (high[t] + low[t] + close[t]) / 3.0
                clash_dir = 1
                clash_age = 0
            elif ivb_dir == -1 and bb_s[t]:
                clash_px = (high[t] + low[t] + close[t]) / 3.0
                clash_dir = -1
                clash_age = 0

            sig[t] = st.pos
    return sig


def run_model_7_ivb_delta(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 7 (Trend #7): IVB Delta Model — retest Delta 'last line of defense' (v3)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    bar_min = ctx["bar_min"]
    min_post = max(3, int(round(6 / bar_min)))
    lb_bars = max(6, int(round(30 / bar_min)))

    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, vol, delta, atr = ctx["high"], ctx["low"], ctx["close"], ctx["volume"], ctx["delta"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, rth_s in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        anchor_idx = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
                lb = max(rth_s, t - lb_bars)
                anchor_idx = (lb + int(np.argmin(low[lb : t + 1]))) if ivb_dir == 1 else (lb + int(np.argmax(high[lb : t + 1])))
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and ivb_dir != 0 and anchor_idx >= 0
                and (t - act_idx) >= min_post
                and mins[t] <= 900
            ):
                sp = _trigger_span_at(t, ab1_b, ab2_b) if ivb_dir == 1 else _trigger_span_at(t, ab1_s, ab2_s)
                if sp > 0:
                    _, _, _, _, def_long, def_short = _vp_from_slice(
                        high[anchor_idx:t], low[anchor_idx:t], close[anchor_idx:t],
                        vol[anchor_idx:t], delta[anchor_idx:t], bins=20
                    )
                    tol = 0.45 * atr[t]
                    if ivb_dir == 1:
                        ok, sl_w = _match_level_long(t, def_long, tol, sp, low, low_2, low_3, close, atr, below_buf=0.25)
                        if ok:
                            st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pu[t])
                    else:
                        ok, sl_w = _match_level_short(t, def_short, tol, sp, high, high_2, high_3, close, atr, above_buf=0.25)
                        if ok:
                            st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, proj_cap=pd_[t])
            sig[t] = st.pos
    return sig


def run_model_8_anti_delta(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 8 (Trend #8): Anti Delta Model — broken Delta defense -> retest from opposite side (v3)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    bar_min = ctx["bar_min"]
    min_post = max(3, int(round(10 / bar_min)))
    lb_bars = max(6, int(round(30 / bar_min)))
    max_age = max(10, int(round(35 / bar_min)))

    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, vol, delta, atr = ctx["high"], ctx["low"], ctx["close"], ctx["volume"], ctx["delta"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, rth_s in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        anchor_idx = -1
        def_px = np.nan
        broken_dir = 0
        broken_age = 0
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
                lb = max(rth_s, t - lb_bars)
                anchor_idx = (lb + int(np.argmin(low[lb : t + 1]))) if ivb_dir == 1 else (lb + int(np.argmax(high[lb : t + 1])))
                def_px = np.nan
                broken_dir = 0
                broken_age = 0
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)

            if ivb_dir != 0 and anchor_idx >= 0 and np.isnan(def_px) and (t - act_idx) >= min_post:
                _, _, _, _, def_long, def_short = _vp_from_slice(
                    high[anchor_idx:t], low[anchor_idx:t], close[anchor_idx:t],
                    vol[anchor_idx:t], delta[anchor_idx:t], bins=20
                )
                def_px = def_long if ivb_dir == 1 else def_short

            if not np.isnan(def_px) and broken_dir == 0:
                if ivb_dir == 1 and close[t] < def_px - 0.35 * atr[t]:
                    broken_dir = -1
                    broken_age = 0
                elif ivb_dir == -1 and close[t] > def_px + 0.35 * atr[t]:
                    broken_dir = 1
                    broken_age = 0
            elif broken_dir != 0:
                broken_age += 1
                if broken_age > max_age:
                    broken_dir = 0

            if (
                not exited and not is_end
                and st.pos == 0.0 and st.trades_today < max_trades_per_day
                and broken_dir != 0 and broken_age >= 1
                and mins[t] <= 900
            ):
                tol = 0.45 * atr[t]
                if broken_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s)
                    ok, sl_w = _match_level_short(t, def_px, tol, sp, high, high_2, high_3, close, atr, above_buf=0.25)
                    if ok:
                        if st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r):
                            broken_dir = 0
                elif broken_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b)
                    ok, sl_w = _match_level_long(t, def_px, tol, sp, low, low_2, low_3, close, atr, below_buf=0.25)
                    if ok:
                        if st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r):
                            broken_dir = 0
            sig[t] = st.pos
    return sig


def run_model_9_anti_ivb(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    ivb_proj_mult: float = 1.0,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 9 (Range #1): Anti IVB Model (v3, resets failed_dir on IVB flip)."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    max_age = max(10, int(round(40 / ctx["bar_min"])))
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        failed_dir = 0
        fail_lvl = np.nan
        fail_age = 0
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                # Reset stale failed_dir when IVB flips direction (fixes P2-3)
                failed_dir = 0
                fail_age = 0
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)

            if not just_act:
                if ivb_dir == 1 and failed_dir == 0 and close[t] < ih[t] - 0.25 * atr[t]:
                    failed_dir = -1
                    fail_lvl = ih[t]
                    fail_age = 0
                elif ivb_dir == -1 and failed_dir == 0 and close[t] > il[t] + 0.25 * atr[t]:
                    failed_dir = 1
                    fail_lvl = il[t]
                    fail_age = 0
                elif failed_dir != 0:
                    fail_age += 1
                    if fail_age > max_age:
                        failed_dir = 0

            if (
                not exited and not is_end
                and st.pos == 0.0 and st.trades_today < max_trades_per_day
                and failed_dir != 0 and fail_age >= 1
                and mins[t] <= 900
            ):
                tol = 0.45 * atr[t]
                if failed_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s)
                    ok, sl_w = _match_level_short(t, fail_lvl, tol, sp, high, high_2, high_3, close, atr, above_buf=0.20)
                    if ok:
                        if st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, custom_tp=il[t]):
                            failed_dir = 0
                elif failed_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b)
                    ok, sl_w = _match_level_long(t, fail_lvl, tol, sp, low, low_2, low_3, close, atr, below_buf=0.20)
                    if ok:
                        if st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, custom_tp=ih[t]):
                            failed_dir = 0
            sig[t] = st.pos
    return sig


def run_model_10_mean_reversion(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    balanced_only: bool = True,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 10 (Range #2): Mean Reversion / OG Range Model (v3 synchronized Absorption)."""
    ctx = build_pavlovic_context(df)
    max_age = max(10, int(round(45 / ctx["bar_min"])))
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, rth = ctx["minute_of_day"], ctx["is_rth"]
    pvah, ppoc, pval = ctx["prev_vah"], ctx["prev_poc"], ctx["prev_val"]
    bias = ctx["daily_bias"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        outside_state = 0
        reenter_dir = 0
        reenter_age = 0
        for t in range(s, e):
            is_end = t >= e - 2
            if not rth[t] or np.isnan(pvah[t]) or (balanced_only and bias[t] != 0):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)

            just_reentered = False
            if close[t] > pvah[t] + 0.30 * atr[t]:
                outside_state = 1
                reenter_dir = 0
            elif close[t] < pval[t] - 0.30 * atr[t]:
                outside_state = -1
                reenter_dir = 0
            else:
                if outside_state == 1 and close[t] < pvah[t]:
                    reenter_dir = -1
                    reenter_age = 0
                    outside_state = 0
                    just_reentered = True
                elif outside_state == -1 and close[t] > pval[t]:
                    reenter_dir = 1
                    reenter_age = 0
                    outside_state = 0
                    just_reentered = True

            if not just_reentered and reenter_dir != 0:
                reenter_age += 1
                if reenter_age > max_age:
                    reenter_dir = 0

            if (
                not exited and not is_end and not just_reentered
                and st.pos == 0.0 and st.trades_today < max_trades_per_day
                and reenter_dir != 0 and reenter_age >= 1
                and 585 <= mins[t] <= 900
            ):
                tol = 0.45 * atr[t]
                if reenter_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s)
                    ok, sl_w = _match_level_short(t, pvah[t], tol, sp, high, high_2, high_3, close, atr, above_buf=0.25)
                    if ok:
                        if st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, custom_tp=ppoc[t]):
                            reenter_dir = 0
                elif reenter_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b)
                    ok, sl_w = _match_level_long(t, pval[t], tol, sp, low, low_2, low_3, close, atr, below_buf=0.25)
                    if ok:
                        if st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, custom_tp=ppoc[t]):
                            reenter_dir = 0
            sig[t] = st.pos
    return sig


def run_model_11_daily_profile_pf(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """
    Model 11 (Daily Profile #2 + Foundations PF Model, 5m, v3):
    - Strictly VAL / Delta defense for Bullish bias, VAH / Delta defense for Bearish bias.
    - Adaptive 5m volume threshold (0.85x) + synchronized 1-bar/2-bar Absorption & PF Big-Trade clash.
    - CVD divergence strictly as a bonus (wider zone tolerance).
    """
    ctx = build_pavlovic_context(df)
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, rth = ctx["minute_of_day"], ctx["is_rth"]
    pvah, pval = ctx["prev_vah"], ctx["prev_val"]
    def_l, def_s = ctx["prev_delta_def_long"], ctx["prev_delta_def_short"]
    bias = ctx["daily_bias"]
    t1_b, t2_b = ctx["abs_bull_1"], ctx["abs_bull_2"] | ctx["big_both_bull"]
    t1_s, t2_s = ctx["abs_bear_1"], ctx["abs_bear_2"] | ctx["big_both_bear"]
    cvd_b, cvd_s = ctx["cvd_div_bull"], ctx["cvd_div_bear"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        for t in range(s, e):
            is_end = t >= e - 2
            if not rth[t] or np.isnan(pvah[t]) or bias[t] == 0:
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)

            if not exited and not is_end and st.pos == 0.0 and st.trades_today < max_trades_per_day and 580 <= mins[t] <= 900:
                tol_b = (0.65 if cvd_b[t] else 0.50) * atr[t]
                tol_s = (0.65 if cvd_s[t] else 0.50) * atr[t]
                if bias[t] == 1:
                    sp = _trigger_span_at(t, t1_b, t2_b)
                    ok1, sl1 = _match_level_long(t, pval[t], tol_b, sp, low, low_2, low_3, close, atr)
                    ok2, sl2 = _match_level_long(t, def_l[t], tol_b, sp, low, low_2, low_3, close, atr)
                    if ok1 or ok2:
                        # Per Foundations p.11: stop below lowest 5m candle (2-bar structural low)
                        sl_wick = min(sl1 if ok1 else sl2, float(low_2[t]))
                        if st.open_trade(1, close[t], sl_wick, atr[t], rr_target=rr_target, be_r=be_r):
                            t_lbl = "1-bar Absorption" if (sp & 1) else ("2-bar Absorption" if ctx["abs_bull_2"][t] else "PF Big Clash")
                            if cvd_b[t]:
                                t_lbl += " + CVD Div"
                            st.record_annotation(
                                t, ctx["ts"], "Daily Profile #11", t_lbl,
                                key_level=pval[t] if ok1 else def_l[t],
                                key_label="Prev VAL" if ok1 else "Delta Defense",
                                anchor_bar=max(s, t - 20),
                                zone={"price_low": pval[t], "price_high": pvah[t], "mid_price": ctx["prev_poc"][t], "label": "Prev RTH VA", "color": "#22c55e", "start_bar": max(s, t - 25)},
                                bias_val=int(bias[t]),
                            )
                elif bias[t] == -1:
                    sp = _trigger_span_at(t, t1_s, t2_s)
                    ok1, sl1 = _match_level_short(t, pvah[t], tol_s, sp, high, high_2, high_3, close, atr)
                    ok2, sl2 = _match_level_short(t, def_s[t], tol_s, sp, high, high_2, high_3, close, atr)
                    if ok1 or ok2:
                        sl_wick = max(sl1 if ok1 else sl2, float(high_2[t]))
                        if st.open_trade(-1, close[t], sl_wick, atr[t], rr_target=rr_target, be_r=be_r):
                            t_lbl = "1-bar Absorption" if (sp & 1) else ("2-bar Absorption" if ctx["abs_bear_2"][t] else "PF Big Clash")
                            if cvd_s[t]:
                                t_lbl += " + CVD Div"
                            st.record_annotation(
                                t, ctx["ts"], "Daily Profile #11", t_lbl,
                                key_level=pvah[t] if ok1 else def_s[t],
                                key_label="Prev VAH" if ok1 else "Delta Defense",
                                anchor_bar=max(s, t - 20),
                                zone={"price_low": pval[t], "price_high": pvah[t], "mid_price": ctx["prev_poc"][t], "label": "Prev RTH VA", "color": "#ef4444", "start_bar": max(s, t - 25)},
                                bias_val=int(bias[t]),
                            )
            sig[t] = st.pos
    df.attrs["trade_annotations"] = st.annotations
    return sig


def run_model_12_anti_bias(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 12 (Daily Profile #1): Anti Bias Model (v3 synchronized Absorption)."""
    ctx = build_pavlovic_context(df)
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, is_ivb, post = ctx["minute_of_day"], ctx["is_ivb"], ctx["is_post_ivb"]
    pvah, ppoc, pval = ctx["prev_vah"], ctx["prev_poc"], ctx["prev_val"]
    phi, plo = ctx["prev_high"], ctx["prev_low"]
    bias = ctx["daily_bias"]
    ab1_b, ab2_b = ctx["abs_bull_1"], ctx["abs_bull_2"]
    ab1_s, ab2_s = ctx["abs_bear_1"], ctx["abs_bear_2"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        d_ivb = np.flatnonzero(is_ivb[s:e])
        if len(d_ivb) == 0 or np.isnan(phi[s + d_ivb[0]]):
            continue
        g_ivb = s + d_ivb
        stayed_above = bool(np.all(close[g_ivb] > phi[g_ivb]))
        stayed_below = bool(np.all(close[g_ivb] < plo[g_ivb]))
        if not (stayed_above or stayed_below):
            continue

        acc_bar = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(pvah[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)

            if acc_bar < 0:
                if stayed_above and close[t] < pvah[t]:
                    acc_bar = t
                elif stayed_below and close[t] > pval[t]:
                    acc_bar = t

            if (
                not exited and not is_end
                and st.pos == 0.0 and acc_bar >= 0 and t > acc_bar
                and st.trades_today < max_trades_per_day
                and mins[t] <= 900
            ):
                tol = 0.50 * atr[t]
                if stayed_above and bias[t] == 1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s)
                    ok, sl_w = _match_level_short(t, pvah[t], tol, sp, high, high_2, high_3, close, atr, above_buf=0.25)
                    if ok:
                        st.open_trade(-1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, custom_tp=ppoc[t])
                elif stayed_below and bias[t] == -1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b)
                    ok, sl_w = _match_level_long(t, pval[t], tol, sp, low, low_2, low_3, close, atr, below_buf=0.25)
                    if ok:
                        st.open_trade(1, close[t], sl_w, atr[t], rr_target=rr_target, be_r=be_r, custom_tp=ppoc[t])
            sig[t] = st.pos
    return sig


# ---------------------------------------------------------------------------
# 6. Fusion Models: #11 Daily Profile Bias x (#04 C Swing / #02 Open Range) + Runner
# ---------------------------------------------------------------------------

def _bias_allows(bias_t: int, direction: int, allow_neutral: bool) -> bool:
    if bias_t == direction:
        return True
    return allow_neutral and (bias_t == 0)


def run_model_13_bias_c_swing(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    swing_lb_min: int = 45,
    ivb_proj_mult: float = 1.5,
    allow_neutral: bool = False,
    runner_mode: bool = True,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 13 (Fusion #1, v3): Daily Profile Bias (#11) x C Swing Trend (#04) + Runner."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    bar_min = ctx["bar_min"]
    swing_lb = max(8, int(round(swing_lb_min / bar_min)))
    min_post = max(4, int(round(12 / bar_min)))
    min_sw = max(4, int(round(6 / bar_min)))

    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, vol, atr = ctx["high"], ctx["low"], ctx["close"], ctx["volume"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    pu, pd_ = ctx["ivb_proj_up"], ctx["ivb_proj_dn"]
    bias = ctx["daily_bias"]
    t1_b, t2_b, t3_b = ctx["abs_bull_1"], ctx["abs_bull_2"] | ctx["wow_bull"], ctx["vs_bull"]
    t1_s, t2_s, t3_s = ctx["abs_bear_1"], ctx["abs_bear_2"] | ctx["wow_bear"], ctx["vs_bear"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and ivb_dir != 0
                and _bias_allows(int(bias[t]), ivb_dir, allow_neutral)
                and (t - act_idx) >= min_post
                and mins[t] <= 900
            ):
                sp = _trigger_span_at(t, t1_b, t2_b, t3_b) if ivb_dir == 1 else _trigger_span_at(t, t1_s, t2_s, t3_s)
                if sp > 0:
                    w_start = max(act_idx, t - swing_lb)
                    if ivb_dir == 1:
                        sw_start = w_start + int(np.argmin(low[w_start:t]))
                        if t - sw_start >= min_sw:
                            sw_end = sw_start + int(np.argmax(high[sw_start:t])) + 1
                            if sw_end - sw_start >= min_sw and sw_end < t:
                                vah, poc, val, _, _, _ = _vp_from_slice(
                                    high[sw_start:sw_end], low[sw_start:sw_end],
                                    close[sw_start:sw_end], vol[sw_start:sw_end], bins=20
                                )
                                tol = 0.45 * atr[t]
                                ok, sl_w = _match_level_long(t, val, tol, sp, low, low_2, low_3, close, atr)
                                if ok and close[t] > ih[t] and st.open_trade(
                                    1, close[t], sl_w, atr[t],
                                    rr_target=rr_target, be_r=be_r, runner_mode=runner_mode, proj_cap=pu[t],
                                ):
                                    t_lbl = "1-bar Absorption" if (sp & 1) else ("Wick on Wick" if ctx["wow_bull"][t] else ("2-bar Absorption" if (sp & 2) else "1m Value Shift"))
                                    st.record_annotation(
                                        t, ctx["ts"], "Bias × C Swing #13", t_lbl,
                                        key_level=val, key_label="Swing VAL", anchor_bar=sw_start,
                                        zone={"price_low": val, "price_high": vah, "mid_price": poc, "label": "Impulse Swing VA", "color": "#22c55e", "start_bar": sw_start},
                                        proj_level=pu[t], bias_val=int(bias[t]),
                                    )
                    else:
                        sw_start = w_start + int(np.argmax(high[w_start:t]))
                        if t - sw_start >= min_sw:
                            sw_end = sw_start + int(np.argmin(low[sw_start:t])) + 1
                            if sw_end - sw_start >= min_sw and sw_end < t:
                                vah, poc, val, _, _, _ = _vp_from_slice(
                                    high[sw_start:sw_end], low[sw_start:sw_end],
                                    close[sw_start:sw_end], vol[sw_start:sw_end], bins=20
                                )
                                tol = 0.45 * atr[t]
                                ok, sl_w = _match_level_short(t, vah, tol, sp, high, high_2, high_3, close, atr)
                                if ok and close[t] < il[t] and st.open_trade(
                                    -1, close[t], sl_w, atr[t],
                                    rr_target=rr_target, be_r=be_r, runner_mode=runner_mode, proj_cap=pd_[t],
                                ):
                                    t_lbl = "1-bar Absorption" if (sp & 1) else ("Wick on Wick" if ctx["wow_bear"][t] else ("2-bar Absorption" if (sp & 2) else "1m Value Shift"))
                                    st.record_annotation(
                                        t, ctx["ts"], "Bias × C Swing #13", t_lbl,
                                        key_level=vah, key_label="Swing VAH", anchor_bar=sw_start,
                                        zone={"price_low": val, "price_high": vah, "mid_price": poc, "label": "Impulse Swing VA", "color": "#ef4444", "start_bar": sw_start},
                                        proj_level=pd_[t], bias_val=int(bias[t]),
                                    )
            sig[t] = st.pos
    df.attrs["trade_annotations"] = st.annotations
    return sig


def run_model_14_bias_open_range(
    df: pd.DataFrame,
    rr_target: float = 2.0,
    be_r: float = 1.0,
    max_trades_per_day: int = 2,
    choppy_only: bool = True,
    ivb_proj_mult: float = 1.5,
    allow_neutral: bool = False,
    runner_mode: bool = True,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """Model 14 (Fusion #2, v3): Daily Profile Bias (#11) x Open Range (#02) + Runner."""
    ctx = build_pavlovic_context(df, ivb_proj_mult=ivb_proj_mult)
    sig = np.zeros(ctx["n"], dtype=np.float64)
    high, low, close, atr = ctx["high"], ctx["low"], ctx["close"], ctx["atr"]
    low_2, high_2, low_3, high_3 = ctx["low_2"], ctx["high_2"], ctx["low_3"], ctx["high_3"]
    mins, post = ctx["minute_of_day"], ctx["is_post_ivb"]
    ih, il = ctx["ivb_high"], ctx["ivb_low"]
    ivah, ival = ctx["ivb_vah"], ctx["ivb_val"]
    pu, pd_, choppy = ctx["ivb_proj_up"], ctx["ivb_proj_dn"], ctx["ivb_choppy"]
    bias = ctx["daily_bias"]
    ab1_b, ab2_b, vs_b = ctx["abs_bull_1"], ctx["abs_bull_2"], ctx["vs_bull"]
    ab1_s, ab2_s, vs_s = ctx["abs_bear_1"], ctx["abs_bear_2"], ctx["vs_bear"]

    st = _TradeState(
        risk_usd=risk_usd,
        point_value=point_value,
        contract_step=contract_step,
        max_contracts=max_contracts,
    )
    for s, e, _ in ctx["day_slices"]:
        st.reset_day()
        ivb_dir = 0
        act_idx = -1
        for t in range(s, e):
            is_end = t >= e - 2
            if not post[t] or np.isnan(ih[t]):
                st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_session_end=is_end)
                sig[t] = st.pos
                continue
            ivb_dir, just_act = _update_ivb_dir(ivb_dir, st.pos, close[t], ih[t], il[t], atr[t])
            if just_act:
                act_idx = t
            exited = st.manage_bar(high[t], low[t], close[t], int(mins[t]), is_end, pu[t], pd_[t], ivb_dir)

            if (
                not exited and not is_end and not just_act
                and st.pos == 0.0 and not st.day_stopped
                and st.trades_today < max_trades_per_day
                and ivb_dir != 0 and t > act_idx
                and _bias_allows(int(bias[t]), ivb_dir, allow_neutral)
                and mins[t] <= 900
                and (not choppy_only or choppy[t])
            ):
                tol = 0.45 * atr[t]
                if ivb_dir == 1:
                    sp = _trigger_span_at(t, ab1_b, ab2_b, vs_b)
                    ok, sl_w = _match_level_long(t, ivah[t], tol, sp, low, low_2, low_3, close, atr)
                    if ok:
                        st.open_trade(
                            1, close[t], sl_w, atr[t],
                            rr_target=rr_target, be_r=be_r, runner_mode=runner_mode, proj_cap=pu[t],
                        )
                elif ivb_dir == -1:
                    sp = _trigger_span_at(t, ab1_s, ab2_s, vs_s)
                    ok, sl_w = _match_level_short(t, ival[t], tol, sp, high, high_2, high_3, close, atr)
                    if ok:
                        st.open_trade(
                            -1, close[t], sl_w, atr[t],
                            rr_target=rr_target, be_r=be_r, runner_mode=runner_mode, proj_cap=pd_[t],
                        )
            sig[t] = st.pos
    return sig
