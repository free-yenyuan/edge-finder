"""
AI Bar-by-Bar Self-Evolving Episode Backtest Engine (Pure Backtest Mode)
========================================================================
Inspired by Self-Evolving_Trader, natively integrated with EdgeFinder's
historical market datasets (CME MBO NQ/ES/GC & Crypto), LLM settings,
and TradingView Lightweight Charts v5 replay.

Strict Zero-Lookahead Guarantees:
- Indicators (EMA20, ATR14) computed causally across full series before slicing.
- Higher-Timeframe (HTF) bars are ONLY visible once completely closed:
  htf_close_ts <= ltf_close_ts (zero intrabar HTF peeking).
- Entry fill bar uses conservative intrabar sequencing (no peeking before fill).
- Same-bar SL vs TP conflict: conservative SL-first by default, with optional
  1s-bar drill-down when local 1s Parquet is available.
"""
from __future__ import annotations

import json
import math
import random
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from typing import Any, Callable

import httpx
import numpy as np
import pandas as pd

from . import backtest_engine, data_loader, database

CYCLES = ("极速上涨", "极速下跌", "上涨通道", "下跌通道", "震荡区间")

HTF_PAIR_MAP: dict[str, str] = {
    "1m": "15m",
    "5m": "1h",
    "15m": "1h",
    "30m": "4h",
    "1h": "4h",
    "4h": "1d",
}

TF_SECONDS: dict[str, int] = {
    "1s": 1, "5s": 5, "15s": 15, "1m": 60, "5m": 300,
    "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400,
}

_SIBLING_CYCLE: dict[str, str] = {
    "极速上涨": "上涨通道",
    "上涨通道": "极速上涨",
    "极速下跌": "下跌通道",
    "下跌通道": "极速下跌",
}

DEFAULT_WARMUP_BARS = 120
DEFAULT_MAX_BARS: int | None = None  # None = 不限制最大80根局数，自然运行至止盈/止损/保本
MAX_DECIDE_CALLS = 16       # 单局未开仓前最多触发 AI 决策次数（防无限震荡/LLM调用爆炸）
MAX_PENDING_WAIT_BARS = 120 # 挂单最长等待成交棒数（防数周后僵尸挂单成交）
MAX_FLAT_WAIT_BARS = 240    # 空仓无挂单最长等待棒数（防无限空转）
MAX_POSITION_BARS = 2000    # 持仓极端安全上限（防 0 波动死循环与 SQLite/前端 OOM）
ZONE_ATR_MULT = 0.75
REZONE_DIST_ATR = 2.0
MAX_SKIPS = 5
MAX_REZONES = 3
MIN_SL_ATR = 1.2
MAX_SL_ATR = 6.0
MIN_TP1_RR = 1.0
TP1_CLOSE_RATIO = 0.5


# ---------------------------------------------------------------------------
# 1. Causal Indicators & Deterministic Objective Market Facts (Zero Lookahead)
# ---------------------------------------------------------------------------

def _causal_ema(arr: np.ndarray, period: int = 20) -> np.ndarray:
    if len(arr) == 0:
        return np.empty(0, dtype=np.float64)
    return pd.Series(arr, dtype=np.float64).ewm(span=period, adjust=False).mean().to_numpy(dtype=np.float64)


def _causal_atr(high: np.ndarray, low: np.ndarray, close: np.ndarray, period: int = 14) -> np.ndarray:
    n = len(close)
    if n == 0:
        return np.empty(0, dtype=np.float64)
    tr = np.empty(n, dtype=np.float64)
    tr[0] = max(float(high[0] - low[0]), 1e-6)
    prev_c = close[:-1]
    tr[1:] = np.maximum(
        high[1:] - low[1:],
        np.maximum(np.abs(high[1:] - prev_c), np.abs(low[1:] - prev_c)),
    )
    atr = pd.Series(tr, dtype=np.float64).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy(dtype=np.float64)
    return np.maximum(atr, 1e-6)


