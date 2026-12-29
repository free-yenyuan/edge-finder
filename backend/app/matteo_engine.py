"""
Matteo Conti (SQR Capital / IQCapital) NQ Futures Quantitative Strategy Engine (v2 — Exact Bracket Fidelity)
==========================================================================================================
Implements all 4 systematic NQ strategies from the two Matteo Conti interviews with exact
MultiCharts intrabar Limit-TP / Stop-SL bracket execution (`df.attrs["bracket_trades"]`):

  1. Drift VWAP Pullback (Video 1: wm4A6qo0g3I)
     - 5m execution + true causal 15m OHLCV RTH VWAP & 1h drift (>= 0.1%)
     - ALL 3 drift conditions evaluated on closed 15m bars (Level, 15m VWAP slope, 4x15m return)
     - 10:30-15:30 ET fill window (signal bars 10:25-15:25 ET), 15:55 ET EOD flat
     - Exact intrabar brackets: Long 80pt SL / 40pt Limit TP; Short 80pt SL / 50pt Limit TP
     - Max 4 trades/day, stop day after 2 consecutive realized losses
  2. The Vault Break (Video 2: A0G14JYYVTk, t=1046s)
     - 30m Long-only, Midnight CT Open + 0.30 * SMA15(Daily CT ATR) + Midnight CT VWAP
     - 10:00-14:30 CT fill window (signal bars 09:30-14:00 CT), 14:30 CT EOD flat
     - Exact intrabar brackets: 40pt ($800) Limit TP / 75pt ($1500) Stop SL
     - Max 3 trades/day with immediate next-bar re-entry after intrabar TP/SL when conditions hold
  3. The VWAP Pullback OR+ADX (Video 2: A0G14JYYVTk)
     - 1m Long-only, 08:30-09:00 CT Opening Range High arm -> Midnight VWAP pullback & reclaim
     - Wilder ADX(14) > 20 and non-increasing (ADX[t] <= ADX[t-1])
     - Exact intrabar brackets: 5-bar High Limit TP / 20-bar Low Stop SL, 15:55 CT EOD flat
     - Default max 1 trade/day (matching lower frequency than Vault Break)
  4. The Overnight Bias (Video 2: A0G14JYYVTk)
     - 15m Long & Short, Overnight Range (00:00-08:30 CT live MultiCharts default; configurable 23:00 CT)
     - Strict interior top/bottom 1/3 at 08:30 CT open; first 15m RTH OR breakout + Wilder ADX(14) > 20
     - Exact intrabar brackets: SL = 0.30 * SMA15(Daily ATR), TP = 3 * SL (3:1 R:R), 14:30 CT flat, max 1/day
     - Supports fixed-dollar 1R dynamic position sizing (`risk_usd`, `contract_step=0.1` = 1 MNQ)

Engineering & Zero-Lookahead Guarantees:
- Pure NumPy causal calculations; DST-aware America/New_York & America/Chicago session boundaries.
- Exact 1-bar shift entry (`entry_bar = signal_bar + 1`, filled at `open[entry_bar]`).
- Conservative SL-first resolution on same-bar TP/SL conflicts; gap-aware bracket fills;
  half-day/holiday EOD flat (`t >= e - 2`); `$0.00` equity-to-trades reconciliation in FastVectorEngine.
- Auto-emits `df.attrs["trade_annotations"]` (UTC ISO timestamps) for TradingView chart replay.
"""
from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Any
import numpy as np
import pandas as pd

from .backtest_engine import compute_mbo_features


