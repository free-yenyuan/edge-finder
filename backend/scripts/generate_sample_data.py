"""Generate realistic local OHLCV sample datasets for CME Futures (ES, NQ, GC) and Crypto (BTCUSDT, ETHUSDT).

Users can replace these CSV/Parquet files in backend/data/ or upload their own files via the UI.
"""
from __future__ import annotations

import os
from pathlib import Path
import numpy as np
import pandas as pd

DATA_DIR = Path(__file__).resolve().parent.parent / "data"


def generate_ohlcv(
    symbol: str,
    start_price: float,
    tick_size: float,
    annual_vol: float,
    annual_drift: float,
    n_bars: int = 4000,
    seed: int = 42,
    is_crypto: bool = False,
) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    # 1-hour bars ending around recent date
    freq = "1h"
    if is_crypto:
        timestamps = pd.date_range(end="2026-06-01 00:00:00", periods=n_bars, freq=freq)
    else:
        # CME Globex trades ~23h/day Sun-Fri; approximate with business-like hourly schedule
        raw = pd.date_range(end="2026-06-01 00:00:00", periods=int(n_bars * 1.45), freq=freq)
        # Filter out Saturday and Friday evening close
        mask = ~((raw.dayofweek == 5) | ((raw.dayofweek == 4) & (raw.hour >= 21)) | ((raw.dayofweek == 6) & (raw.hour < 22)))
        timestamps = raw[mask][-n_bars:]

    bars_per_year = 8760 if is_crypto else 5800
    dt = 1.0 / bars_per_year
    sigma = annual_vol * np.sqrt(dt)
    mu = annual_drift * dt

    # Add regime-switching drift + volatility clustering so trend & mean-reversion strategies behave realistically
    regimes = np.zeros(n_bars)
    vol_mult = np.ones(n_bars)
    curr_regime = 0.0
    curr_vol = 1.0
    for i in range(n_bars):
        if rng.random() < 0.012:
            curr_regime = rng.choice([-1.2, 0.0, 1.5], p=[0.28, 0.34, 0.38])
            curr_vol = rng.uniform(0.65, 1.65)
        regimes[i] = curr_regime
        vol_mult[i] = 0.92 * vol_mult[i - 1] + 0.08 * curr_vol if i > 0 else curr_vol

    shocks = rng.normal(0, 1, n_bars)
    # Mild autocorrelation for trend episodes + short-term mean reversion
    returns = mu + regimes * (sigma * 0.14) + shocks * sigma * vol_mult
    log_prices = np.log(start_price) + np.cumsum(returns)
    closes = np.exp(log_prices)

    # Construct OHLC around closes
    opens = np.empty(n_bars)
    opens[0] = start_price
    opens[1:] = closes[:-1] * (1.0 + rng.normal(0, sigma * 0.08, n_bars - 1))

    bar_range = np.abs(rng.normal(0, sigma * 0.85, n_bars)) * vol_mult
    highs = np.maximum(opens, closes) * (1.0 + bar_range * rng.uniform(0.25, 0.9, n_bars))
    lows = np.minimum(opens, closes) * (1.0 - bar_range * rng.uniform(0.25, 0.9, n_bars))

    # Round to tick size
    def round_tick(arr: np.ndarray) -> np.ndarray:
        return np.round(arr / tick_size) * tick_size

    opens = round_tick(opens)
    highs = round_tick(highs)
    lows = round_tick(lows)
    closes = round_tick(closes)

    highs = np.maximum(highs, np.maximum(opens, closes))
    lows = np.minimum(lows, np.minimum(opens, closes))

    base_vol = 45000 if symbol == "ES" else 32000 if symbol == "NQ" else 14000 if symbol == "GC" else 2800
    volumes = (base_vol * vol_mult * (1.0 + 3.0 * np.abs(returns) / (sigma + 1e-9)) * rng.uniform(0.6, 1.5, n_bars)).astype(int)

    df = pd.DataFrame({
        "timestamp": timestamps.strftime("%Y-%m-%d %H:%M:%S"),
        "open": np.round(opens, 4),
        "high": np.round(highs, 4),
        "low": np.round(lows, 4),
        "close": np.round(closes, 4),
        "volume": volumes,
    })
    return df