def _enrich_causal_df(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy(deep=False)
    h = out["high"].to_numpy(dtype=np.float64)
    l = out["low"].to_numpy(dtype=np.float64)
    c = out["close"].to_numpy(dtype=np.float64)
    out["ema20"] = _causal_ema(c, 20)
    out["atr14"] = _causal_atr(h, l, c, 14)
    if "mbo_delta" in out.columns:
        mbo = backtest_engine.compute_mbo_features(out)
        for col in ("mbo_absorption", "mbo_wall_refill", "mbo_spoof_pressure", "mbo_add_imbalance"):
            out[col] = np.asarray(mbo[col], dtype=np.float64)
    return out


def compute_market_facts(ctx: pd.DataFrame, htf: pd.DataFrame | None = None) -> dict[str, Any]:
    """Purely deterministic, zero-lookahead objective structural facts from closed bars."""
    facts: dict[str, Any] = {
        "valid": False,
        "close": 0.0,
        "ema20": 0.0,
        "atr": 0.0,
        "htf_available": False,
        "htf_dir": "flat",
        "htf_dist_atr": 0.0,
        "htf_slope_atr": 0.0,
        "ema_cross_20": 0,
        "overlap_5": 0.0,
        "ltf_ema_dist_atr": 0.0,
        "pos_20": 0.5,
        "sig_bar_range_atr": 0.0,
        "vol_expand_ratio": 1.0,
        "is_barbwire": False,
        "flow_delta_z": 0.0,
        "flow_cvd_dir": "flat",
        "mbo_available": False,
    }
    if ctx is None or len(ctx) < 5:
        return facts

    h = ctx["high"].to_numpy(dtype=np.float64)
    l = ctx["low"].to_numpy(dtype=np.float64)
    c = ctx["close"].to_numpy(dtype=np.float64)
    v = ctx["volume"].to_numpy(dtype=np.float64)
    ema = ctx["ema20"].to_numpy(dtype=np.float64) if "ema20" in ctx.columns else _causal_ema(c, 20)
    atr_arr = ctx["atr14"].to_numpy(dtype=np.float64) if "atr14" in ctx.columns else _causal_atr(h, l, c, 14)

    atr = float(max(atr_arr[-1], 1e-6))
    close_now = float(c[-1])
    ema_now = float(ema[-1])

    # EMA20 crossings in last 20 bars
    w20 = min(len(c), 20)
    signs = np.sign(c[-w20:] - ema[-w20:])
    nz_signs = signs[signs != 0]
    ema_cross_20 = int(np.sum(nz_signs[1:] != nz_signs[:-1])) if len(nz_signs) >= 2 else 0

    # Overlap ratio across last 5 bars (Al Brooks barbwire detector)
    w5 = min(len(c), 5)
    ov_ratios = []
    for k in range(len(c) - w5 + 1, len(c)):
        ov = max(0.0, min(h[k], h[k - 1]) - max(l[k], l[k - 1]))
        union = max(max(h[k], h[k - 1]) - min(l[k], l[k - 1]), 1e-6)
        ov_ratios.append(ov / union)
    overlap_5 = float(np.mean(ov_ratios)) if ov_ratios else 0.0

    # Position within 20-bar range
    hi20 = float(np.max(h[-w20:]))
    lo20 = float(np.min(l[-w20:]))
    pos_20 = (close_now - lo20) / max(hi20 - lo20, 1e-6)

    sig_bar_range_atr = float((h[-1] - l[-1]) / atr)
    vol_ma = float(np.mean(v[-w20:])) if w20 > 0 else 1.0
    vol_expand = float(v[-1] / max(vol_ma, 1e-6))
    ltf_ema_dist = float((close_now - ema_now) / atr)

    # Barbwire (tight overlapping chop around flat EMA20)
    is_barbwire = bool(overlap_5 >= 0.58 and ema_cross_20 >= 4 and abs(ltf_ema_dist) <= 1.2)

    facts.update({
        "valid": True,
        "close": round(close_now, 4),
        "ema20": round(ema_now, 4),
        "atr": round(atr, 4),
        "ema_cross_20": ema_cross_20,
        "overlap_5": round(overlap_5, 3),
        "ltf_ema_dist_atr": round(ltf_ema_dist, 3),
        "pos_20": round(pos_20, 3),
        "sig_bar_range_atr": round(sig_bar_range_atr, 3),
        "vol_expand_ratio": round(vol_expand, 3),
        "is_barbwire": is_barbwire,
    })

    # Full Level-3 MBO orderbook facts (resting add/cancel, wall refill, absorption, spoof, OFI — strictly causal)
    if "mbo_delta" in ctx.columns:
        d = ctx["mbo_delta"].to_numpy(dtype=np.float64)
        d_sub = d[-w20:]
        d_std = float(np.std(d_sub)) if len(d_sub) >= 2 else 1.0
        d_z = float(d[-1] / max(d_std, 1.0))
        cvd_5 = float(np.sum(d[-min(len(d), 5):]))
        facts["flow_delta_z"] = round(d_z, 3)
        facts["flow_cvd_dir"] = "up" if cvd_5 > 0 else ("down" if cvd_5 < 0 else "flat")
        facts["mbo_available"] = True

        if "mbo_add_imbalance" in ctx.columns:
            add_imb = float(ctx["mbo_add_imbalance"].iloc[-1])
            facts["mbo_add_imb"] = round(add_imb, 3)
        if "mbo_add_bid_vol" in ctx.columns and "mbo_cancel_bid_vol" in ctx.columns:
            facts["mbo_net_bid_add"] = round(float(ctx["mbo_add_bid_vol"].iloc[-1] - ctx["mbo_cancel_bid_vol"].iloc[-1]), 1)
            facts["mbo_net_ask_add"] = round(float(ctx["mbo_add_ask_vol"].iloc[-1] - ctx["mbo_cancel_ask_vol"].iloc[-1]), 1)
        if "mbo_cancel_ratio" in ctx.columns:
            facts["mbo_cancel_ratio"] = round(float(ctx["mbo_cancel_ratio"].iloc[-1]), 3)
        if "mbo_absorption" in ctx.columns:
            facts["mbo_absorption"] = round(float(ctx["mbo_absorption"].iloc[-1]), 3)
        if "mbo_wall_refill" in ctx.columns:
            facts["mbo_wall_refill"] = round(float(ctx["mbo_wall_refill"].iloc[-1]), 3)
        if "mbo_spoof_pressure" in ctx.columns:
            facts["mbo_spoof_pressure"] = round(float(ctx["mbo_spoof_pressure"].iloc[-1]), 3)
        if "mbo_ofi" in ctx.columns:
            ofi = ctx["mbo_ofi"].to_numpy(dtype=np.float64)
            ofi_std = float(np.std(ofi[-w20:])) if len(ofi) >= 2 else 1.0
            facts["mbo_ofi_z"] = round(float(ofi[-1] / max(ofi_std, 1.0)), 3)

        # Compact neutral Chinese orderbook summary for LLM & UI
        add_i = float(facts.get("mbo_add_imb", 0.0))
        ref_i = float(facts.get("mbo_wall_refill", 0.0))
        abs_i = float(facts.get("mbo_absorption", 0.0))
        cxl_i = float(facts.get("mbo_cancel_ratio", 0.0))
        add_txt = "挂单偏买" if add_i > 0.05 else ("挂单偏卖" if add_i < -0.05 else "挂单均衡")
        ref_txt = "买墙补单" if ref_i > 0.04 else ("卖墙补单" if ref_i < -0.04 else "补单中性")
        abs_txt = "买墙吸收卖盘" if abs_i < -0.5 else ("卖墙吸收买盘" if abs_i > 0.5 else "无显著吸收")
        facts["mbo_summary"] = f"{add_txt}({add_i:+.2f}), {ref_txt}({ref_i:+.2f}), {abs_txt}({abs_i:+.2f}), 撤单率{cxl_i:.2f}"

    # Closed HTF facts
    if htf is not None and len(htf) >= 6:
        hc = htf["close"].to_numpy(dtype=np.float64)
        he = htf["ema20"].to_numpy(dtype=np.float64) if "ema20" in htf.columns else _causal_ema(hc, 20)
        ha = htf["atr14"].to_numpy(dtype=np.float64) if "atr14" in htf.columns else _causal_atr(
            htf["high"].to_numpy(dtype=np.float64),
            htf["low"].to_numpy(dtype=np.float64),
            hc,
            14,
        )
        hatr = float(max(ha[-1], 1e-6))
        hdist = float((hc[-1] - he[-1]) / hatr)
        hslope = float((he[-1] - he[-6]) / hatr)
        hdir = "bull" if (hdist > 0.25 and hslope > 0.12) else ("bear" if (hdist < -0.25 and hslope < -0.12) else "flat")
        facts.update({
            "htf_available": True,
            "htf_dir": hdir,
            "htf_dist_atr": round(hdist, 3),
            "htf_slope_atr": round(hslope, 3),
        })

    return facts


def extract_fingerprint(facts: dict[str, Any]) -> dict[str, Any]:
    """Dimensionless structural fingerprint (no absolute prices, comparable across symbols)."""
    if not facts or not facts.get("valid"):
        return {}
    fp: dict[str, Any] = {
        "pa.ema_cross_20": float(facts.get("ema_cross_20", 0)),
        "pa.overlap_5": float(facts.get("overlap_5", 0.0)),
        "pa.ltf_ema_dist_atr": float(facts.get("ltf_ema_dist_atr", 0.0)),
        "pa.pos_20": float(facts.get("pos_20", 0.5)),
        "pa.sig_bar_range_atr": float(facts.get("sig_bar_range_atr", 0.0)),
        "pa.vol_expand_ratio": float(facts.get("vol_expand_ratio", 1.0)),
    }
    if facts.get("htf_available"):
        fp["pa.htf_dir"] = str(facts.get("htf_dir", "flat"))
        fp["pa.htf_dist_atr"] = float(facts.get("htf_dist_atr", 0.0))
        fp["pa.htf_slope_atr"] = float(facts.get("htf_slope_atr", 0.0))
    if facts.get("mbo_available"):
        fp["flow.delta_z"] = float(facts.get("flow_delta_z", 0.0))
        fp["flow.cvd_dir"] = str(facts.get("flow_cvd_dir", "flat"))
        for k_src, k_dst in (
            ("mbo_add_imb", "mbo.add_imb"),
            ("mbo_wall_refill", "mbo.wall_refill"),
            ("mbo_absorption", "mbo.absorption"),
            ("mbo_ofi_z", "mbo.ofi_z"),
            ("mbo_cancel_ratio", "mbo.cancel_ratio"),
        ):
            if k_src in facts:
                fp[k_dst] = float(facts[k_src])
    return fp


_FP_SCALES: dict[str, float] = {
    "ema_cross_20": 4.0,
    "overlap_5": 0.45,
    "ltf_ema_dist_atr": 1.8,
    "pos_20": 0.45,
    "sig_bar_range_atr": 1.5,
    "vol_expand_ratio": 0.8,
    "htf_dist_atr": 2.5,
    "htf_slope_atr": 1.2,
    "delta_z": 3.0,
    "add_imb": 0.5,
    "wall_refill": 0.5,
    "absorption": 2.5,
    "ofi_z": 3.0,
    "cancel_ratio": 0.6,
}


def fingerprint_similarity(query: dict[str, Any], cand: dict[str, Any]) -> float:
    """Section-averaged similarity (pa.* and flow.* weighted equally)."""
    if not query or not cand:
        return 0.0
    groups: dict[str, list[float]] = {}
    for key, target in query.items():
        if "." not in key:
            continue
        section, name = key.split(".", 1)
        other = cand.get(key)
        if other is None:
            score = 0.0
        elif isinstance(target, (int, float)) and isinstance(other, (int, float)) and not isinstance(target, bool):
            scale = _FP_SCALES.get(name, 1.0)
            score = max(0.0, 1.0 - abs(float(target) - float(other)) / scale)
        else:
            score = 1.0 if target == other else 0.0
        groups.setdefault(section, []).append(score)
    if not groups:
        return 0.0
    return sum(sum(v) / len(v) for v in groups.values()) / len(groups)


# ---------------------------------------------------------------------------
# 2. Decision Protocol, Orders, Positions & Triple-Barrier Objective Labels
# ---------------------------------------------------------------------------

@dataclass
class ZonePlan:
    cycle: str
    upper: float
    lower: float
    reason: str = ""
    skip: int = 0


@dataclass
class BarDecision:
    action: str  # hold | place_stop | place_limit | cancel | modify
    side: str = ""
    entry: float = 0.0
    sl: float = 0.0
    tp1: float = 0.0
    tp2: float = 0.0
    reason: str = ""
    cycle: str = ""
    upper: float = 0.0
    lower: float = 0.0


@dataclass
class PendingOrder:
    kind: str  # stop | limit
    side: str  # buy | sell
    entry: float
    sl: float
    tp1: float
    tp2: float
    placed_bar: int


@dataclass
class OpenPosition:
    side: str
    entry: float
    sl: float
    initial_sl: float
    tp1: float
    tp2: float
    initial_risk: float
    fill_bar: int
    half_closed: bool = False
    realized_R: float = 0.0
    tp1_bar: int | None = None


def _compute_cost_r(
    entry: float,
    exit_px: float,
    risk: float,
    spec: dict[str, Any],
    half_closed: bool = False,
    tp1: float = 0.0,
) -> float:
    if risk <= 0:
        return 0.0
    market_type = spec.get("market_type", "futures")
    commission = float(spec.get("commission", 2.5))
    slippage = float(spec.get("slippage", 0.5))
    point_value = float(spec.get("point_value", 20.0))
    if market_type == "futures":
        # Round-trip cost in points / risk_pts
        cost_pts = 2.0 * (slippage + commission / max(point_value, 1e-6))
        return cost_pts / risk
    avg_exit = (TP1_CLOSE_RATIO * tp1 + (1.0 - TP1_CLOSE_RATIO) * exit_px) if half_closed else exit_px
    rate = commission + slippage
    return ((entry + avg_exit) * rate) / risk


def _compute_triple_barrier_labels(
    ltf_df: pd.DataFrame,
    end_bar: int,
    pos: OpenPosition,
) -> dict[str, Any]:
    """Objective post-episode Triple-Barrier diagnostic labels (in initial R units)."""
    risk = pos.initial_risk
    if risk <= 0:
        return {}
    end_bar = min(end_bar, len(ltf_df) - 1)
    if pos.fill_bar + 1 > end_bar:
        # Entry-bar stop-out: record exact 0-bar SL excursion instead of empty dict
        return {
            "tb_label": "sl",
            "tb_bar": 0,
            "mfe_R": 0.0,
            "mae_R": -1.0,
            "mfe_bar": 0,
            "hold_to_time_R": -1.0,
        }

    seg_h = ltf_df["high"].to_numpy(dtype=np.float64)[pos.fill_bar + 1 : end_bar + 1]
    seg_l = ltf_df["low"].to_numpy(dtype=np.float64)[pos.fill_bar + 1 : end_bar + 1]
    seg_c = ltf_df["close"].to_numpy(dtype=np.float64)[pos.fill_bar + 1 : end_bar + 1]
    is_buy = pos.side == "buy"

    mfe_r = 0.0
    mae_r = 0.0
    mfe_bar = 0
    tb_label = "time"
    tb_bar = len(seg_c)

    for k in range(len(seg_c)):
        hi, lo = float(seg_h[k]), float(seg_l[k])
        up_r = ((hi - pos.entry) / risk) if is_buy else ((pos.entry - lo) / risk)
        dn_r = ((lo - pos.entry) / risk) if is_buy else ((pos.entry - hi) / risk)
        if up_r > mfe_r:
            mfe_r = up_r
            mfe_bar = k + 1
        if dn_r < mae_r:
            mae_r = dn_r
        if tb_label == "time":
            hit_tp = (hi >= pos.tp1) if is_buy else (lo <= pos.tp1)
            hit_sl = (lo <= pos.initial_sl) if is_buy else (hi >= pos.initial_sl)
            if hit_tp and hit_sl:
                tb_label, tb_bar = "sl", k + 1
            elif hit_tp:
                tb_label, tb_bar = "tp", k + 1
            elif hit_sl:
                tb_label, tb_bar = "sl", k + 1

    last_c = float(seg_c[-1])
    hold_r = ((last_c - pos.entry) / risk) if is_buy else ((pos.entry - last_c) / risk)
    return {
        "tb_label": tb_label,
        "tb_bar": tb_bar,
        "mfe_R": round(mfe_r, 3),
        "mae_R": round(mae_r, 3),
        "mfe_bar": mfe_bar,
        "hold_to_time_R": round(hold_r, 3),
    }


def _resolve_same_bar_1s(
    df_1s: pd.DataFrame | None,
    bar_start_ns: int,
    bar_end_ns: int,
    side: str,
    sl: float,
    tp: float,
) -> str:
    """If 1s data is available, check exact chronological order of SL vs TP hit within [bar_start, bar_end)."""
    if df_1s is None or len(df_1s) == 0:
        return "sl"  # conservative default
    ts_ns = df_1s["timestamp"].to_numpy(dtype="datetime64[ns]").astype(np.int64)
    i0 = int(np.searchsorted(ts_ns, bar_start_ns, side="left"))
    i1 = int(np.searchsorted(ts_ns, bar_end_ns, side="left"))
    if i0 >= i1:
        return "sl"
    h = df_1s["high"].to_numpy(dtype=np.float64)[i0:i1]
    l = df_1s["low"].to_numpy(dtype=np.float64)[i0:i1]
    is_buy = side == "buy"
    for k in range(len(h)):
        hit_sl = (l[k] <= sl) if is_buy else (h[k] >= sl)
        hit_tp = (h[k] >= tp) if is_buy else (l[k] <= tp)
        if hit_sl and hit_tp:
            return "sl"
        if hit_sl:
            return "sl"
        if hit_tp:
            return "tp"
    return "sl"


# ---------------------------------------------------------------------------
# 3. Deciders: RuleBaselineDecider (Zero-Key) & LLMEpisodeDecider (Self-Evolving)
# ---------------------------------------------------------------------------

def _classify_cycle_rule(facts: dict[str, Any]) -> str:
    if facts.get("is_barbwire"):
        return "震荡区间"
    hdir = facts.get("htf_dir", "flat")
    hslope = float(facts.get("htf_slope_atr", 0.0))
    dist = float(facts.get("ltf_ema_dist_atr", 0.0))
    if hdir == "bull" or dist > 1.0:
        return "极速上涨" if (hslope > 0.45 or dist > 1.8) else "上涨通道"
    if hdir == "bear" or dist < -1.0:
        return "极速下跌" if (hslope < -0.45 or dist < -1.8) else "下跌通道"
    return "震荡区间"


class RuleBaselineDecider:
    """Zero-API-key deterministic Price-Action + MBO decider for benchmarking & demo runs."""

    def __init__(self) -> None:
        self.model_name = "RuleBaseline (PA+MBO)"

    def plan(self, ctx: pd.DataFrame, htf: pd.DataFrame | None, facts: dict[str, Any], cards_text: str = "") -> tuple[ZonePlan, dict[str, Any]]:
        h = ctx["high"].to_numpy(dtype=np.float64)
        l = ctx["low"].to_numpy(dtype=np.float64)
        atr = float(facts["atr"])
        w = min(len(h), 40)
        upper = float(np.max(h[-w:]))
        lower = float(np.min(l[-w:]))
        if upper - lower < 3.0 * atr:
            mid = 0.5 * (upper + lower)
            upper = mid + 1.8 * atr
            lower = mid - 1.8 * atr
        cycle = _classify_cycle_rule(facts)
        skip = 3 if facts.get("is_barbwire") else 0
        reason = (
            f"[规则基准 Plan] 判定周期={cycle}（HTF={facts.get('htf_dir')}, 重叠度={facts.get('overlap_5'):.2f}, "
            f"EMA穿越={facts.get('ema_cross_20')}次）；以近{w}根高低点划定阻力 {upper:.2f} / 支撑 {lower:.2f}。"
            + (" 检测到铁丝网，先跳过3根观察。" if skip else "")
        )
        return ZonePlan(cycle=cycle, upper=round(upper, 4), lower=round(lower, 4), reason=reason, skip=skip), {
            "mode": "rule_baseline",
            "cards_used": bool(cards_text),
        }

    def decide(
        self,
        ctx: pd.DataFrame,
        htf: pd.DataFrame | None,
        facts: dict[str, Any],
        touched: set[str],
        upper: float,
        lower: float,
        pending: PendingOrder | None,
        position: OpenPosition | None,
        cards_text: str = "",
    ) -> tuple[BarDecision, dict[str, Any]]:
        if position is not None:
            return BarDecision(action="hold", reason="持仓期由程序执行 TP1 半仓保本与 TP2 自动风控。"), {"mode": "rule_baseline"}
        if facts.get("is_barbwire"):
            if pending is not None:
                return BarDecision(action="cancel", reason="进入铁丝网密集重叠区，主动撤销挂单规避来回扫损。"), {"mode": "rule_baseline"}
            return BarDecision(action="hold", reason="当前为铁丝网盘整区，保持观望。"), {"mode": "rule_baseline"}

        o = float(ctx["open"].iloc[-1])
        h = float(ctx["high"].iloc[-1])
        l = float(ctx["low"].iloc[-1])
        c = float(ctx["close"].iloc[-1])
        atr = float(facts["atr"])
        rng = max(h - l, 1e-6)
        lw = min(o, c) - l
        uw = h - max(o, c)
        cycle = _classify_cycle_rule(facts)
        hdir = facts.get("htf_dir", "flat")

        if pending is not None:
            return BarDecision(action="hold", cycle=cycle, reason="已有挂单等待触价成交。"), {"mode": "rule_baseline"}

        # Bullish rejection at lower support zone
        if "lower" in touched and hdir != "bear" and (c > o or lw >= 0.35 * rng):
            entry = round(h + 0.10 * atr, 4)
            sl = round(min(l - 0.30 * atr, entry - MIN_SL_ATR * atr), 4)
            risk = entry - sl
            tp1 = round(entry + 1.5 * risk, 4)
            tp2 = round(entry + 2.8 * risk, 4)
            reason = (
                f"[规则基准 Decide] 触及支撑带({lower:.2f})并出现看涨拒绝K线(下影占{lw/rng*100:.0f}%), "
                f"HTF={hdir}, MBO_DeltaZ={facts.get('flow_delta_z', 0):+.2f} → 挂多头突破单 @{entry:.2f}, SL={sl:.2f}, TP1={tp1:.2f} (1.5R), TP2={tp2:.2f} (2.8R)。"
            )
            return BarDecision(action="place_stop", side="buy", entry=entry, sl=sl, tp1=tp1, tp2=tp2, cycle=cycle, reason=reason), {"mode": "rule_baseline"}

        # Bearish rejection at upper resistance zone
        if "upper" in touched and hdir != "bull" and (c < o or uw >= 0.35 * rng):
            entry = round(l - 0.10 * atr, 4)
            sl = round(max(h + 0.30 * atr, entry + MIN_SL_ATR * atr), 4)
            risk = sl - entry
            tp1 = round(entry - 1.5 * risk, 4)
            tp2 = round(entry - 2.8 * risk, 4)
            reason = (
                f"[规则基准 Decide] 触及阻力带({upper:.2f})并出现看跌拒绝K线(上影占{uw/rng*100:.0f}%), "
                f"HTF={hdir}, MBO_DeltaZ={facts.get('flow_delta_z', 0):+.2f} → 挂空头突破单 @{entry:.2f}, SL={sl:.2f}, TP1={tp1:.2f} (1.5R), TP2={tp2:.2f} (2.8R)。"
            )
            return BarDecision(action="place_stop", side="sell", entry=entry, sl=sl, tp1=tp1, tp2=tp2, cycle=cycle, reason=reason), {"mode": "rule_baseline"}

        return BarDecision(action="hold", cycle=cycle, reason="触及区间带但K线拒绝形态或大周期方向不满足，继续观察。"), {"mode": "rule_baseline"}


_EPISODE_SYSTEM_PROMPT = """你是一位精通 Al Brooks 价格行为（PA）与 CME Level-3 MBO 逐笔挂单/订单流的实盘交易员，正在进行严格零未来函数的历史逐棒回测。
原则：
1. 只根据已收盘 K 线、客观结构事实与 MBO 盘口挂单/撤单/吸收数据做决策，绝不臆测。
2. MBO 盘口字段含义：D=主动净Delta，AddImb=挂单失衡(正偏买/负偏卖)，Refill=挂单墙补单(正=买墙补单/负=卖墙补单)，Abs=被动吸收(强负=买墙吸收大卖盘/强正=卖墙吸收大买盘)，Cxl=撤单率，OFI=订单流失衡。以价格行为为主，MBO 用于验证关键位真假突破与被动吸收。
3. 禁止剥头皮；止损放结构影线外侧（>= 1.2 ATR），TP1 盈亏比 >= 1.2R，TP2 为延伸目标（到达 TP1 后程序自动平半仓并将剩余半仓移至保本）。
4. 遇到铁丝网（多根实体极小、高度重叠围绕 EMA20）时坚决观望或 skip。
5. 你必须只输出合法 JSON，不要输出多余 Markdown 解释。"""


def _format_bars_compact(df: pd.DataFrame, max_rows: int = 36) -> str:
    sub = df.iloc[-max_rows:]
    has_delta = "mbo_delta" in sub.columns
    has_mbo_ext = "mbo_add_imbalance" in sub.columns
    rows = []
    n = len(sub)
    for k in range(n):
        r = sub.iloc[k]
        rel = k - (n - 1)
        s = f"[{rel}] O={r['open']:.2f} H={r['high']:.2f} L={r['low']:.2f} C={r['close']:.2f} EMA={r['ema20']:.2f} V={r['volume']:.0f}"
        if has_delta:
            s += f" D={r['mbo_delta']:+.0f}"
        if has_mbo_ext:
            s += (
                f" AddImb={r['mbo_add_imbalance']:+.2f}"
                f" Refill={r['mbo_wall_refill']:+.2f}"
                f" Abs={r['mbo_absorption']:+.2f}"
                f" Cxl={r['mbo_cancel_ratio']:.2f}"
            )
        rows.append(s)
    return "\n".join(rows)


def _extract_json_obj(text: str) -> dict[str, Any] | None:
    if not text:
        return None
    # Strip <think>...</think> blocks emitted by reasoning models
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()
    # Strip markdown code fences if present
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, flags=re.IGNORECASE)
    if fence:
        cleaned = fence.group(1).strip()
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    # Fallback: find outermost JSON object
    m = re.search(r"\{[\s\S]*\}", cleaned)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


