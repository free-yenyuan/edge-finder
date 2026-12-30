"""
EdgeFinder Institutional Statistical Validation & Prop Firm First-Hitting-Time Engine
=====================================================================================
Pure-NumPy implementations (zero SciPy dependency) of:
  1. Deflated Sharpe Ratio (DSR) & Probabilistic Sharpe Ratio (PSR)
     - Bailey & Lopez de Prado (2014), correcting for selection bias (N trials),
       sample length (T), skewness, and excess kurtosis.
  2. Combinatorial Purged Cross-Validation (CPCV)
     - Enumerates C(n_groups, k_test) train/test splits with strict boundary Purging
       and post-test Embargoing to measure OOS Sharpe distribution & PBO proxy.
  3. First-Hitting-Time Dual-Barrier Prop Firm Monte Carlo Simulator
     - Preserves real cross-strategy daily tail correlation via synchronous day-level
       bootstrap across 1..M strategies, evaluating static or trailing drawdown barriers.
"""
from __future__ import annotations

from itertools import combinations
import math
from typing import Any
import numpy as np


# ---------------------------------------------------------------------------
# 1. Pure-Python Normal CDF & Inverse CDF (Acklam's approximation, <1.15e-9 err)
# ---------------------------------------------------------------------------

def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_ppf(p: float) -> float:
    p = min(1.0 - 1e-12, max(1e-12, float(p)))
    a = (
        -3.969683028665376e01, 2.209460984245205e02, -2.759285104469687e02,
        1.383577518672690e02, -3.066479806614716e01, 2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01, 1.615858368580409e02, -1.556989798598866e02,
        6.680131188771972e01, -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e00,
        -2.549732539343734e00, 4.374664141464968e00, 2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03, 3.224671290700398e-01,
        2.445134137142996e00, 3.754408661907416e00,
    )
    p_low, p_high = 0.02425, 1.0 - 0.02425
    if p < p_low:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    if p <= p_high:
        q = p - 0.5
        r = q * q
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
            ((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0
        )
    q = math.sqrt(-2.0 * math.log(1.0 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
        (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
    )


_EULER_GAMMA = 0.5772156649015329


# ---------------------------------------------------------------------------
# 2. Deflated Sharpe Ratio (DSR) & Probabilistic Sharpe Ratio (PSR)
# ---------------------------------------------------------------------------

def compute_deflated_sharpe(
    returns: np.ndarray,
    n_trials: int = 1,
    periods_per_year: float = 252.0,
) -> dict[str, Any]:
    """
    Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio (DSR) on periodic returns
    (e.g., daily returns or per-trade returns).
    """
    r = np.asarray(returns, dtype=np.float64)
    r = r[np.isfinite(r)]
    t = len(r)
    n = max(1, int(n_trials))
    if t < 5:
        return {
            "dsr_pct": 0.0,
            "psr_pct": 0.0,
            "sr_per_period": 0.0,
            "sr_benchmark_per_period": 0.0,
            "sr_annualized": 0.0,
            "sr_benchmark_annualized": 0.0,
            "skewness": 0.0,
            "kurtosis": 3.0,
            "sample_length": t,
            "n_trials": n,
        }

    mean_r = float(np.mean(r))
    std_r = float(np.std(r, ddof=1))
    if std_r <= 1e-12:
        return {
            "dsr_pct": 0.0,
            "psr_pct": 0.0,
            "sr_per_period": 0.0,
            "sr_benchmark_per_period": 0.0,
            "sr_annualized": 0.0,
            "sr_benchmark_annualized": 0.0,
            "skewness": 0.0,
            "kurtosis": 3.0,
            "sample_length": t,
            "n_trials": n,
        }

    sr = mean_r / std_r
    z = (r - mean_r) / std_r
    skew = float(np.mean(z ** 3))
    kurt = float(np.mean(z ** 4))  # Pearson kurtosis (normal = 3.0)

    # Non-normality variance denominator of Sharpe estimator
    denom_sq = max(1e-6, 1.0 - skew * sr + ((kurt - 1.0) / 4.0) * (sr ** 2))
    denom = math.sqrt(denom_sq)

    # PSR against SR0 = 0
    psr = _norm_cdf((sr * math.sqrt(t - 1.0)) / denom)

    # Expected maximum null Sharpe across N independent trials (per-period scale)
    # Using null trial std ~ 1 / sqrt(t - 1) under zero-mean i.i.d. benchmark
    if n <= 1:
        sr0 = 0.0
    else:
        e_max_z = (1.0 - _EULER_GAMMA) * _norm_ppf(1.0 - 1.0 / n) + _EULER_GAMMA * _norm_ppf(
            1.0 - 1.0 / (n * math.e)
        )
        sr0 = max(0.0, e_max_z / math.sqrt(max(1.0, t - 1.0)))

    dsr = _norm_cdf(((sr - sr0) * math.sqrt(t - 1.0)) / denom)
    ann_mult = math.sqrt(max(1.0, periods_per_year))

    return {
        "dsr_pct": round(dsr * 100.0, 1),
        "psr_pct": round(psr * 100.0, 1),
        "sr_per_period": round(sr, 4),
        "sr_benchmark_per_period": round(sr0, 4),
        "sr_annualized": round(sr * ann_mult, 2),
        "sr_benchmark_annualized": round(sr0 * ann_mult, 2),
        "skewness": round(skew, 2),
        "kurtosis": round(kurt, 2),
        "sample_length": t,
        "n_trials": n,
    }


# ---------------------------------------------------------------------------
# 3. Combinatorial Purged Cross-Validation (CPCV)
# ---------------------------------------------------------------------------

def compute_cpcv_validation(
    daily_returns: np.ndarray,
    n_groups: int = 6,
    k_test: int = 2,
    purge_days: int = 2,
    embargo_days: int = 2,
    periods_per_year: float = 252.0,
) -> dict[str, Any]:
    """
    Combinatorial Purged Cross-Validation (CPCV) over daily strategy returns.
    Splits chronological daily returns into `n_groups` blocks and evaluates all
    C(n_groups, k_test) train/test paths with boundary Purging and Embargoing.
    """
    r = np.asarray(daily_returns, dtype=np.float64)
    r = np.nan_to_num(r, nan=0.0, posinf=0.0, neginf=0.0)
    n = len(r)
    if n < max(30, n_groups * 5):
        return {
            "available": False,
            "n_groups": n_groups,
            "k_test": k_test,
            "n_paths": 0,
            "oos_sharpe_mean": 0.0,
            "oos_sharpe_median": 0.0,
            "oos_sharpe_min": 0.0,
            "oos_sharpe_max": 0.0,
            "positive_oos_ratio_pct": 0.0,
            "pbo_pct": 100.0,
            "paths": [],
        }

    # Build contiguous group index spans
    bounds = np.linspace(0, n, n_groups + 1, dtype=np.int64)
    spans = [(int(bounds[g]), int(bounds[g + 1])) for g in range(n_groups)]

    ann_mult = math.sqrt(max(1.0, float(periods_per_year)))

    def _sharpe(arr: np.ndarray) -> float:
        if len(arr) < 5:
            return 0.0
        sd = float(np.std(arr, ddof=1))
        if sd <= 1e-12:
            return 0.0
        return float(np.mean(arr) / sd * ann_mult)

    paths: list[dict[str, Any]] = []
    oos_sharpes: list[float] = []
    is_sharpes: list[float] = []
    degraded_count = 0

    for split_id, test_groups in enumerate(combinations(range(n_groups), k_test), start=1):
        test_mask = np.zeros(n, dtype=bool)
        train_mask = np.ones(n, dtype=bool)

        for g in test_groups:
            s, e = spans[g]
            test_mask[s:e] = True
            # Purge before test block + embargo after test block
            p_start = max(0, s - purge_days)
            e_end = min(n, e + embargo_days)
            train_mask[p_start:e_end] = False

        r_is = r[train_mask]
        r_oos = r[test_mask]
        sh_is = _sharpe(r_is)
        sh_oos = _sharpe(r_oos)
        oos_ret_pct = float(np.sum(r_oos) * 100.0)

        is_sharpes.append(sh_is)
        oos_sharpes.append(sh_oos)
        # Path counts as overfit/degraded if OOS Sharpe <= 0 or drops below 35% of positive IS Sharpe
        if sh_oos <= 0.0 or (sh_is > 0.5 and sh_oos < 0.35 * sh_is):
            degraded_count += 1

        paths.append({
            "split_id": split_id,
            "test_groups": list(test_groups),
            "is_sharpe": round(sh_is, 2),
            "oos_sharpe": round(sh_oos, 2),
            "oos_return_pct": round(oos_ret_pct, 2),
        })

    oos_arr = np.asarray(oos_sharpes, dtype=np.float64)
    pos_ratio = float(np.mean(oos_arr > 0.0) * 100.0)
    pbo_pct = float(degraded_count / max(1, len(paths)) * 100.0)

    return {
        "available": True,
        "n_groups": n_groups,
        "k_test": k_test,
        "purge_days": purge_days,
        "embargo_days": embargo_days,
        "n_paths": len(paths),
        "oos_sharpe_mean": round(float(np.mean(oos_arr)), 2),
        "oos_sharpe_median": round(float(np.median(oos_arr)), 2),
        "oos_sharpe_min": round(float(np.min(oos_arr)), 2),
        "oos_sharpe_max": round(float(np.max(oos_arr)), 2),
        "positive_oos_ratio_pct": round(pos_ratio, 1),
        "pbo_pct": round(pbo_pct, 1),
        "paths": paths,
    }


# ---------------------------------------------------------------------------
# 4. First-Hitting-Time Prop Firm Dual-Barrier Monte Carlo Simulator
# ---------------------------------------------------------------------------

def simulate_prop_firm_monte_carlo(
    strategy_daily_pnls: dict[str, dict[str, float]],
    scales: dict[str, float] | None = None,
    account_size: float = 50000.0,
    profit_target: float = 3000.0,
    max_drawdown: float = 2000.0,
    drawdown_type: str = "trailing",  # "trailing" | "static"
    lock_trailing_at_initial: bool = True,
    daily_loss_limit: float | None = None,
    max_days: int = 20,
    n_sims: int = 10000,
    seed: int = 42,
) -> dict[str, Any]:
    """
    Vectorized First-Hitting-Time Monte Carlo simulator for Prop Firm evaluations.
    Aligns all selected strategies on the union of active trading dates so joint
    cross-strategy tail drawdowns (e.g. CPI/FOMC shock days) are preserved faithfully.
    """
    names = list(strategy_daily_pnls.keys())
    if not names:
        raise ValueError("请至少选择一个已完成回测的策略。")

    all_dates = sorted({d for mp in strategy_daily_pnls.values() for d in mp.keys()})
    n_days_hist = len(all_dates)
    if n_days_hist < 10:
        raise ValueError(f"有效交易日过少（仅 {n_days_hist} 天），无法运行蒙特卡洛仿真。")

    sc_map = scales or {}
    mat = np.zeros((n_days_hist, len(names)), dtype=np.float64)
    for j, nm in enumerate(names):
        scale = float(sc_map.get(nm, 1.0))
        mp = strategy_daily_pnls[nm]
        for i, d in enumerate(all_dates):
            mat[i, j] = float(mp.get(d, 0.0)) * scale

    port_daily = np.sum(mat, axis=1)

    # Pairwise daily correlation & joint tail risk diagnostics
    corr_matrix: list[list[float]] = []
    if len(names) == 1:
        corr_matrix = [[1.0]]
    else:
        stds = np.std(mat, axis=0)
        cm = np.eye(len(names), dtype=np.float64)
        for a in range(len(names)):
            for b in range(a + 1, len(names)):
                if stds[a] > 1e-9 and stds[b] > 1e-9:
                    c_val = float(np.corrcoef(mat[:, a], mat[:, b])[0, 1])
                    if not np.isfinite(c_val):
                        c_val = 0.0
                    cm[a, b] = cm[b, a] = round(c_val, 3)
        corr_matrix = [[round(float(x), 3) for x in row] for row in cm]

    # Vectorized Monte Carlo simulation: (n_sims, max_days)
    n_s = max(500, min(50000, int(n_sims)))
    horizon = max(5, min(252, int(max_days)))
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, n_days_hist, size=(n_s, horizon))
    sim_daily = port_daily[idx]  # shape (n_s, horizon)

    has_dll = daily_loss_limit is not None and float(daily_loss_limit) > 0
    dll = abs(float(daily_loss_limit)) if has_dll else 0.0

    eq = np.full(n_s, float(account_size), dtype=np.float64)
    peak = eq.copy()
    max_dd_seen = np.zeros(n_s, dtype=np.float64)
    status = np.zeros(n_s, dtype=np.int8)  # 0=active, 1=passed, -1=busted
    finish_day = np.full(n_s, horizon, dtype=np.int32)
    eq_hist = np.zeros((n_s, horizon + 1), dtype=np.float64)

    target_eq = float(account_size) + float(profit_target)
    static_floor = float(account_size) - float(max_drawdown)
    is_trailing = str(drawdown_type).lower() != "static"

    for day in range(1, horizon + 1):
        active = status == 0
        if not np.any(active):
            eq_hist[:, day:] = eq_hist[:, day - 1 : day]
            break
        day_pnl = sim_daily[:, day - 1]
        eq[active] += day_pnl[active]
        peak[active] = np.maximum(peak[active], eq[active])
        dd_now = peak[active] - eq[active]
        max_dd_seen[active] = np.maximum(max_dd_seen[active], dd_now)

        if is_trailing:
            floor = peak - float(max_drawdown)
            if lock_trailing_at_initial:
                floor = np.minimum(floor, float(account_size))
        else:
            floor = np.full(n_s, static_floor, dtype=np.float64)

        if has_dll:
            daily_breach = active & (day_pnl <= -dll)
            busted_now = active & ((eq <= floor) | daily_breach)
        else:
            busted_now = active & (eq <= floor)
        passed_now = active & (~busted_now) & (eq >= target_eq)

        status[busted_now] = -1
        finish_day[busted_now] = day
        status[passed_now] = 1
        finish_day[passed_now] = day

        eq_hist[:, day] = np.clip(
            eq - float(account_size), -float(max_drawdown), float(profit_target)
        )

    pcts = np.percentile(eq_hist, [10, 25, 50, 75, 90], axis=0)
    fan_paths = {
        "days": list(range(horizon + 1)),
        "p10": [round(float(x), 2) for x in pcts[0]],
        "p25": [round(float(x), 2) for x in pcts[1]],
        "p50": [round(float(x), 2) for x in pcts[2]],
        "p75": [round(float(x), 2) for x in pcts[3]],
        "p90": [round(float(x), 2) for x in pcts[4]],
    }

    passed_mask = status == 1
    busted_mask = status == -1
    timeout_mask = status == 0

    p1 = float(np.mean(passed_mask))
    bust_rate = float(np.mean(busted_mask))
    timeout_rate = float(np.mean(timeout_mask))

    avg_pass_days = float(np.mean(finish_day[passed_mask])) if np.any(passed_mask) else 0.0
    med_pass_days = float(np.median(finish_day[passed_mask])) if np.any(passed_mask) else 0.0
    avg_bust_days = float(np.mean(finish_day[busted_mask])) if np.any(busted_mask) else 0.0

    dd_p50 = float(np.percentile(max_dd_seen, 50))
    dd_p75 = float(np.percentile(max_dd_seen, 75))
    dd_p95 = float(np.percentile(max_dd_seen, 95))

    worst_day_idx = int(np.argmin(port_daily))
    best_day_idx = int(np.argmax(port_daily))

    return {
        "strategies": names,
        "hist_days": n_days_hist,
        "n_sims": n_s,
        "config": {
            "account_size": account_size,
            "profit_target": profit_target,
            "max_drawdown": max_drawdown,
            "drawdown_type": "trailing" if is_trailing else "static",
            "lock_trailing_at_initial": lock_trailing_at_initial,
            "daily_loss_limit": daily_loss_limit,
            "max_days": horizon,
        },
        "single_pass_rate_pct": round(p1 * 100.0, 1),
        "bust_rate_pct": round(bust_rate * 100.0, 1),
        "timeout_rate_pct": round(timeout_rate * 100.0, 1),
        "pass_within_2_pct": round((1.0 - (1.0 - p1) ** 2) * 100.0, 1),
        "pass_within_3_pct": round((1.0 - (1.0 - p1) ** 3) * 100.0, 1),
        "pass_within_4_pct": round((1.0 - (1.0 - p1) ** 4) * 100.0, 1),
        "avg_days_to_pass": round(avg_pass_days, 1),
        "median_days_to_pass": round(med_pass_days, 1),
        "avg_days_to_bust": round(avg_bust_days, 1),
        "mc_drawdown_p50": round(dd_p50, 2),
        "mc_drawdown_p75": round(dd_p75, 2),
        "mc_drawdown_p95": round(dd_p95, 2),
        "portfolio_daily_mean": round(float(np.mean(port_daily)), 2),
        "portfolio_daily_std": round(float(np.std(port_daily, ddof=1)), 2),
        "worst_joint_day": {"date": all_dates[worst_day_idx], "pnl": round(float(port_daily[worst_day_idx]), 2)},
        "best_joint_day": {"date": all_dates[best_day_idx], "pnl": round(float(port_daily[best_day_idx]), 2)},
        "correlation_matrix": corr_matrix,
        "fan_paths": fan_paths,
    }
