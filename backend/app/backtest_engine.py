from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from .data_loader import load_market_data

RUNNER_SCRIPT = r'''
import inspect
import json
import math
import sys
import traceback
from pathlib import Path

import backtrader as bt
import numpy as np
import pandas as pd


class EquityCurveAnalyzer(bt.Analyzer):
    def start(self):
        self.records = []

    def next(self):
        dt = self.strategy.datas[0].datetime.datetime(0)
        val = float(self.strategy.broker.getvalue())
        price = float(self.strategy.datas[0].close[0])
        self.records.append((dt.strftime("%Y-%m-%d %H:%M:%S"), val, price))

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
            # Estimate exit price from history if available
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


def compute_metrics(records, trades, initial_capital, market_type):
    if not records:
        raise ValueError("回测未产生任何净值记录，请检查策略或数据。")

    df_eq = pd.DataFrame(records, columns=["timestamp", "equity", "price"])
    df_eq["ts"] = pd.to_datetime(df_eq["timestamp"])

    first_price = float(df_eq["price"].iloc[0])
    last_price = float(df_eq["price"].iloc[-1])
    df_eq["benchmark"] = initial_capital * (df_eq["price"] / first_price)
    df_eq["peak"] = df_eq["equity"].cummax()
    df_eq["drawdown_abs"] = df_eq["equity"] - df_eq["peak"]
    df_eq["drawdown_pct"] = np.where(df_eq["peak"] > 0, (df_eq["equity"] / df_eq["peak"] - 1.0) * 100.0, 0.0)

    final_equity = float(df_eq["equity"].iloc[-1])
    net_pnl = final_equity - initial_capital
    total_return_pct = (net_pnl / initial_capital) * 100.0
    benchmark_return_pct = ((last_price / first_price) - 1.0) * 100.0

    # Daily equity returns for institutional Sharpe / Sortino / CAGR
    daily = df_eq.set_index("ts")["equity"].resample("1D").last().dropna()
    daily_rets = daily.pct_change().dropna()
    ann_factor = 365.0 if market_type == "crypto" else 252.0

    days_span = max((df_eq["ts"].iloc[-1] - df_eq["ts"].iloc[0]).total_seconds() / 86400.0, 1.0)
    years = days_span / 365.25
    if final_equity > 0 and years > 0:
        cagr_pct = ((final_equity / initial_capital) ** (1.0 / years) - 1.0) * 100.0
    else:
        cagr_pct = -100.0

    if len(daily_rets) > 2 and daily_rets.std() > 1e-12:
        sharpe = float((daily_rets.mean() / daily_rets.std()) * math.sqrt(ann_factor))
    else:
        sharpe = 0.0

    downside = daily_rets[daily_rets < 0]
    if len(downside) > 1 and downside.std() > 1e-12:
        sortino = float((daily_rets.mean() / downside.std()) * math.sqrt(ann_factor))
    else:
        sortino = 0.0

    max_dd_pct = float(df_eq["drawdown_pct"].min())
    max_dd_abs = float(df_eq["drawdown_abs"].min())
    calmar = float(cagr_pct / abs(max_dd_pct)) if max_dd_pct < -1e-6 else 0.0

    # Trade stats
    total_trades = len(trades)
    wins = [t["net_pnl"] for t in trades if t["net_pnl"] > 0]
    losses = [t["net_pnl"] for t in trades if t["net_pnl"] <= 0]
    win_rate = (len(wins) / total_trades * 100.0) if total_trades > 0 else 0.0
    gross_profit = sum(wins)
    gross_loss = abs(sum(losses))
    profit_factor = (gross_profit / gross_loss) if gross_loss > 1e-9 else (99.0 if gross_profit > 0 else 0.0)
    avg_win = (gross_profit / len(wins)) if wins else 0.0
    avg_loss = (sum(losses) / len(losses)) if losses else 0.0
    expectancy = (sum(t["net_pnl"] for t in trades) / total_trades) if total_trades > 0 else 0.0
    long_trades = sum(1 for t in trades if t["side"] == "LONG")
    short_trades = sum(1 for t in trades if t["side"] == "SHORT")
    avg_bars = (sum(t["bars_held"] for t in trades) / total_trades) if total_trades > 0 else 0.0

    # Monthly returns
    monthly = df_eq.set_index("ts")["equity"].resample("ME").last().dropna()
    monthly_prev = monthly.shift(1)
    monthly_prev.iloc[0] = initial_capital
    m_rets = ((monthly / monthly_prev) - 1.0) * 100.0
    monthly_returns = [
        {"month": idx.strftime("%Y-%m"), "return_pct": round(float(val), 2)}
        for idx, val in m_rets.items()
    ]

    # Downsample curves to <= 500 points for smooth UI rendering
    step = max(1, len(df_eq) // 450)
    sampled = df_eq.iloc[::step].copy()
    if sampled.index[-1] != df_eq.index[-1]:
        sampled = pd.concat([sampled, df_eq.iloc[[-1]]])

    equity_curve = [
        {
            "timestamp": row["timestamp"],
            "equity": round(float(row["equity"]), 2),
            "benchmark": round(float(row["benchmark"]), 2),
            "price": round(float(row["price"]), 4),
        }
        for _, row in sampled.iterrows()
    ]
    drawdown_curve = [
        {
            "timestamp": row["timestamp"],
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
        "profit_factor": round(min(profit_factor, 99.99), 2),
        "avg_win": round(avg_win, 2),
        "avg_loss": round(avg_loss, 2),
        "expectancy": round(expectancy, 2),
        "long_trades": long_trades,
        "short_trades": short_trades,
        "avg_bars_held": round(avg_bars, 1),
        "bars_count": len(df_eq),
        "start_date": str(df_eq["timestamp"].iloc[0]),
        "end_date": str(df_eq["timestamp"].iloc[-1]),
        "engine": f"Backtrader {bt.__version__}",
    }
    return metrics, equity_curve, drawdown_curve, monthly_returns


def main():
    cfg_path = Path(sys.argv[1])
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    df = pd.read_csv(cfg["data_csv"])
    df["timestamp"] = pd.to_datetime(df["timestamp"])
    df = df.set_index("timestamp")

    # Compile and load user strategy module
    namespace = {"bt": bt, "backtrader": bt, "np": np, "pd": pd, "math": math}
    exec(compile(cfg["code"], "<strategy.py>", "exec"), namespace)

    # Locate bt.Strategy subclass
    strategy_cls = None
    if "UserStrategy" in namespace and inspect.isclass(namespace["UserStrategy"]) and issubclass(namespace["UserStrategy"], bt.Strategy):
        strategy_cls = namespace["UserStrategy"]
    else:
        for obj in namespace.values():
            if inspect.isclass(obj) and issubclass(obj, bt.Strategy) and obj is not bt.Strategy:
                strategy_cls = obj
                break

    if strategy_cls is None:
        raise ValueError("策略代码中未找到继承自 backtrader.Strategy 的策略类（建议命名为 UserStrategy）。")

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
        # CME Futures: fixed per-contract commission, contract multiplier, realistic margin (~8% notional)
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
        # Crypto: percentage commission & percentage slippage
        cerebro.broker.setcommission(
            commission=commission,
            commtype=bt.CommInfoBase.COMM_PERC,
            stocklike=True,
        )
        if slippage > 0:
            cerebro.broker.set_slippage_perc(slippage, slip_open=True, slip_limit=True, slip_match=True)
        frac = position_size if 0 < position_size <= 1.0 else 0.95
        cerebro.addsizer(CryptoPercentSizer, fraction=frac)

    cerebro.addanalyzer(EquityCurveAnalyzer, _name="eq")
    cerebro.addanalyzer(TradeLogAnalyzer, _name="tradelog")

    results = cerebro.run()
    strat = results[0]
    records = strat.analyzers.eq.get_analysis()
    trades = strat.analyzers.tradelog.get_analysis()

    metrics, equity_curve, drawdown_curve, monthly_returns = compute_metrics(
        records, trades, initial_capital, market_type
    )

    out = {
        "status": "success",
        "metrics": metrics,
        "equity_curve": equity_curve,
        "drawdown_curve": drawdown_curve,
        "trades": trades[-500:],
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
    timeout_sec: int = 25,
) -> dict[str, Any]:
    """Execute a Backtrader strategy safely in an isolated Python subprocess."""
    df = load_market_data(
        symbol=strategy["symbol"],
        timeframe=strategy["timeframe"],
        start_date=start_date,
        end_date=end_date,
    )

    with tempfile.TemporaryDirectory(prefix="edgefinder_bt_") as tmpdir:
        tmp = Path(tmpdir)
        data_csv = tmp / "market.csv"
        runner_py = tmp / "runner.py"
        cfg_json = tmp / "config.json"
        output_json = tmp / "output.json"

        df.to_csv(data_csv, index=False)
        runner_py.write_text(RUNNER_SCRIPT, encoding="utf-8")
        cfg_json.write_text(
            json.dumps(
                {
                    "data_csv": str(data_csv),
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
                "error_message": f"回测执行超时（>{timeout_sec}秒），请检查策略是否存在死循环或过高复杂度。",
            }

        if output_json.exists():
            return json.loads(output_json.read_text(encoding="utf-8"))

        return {
            "status": "error",
            "error_message": (proc.stderr or proc.stdout or "回测进程异常退出，未返回结果。").strip(),
        }