class LLMEpisodeDecider:
    """Real LLM decider using EdgeFinder's configured LLM endpoint with reasoning-model support."""

    def __init__(self, llm_cfg: dict[str, Any]) -> None:
        self.api_key = (llm_cfg.get("api_key") or "").strip()
        self.base_url = (llm_cfg.get("base_url") or "https://api.openai.com/v1").rstrip("/")
        self.model_name = llm_cfg.get("model") or "gpt-4o-mini"
        self.temperature = float(llm_cfg.get("temperature", 0.25))
        self._fallback = RuleBaselineDecider()

    def _call_llm(self, user_prompt: str, max_tokens: int = 2048) -> tuple[str, str, dict[str, Any] | None]:
        """Returns (raw_content, reasoning_content, parsed_json_or_None). Retries once if empty/malformed."""
        if not self.api_key:
            return "", "", None
        url = f"{self.base_url}/chat/completions"
        headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}

        def _post(messages: list[dict[str, str]], use_json_mode: bool) -> tuple[str, str]:
            payload: dict[str, Any] = {
                "model": self.model_name,
                "temperature": self.temperature,
                "max_tokens": max_tokens,
                "messages": messages,
            }
            if use_json_mode:
                payload["response_format"] = {"type": "json_object"}
            with httpx.Client(timeout=60.0) as client:
                resp = client.post(url, headers=headers, json=payload)
                if resp.status_code == 400 and use_json_mode:
                    payload.pop("response_format", None)
                    resp = client.post(url, headers=headers, json=payload)
                resp.raise_for_status()
                data = resp.json()
                msg = data["choices"][0]["message"]
                content = msg.get("content") or ""
                reasoning = msg.get("reasoning_content") or msg.get("reasoning") or ""
                return content, reasoning

        msgs = [
            {"role": "system", "content": _EPISODE_SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ]
        try:
            content, reasoning = _post(msgs, use_json_mode=True)
            obj = _extract_json_obj(content)
            if obj is not None:
                return content, reasoning, obj
            # Retry once with explicit concise-JSON nudge (prevents reasoning token exhaustion)
            retry_msgs = [
                {"role": "system", "content": _EPISODE_SYSTEM_PROMPT + " 严禁长篇大论，reason 控制在 80 字以内，只输出单个完整 JSON 对象。"},
                {"role": "user", "content": user_prompt + "\n\n【注意】请精简思考，直接输出完整合法的单个 JSON 对象，reason 不超过 80 字。"},
            ]
            content2, reasoning2 = _post(retry_msgs, use_json_mode=True)
            obj2 = _extract_json_obj(content2)
            return (content2 or content), (reasoning2 or reasoning), obj2
        except Exception as exc:
            return f"LLM_ERROR: {exc}", "", None

    def plan(self, ctx: pd.DataFrame, htf: pd.DataFrame | None, facts: dict[str, Any], cards_text: str = "") -> tuple[ZonePlan, dict[str, Any]]:
        if not self.api_key:
            return self._fallback.plan(ctx, htf, facts, cards_text)
        parts = []
        if cards_text:
            parts.append(f"=== 相似历史经验卡 ===\n{cards_text}")
        if htf is not None and len(htf) > 0:
            parts.append(f"=== 大周期已收盘 K 线（最新在底）===\n{_format_bars_compact(htf, 20)}")
        parts.append(f"=== 当前周期 K 线（最新在底）===\n{_format_bars_compact(ctx, 40)}")
        parts.append(
            f"=== 客观结构事实 ===\n{json.dumps(facts, ensure_ascii=False)}\n"
            f"请只输出单个 JSON（reason 简洁不超过 80 字）：{{\"cycle\": \"极速上涨|极速下跌|上涨通道|下跌通道|震荡区间\", "
            f"\"upper\": 阻力价数字, \"lower\": 支撑价数字, \"skip\": 0到5整数, \"reason\": \"简洁中文理由\"}}"
        )
        user_prompt = "\n\n".join(parts)
        raw, reasoning, obj = self._call_llm(user_prompt, max_tokens=2048)
        if obj and obj.get("upper") and obj.get("lower"):
            cyc = str(obj.get("cycle", "震荡区间"))
            if cyc not in CYCLES:
                cyc = "震荡区间"
            up = float(obj["upper"])
            lo = float(obj["lower"])
            if up <= lo:
                up, lo = max(up, lo) + facts["atr"], min(up, lo) - facts["atr"]
            skip = max(0, min(5, int(obj.get("skip") or 0)))
            return ZonePlan(cycle=cyc, upper=up, lower=lo, reason=str(obj.get("reason", "")), skip=skip), {
                "mode": "llm", "model": self.model_name, "prompt": user_prompt, "raw_output": raw, "reasoning": reasoning,
            }
        fb_plan, _ = self._fallback.plan(ctx, htf, facts, cards_text)
        fb_plan.reason = f"[LLM解析回退规则] {fb_plan.reason}"
        return fb_plan, {"mode": "llm_fallback", "model": self.model_name, "prompt": user_prompt, "raw_output": raw, "reasoning": reasoning}

    def decide(
        self,
        ctx: pd.DataFrame,
        htf: pd.DataFrame | None,
        facts: dict[str, Any],
        touched: set[str],
        upper: float,
        lower: float,
        pending: PendingOrder | None,
        position: OpenPosition | None,
        cards_text: str = "",
    ) -> tuple[BarDecision, dict[str, Any]]:
        if not self.api_key:
            return self._fallback.decide(ctx, htf, facts, touched, upper, lower, pending, position, cards_text)
        parts = []
        if cards_text:
            parts.append(f"=== 相似历史经验卡 ===\n{cards_text}")
        if htf is not None and len(htf) > 0:
            parts.append(f"=== 大周期已收盘 K 线 ===\n{_format_bars_compact(htf, 18)}")
        parts.append(f"=== 当前周期 K 线（最新在底）===\n{_format_bars_compact(ctx, 32)}")
        state_str = (
            f"阻力={upper:.2f}, 支撑={lower:.2f}, 本根触及={sorted(touched)}, "
            f"挂单={pending.__dict__ if pending else '无'}, 持仓={position.__dict__ if position else '空仓'}"
        )
        parts.append(
            f"=== 当前状态与客观结构事实 ===\n{state_str}\n{json.dumps(facts, ensure_ascii=False)}\n"
            f"最新3根速览：\n{_format_bars_compact(ctx, 3)}\n"
            f"请只输出单个 JSON（reason 简洁不超过 80 字）：{{\"action\": \"hold|place_stop|place_limit|cancel\", \"side\": \"buy|sell\", "
            f"\"entry\": 价格或0, \"sl\": 止损价或0, \"tp1\": 第一目标价或0, \"tp2\": 第二目标价或0, \"cycle\": \"五周期之一\", \"reason\": \"简洁中文理由\"}}"
        )
        user_prompt = "\n\n".join(parts)
        raw, reasoning, obj = self._call_llm(user_prompt, max_tokens=2048)
        if obj and obj.get("action") in ("hold", "place_stop", "place_limit", "cancel"):
            dec = BarDecision(
                action=str(obj["action"]),
                side=str(obj.get("side") or "").lower(),
                entry=float(obj.get("entry") or 0.0),
                sl=float(obj.get("sl") or 0.0),
                tp1=float(obj.get("tp1") or 0.0),
                tp2=float(obj.get("tp2") or 0.0),
                cycle=str(obj.get("cycle") or ""),
                reason=str(obj.get("reason") or ""),
            )
            return dec, {"mode": "llm", "model": self.model_name, "prompt": user_prompt, "raw_output": raw, "reasoning": reasoning}
        return BarDecision(action="hold", reason="[LLM输出无法解析，保守观望]"), {
            "mode": "llm_fallback", "model": self.model_name, "prompt": user_prompt, "raw_output": raw, "reasoning": reasoning,
        }


# ---------------------------------------------------------------------------
# 4. Experience Card Retrieval (Timeframe + Trend/Range Isolated, Fingerprint Ranked)
# ---------------------------------------------------------------------------

def retrieve_episode_cards_text(
    timeframe: str,
    cycle: str,
    query_fp: dict[str, Any],
    before_time: str | None = None,
    per_side: int = 3,
) -> tuple[str, list[str]]:
    """Retrieve top similar winning & losing historical episodes under strict TF + regime + causal time isolation."""
    all_eps = database.list_ai_episodes_for_cards(
        timeframe=timeframe,
        before_time=before_time,
        limit=300,
    )
    if not all_eps:
        return "", []

    allowed_cycles = {cycle}
    if cycle in _SIBLING_CYCLE:
        allowed_cycles.add(_SIBLING_CYCLE[cycle])

    wins: list[tuple[float, dict[str, Any]]] = []
    losses: list[tuple[float, dict[str, Any]]] = []

    for ep in all_eps:
        ep_cycle = ep.get("cycle", "")
        if ep_cycle not in allowed_cycles:
            continue
        net_r = ep.get("net_r")
        if net_r is None:
            continue
        fp = ep.get("fingerprint") or {}
        sim = fingerprint_similarity(query_fp, fp) if (query_fp and fp) else 0.5
        if ep_cycle != cycle:
            sim *= 0.85
        if float(net_r) > 0:
            wins.append((sim, ep))
        elif float(net_r) < 0:
            losses.append((sim, ep))

    wins.sort(key=lambda x: x[0], reverse=True)
    losses.sort(key=lambda x: x[0], reverse=True)
    chosen = [(s, e, "盈利") for s, e in wins[:per_side]] + [(s, e, "亏损") for s, e in losses[:per_side]]
    if not chosen:
        return "", []

    lines = []
    used_ids = []
    for sim, ep, tag in chosen:
        used_ids.append(ep["id"])
        tb = ep.get("labels") or {}
        refl = (ep.get("reflection") or "").strip()
        lesson_txt = f"反思教训: {refl[:180]}" if refl else f"要点: {(ep.get('summary') or '')[:160]}"
        lines.append(
            f"[{tag}卡 sim={sim:.2f} | {ep['symbol']} {ep['timeframe']} | {ep['cycle']} | "
            f"结局={ep['outcome']} NetR={ep['net_r']:+.2f}R MFE={tb.get('mfe_R', 0):+.2f}R MAE={tb.get('mae_R', 0):.2f}R] "
            f"{lesson_txt}"
        )
    return "\n".join(lines), used_ids


def _build_deterministic_reflexion(
    cycle: str,
    side: str,
    outcome: str,
    net_r: float,
    labels: dict[str, Any],
    entry_fp: dict[str, Any],
    entry_summary: str,
) -> str:
    """Zero-cost deterministic Reflexion Self-Reflector lesson based on objective post-trade telemetry."""
    mfe = float(labels.get("mfe_R", 0.0))
    mae = float(labels.get("mae_R", 0.0))
    dir_cn = "做多" if side == "buy" else "做空"
    mbo_add = entry_fp.get("mbo.add_imb")
    mbo_note = f"（入场盘口AddImb={mbo_add:+.2f}）" if isinstance(mbo_add, (int, float)) else ""
    if net_r > 0:
        if outcome == "TP1半仓+保本" and mfe >= 1.8:
            return f"[{cycle}/{dir_cn}] {outcome}({net_r:+.2f}R){mbo_note}：MFE达+{mfe:.2f}R后回撤保本，顺势结构成立但TP2偏远，可维持TP1半仓锁利。"
        return f"[{cycle}/{dir_cn}] 有效范式({outcome}, {net_r:+.2f}R, MFE+{mfe:.2f}R/MAE{mae:.2f}R){mbo_note}：原入场逻辑成立（{entry_summary[:60]}）。"
    if mfe >= 0.8:
        return f"[{cycle}/{dir_cn}] 盈利转亏({outcome}, {net_r:+.2f}R){mbo_note}：盘中一度浮盈+{mfe:.2f}R但未触及TP1即反转止损，警惕假突破或TP1偏远。"
    return f"[{cycle}/{dir_cn}] 入场即承压({outcome}, {net_r:+.2f}R, MFE仅+{mfe:.2f}R/MAE{mae:.2f}R){mbo_note}：逆势追单或盘口吸收不足，同类结构应等待二次确认或放宽过滤。"


def _generate_reflexion_lesson(
    decider: Any,
    cycle: str,
    side: str,
    outcome: str,
    net_r: float,
    labels: dict[str, Any],
    entry_fp: dict[str, Any],
    entry_summary: str,
) -> str:
    """Reflexion Self-Reflector: synthesizes a 1-sentence falsifiable post-trade lesson."""
    fallback = _build_deterministic_reflexion(cycle, side, outcome, net_r, labels, entry_fp, entry_summary)
    if not isinstance(decider, LLMEpisodeDecider):
        return fallback
    prompt = (
        f"你是量化复盘 Self-Reflector。请基于以下已平仓回测局的客观结果，用**一句话（<=70字）**写出可证伪的实战教训（明确什么结构/盘口条件下该做或不该做，不要客套）：\n"
        f"- 体制: {cycle} | 方向: {side} | 结局: {outcome} | 净收益: {net_r:+.2f}R\n"
        f"- MFE: +{labels.get('mfe_R', 0):.2f}R | MAE: {labels.get('mae_R', 0):.2f}R | Triple-Barrier: {labels.get('tb_label', 'n/a')}\n"
        f"- 入场指纹: {json.dumps(entry_fp, ensure_ascii=False)}\n"
        f"- 开仓前理由: {entry_summary[:140]}\n"
        f"请输出纯 JSON: {{\"reflection\": \"一句话可证伪教训\"}}"
    )
    raw, _reasoning, obj = decider._call_llm(prompt, max_tokens=512)
    if obj is None:
        obj = _extract_json_obj(raw)
    if obj and isinstance(obj.get("reflection"), str) and obj["reflection"].strip():
        return obj["reflection"].strip()[:260]
    return fallback


# ---------------------------------------------------------------------------
# 5. Episode Runner (Strictly Causal Bar-by-Bar Execution + DB Persistence)
# ---------------------------------------------------------------------------

def _validate_order_guardrails(dec: BarDecision, atr: float, is_barbwire: bool) -> tuple[bool, str]:
    if is_barbwire:
        return False, "铁丝网硬拦截"
    if dec.side not in ("buy", "sell"):
        return False, "缺少合法买卖方向"
    if dec.entry <= 0 or dec.sl <= 0 or dec.tp1 <= 0:
        return False, "缺少入场/止损/止盈价"
    tp2 = dec.tp2 if dec.tp2 > 0 else dec.tp1
    if dec.side == "buy":
        if not (dec.sl < dec.entry < dec.tp1 and tp2 >= dec.tp1):
            return False, "买单价位方向违反死规则(sl < entry < tp1 <= tp2)"
        risk = dec.entry - dec.sl
        reward1 = dec.tp1 - dec.entry
    else:
        if not (dec.sl > dec.entry > dec.tp1 and tp2 <= dec.tp1):
            return False, "卖单价位方向违反死规则(sl > entry > tp1 >= tp2)"
        risk = dec.sl - dec.entry
        reward1 = dec.entry - dec.tp1
    if risk < MIN_SL_ATR * atr or risk > MAX_SL_ATR * atr:
        return False, f"止损距离 {risk/atr:.2f} ATR 超出 [{MIN_SL_ATR}, {MAX_SL_ATR}] ATR 风控区间"
    if reward1 / max(risk, 1e-9) < MIN_TP1_RR:
        return False, f"TP1 盈亏比 {reward1/risk:.2f}R < {MIN_TP1_RR}R"
    return True, ""


def run_single_episode(
    symbol: str,
    timeframe: str = "5m",
    htf_timeframe: str | None = None,
    mode: str = "rule",  # "rule" | "llm"
    use_cards: bool = True,
    start_date: str | None = None,
    seed: int | None = None,
    warmup_bars: int = DEFAULT_WARMUP_BARS,
    max_bars: int | None = DEFAULT_MAX_BARS,
    use_1s_same_bar: bool = True,
    ltf_df_cache: pd.DataFrame | None = None,
    htf_df_cache: pd.DataFrame | None = None,
    df_1s_cache: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """Run one complete zero-lookahead AI Episode and persist it to SQLite."""
    sym = symbol.upper()
    htf_tf = htf_timeframe or HTF_PAIR_MAP.get(timeframe, "1h")
    fallback_spec = database.DEFAULT_SPECS["BTCUSDT"] if sym.endswith(("USDT", "USDC", "USD")) else database.DEFAULT_SPECS["NQ"]
    spec = database.DEFAULT_SPECS.get(sym, fallback_spec)

    ltf_df = ltf_df_cache if ltf_df_cache is not None else _enrich_causal_df(data_loader.load_market_data(sym, timeframe))
    htf_df = htf_df_cache if htf_df_cache is not None else _enrich_causal_df(data_loader.load_market_data(sym, htf_tf))

    max_bars_eff = int(max_bars) if (max_bars is not None and int(max_bars) > 0) else None
    n_ltf = len(ltf_df)
    min_tail = max_bars_eff if max_bars_eff is not None else min(100, max(20, n_ltf // 10))
    if n_ltf < warmup_bars + min_tail + 5:
        raise ValueError(f"数据量不足：{sym} {timeframe} 仅有 {n_ltf} 根，至少需要 {warmup_bars + min_tail + 5} 根。")

    ts_ltf_ns = ltf_df["timestamp"].to_numpy(dtype="datetime64[ns]").astype(np.int64)
    ts_htf_ns = htf_df["timestamp"].to_numpy(dtype="datetime64[ns]").astype(np.int64)
    ltf_sec = TF_SECONDS.get(timeframe, 300)
    htf_sec = TF_SECONDS.get(htf_tf, 3600)
    htf_close_ns = ts_htf_ns + int(htf_sec * 1_000_000_000)

    # Pick start index
    min_start = warmup_bars
    max_start = max(min_start, n_ltf - min_tail - 2)
    if start_date:
        target_ns = int(pd.Timestamp(start_date).value)
        cand = int(np.searchsorted(ts_ltf_ns, target_ns, side="left"))
        start_idx = max(min_start, min(max_start, cand))
    else:
        rng = random.Random(seed)
        start_idx = rng.randint(min_start, max_start)

    end_limit = min(start_idx + max_bars_eff, n_ltf - 1) if max_bars_eff is not None else (n_ltf - 1)

    def _visible_htf(cur_ltf_idx: int) -> pd.DataFrame:
        # Strictly closed HTF bars: htf_bar_close_time <= current_ltf_bar_close_time
        cur_close_ns = int(ts_ltf_ns[cur_ltf_idx]) + int(ltf_sec * 1_000_000_000)
        end_pos = int(np.searchsorted(htf_close_ns, cur_close_ns, side="right"))
        s_pos = max(0, end_pos - 60)
        return htf_df.iloc[s_pos:end_pos]

    decider: Any = LLMEpisodeDecider(database.get_llm_settings()) if mode == "llm" else RuleBaselineDecider()

    # ---- Stage 1: Plan (with optional barbwire skip loop) ----
    steps: list[dict[str, Any]] = []
    cur_idx = start_idx
    skip_count = 0
    zone_plan: ZonePlan | None = None
    cards_used_ids: list[str] = []
    init_facts: dict[str, Any] = {}

    while True:
        ctx = ltf_df.iloc[max(0, cur_idx - warmup_bars + 1) : cur_idx + 1]
        htf_vis = _visible_htf(cur_idx)
        init_facts = compute_market_facts(ctx, htf_vis)
        init_fp = extract_fingerprint(init_facts)
        cards_text = ""
        if use_cards:
            # Strictly exclude any episode ending at or after current bar (exact end_time < cur_bar)
            cur_iso = str(pd.Timestamp(int(ts_ltf_ns[cur_idx])))[:19]
            cards_text, cards_used_ids = retrieve_episode_cards_text(
                timeframe, _classify_cycle_rule(init_facts), init_fp, before_time=cur_iso
            )

        plan, trace = decider.plan(ctx, htf_vis, init_facts, cards_text)
        steps.append({
            "step_type": "plan",
            "bar_index": cur_idx,
            "time": int(ts_ltf_ns[cur_idx] // 1_000_000_000),
            "cycle": plan.cycle,
            "upper": round(plan.upper, 4),
            "lower": round(plan.lower, 4),
            "skip": plan.skip,
            "reason": plan.reason,
            "facts": init_facts,
            "cards_used": cards_used_ids,
            "trace": trace,
        })
        if plan.skip > 0 and skip_count < MAX_SKIPS and (cur_idx + plan.skip) < (end_limit - 5):
            cur_idx += plan.skip
            skip_count += 1
            continue
        zone_plan = plan
        break

    assert zone_plan is not None
    upper = float(zone_plan.upper)
    lower = float(zone_plan.lower)
    cycle = zone_plan.cycle
    atr_plan = float(init_facts.get("atr", 1.0))

    pending: PendingOrder | None = None
    pos: OpenPosition | None = None
    last_touched_bands: set[str] = set()
    rezone_count = 0
    decide_calls = 0
    outcome = "未触发作废"
    gross_r: float | None = None
    cost_r: float | None = None
    net_r: float | None = None
    exit_px_final: float | None = None
    exit_bar_final: int | None = None
    entry_facts_fp: dict[str, Any] = extract_fingerprint(init_facts)
    entry_summary = zone_plan.reason

    opens = ltf_df["open"].to_numpy(dtype=np.float64)
    highs = ltf_df["high"].to_numpy(dtype=np.float64)
    lows = ltf_df["low"].to_numpy(dtype=np.float64)
    closes = ltf_df["close"].to_numpy(dtype=np.float64)
    atrs = ltf_df["atr14"].to_numpy(dtype=np.float64)
    volumes = ltf_df["volume"].to_numpy(dtype=np.float64)
    ema20s = ltf_df["ema20"].to_numpy(dtype=np.float64)
    last_loop_idx = cur_idx

    # ---- Stage 2 & 3: Bar-by-Bar Advance ----
    for i in range(cur_idx + 1, end_limit + 1):
        last_loop_idx = i
        b_time = int(ts_ltf_ns[i] // 1_000_000_000)
        b_o, b_h, b_l, b_c = float(opens[i]), float(highs[i]), float(lows[i]), float(closes[i])
        b_atr = float(atrs[i])

        filled_this_bar = False

        # A) Check Pending Order Fill (gap-aware with signed risk & gap-through invalidation, fixes P0-3)
        if pending is not None and pos is None:
            triggers_up = (pending.kind == "stop") == (pending.side == "buy")
            hit_fill = (b_h >= pending.entry) if triggers_up else (b_l <= pending.entry)
            if hit_fill:
                if triggers_up:
                    fill_px = max(b_o, pending.entry) if b_o > pending.entry else pending.entry
                else:
                    fill_px = min(b_o, pending.entry) if b_o < pending.entry else pending.entry
                is_buy_ord = pending.side == "buy"
                signed_risk = (fill_px - pending.sl) if is_buy_ord else (pending.sl - fill_px)
                overshot_tp1 = (fill_px >= pending.tp1) if is_buy_ord else (fill_px <= pending.tp1)
                if signed_risk > 1e-9 and not overshot_tp1:
                    pos = OpenPosition(
                        side=pending.side,
                        entry=round(fill_px, 4),
                        sl=pending.sl,
                        initial_sl=pending.sl,
                        tp1=pending.tp1,
                        tp2=pending.tp2,
                        initial_risk=signed_risk,
                        fill_bar=i,
                    )
                    filled_this_bar = True
                    steps.append({
                        "step_type": "filled",
                        "bar_index": i,
                        "time": b_time,
                        "side": pos.side,
                        "entry": pos.entry,
                        "sl": pos.sl,
                        "tp1": pos.tp1,
                        "tp2": pos.tp2,
                        "reason": f"{'多单' if pos.side == 'buy' else '空单'}触价成交 @{pos.entry:.2f}",
                    })
                pending = None

        # B) Manage Open Position (TP1 Half-Exit + BE -> TP2 / SL)
        if pos is not None:
            is_buy = pos.side == "buy"
            # On entry bar, strictly block phantom TP1/TP2 (only check conservative adverse SL, fixes P1-1)
            hit_sl = (b_l <= pos.sl) if is_buy else (b_h >= pos.sl)
            hit_tp1 = (not filled_this_bar) and (not pos.half_closed) and ((b_h >= pos.tp1) if is_buy else (b_l <= pos.tp1))
            hit_tp2 = (not filled_this_bar) and ((b_h >= pos.tp2) if is_buy else (b_l <= pos.tp2))

            if hit_sl and (hit_tp1 or hit_tp2):
                first = _resolve_same_bar_1s(
                    df_1s_cache if use_1s_same_bar else None,
                    int(ts_ltf_ns[i]),
                    int(ts_ltf_ns[i]) + int(ltf_sec * 1_000_000_000),
                    pos.side,
                    pos.sl,
                    pos.tp1 if not pos.half_closed else pos.tp2,
                )
                if first == "sl":
                    hit_tp1 = False
                    hit_tp2 = False
                else:
                    hit_sl = False

            if hit_sl:
                # Gap-aware stop settlement (fixes P0-3)
                exit_px_final = (min(b_o, pos.sl) if is_buy else max(b_o, pos.sl)) if not filled_this_bar else pos.sl
                exit_bar_final = i
                rem_ratio = (1.0 - TP1_CLOSE_RATIO) if pos.half_closed else 1.0
                rem_r = ((exit_px_final - pos.entry) / pos.initial_risk) if is_buy else ((pos.entry - exit_px_final) / pos.initial_risk)
                gross_r = pos.realized_R + rem_ratio * rem_r
                cost_r = _compute_cost_r(pos.entry, exit_px_final, pos.initial_risk, spec, pos.half_closed, pos.tp1)
                net_r = gross_r - cost_r
                outcome = "TP1半仓+保本" if pos.half_closed else "止损"
                steps.append({
                    "step_type": "exit",
                    "bar_index": i,
                    "time": b_time,
                    "exit_price": round(exit_px_final, 4),
                    "outcome": outcome,
                    "net_r": round(net_r, 3),
                    "reason": f"{outcome} @{exit_px_final:.2f} (Net {net_r:+.2f}R)",
                })
                break

            if hit_tp1:
                tp1_r = ((pos.tp1 - pos.entry) / pos.initial_risk) if is_buy else ((pos.entry - pos.tp1) / pos.initial_risk)
                pos.realized_R = TP1_CLOSE_RATIO * tp1_r
                pos.half_closed = True
                pos.tp1_bar = i
                pos.sl = pos.entry  # Auto-move remaining half SL to Breakeven
                steps.append({
                    "step_type": "tp1_half",
                    "bar_index": i,
                    "time": b_time,
                    "price": pos.tp1,
                    "new_sl": pos.sl,
                    "reason": f"触及 TP1 @{pos.tp1:.2f} 自动平半仓 (+{pos.realized_R:.2f}R)，剩半仓止损移至保本 @{pos.sl:.2f}",
                })
                # Conservative same-bar BE reversal check if TP2 not hit (fixes P1-2)
                if not hit_tp2 and ((b_c <= pos.sl) if is_buy else (b_c >= pos.sl)):
                    exit_px_final = b_c
                    exit_bar_final = i
                    rem_ratio = 1.0 - TP1_CLOSE_RATIO
                    rem_r = ((exit_px_final - pos.entry) / pos.initial_risk) if is_buy else ((pos.entry - exit_px_final) / pos.initial_risk)
                    gross_r = pos.realized_R + rem_ratio * rem_r
                    cost_r = _compute_cost_r(pos.entry, exit_px_final, pos.initial_risk, spec, True, pos.tp1)
                    net_r = gross_r - cost_r
                    outcome = "TP1半仓+保本"
                    steps.append({
                        "step_type": "exit",
                        "bar_index": i,
                        "time": b_time,
                        "exit_price": round(exit_px_final, 4),
                        "outcome": outcome,
                        "net_r": round(net_r, 3),
                        "reason": f"TP1后同棒回落触发保本 @{exit_px_final:.2f} (Net {net_r:+.2f}R)",
                    })
                    break

            if hit_tp2:
                exit_px_final = pos.tp2
                exit_bar_final = i
                rem_ratio = (1.0 - TP1_CLOSE_RATIO) if pos.half_closed else 1.0
                tp2_r = ((pos.tp2 - pos.entry) / pos.initial_risk) if is_buy else ((pos.entry - pos.tp2) / pos.initial_risk)
                gross_r = pos.realized_R + rem_ratio * tp2_r
                cost_r = _compute_cost_r(pos.entry, exit_px_final, pos.initial_risk, spec, pos.half_closed, pos.tp1)
                net_r = gross_r - cost_r
                outcome = "止盈"
                steps.append({
                    "step_type": "exit",
                    "bar_index": i,
                    "time": b_time,
                    "exit_price": round(exit_px_final, 4),
                    "outcome": outcome,
                    "net_r": round(net_r, 3),
                    "reason": f"触及 TP2 全额止盈 @{exit_px_final:.2f} (Net {net_r:+.2f}R)",
                })
                break

            # In-position: skip AI calls (SKIP_IN_POSITION_AI = True); guard extreme flatline length
            if max_bars_eff is None and (i - pos.fill_bar) >= MAX_POSITION_BARS:
                break
            continue

        # C) Pending-order invalidation & Flat Rezone / Wait Guards
        if pending is not None and max_bars_eff is None:
            drifted_away = (
                b_c > max(upper, pending.entry) + (REZONE_DIST_ATR + 1.0) * b_atr
                or b_c < min(lower, pending.entry) - (REZONE_DIST_ATR + 1.0) * b_atr
            )
            expired_pending = (i - pending.placed_bar) >= MAX_PENDING_WAIT_BARS
            if drifted_away or expired_pending:
                pending = None

        band_half = ZONE_ATR_MULT * b_atr
        upper_band = (upper - band_half, upper + band_half)
        lower_band = (lower - band_half, lower + band_half)
        if pending is None and (b_c > upper + REZONE_DIST_ATR * b_atr or b_c < lower - REZONE_DIST_ATR * b_atr):
            if rezone_count < MAX_REZONES:
                ctx = ltf_df.iloc[max(0, i - warmup_bars + 1) : i + 1]
                htf_vis = _visible_htf(i)
                rz_facts = compute_market_facts(ctx, htf_vis)
                rz_plan, rz_trace = decider.plan(ctx, htf_vis, rz_facts, "")
                upper, lower, cycle = float(rz_plan.upper), float(rz_plan.lower), rz_plan.cycle
                rezone_count += 1
                last_touched_bands = set()
                steps.append({
                    "step_type": "rezone",
                    "bar_index": i,
                    "time": b_time,
                    "cycle": cycle,
                    "upper": round(upper, 4),
                    "lower": round(lower, 4),
                    "reason": f"[换区间 #{rezone_count}] {rz_plan.reason}",
                    "facts": rz_facts,
                    "trace": rz_trace,
                })
                continue
            elif max_bars_eff is None:
                # Unlimited mode: all rezones exhausted and price drifted away without any pending order
                break

        if max_bars_eff is None and pending is None and (i - cur_idx) >= MAX_FLAT_WAIT_BARS:
            break

        # D) Trigger AI Decide ONLY when bar newly touches upper or lower zone band
        touched = set()
        if b_l <= upper_band[1] and b_h >= upper_band[0]:
            touched.add("upper")
        if b_l <= lower_band[1] and b_h >= lower_band[0]:
            touched.add("lower")

        new_touches = touched - last_touched_bands
        last_touched_bands = touched
        if not new_touches:
            continue

        if max_bars_eff is None and decide_calls >= MAX_DECIDE_CALLS:
            pending = None
            break
        decide_calls += 1

        ctx = ltf_df.iloc[max(0, i - warmup_bars + 1) : i + 1]
        htf_vis = _visible_htf(i)
        cur_facts = compute_market_facts(ctx, htf_vis)
        cur_fp = extract_fingerprint(cur_facts)
        cards_text = ""
        step_cards: list[str] = []
        if use_cards:
            cur_iso = str(pd.Timestamp(int(ts_ltf_ns[i])))[:19]
            cards_text, step_cards = retrieve_episode_cards_text(
                timeframe, cycle, cur_fp, before_time=cur_iso
            )

        dec, dec_trace = decider.decide(ctx, htf_vis, cur_facts, touched, upper, lower, pending, pos, cards_text)
        if dec.cycle in CYCLES:
            cycle = dec.cycle

        applied = True
        reject_reason = ""
        if dec.action in ("place_stop", "place_limit"):
            ok, reject_reason = _validate_order_guardrails(dec, b_atr, bool(cur_facts.get("is_barbwire")))
            if ok:
                tp2 = dec.tp2 if dec.tp2 > 0 else dec.tp1
                pending = PendingOrder(
                    kind="stop" if dec.action == "place_stop" else "limit",
                    side=dec.side,
                    entry=round(dec.entry, 4),
                    sl=round(dec.sl, 4),
                    tp1=round(dec.tp1, 4),
                    tp2=round(tp2, 4),
                    placed_bar=i,
                )
                entry_facts_fp = cur_fp
                entry_summary = dec.reason
            else:
                applied = False
        elif dec.action == "cancel":
            pending = None

        steps.append({
            "step_type": "decide",
            "bar_index": i,
            "time": b_time,
            "touched": sorted(touched),
            "action": dec.action,
            "side": dec.side,
            "entry": dec.entry,
            "sl": dec.sl,
            "tp1": dec.tp1,
            "tp2": dec.tp2,
            "cycle": cycle,
            "upper": round(upper, 4),
            "lower": round(lower, 4),
            "applied": applied,
            "reject_reason": reject_reason,
            "reason": dec.reason,
            "facts": cur_facts,
            "cards_used": step_cards,
            "trace": dec_trace,
        })

    # E) End-of-horizon / Safety-limit / End-of-dataset Close if still in position
    if pos is not None and exit_bar_final is None:
        close_bar = last_loop_idx
        exit_px_final = float(closes[close_bar])
        exit_bar_final = close_bar
        is_buy = pos.side == "buy"
        rem_ratio = (1.0 - TP1_CLOSE_RATIO) if pos.half_closed else 1.0
        rem_r = ((exit_px_final - pos.entry) / pos.initial_risk) if is_buy else ((pos.entry - exit_px_final) / pos.initial_risk)
        gross_r = pos.realized_R + rem_ratio * rem_r
        cost_r = _compute_cost_r(pos.entry, exit_px_final, pos.initial_risk, spec, pos.half_closed, pos.tp1)
        net_r = gross_r - cost_r
        if max_bars_eff is not None:
            outcome = "超时平仓"
            close_msg = f"达到最大局数({max_bars_eff}根)超时平仓 @{exit_px_final:.2f} (Net {net_r:+.2f}R)"
        elif close_bar >= n_ltf - 1:
            outcome = "数据末尾平仓"
            close_msg = f"到达数据末尾平仓 @{exit_px_final:.2f} (Net {net_r:+.2f}R)"
        else:
            outcome = "超长持仓平仓"
            close_msg = f"持仓超过安全上限({MAX_POSITION_BARS}根)平仓 @{exit_px_final:.2f} (Net {net_r:+.2f}R)"
        steps.append({
            "step_type": "exit",
            "bar_index": close_bar,
            "time": int(ts_ltf_ns[close_bar] // 1_000_000_000),
            "exit_price": round(exit_px_final, 4),
            "outcome": outcome,
            "net_r": round(net_r, 3),
            "reason": close_msg,
        })

    if exit_bar_final is not None:
        actual_end_idx = exit_bar_final
    elif max_bars_eff is not None:
        actual_end_idx = end_limit
    else:
        last_step_bar = int(steps[-1]["bar_index"]) if steps else cur_idx
        actual_end_idx = min(last_loop_idx, max(last_step_bar, min(last_loop_idx, start_idx + 120)))

    labels = _compute_triple_barrier_labels(ltf_df, actual_end_idx, pos) if pos is not None else {}
    reflection = (
        _generate_reflexion_lesson(
            decider, cycle, pos.side, outcome, float(net_r), labels, entry_facts_fp, entry_summary
        )
        if (pos is not None and net_r is not None)
        else ""
    )

    # Package compact chart bars for replay UI (bounded strictly to actual_end_idx)
    chart_start = max(0, start_idx - min(warmup_bars, 80))
    chart_end = min(n_ltf, actual_end_idx + 1)
    ltf_candles = [
        {
            "bar_index": int(k),
            "time": int(ts_ltf_ns[k] // 1_000_000_000),
            "open": round(float(opens[k]), 4),
            "high": round(float(highs[k]), 4),
            "low": round(float(lows[k]), 4),
            "close": round(float(closes[k]), 4),
            "volume": round(float(volumes[k]), 2),
            "ema20": round(float(ema20s[k]), 4),
        }
        for k in range(chart_start, chart_end)
    ]

    # HTF candles: cover 60 closed HTF bars before start_idx all the way through actual_end_idx
    start_htf_close = int(ts_ltf_ns[start_idx]) + int(ltf_sec * 1_000_000_000)
    end_htf_close = int(ts_ltf_ns[actual_end_idx]) + int(ltf_sec * 1_000_000_000)
    htf_start_pos = max(0, int(np.searchsorted(htf_close_ns, start_htf_close, side="right")) - 60)
    htf_end_pos = int(np.searchsorted(htf_close_ns, end_htf_close, side="right"))
    htf_vis_span = htf_df.iloc[htf_start_pos:htf_end_pos]
    htf_candles = [
        {
            "time": int(ts_htf_ns[htf_start_pos + k] // 1_000_000_000),
            "open": round(float(r["open"]), 4),
            "high": round(float(r["high"]), 4),
            "low": round(float(r["low"]), 4),
            "close": round(float(r["close"]), 4),
            "ema20": round(float(r["ema20"]), 4),
        }
        for k, (_, r) in enumerate(htf_vis_span.iterrows())
    ]

    ep_id = f"ep_{sym}_{timeframe}_{uuid.uuid4().hex[:8]}"
    record = {
        "id": ep_id,
        "symbol": sym,
        "timeframe": timeframe,
        "htf_timeframe": htf_tf,
        "mode": mode,
        "model_name": getattr(decider, "model_name", mode),
        "start_time": str(pd.Timestamp(int(ts_ltf_ns[start_idx])))[:19],
        "end_time": str(pd.Timestamp(int(ts_ltf_ns[actual_end_idx])))[:19],
        "start_index": int(start_idx),
        "cycle": cycle,
        "upper": round(upper, 4),
        "lower": round(lower, 4),
        "atr": round(atr_plan, 4),
        "outcome": outcome,
        "gross_r": round(gross_r, 3) if gross_r is not None else None,
        "cost_r": round(cost_r, 3) if cost_r is not None else None,
        "net_r": round(net_r, 3) if net_r is not None else None,
        "summary": entry_summary[:300],
        "reflection": reflection,
        "fingerprint": entry_facts_fp,
        "labels": labels,
        "steps": steps,
        "chart": {
            "ltf": ltf_candles,
            "htf": htf_candles,
            "zone_atr_mult": ZONE_ATR_MULT,
        },
    }
    database.save_ai_episode(record)
    return record


def run_episode_batch(
    symbol: str,
    timeframe: str = "5m",
    htf_timeframe: str | None = None,
    count: int = 5,
    mode: str = "rule",
    use_cards: bool = True,
    start_date: str | None = None,
    max_bars: int | None = DEFAULT_MAX_BARS,
    max_workers: int | None = None,
    progress_cb: Callable[[int, str, list[dict[str, Any]]], None] | None = None,
) -> list[dict[str, Any]]:
    """Run N episodes concurrently via ThreadPoolExecutor and return once all are completed."""
    sym = symbol.upper()
    htf_tf = htf_timeframe or HTF_PAIR_MAP.get(timeframe, "1h")
    if progress_cb:
        progress_cb(5, f"加载 {sym} {timeframe} / {htf_tf} 历史数据...", [])

    ltf_df = _enrich_causal_df(data_loader.load_market_data(sym, timeframe))
    htf_df = _enrich_causal_df(data_loader.load_market_data(sym, htf_tf))

    # Optional 1s cache for NQ same-bar SL/TP drill-down (lazy)
    df_1s = None

    n_runs = max(1, min(30, int(count)))
    workers = max(1, min(n_runs, int(max_workers) if max_workers else 8))
    if progress_cb:
        progress_cb(
            10,
            f"并发启动 {n_runs} 局回测（并发度={workers}，经验卡={'开启' if use_cards else '关闭'}）...",
            [],
        )

    def _run_one(slot: int) -> tuple[int, dict[str, Any]]:
        ep = run_single_episode(
            symbol=sym,
            timeframe=timeframe,
            htf_timeframe=htf_tf,
            mode=mode,
            use_cards=use_cards,
            start_date=start_date if slot == 0 else None,
            max_bars=max_bars,
            ltf_df_cache=ltf_df,
            htf_df_cache=htf_df,
            df_1s_cache=df_1s,
        )
        return slot, {
            "id": ep["id"],
            "symbol": ep["symbol"],
            "timeframe": ep["timeframe"],
            "cycle": ep["cycle"],
            "outcome": ep["outcome"],
            "net_r": ep["net_r"],
            "start_time": ep["start_time"],
            "end_time": ep["end_time"],
        }

    results_by_slot: dict[int, dict[str, Any]] = {}
    errors: list[str] = []
    done_count = 0

    with ThreadPoolExecutor(max_workers=workers) as pool:
        future_map = {pool.submit(_run_one, k): k for k in range(n_runs)}
        for fut in as_completed(future_map):
            slot = future_map[fut]
            try:
                s_idx, summary = fut.result()
                results_by_slot[s_idx] = summary
            except Exception as exc:
                errors.append(f"局#{slot + 1}: {exc}")
            done_count += 1
            if progress_cb:
                pct = int(10 + 88 * (done_count / n_runs))
                progress_cb(
                    pct,
                    f"并发回测中：已完成 {done_count} / {n_runs} 局...",
                    [],
                )

    completed = [results_by_slot[k] for k in sorted(results_by_slot.keys())]
    if not completed and errors:
        raise RuntimeError("; ".join(errors[:3]))

    if progress_cb:
        err_suffix = f"（{len(errors)} 局异常跳过）" if errors else ""
        progress_cb(100, f"全部 {len(completed)} / {n_runs} 局并发回测已完成{err_suffix}", completed)
    return completed