def ensure_sample_data(force: bool = False) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    specs = [
        ("ES", 5450.0, 0.25, 0.16, 0.10, 4200, 101, False),
        ("NQ", 19200.0, 0.25, 0.23, 0.14, 4200, 202, False),
        ("GC", 2420.0, 0.10, 0.15, 0.11, 4200, 303, False),
        ("BTCUSDT", 64000.0, 0.10, 0.52, 0.24, 4200, 404, True),
        ("ETHUSDT", 3250.0, 0.05, 0.62, 0.18, 4200, 505, True),
    ]
    for sym, price, tick, vol, drift, n_bars, seed, is_crypto in specs:
        out_path = DATA_DIR / f"{sym}_1h.csv"
        has_real_parquet = any(DATA_DIR.glob(f"{sym}_*.parquet"))
        if force or (not out_path.exists() and not has_real_parquet):
            df = generate_ohlcv(sym, price, tick, vol, drift, n_bars=n_bars, seed=seed, is_crypto=is_crypto)
            df.to_csv(out_path, index=False)
            print(f"Generated {out_path} ({len(df)} bars)")

    # Generate synthetic Options Radar dataset (BTCOPT_1h.csv) aligned with BTCUSDT_1h
    btc_path = DATA_DIR / "BTCUSDT_1h.csv"
    opt_path = DATA_DIR / "BTCOPT_1h.csv"
    if btc_path.exists() and (force or not opt_path.exists()):
        btc = pd.read_csv(btc_path)
        n = len(btc)
        rng = np.random.default_rng(707)
        close = btc["close"].to_numpy(dtype=np.float64)
        ret = pd.Series(close).pct_change().fillna(0.0)
        realized_iv = (ret.rolling(48, min_periods=5).std().fillna(0.008) * np.sqrt(8760) * 100.0).to_numpy()
        atm_iv = np.clip(realized_iv * 1.08 + rng.normal(0, 1.5, n), 22.0, 110.0)
        iv_near = np.clip(atm_iv + rng.normal(0.5, 2.2, n), 20.0, 125.0)
        iv_far = np.clip(atm_iv * 0.94 + rng.normal(0.0, 1.2, n), 20.0, 100.0)
        mom = pd.Series(close).pct_change(24).fillna(0.0).to_numpy()
        rr25 = np.clip(mom * 85.0 + rng.normal(-1.5, 2.0, n), -18.0, 15.0)
        step_strike = 2000.0
        call_wall = np.ceil(close / step_strike) * step_strike + step_strike
        put_wall = np.floor(close / step_strike) * step_strike - step_strike
        net_gamma = np.where(atm_iv < 55.0, 1.0, -1.0) * rng.uniform(0.4, 2.5, n)

        opt_df = pd.DataFrame({
            "timestamp": btc["timestamp"],
            "open": np.round(atm_iv, 2),
            "high": np.round(np.maximum(atm_iv, iv_near), 2),
            "low": np.round(np.minimum(atm_iv, iv_far), 2),
            "close": np.round(atm_iv, 2),
            "volume": rng.integers(500, 5000, size=n),
            "atm_iv": np.round(atm_iv, 2),
            "iv_near": np.round(iv_near, 2),
            "iv_far": np.round(iv_far, 2),
            "rr25": np.round(rr25, 2),
            "call_wall": np.round(call_wall, 2),
            "put_wall": np.round(put_wall, 2),
            "net_gamma": np.round(net_gamma, 3),
        })
        opt_df.to_csv(opt_path, index=False)
        print(f"Generated {opt_path} ({len(opt_df)} bars)")


if __name__ == "__main__":
    ensure_sample_data(force=True)