def _sec_to_iso(sec: int) -> str:
    return datetime.fromtimestamp(int(sec), tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _size_from_risk(
    sl_dist: float,
    risk_usd: float | None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> float:
    """Fixed-dollar 1R sizing discretized to contract_step (e.g. 0.1 NQ = 1 MNQ)."""
    if risk_usd is None or risk_usd <= 0.0:
        return 1.0
    step = max(0.01, float(contract_step))
    max_cap = max(step, math.floor(float(max_contracts) / step + 1e-9) * step)
    raw_qty = float(risk_usd) / max(float(sl_dist) * float(point_value), 1e-6)
    qty = math.floor(raw_qty / step + 1e-9) * step
    qty = min(max_cap, max(step, qty))
    return round(qty, 4)


# ---------------------------------------------------------------------------
# 1. Pure-NumPy Causal Primitives & DST-Aware Session Helpers
# ---------------------------------------------------------------------------

def _ts_to_ns(ts: pd.DatetimeIndex) -> np.ndarray:
    return ts.to_numpy(dtype="datetime64[ns]").astype(np.int64)


def _infer_bar_minutes(ts: pd.DatetimeIndex) -> int:
    if len(ts) < 2:
        return 1
    ns = _ts_to_ns(ts)
    sample = ns[: min(len(ns), 5000)]
    diffs = np.diff(sample)
    pos = diffs[diffs > 0]
    if len(pos) == 0:
        return 1
    med_min = float(np.median(pos)) / 60e9
    return max(1, int(round(med_min)))


def _extract_tz_arrays(df: pd.DataFrame, tz_name: str) -> dict[str, Any]:
    ts = pd.DatetimeIndex(df["timestamp"])
    bar_minutes = _infer_bar_minutes(ts)
    if ts.tz is None:
        loc = ts.tz_localize("UTC").tz_convert(tz_name)
    else:
        loc = ts.tz_convert(tz_name)
    day_id = (loc.year * 10000 + loc.month * 100 + loc.day).to_numpy(dtype=np.int32)
    minute_of_day = (loc.hour * 60 + loc.minute).to_numpy(dtype=np.int32)
    ts_sec = (_ts_to_ns(ts) // 1_000_000_000).astype(np.int64)

    n = len(day_id)
    day_slices: list[tuple[int, int, int]] = []
    if n > 0:
        changes = np.flatnonzero(day_id[1:] != day_id[:-1]) + 1
        starts = np.concatenate(([0], changes))
        ends = np.concatenate((changes, [n]))
        for s, e in zip(starts, ends):
            day_slices.append((int(s), int(e), int(day_id[s])))

    return {
        "n": n,
        "bar_minutes": bar_minutes,
        "day_id": day_id,
        "minute_of_day": minute_of_day,
        "ts_sec": ts_sec,
        "day_slices": day_slices,
    }


def _compute_wilder_adx_causal(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    period: int = 14,
) -> np.ndarray:
    """Strictly causal Wilder ADX(period) in pure NumPy."""
    n = len(close)
    adx = np.full(n, np.nan, dtype=np.float64)
    if n < 2 * period + 1:
        return adx

    up_move = np.zeros(n, dtype=np.float64)
    dn_move = np.zeros(n, dtype=np.float64)
    up_move[1:] = high[1:] - high[:-1]
    dn_move[1:] = low[:-1] - low[1:]

    plus_dm = np.where((up_move > dn_move) & (up_move > 0.0), up_move, 0.0)
    minus_dm = np.where((dn_move > up_move) & (dn_move > 0.0), dn_move, 0.0)

    tr = np.zeros(n, dtype=np.float64)
    tr[0] = max(high[0] - low[0], 1e-6)
    tr[1:] = np.maximum(
        high[1:] - low[1:],
        np.maximum(np.abs(high[1:] - close[:-1]), np.abs(low[1:] - close[:-1])),
    )

    p = int(period)
    sm_tr = float(np.sum(tr[1 : p + 1]))
    sm_pdm = float(np.sum(plus_dm[1 : p + 1]))
    sm_mdm = float(np.sum(minus_dm[1 : p + 1]))

    dx = np.full(n, np.nan, dtype=np.float64)
    for i in range(p, n):
        if i > p:
            sm_tr = sm_tr - (sm_tr / p) + float(tr[i])
            sm_pdm = sm_pdm - (sm_pdm / p) + float(plus_dm[i])
            sm_mdm = sm_mdm - (sm_mdm / p) + float(minus_dm[i])
        if sm_tr > 1e-12:
            pdi = 100.0 * sm_pdm / sm_tr
            mdi = 100.0 * sm_mdm / sm_tr
            denom = pdi + mdi
            dx[i] = (100.0 * abs(pdi - mdi) / denom) if denom > 1e-12 else 0.0
        else:
            dx[i] = 0.0

    first_adx_idx = 2 * p - 1
    if first_adx_idx < n:
        cur_adx = float(np.nanmean(dx[p : first_adx_idx + 1]))
        adx[first_adx_idx] = cur_adx
        for i in range(first_adx_idx + 1, n):
            cur_adx = (cur_adx * (p - 1) + float(dx[i])) / p
            adx[i] = cur_adx
    return adx


def _compute_daily_ct_atr15_lagged(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    ct_min: np.ndarray,
    day_slices: list[tuple[int, int, int]],
    window: int = 15,
) -> np.ndarray:
    """Strictly lagged SMA(window) of CT session Daily TR (00:00-16:00 CT)."""
    n = len(close)
    out = np.full(n, np.nan, dtype=np.float64)
    hist_tr: list[float] = []
    prev_day_close: float | None = None

    for s, e, _ in day_slices:
        if len(hist_tr) >= window:
            out[s:e] = float(np.mean(hist_tr[-window:]))

        mask = ct_min[s:e] < 960  # 00:00 to 16:00 CT
        if np.any(mask):
            day_h = float(np.max(high[s:e][mask]))
            day_l = float(np.min(low[s:e][mask]))
            day_c = float(close[s:e][mask][-1])
            if prev_day_close is not None:
                day_tr = max(day_h - day_l, abs(day_h - prev_day_close), abs(day_l - prev_day_close))
            else:
                day_tr = day_h - day_l
            if day_tr > 0.0:
                hist_tr.append(day_tr)
            prev_day_close = day_c
    return out


def _compute_anchored_vwap(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    volume: np.ndarray,
    minute_of_day: np.ndarray,
    day_slices: list[tuple[int, int, int]],
    anchor_min: int,
    end_min: int = 1440,
) -> np.ndarray:
    """Strictly causal session VWAP anchored at anchor_min (in session timezone)."""
    n = len(close)
    vwap = np.full(n, np.nan, dtype=np.float64)
    tp = (high + low + close) / 3.0
    vol = np.maximum(np.nan_to_num(volume, nan=0.0), 0.0)
    pv = tp * vol

    for s, e, _ in day_slices:
        cum_pv = 0.0
        cum_v = 0.0
        for t in range(s, e):
            m = int(minute_of_day[t])
            if anchor_min <= m < end_min:
                cum_pv += float(pv[t])
                cum_v += float(vol[t])
                vwap[t] = (cum_pv / cum_v) if cum_v > 0.0 else float(close[t])
    return vwap


def _rolling_max_causal(arr: np.ndarray, window: int) -> np.ndarray:
    return pd.Series(arr).rolling(window=max(1, window), min_periods=1).max().to_numpy(dtype=np.float64)


def _rolling_min_causal(arr: np.ndarray, window: int) -> np.ndarray:
    return pd.Series(arr).rolling(window=max(1, window), min_periods=1).min().to_numpy(dtype=np.float64)


# ---------------------------------------------------------------------------
# 2. Strategy 1: Drift VWAP Pullback (Video 1: wm4A6qo0g3I)
# ---------------------------------------------------------------------------

def _compute_atr14_causal(high: np.ndarray, low: np.ndarray, close: np.ndarray, window: int = 14) -> np.ndarray:
    n = len(close)
    if n == 0:
        return np.empty(0, dtype=np.float64)
    tr = np.empty(n, dtype=np.float64)
    tr[0] = max(float(high[0] - low[0]), 1e-6)
    if n > 1:
        prev_c = close[:-1]
        tr[1:] = np.maximum(
            high[1:] - low[1:],
            np.maximum(np.abs(high[1:] - prev_c), np.abs(low[1:] - prev_c)),
        )
    return pd.Series(tr).rolling(window=max(1, window), min_periods=1).mean().to_numpy(dtype=np.float64)


def run_matteo_01_drift_vwap_pullback(
    df: pd.DataFrame,
    drift_pct: float = 0.001,
    sl_points: float = 80.0,
    tp_long_points: float = 40.0,
    tp_short_points: float = 50.0,
    max_trades_per_day: int = 4,
    max_consec_losses: int = 2,
    filter_mode: str = "none",
    require_prev_trend_bar: bool = False,
    require_resumption_bar: bool = False,
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """
    Matteo Conti Strategy #1 — Drift VWAP Pullback (NQ 5m execution + true 15m VWAP/Drift).
    - True aggregated 15m OHLCV RTH VWAP (09:30-16:00 ET); ALL 3 drift conditions evaluated on
      closed 15m bars:
      1) 15m Close > (<) 15m VWAP
      2) 15m VWAP rising (falling) vs previous 15m bar
      3) 1h (4 x 15m) return >= +0.1% (<= -0.1%)
    - MultiCharts-aligned 10:30-15:30 ET fill window (signal bars 10:25-15:25 ET on 5m).
    - First red (green) 5m pullback candle -> market entry at next bar open.
    - Exact intrabar brackets: Long SL 80pt / Limit TP 40pt; Short SL 80pt / Limit TP 50pt;
      EOD time exit at 15:55 ET. Max 4 trades/day, stop day after 2 consecutive losses.
    """
    tz = _extract_tz_arrays(df, "America/New_York")
    n = tz["n"]
    bar_min = tz["bar_minutes"]
    ny_min = tz["minute_of_day"]
    ts_sec = tz["ts_sec"]
    day_slices = tz["day_slices"]

    open_p = df["open"].to_numpy(dtype=np.float64)
    high = df["high"].to_numpy(dtype=np.float64)
    low = df["low"].to_numpy(dtype=np.float64)
    close = df["close"].to_numpy(dtype=np.float64)
    vol = np.maximum(np.nan_to_num(df["volume"].to_numpy(dtype=np.float64), nan=0.0), 0.0)

    fm = str(filter_mode or "none").lower().strip()
    need_atr = fm in ("vwap_proximity", "combo_vwap_mbo")
    need_adx = fm in ("adx_strong_drift", "combo_vwap_mbo")
    need_mbo = fm in ("mbo_absorption", "mbo_book_imbalance", "mbo_liquidity_fuel", "combo_vwap_mbo")

    atr14 = _compute_atr14_causal(high, low, close, window=14) if need_atr else None
    adx14 = _compute_wilder_adx_causal(high, low, close, period=14) if need_adx else None
    mbo_abs = mbo_refill = mbo_add_imb = mbo_spoof = None
    if need_mbo and "mbo_add_bid_vol" in df.columns:
        mf = compute_mbo_features(df)
        mbo_abs = np.nan_to_num(mf["mbo_absorption"].to_numpy(dtype=np.float64), nan=0.0)
        mbo_refill = np.nan_to_num(mf["mbo_wall_refill"].to_numpy(dtype=np.float64), nan=0.0)
        mbo_add_imb = np.nan_to_num(mf["mbo_add_imbalance"].to_numpy(dtype=np.float64), nan=0.0)
        mbo_spoof = np.nan_to_num(mf["mbo_spoof_pressure"].to_numpy(dtype=np.float64), nan=0.0)

    sig = np.zeros(n, dtype=np.float64)
    annotations: dict[int, dict[str, Any]] = {}
    bracket_trades: list[tuple[int, int, int, float, float, str]] = []

    # MultiCharts bar-close timestamp alignment:
    # 10:30 ET fill = bar closing at 10:30 (10:25 on 5m -> 630 - bar_min)
    # 15:30 ET cutoff = last fill at 15:30 (15:25 on 5m -> < 930)
    # 15:55 ET EOD exit = bar closing at 15:55 (15:50 on 5m -> 955 - bar_min)
    entry_start_sig_min = max(570, 630 - bar_min)
    eod_sig_min = max(570, 955 - bar_min)
    trade_qty = _size_from_risk(sl_points, risk_usd, point_value, contract_step, max_contracts)
    qty_note = (
        f" | 固定1R=${risk_usd:.0f} -> {trade_qty:.1f} NQ ({int(round(trade_qty * 10))} MNQ)"
        if (risk_usd is not None and risk_usd > 0)
        else ""
    )

    for s, e, _ in day_slices:
        pos = 0
        pending_entry = False
        entry_bar = -1
        entry_px = 0.0
        sl_px = 0.0
        tp_px = 0.0
        trades_today = 0
        consec_losses = 0
        day_stopped = False

        # True 15m OHLCV accumulator inside RTH (09:30-16:00 ET)
        hist_15m_vwap: list[float] = []
        hist_15m_close: list[float] = []
        rth_open_px: float | None = None
        cum_15_pv = 0.0
        cum_15_vol = 0.0
        cur_b15 = -1
        b15_h = -np.inf
        b15_l = np.inf
        b15_c = 0.0
        b15_v = 0.0

        def _commit_15m_bucket() -> None:
            nonlocal cum_15_pv, cum_15_vol, cur_b15, b15_h, b15_l, b15_c, b15_v
            if cur_b15 < 0:
                return
            tp15 = (b15_h + b15_l + b15_c) / 3.0
            cum_15_pv += tp15 * b15_v
            cum_15_vol += b15_v
            v15 = (cum_15_pv / cum_15_vol) if cum_15_vol > 0.0 else b15_c
            hist_15m_vwap.append(v15)
            hist_15m_close.append(b15_c)
            cur_b15 = -1
            b15_h = -np.inf
            b15_l = np.inf
            b15_c = 0.0
            b15_v = 0.0

        for t in range(s, e):
            m = int(ny_min[t])
            is_end = t >= e - 2
            exited_this_bar = False

            # Update causal 15m OHLCV bucket inside RTH (09:30-16:00 ET)
            if 570 <= m < 960:
                if rth_open_px is None:
                    rth_open_px = float(open_p[t])
                b15 = m // 15
                if cur_b15 >= 0 and b15 != cur_b15:
                    _commit_15m_bucket()
                if cur_b15 < 0:
                    cur_b15 = b15
                    b15_h = float(high[t])
                    b15_l = float(low[t])
                    b15_c = float(close[t])
                    b15_v = float(vol[t])
                else:
                    if high[t] > b15_h:
                        b15_h = float(high[t])
                    if low[t] < b15_l:
                        b15_l = float(low[t])
                    b15_c = float(close[t])
                    b15_v += float(vol[t])
                # If this bar closes the 15m bucket (e.g. 10:25 on 5m closes at 10:30), commit immediately
                if ((m + bar_min) % 15) == 0:
                    _commit_15m_bucket()

            # 1) Materialize entry fill at open[t]
            if pending_entry and pos != 0:
                entry_bar = t
                entry_px = float(open_p[t])
                if pos == 1:
                    sl_px = entry_px - sl_points
                    tp_px = entry_px + tp_long_points
                else:
                    sl_px = entry_px + sl_points
                    tp_px = entry_px - tp_short_points
                pending_entry = False

            # 2) Manage open position with exact intrabar Limit-TP / Stop-SL (conservative SL-first)
            if pos != 0 and not pending_entry:
                hit_sl = (low[t] <= sl_px) if pos == 1 else (high[t] >= sl_px)
                hit_tp = (high[t] >= tp_px) if pos == 1 else (low[t] <= tp_px)
                time_exit = (m >= eod_sig_min) or is_end

                if hit_sl:
                    ex_px = min(float(open_p[t]), sl_px) if pos == 1 else max(float(open_p[t]), sl_px)
                    bracket_trades.append((entry_bar, t, pos, trade_qty, ex_px, "sl"))
                    consec_losses += 1
                    if consec_losses >= max_consec_losses:
                        day_stopped = True
                    pos = 0
                    exited_this_bar = True
                elif hit_tp:
                    ex_px = max(float(open_p[t]), tp_px) if pos == 1 else min(float(open_p[t]), tp_px)
                    bracket_trades.append((entry_bar, t, pos, trade_qty, ex_px, "tp"))
                    consec_losses = 0
                    pos = 0
                    exited_this_bar = True
                elif time_exit:
                    ex_bar = min(t + 1, e - 1)
                    bracket_trades.append((entry_bar, ex_bar, pos, trade_qty, float(open_p[ex_bar]), "time"))
                    pos = 0
                    exited_this_bar = True

            # 3) Entry evaluation: 10:30-15:30 ET fill window, ALL 3 drift conditions on closed 15m bars
            if (
                pos == 0
                and not exited_this_bar
                and not is_end
                and not day_stopped
                and trades_today < max_trades_per_day
                and entry_start_sig_min <= m < 930
                and len(hist_15m_vwap) >= 4
                and rth_open_px is not None
            ):
                v_now = hist_15m_vwap[-1]
                v_prev = hist_15m_vwap[-2]
                c_now_15 = hist_15m_close[-1]
                c_1h_ago = hist_15m_close[-5] if len(hist_15m_close) >= 5 else rth_open_px
                ret_1h = (c_now_15 / c_1h_ago - 1.0) if c_1h_ago > 0 else 0.0

                long_drift = (c_now_15 > v_now) and (v_now > v_prev) and (ret_1h >= drift_pct)
                short_drift = (c_now_15 < v_now) and (v_now < v_prev) and (ret_1h <= -drift_pct)

                is_red = close[t] < open_p[t]
                is_green = close[t] > open_p[t]
                prev_green = (t > s) and (close[t - 1] > open_p[t - 1])
                prev_red = (t > s) and (close[t - 1] < open_p[t - 1])
                if require_resumption_bar:
                    # Wait for pullback bar (t-1) followed by same-direction resumption confirmation bar (t)
                    # so the candle immediately before entry (t+1) is always same-direction!
                    long_bar_ok = prev_red and is_green
                    short_bar_ok = prev_green and is_red
                else:
                    long_bar_ok = is_red and ((not require_prev_trend_bar) or prev_green)
                    short_bar_ok = is_green and ((not require_prev_trend_bar) or prev_red)

                def _passes_filter(side: int) -> tuple[bool, str]:
                    if fm == "none":
                        return True, ""
                    if fm == "mbo_absorption":
                        if mbo_abs is None or mbo_refill is None:
                            return True, ""
                        ab_v = float(mbo_abs[t])
                        rf_v = float(mbo_refill[t])
                        ok = ((ab_v <= -0.35) or (rf_v > 0.02)) if side == 1 else ((ab_v >= 0.35) or (rf_v < -0.02))
                        return ok, f" | MBO吸收={ab_v:+.2f}, 补墙={rf_v:+.3f}"
                    if fm == "vwap_proximity":
                        a = float(atr14[t]) if atr14 is not None else 1.0
                        dist = float(close[t]) - v_now
                        ok = (-0.3 * a <= dist <= 1.2 * a) if side == 1 else (-1.2 * a <= dist <= 0.3 * a)
                        return ok, f" | 距VWAP={dist:+.1f}pt ({dist / max(a, 1e-6):+.2f}ATR)"
                    if fm == "adx_strong_drift":
                        ax = float(adx14[t]) if adx14 is not None else np.nan
                        ok = (not np.isnan(ax)) and (ax >= 22.0) and (abs(ret_1h) >= 0.0025)
                        return ok, f" | ADX={ax:.1f}, 强漂移={ret_1h * 100:+.2f}%"
                    if fm == "mbo_book_imbalance":
                        if mbo_add_imb is None or mbo_spoof is None:
                            return True, ""
                        ai = float(mbo_add_imb[t])
                        sp = float(mbo_spoof[t])
                        ok = (ai > 0.0 and sp <= 0.25) if side == 1 else (ai < 0.0 and sp >= -0.25)
                        return ok, f" | AddImb={ai:+.2f}, Spoof={sp:+.2f}"
                    if fm == "mbo_liquidity_fuel":
                        if mbo_add_imb is None:
                            return True, ""
                        ai = float(mbo_add_imb[t])
                        # Contrarian book fuel: overhead ask adds on long pullback / underlying bid adds on short pullback
                        ok = (ai <= 0.0) if side == 1 else (ai >= 0.0)
                        return ok, f" | 反向流动性燃料 AddImb={ai:+.2f}"
                    if fm == "combo_vwap_mbo":
                        a = float(atr14[t]) if atr14 is not None else 1.0
                        ax = float(adx14[t]) if adx14 is not None else np.nan
                        dist = float(close[t]) - v_now
                        prox_ok = (-0.3 * a <= dist <= 1.5 * a) if side == 1 else (-1.5 * a <= dist <= 0.3 * a)
                        adx_ok = (not np.isnan(ax)) and (ax >= 20.0)
                        if mbo_abs is not None and mbo_refill is not None and mbo_add_imb is not None:
                            ab_v = float(mbo_abs[t])
                            rf_v = float(mbo_refill[t])
                            ai = float(mbo_add_imb[t])
                            mbo_ok = ((ab_v <= -0.25) or (rf_v > 0.01) or (ai > 0.05)) if side == 1 else ((ab_v >= 0.25) or (rf_v < -0.01) or (ai < -0.05))
                        else:
                            ab_v = rf_v = ai = 0.0
                            mbo_ok = True
                        return (prox_ok and adx_ok and mbo_ok), f" | 复合过滤: 距VWAP={dist / max(a, 1e-6):+.2f}ATR, ADX={ax:.1f}, Abs={ab_v:+.2f}, Imb={ai:+.2f}"
                    return True, ""

                if long_drift and long_bar_ok:
                    f_ok, f_note = _passes_filter(1)
                    if f_ok:
                        pos = 1
                        pending_entry = True
                        trades_today += 1
                        est_e = float(close[t])
                        bar_lbl = "回踩阴+阳线恢复确认" if require_resumption_bar else "首根回踩阴线"
                        annotations[t] = {
                            "note": (
                                f"Drift VWAP Pullback 多单 | 15m收>{v_now:.1f} · 15m VWAP上升({v_prev:.1f}->{v_now:.1f}) · "
                                f"1h漂移 {ret_1h * 100:+.2f}% | {bar_lbl}{f_note} | "
                                f"SL -{sl_points:.0f}pt / Limit TP +{tp_long_points:.0f}pt{qty_note} (第{trades_today}/{max_trades_per_day}笔)"
                            ),
                            "overlays": [
                                {"type": "level", "price": round(v_now, 2), "label": "15m RTH VWAP", "color": "#38bdf8", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(est_e + tp_long_points, 2), "label": f"TP +{tp_long_points:.0f}pt", "color": "#10b981", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(est_e - sl_points, 2), "label": f"SL -{sl_points:.0f}pt", "color": "#ef4444", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            ],
                        }
                elif short_drift and short_bar_ok:
                    f_ok, f_note = _passes_filter(-1)
                    if f_ok:
                        pos = -1
                        pending_entry = True
                        trades_today += 1
                        est_e = float(close[t])
                        bar_lbl = "回踩阳+阴线恢复确认" if require_resumption_bar else "首根回踩阳线"
                        annotations[t] = {
                            "note": (
                                f"Drift VWAP Pullback 空单 | 15m收<{v_now:.1f} · 15m VWAP下降({v_prev:.1f}->{v_now:.1f}) · "
                                f"1h漂移 {ret_1h * 100:+.2f}% | {bar_lbl}{f_note} | "
                                f"SL -{sl_points:.0f}pt / Limit TP +{tp_short_points:.0f}pt{qty_note} (第{trades_today}/{max_trades_per_day}笔)"
                            ),
                            "overlays": [
                                {"type": "level", "price": round(v_now, 2), "label": "15m RTH VWAP", "color": "#38bdf8", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(est_e - tp_short_points, 2), "label": f"TP +{tp_short_points:.0f}pt", "color": "#10b981", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(est_e + sl_points, 2), "label": f"SL -{sl_points:.0f}pt", "color": "#ef4444", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            ],
                        }

            sig[t] = float(pos) * trade_qty if pos != 0 else 0.0

    df.attrs["trade_annotations"] = annotations
    df.attrs["bracket_trades"] = bracket_trades
    return sig


# ---------------------------------------------------------------------------
# 3. Strategy 2: The Vault Break (Video 2: A0G14JYYVTk, t=1046s)
# ---------------------------------------------------------------------------

def run_matteo_02_vault_break(
    df: pd.DataFrame,
    noise_mult: float = 0.30,
    atr_days: int = 15,
    tp_points: float = 40.0,   # $800 on 1 NQ
    sl_points: float = 75.0,   # $1500 on 1 NQ
    max_trades_per_day: int = 3,
) -> np.ndarray:
    """
    Matteo Conti Strategy #2 — The Vault Break (NQ 30m, Long-only).
    - Noise Up Barrier = Midnight CT Open + 0.30 * SMA15(Daily CT ATR) (static daily).
    - Session VWAP anchored at 00:00 CT.
    - MultiCharts-aligned 10:00-14:30 CT fill window (signal bars 09:30-14:00 CT on 30m).
    - Exact intrabar brackets: 40pt ($800) Limit TP / 75pt ($1500) Stop SL, 14:30 CT flat.
    - Max 3 trades/day: immediate next-bar re-entry when intrabar TP/SL closes Trade #k and
      bar close remains above both Noise Up Barrier and Midnight VWAP (matches 55:09-55:38).
    """
    tz = _extract_tz_arrays(df, "America/Chicago")
    n = tz["n"]
    bar_min = tz["bar_minutes"]
    ct_min = tz["minute_of_day"]
    ts_sec = tz["ts_sec"]
    day_slices = tz["day_slices"]

    open_p = df["open"].to_numpy(dtype=np.float64)
    high = df["high"].to_numpy(dtype=np.float64)
    low = df["low"].to_numpy(dtype=np.float64)
    close = df["close"].to_numpy(dtype=np.float64)
    vol = df["volume"].to_numpy(dtype=np.float64)

    daily_atr15 = _compute_daily_ct_atr15_lagged(high, low, close, ct_min, day_slices, window=atr_days)
    vwap = _compute_anchored_vwap(high, low, close, vol, ct_min, day_slices, anchor_min=0, end_min=1440)

    sig = np.zeros(n, dtype=np.float64)
    annotations: dict[int, dict[str, Any]] = {}
    bracket_trades: list[tuple[int, int, int, float, float, str]] = []

    # 10:00 CT fill = 09:30-10:00 bar (600 - bar_min); 14:30 CT flat = 14:00-14:30 bar (870 - bar_min)
    entry_start_sig_min = max(0, 600 - bar_min)
    eod_sig_min = max(600, 870 - bar_min)

    for s, e, _ in day_slices:
        has_midnight = int(ct_min[s]) <= 30
        midnight_open = float(open_p[s]) if has_midnight else np.nan
        d_atr = float(daily_atr15[s])
        noise_up = (midnight_open + noise_mult * d_atr) if (has_midnight and not np.isnan(d_atr)) else np.nan

        pos = 0
        pending_entry = False
        entry_bar = -1
        entry_px = 0.0
        sl_px = 0.0
        tp_px = 0.0
        trades_today = 0

        for t in range(s, e):
            m = int(ct_min[t])
            is_end = t >= e - 2
            time_exited_this_bar = False

            if pending_entry and pos == 1:
                entry_bar = t
                entry_px = float(open_p[t])
                sl_px = entry_px - sl_points
                tp_px = entry_px + tp_points
                pending_entry = False

            if pos == 1 and not pending_entry:
                hit_sl = low[t] <= sl_px
                hit_tp = high[t] >= tp_px
                time_exit = (m >= eod_sig_min) or is_end
                if hit_sl:
                    ex_px = min(float(open_p[t]), sl_px)
                    bracket_trades.append((entry_bar, t, 1, 1.0, ex_px, "sl"))
                    pos = 0
                elif hit_tp:
                    ex_px = max(float(open_p[t]), tp_px)
                    bracket_trades.append((entry_bar, t, 1, 1.0, ex_px, "tp"))
                    pos = 0
                elif time_exit:
                    ex_bar = min(t + 1, e - 1)
                    bracket_trades.append((entry_bar, ex_bar, 1, 1.0, float(open_p[ex_bar]), "time"))
                    pos = 0
                    time_exited_this_bar = True

            cur_vwap = float(vwap[t])
            # Immediate next-bar re-entry allowed after intrabar TP/SL (entry_bar = t+1 > exit_bar = t)
            if (
                pos == 0
                and not time_exited_this_bar
                and not is_end
                and trades_today < max_trades_per_day
                and entry_start_sig_min <= m < eod_sig_min
                and not np.isnan(noise_up)
                and not np.isnan(cur_vwap)
            ):
                if close[t] > noise_up and close[t] > cur_vwap:
                    pos = 1
                    pending_entry = True
                    trades_today += 1
                    est_e = float(close[t])
                    annotations[t] = {
                        "note": (
                            f"Vault Break 多单 | 收盘 {close[t]:.2f} > 噪音上轨 {noise_up:.2f} & 午夜VWAP {cur_vwap:.2f} | "
                            f"Daily ATR15={d_atr:.1f} | Limit TP +{tp_points:.0f}pt / SL -{sl_points:.0f}pt (第{trades_today}/{max_trades_per_day}笔)"
                        ),
                        "overlays": [
                            {"type": "level", "price": round(noise_up, 2), "label": "Noise Up Barrier", "color": "#f59e0b", "start_time": _sec_to_iso(int(ts_sec[s]))},
                            {"type": "level", "price": round(cur_vwap, 2), "label": "Midnight VWAP", "color": "#38bdf8", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            {"type": "level", "price": round(est_e + tp_points, 2), "label": f"TP +{tp_points:.0f}pt", "color": "#10b981", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            {"type": "level", "price": round(est_e - sl_points, 2), "label": f"SL -{sl_points:.0f}pt", "color": "#ef4444", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                        ],
                    }

            sig[t] = float(pos)

    df.attrs["trade_annotations"] = annotations
    df.attrs["bracket_trades"] = bracket_trades
    return sig


# ---------------------------------------------------------------------------
# 4. Strategy 3: The VWAP Pullback OR+ADX (Video 2: A0G14JYYVTk)
# ---------------------------------------------------------------------------

def run_matteo_03_vwap_pullback_or_adx(
    df: pd.DataFrame,
    adx_period: int = 14,
    adx_min: float = 20.0,
    tp_lookback: int = 5,
    sl_lookback: int = 20,
    max_trades_per_day: int | None = 1,
) -> np.ndarray:
    """
    Matteo Conti Strategy #3 — The VWAP Pullback (NQ 1m, Long-only).
    - Opening Range (OR): 08:30-09:00 CT (09:30-10:00 ET).
    - 4 sequential gates (after 09:00 CT):
      1) Arm: 1m close > OR High
      2) Pullback: low <= Midnight CT Session VWAP
      3) Reclaim: close > Session VWAP (gates 1-3 may occur on same bar)
      4) ADX Gate: Wilder ADX(14) > 20 AND ADX[t] <= ADX[t-1] (flat/decreasing)
    - Exact intrabar brackets: Limit TP = 5-bar high, Stop SL = 20-bar low, EOD flat 15:55 CT.
    """
    tz = _extract_tz_arrays(df, "America/Chicago")
    n = tz["n"]
    bar_min = tz["bar_minutes"]
    ct_min = tz["minute_of_day"]
    ts_sec = tz["ts_sec"]
    day_slices = tz["day_slices"]

    open_p = df["open"].to_numpy(dtype=np.float64)
    high = df["high"].to_numpy(dtype=np.float64)
    low = df["low"].to_numpy(dtype=np.float64)
    close = df["close"].to_numpy(dtype=np.float64)
    vol = df["volume"].to_numpy(dtype=np.float64)

    vwap = _compute_anchored_vwap(high, low, close, vol, ct_min, day_slices, anchor_min=0, end_min=1440)
    adx = _compute_wilder_adx_causal(high, low, close, period=adx_period)
    hh5 = _rolling_max_causal(high, tp_lookback)
    ll20 = _rolling_min_causal(low, sl_lookback)

    sig = np.zeros(n, dtype=np.float64)
    annotations: dict[int, dict[str, Any]] = {}
    bracket_trades: list[tuple[int, int, int, float, float, str]] = []

    eod_sig_min = max(540, 955 - bar_min)  # 15:55 CT flat

    for s, e, _ in day_slices:
        or_high = -np.inf
        or_ready = False
        armed = False
        pulled_back = False
        reclaimed = False

        pos = 0
        pending_entry = False
        entry_bar = -1
        entry_px = 0.0
        sl_px = 0.0
        tp_px = 0.0
        sig_tp_target = 0.0
        sig_sl_target = 0.0
        trades_today = 0

        for t in range(s, e):
            m = int(ct_min[t])
            is_end = t >= e - 2
            exited_this_bar = False

            if 510 <= m < 540:
                if high[t] > or_high:
                    or_high = float(high[t])
                sig[t] = 0.0
                continue
            if m >= 540 and or_high > -np.inf:
                or_ready = True

            if pending_entry and pos == 1:
                entry_bar = t
                entry_px = float(open_p[t])
                tp_px = sig_tp_target
                sl_px = sig_sl_target
                pending_entry = False
                if tp_px <= entry_px or sl_px >= entry_px:
                    # Immediate flat if open gapped beyond bracket
                    bracket_trades.append((entry_bar, t, 1, 1.0, entry_px, "time"))
                    pos = 0
                    exited_this_bar = True

            if pos == 1 and not pending_entry:
                hit_sl = low[t] <= sl_px
                hit_tp = high[t] >= tp_px
                time_exit = (m >= eod_sig_min) or is_end
                if hit_sl:
                    ex_px = min(float(open_p[t]), sl_px)
                    bracket_trades.append((entry_bar, t, 1, 1.0, ex_px, "sl"))
                    pos = 0
                    exited_this_bar = True
                elif hit_tp:
                    ex_px = max(float(open_p[t]), tp_px)
                    bracket_trades.append((entry_bar, t, 1, 1.0, ex_px, "tp"))
                    pos = 0
                    exited_this_bar = True
                elif time_exit:
                    ex_bar = min(t + 1, e - 1)
                    bracket_trades.append((entry_bar, ex_bar, 1, 1.0, float(open_p[ex_bar]), "time"))
                    pos = 0
                    exited_this_bar = True

            cur_vwap = float(vwap[t])
            if (
                pos == 0
                and not exited_this_bar
                and not is_end
                and or_ready
                and (max_trades_per_day is None or trades_today < max_trades_per_day)
                and 540 <= m < eod_sig_min
                and not np.isnan(cur_vwap)
                and t > s
            ):
                if close[t] > or_high:
                    armed = True
                if armed and low[t] <= cur_vwap:
                    pulled_back = True
                if pulled_back and close[t] > cur_vwap:
                    reclaimed = True
                elif pulled_back and close[t] <= cur_vwap:
                    reclaimed = False

                cur_adx = float(adx[t])
                prev_adx = float(adx[t - 1])
                adx_ok = (not np.isnan(cur_adx)) and (not np.isnan(prev_adx)) and (cur_adx > adx_min) and (cur_adx <= prev_adx)

                if reclaimed and adx_ok:
                    cand_tp = float(hh5[t])
                    cand_sl = float(ll20[t])
                    est_e = float(close[t])
                    if cand_tp > est_e and cand_sl < est_e:
                        pos = 1
                        pending_entry = True
                        sig_tp_target = cand_tp
                        sig_sl_target = cand_sl
                        trades_today += 1
                        pulled_back = False
                        reclaimed = False
                        annotations[t] = {
                            "note": (
                                f"VWAP Pullback (OR+ADX) 多单 | 破OR高点 {or_high:.2f} 后回踩收回VWAP {cur_vwap:.2f} | "
                                f"ADX {prev_adx:.1f}->{cur_adx:.1f} (>20且衰减) | "
                                f"Limit TP(5棒高) {cand_tp:.2f} / SL(20棒低) {cand_sl:.2f}"
                            ),
                            "overlays": [
                                {"type": "level", "price": round(or_high, 2), "label": "OR High", "color": "#f59e0b", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(cur_vwap, 2), "label": "Session VWAP", "color": "#38bdf8", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(cand_tp, 2), "label": "5-bar High TP", "color": "#10b981", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                                {"type": "level", "price": round(cand_sl, 2), "label": "20-bar Low SL", "color": "#ef4444", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            ],
                        }

            sig[t] = float(pos)

    df.attrs["trade_annotations"] = annotations
    df.attrs["bracket_trades"] = bracket_trades
    return sig


# ---------------------------------------------------------------------------
# 5. Strategy 4: The Overnight Bias (Video 2: A0G14JYYVTk)
# ---------------------------------------------------------------------------

def run_matteo_04_overnight_bias(
    df: pd.DataFrame,
    adx_period: int = 14,
    adx_min: float = 20.0,
    sl_atr_mult: float = 0.30,
    tp_rr: float = 3.0,
    tp_points: float | None = None,
    atr_days: int = 15,
    overnight_start_min: int = 0,  # 0 = 00:00 CT (live MultiCharts 1:04:25); 1380 = 23:00 CT (whiteboard)
    entry_start_min: int = 525,    # 525 = 08:45 CT (whiteboard); 540 = 09:00 CT; 570 = 09:30 CT
    risk_usd: float | None = None,
    point_value: float = 20.0,
    contract_step: float = 0.1,
    max_contracts: float = 10.0,
) -> np.ndarray:
    """
    Matteo Conti Strategy #4 — The Overnight Bias (NQ 15m, Long & Short, Max 1 trade/day).
    - Overnight Range: 00:00-08:30 CT (live MultiCharts default) or 23:00-08:30 CT (whiteboard).
    - Strict interior top/bottom 1/3 at 08:30 CT open (`>` top_third / `<` bot_third).
    - Opening Range (OR): first 15m RTH bar (08:30-08:45 CT).
    - Trigger: 15m bar closes outside OR in bias direction AND Wilder ADX(14) > 20 -> next bar open.
    - Exact intrabar brackets: SL = 0.30 * SMA15(Daily ATR), Limit TP = 3 * SL, EOD flat 14:30 CT.
    - Supports fixed-dollar 1R dynamic position sizing (`risk_usd`).
    """
    tz = _extract_tz_arrays(df, "America/Chicago")
    n = tz["n"]
    bar_min = tz["bar_minutes"]
    ct_min = tz["minute_of_day"]
    ts_sec = tz["ts_sec"]
    day_slices = tz["day_slices"]

    open_p = df["open"].to_numpy(dtype=np.float64)
    high = df["high"].to_numpy(dtype=np.float64)
    low = df["low"].to_numpy(dtype=np.float64)
    close = df["close"].to_numpy(dtype=np.float64)

    daily_atr15 = _compute_daily_ct_atr15_lagged(high, low, close, ct_min, day_slices, window=atr_days)
    adx = _compute_wilder_adx_causal(high, low, close, period=adx_period)

    sig = np.zeros(n, dtype=np.float64)
    annotations: dict[int, dict[str, Any]] = {}
    bracket_trades: list[tuple[int, int, int, float, float, str]] = []

    eod_sig_min = max(525, 870 - bar_min)  # 14:30 CT flat
    use_prev_late = int(overnight_start_min) >= 1200

    prev_late_high = -np.inf
    prev_late_low = np.inf
    prev_late_start_ts: int | None = None
    prev_late_end_ts: int | None = None

    for s, e, _ in day_slices:
        if use_prev_late and prev_late_end_ts is not None and (int(ts_sec[s]) - prev_late_end_ts) <= 7200:
            on_high = prev_late_high
            on_low = prev_late_low
            on_start_ts = prev_late_start_ts if prev_late_start_ts is not None else int(ts_sec[s])
        else:
            on_high = -np.inf
            on_low = np.inf
            on_start_ts = int(ts_sec[s])

        bias = 0
        bias_set = False
        or_high = np.nan
        or_low = np.nan
        or_bar_idx = -1

        d_atr = float(daily_atr15[s])
        sl_dist = (sl_atr_mult * d_atr) if not np.isnan(d_atr) else np.nan
        if tp_points is not None and float(tp_points) > 0.0:
            tp_dist = float(tp_points)
            tp_tag = f"固定TP {tp_dist:.0f}pt"
        else:
            tp_dist = (tp_rr * sl_dist) if not np.isnan(sl_dist) else np.nan
            tp_tag = f"TP {tp_dist:.1f}pt ({tp_rr:g}:1 R:R)"
        day_qty = (
            _size_from_risk(sl_dist, risk_usd, point_value, contract_step, max_contracts)
            if (not np.isnan(sl_dist) and sl_dist > 0.0)
            else 1.0
        )

        pos = 0
        pos_qty = 0.0
        pending_entry = False
        entry_bar = -1
        entry_px = 0.0
        sl_px = 0.0
        tp_px = 0.0
        traded_today = False

        next_late_high = -np.inf
        next_late_low = np.inf
        next_late_start_ts: int | None = None
        next_late_end_ts: int | None = None

        for t in range(s, e):
            m = int(ct_min[t])
            is_end = t >= e - 2
            exited_this_bar = False

            if use_prev_late and m >= int(overnight_start_min):
                if next_late_start_ts is None:
                    next_late_start_ts = int(ts_sec[t])
                next_late_end_ts = int(ts_sec[t])
                if high[t] > next_late_high:
                    next_late_high = float(high[t])
                if low[t] < next_late_low:
                    next_late_low = float(low[t])

            if m < 510:
                if (not use_prev_late) and m < int(overnight_start_min):
                    sig[t] = 0.0
                    continue
                if on_high == -np.inf:
                    on_start_ts = int(ts_sec[t])
                if high[t] > on_high:
                    on_high = float(high[t])
                if low[t] < on_low:
                    on_low = float(low[t])
                sig[t] = 0.0
                continue

            if not bias_set and m >= 510:
                bias_set = True
                if on_high > on_low and np.isfinite(on_high) and np.isfinite(on_low):
                    span = on_high - on_low
                    top_third = on_high - span / 3.0
                    bot_third = on_low + span / 3.0
                    o830 = float(open_p[t])
                    # Strict interior top/bottom third (matches 42:04)
                    if o830 > top_third:
                        bias = 1
                    elif o830 < bot_third:
                        bias = -1
                    else:
                        bias = 0
                if m == 510:
                    or_high = float(high[t])
                    or_low = float(low[t])
                    or_bar_idx = t
                    sig[t] = 0.0
                    continue

            if 510 <= m < 525:
                or_high = float(high[t]) if np.isnan(or_high) else max(or_high, float(high[t]))
                or_low = float(low[t]) if np.isnan(or_low) else min(or_low, float(low[t]))
                if or_bar_idx < 0:
                    or_bar_idx = t
                sig[t] = 0.0
                continue

            if pending_entry and pos != 0:
                entry_bar = t
                entry_px = float(open_p[t])
                if pos == 1:
                    sl_px = entry_px - sl_dist
                    tp_px = entry_px + tp_dist
                else:
                    sl_px = entry_px + sl_dist
                    tp_px = entry_px - tp_dist
                pending_entry = False

            if pos != 0 and not pending_entry:
                hit_sl = (low[t] <= sl_px) if pos == 1 else (high[t] >= sl_px)
                hit_tp = (high[t] >= tp_px) if pos == 1 else (low[t] <= tp_px)
                time_exit = (m >= eod_sig_min) or is_end
                if hit_sl:
                    ex_px = min(float(open_p[t]), sl_px) if pos == 1 else max(float(open_p[t]), sl_px)
                    bracket_trades.append((entry_bar, t, pos, pos_qty, ex_px, "sl"))
                    pos = 0
                    pos_qty = 0.0
                    exited_this_bar = True
                elif hit_tp:
                    ex_px = max(float(open_p[t]), tp_px) if pos == 1 else min(float(open_p[t]), tp_px)
                    bracket_trades.append((entry_bar, t, pos, pos_qty, ex_px, "tp"))
                    pos = 0
                    pos_qty = 0.0
                    exited_this_bar = True
                elif time_exit:
                    ex_bar = min(t + 1, e - 1)
                    bracket_trades.append((entry_bar, ex_bar, pos, pos_qty, float(open_p[ex_bar]), "time"))
                    pos = 0
                    pos_qty = 0.0
                    exited_this_bar = True

            cur_adx = float(adx[t])
            if (
                pos == 0
                and not exited_this_bar
                and not is_end
                and not traded_today
                and bias != 0
                and int(entry_start_min) <= m < eod_sig_min
                and not np.isnan(or_high)
                and not np.isnan(sl_dist)
                and sl_dist > 0.0
                and (not np.isnan(cur_adx))
                and cur_adx > adx_min
            ):
                if bias == 1 and close[t] > or_high:
                    pos = 1
                    pos_qty = day_qty
                    pending_entry = True
                    traded_today = True
                    est_e = float(close[t])
                    qty_note = (
                        f" | 固定1R=${risk_usd:.0f} -> {pos_qty:.1f} NQ ({int(round(pos_qty * 10))} MNQ)"
                        if (risk_usd is not None and risk_usd > 0)
                        else ""
                    )
                    annotations[t] = {
                        "note": (
                            f"Overnight Bias 多单 | 08:30开盘位于隔夜上1/3 ({on_low:.1f}-{on_high:.1f}) | "
                            f"收盘破15m OR高点 {or_high:.2f} | ADX={cur_adx:.1f} | "
                            f"SL {sl_dist:.1f}pt / Limit {tp_tag}{qty_note}"
                        ),
                        "overlays": [
                            {"type": "zone", "price_low": round(on_low, 2), "price_high": round(on_high, 2), "label": "Overnight Range", "color": "#64748b", "start_time": _sec_to_iso(on_start_ts), "end_time": _sec_to_iso(int(ts_sec[t]))},
                            {"type": "level", "price": round(or_high, 2), "label": "15m OR High", "color": "#f59e0b", "start_time": _sec_to_iso(int(ts_sec[or_bar_idx if or_bar_idx >= 0 else t]))},
                            {"type": "level", "price": round(est_e + tp_dist, 2), "label": f"TP (+{tp_dist:.1f}pt)", "color": "#10b981", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            {"type": "level", "price": round(est_e - sl_dist, 2), "label": f"SL 1R (-{sl_dist:.1f}pt)", "color": "#ef4444", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                        ],
                    }
                elif bias == -1 and close[t] < or_low:
                    pos = -1
                    pos_qty = day_qty
                    pending_entry = True
                    traded_today = True
                    est_e = float(close[t])
                    qty_note = (
                        f" | 固定1R=${risk_usd:.0f} -> {pos_qty:.1f} NQ ({int(round(pos_qty * 10))} MNQ)"
                        if (risk_usd is not None and risk_usd > 0)
                        else ""
                    )
                    annotations[t] = {
                        "note": (
                            f"Overnight Bias 空单 | 08:30开盘位于隔夜下1/3 ({on_low:.1f}-{on_high:.1f}) | "
                            f"收盘破15m OR低点 {or_low:.2f} | ADX={cur_adx:.1f} | "
                            f"SL {sl_dist:.1f}pt / Limit {tp_tag}{qty_note}"
                        ),
                        "overlays": [
                            {"type": "zone", "price_low": round(on_low, 2), "price_high": round(on_high, 2), "label": "Overnight Range", "color": "#64748b", "start_time": _sec_to_iso(on_start_ts), "end_time": _sec_to_iso(int(ts_sec[t]))},
                            {"type": "level", "price": round(or_low, 2), "label": "15m OR Low", "color": "#f59e0b", "start_time": _sec_to_iso(int(ts_sec[or_bar_idx if or_bar_idx >= 0 else t]))},
                            {"type": "level", "price": round(est_e - tp_dist, 2), "label": f"TP (+{tp_dist:.1f}pt)", "color": "#10b981", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                            {"type": "level", "price": round(est_e + sl_dist, 2), "label": f"SL 1R (-{sl_dist:.1f}pt)", "color": "#ef4444", "style": "dashed", "start_time": _sec_to_iso(int(ts_sec[t]))},
                        ],
                    }

            sig[t] = float(pos) * pos_qty if pos != 0 else 0.0

        prev_late_high = next_late_high
        prev_late_low = next_late_low
        prev_late_start_ts = next_late_start_ts
        prev_late_end_ts = next_late_end_ts

    df.attrs["trade_annotations"] = annotations
    df.attrs["bracket_trades"] = bracket_trades
    return sig
