from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from . import agent, backtest_engine, data_loader, database
from .models import (
    BinanceSyncRequest,
    ChatRequest,
    LLMSettingsUpdate,
    RunBacktestRequest,
    StrategyCreate,
    StrategyUpdate,
)

SEED_STRATEGIES = [
    {
        "name": "ES 双均线趋势 + ATR 追踪止损",
        "description": "CME E-mini S&P 500 1H 经典趋势跟踪基线策略",
        "symbol": "ES",
        "market_type": "futures",
        "timeframe": "1h",
        "initial_capital": 100000.0,
        "position_size": 1.0,
        "code": """import backtrader as bt


class UserStrategy(bt.Strategy):
    params = (
        ("fast_ema", 20),
        ("slow_ema", 60),
        ("atr_period", 14),
        ("atr_trail_mult", 2.5),
    )

    def __init__(self):
        self.fast = bt.indicators.EMA(self.data.close, period=self.p.fast_ema)
        self.slow = bt.indicators.EMA(self.data.close, period=self.p.slow_ema)
        self.cross = bt.indicators.CrossOver(self.fast, self.slow)
        self.atr = bt.indicators.ATR(self.data, period=self.p.atr_period)
        self.peak_price = None

    def next(self):
        price = self.data.close[0]
        atr_val = self.atr[0]

        if not self.position:
            if self.cross[0] > 0:
                self.buy()
                self.peak_price = price
            elif self.cross[0] < 0:
                self.sell()
                self.peak_price = price
        else:
            if self.position.size > 0:
                self.peak_price = max(self.peak_price or price, self.data.high[0])
                if self.cross[0] < 0 or price < self.peak_price - self.p.atr_trail_mult * atr_val:
                    self.close()
                    self.peak_price = None
            elif self.position.size < 0:
                self.peak_price = min(self.peak_price or price, self.data.low[0])
                if self.cross[0] > 0 or price > self.peak_price + self.p.atr_trail_mult * atr_val:
                    self.close()
                    self.peak_price = None
""",
    },
    {
        "name": "BTCUSDT 布林带波动率突破",
        "description": "加密永续 1H 波动率扩张突破策略，配 ATR 移动止损",
        "symbol": "BTCUSDT",
        "market_type": "crypto",
        "timeframe": "1h",
        "initial_capital": 50000.0,
        "position_size": 0.90,
        "code": """import backtrader as bt


class UserStrategy(bt.Strategy):
    params = (
        ("bb_period", 24),
        ("bb_dev", 2.0),
        ("atr_period", 14),
        ("trail_mult", 2.8),
    )

    def __init__(self):
        self.bb = bt.indicators.BollingerBands(
            self.data.close, period=self.p.bb_period, devfactor=self.p.bb_dev
        )
        self.atr = bt.indicators.ATR(self.data, period=self.p.atr_period)
        self.extreme_price = None

    def next(self):
        price = self.data.close[0]
        atr_val = self.atr[0]

        if not self.position:
            if price > self.bb.lines.top[0]:
                self.buy()
                self.extreme_price = price
            elif price < self.bb.lines.bot[0]:
                self.sell()
                self.extreme_price = price
        else:
            if self.position.size > 0:
                self.extreme_price = max(self.extreme_price or price, self.data.high[0])
                if price < self.extreme_price - self.p.trail_mult * atr_val:
                    self.close()
                    self.extreme_price = None
            elif self.position.size < 0:
                self.extreme_price = min(self.extreme_price or price, self.data.low[0])
                if price > self.extreme_price + self.p.trail_mult * atr_val:
                    self.close()
                    self.extreme_price = None
""",
    },
]


def _seed_initial_data() -> None:
    if database.list_strategies():
        return
    for item in SEED_STRATEGIES:
        code = item["code"]
        strat = database.create_strategy({k: v for k, v in item.items() if k != "code"})
        result = backtest_engine.run_backtest(strat, code)
        if result["status"] == "success":
            run = database.save_backtest_run(
                strategy_id=strat["id"],
                status="success",
                code=code,
                notes="初始示例策略回测",
                metrics=result["metrics"],
                equity_curve=result["equity_curve"],
                drawdown_curve=result["drawdown_curve"],
                trades=result["trades"],
                monthly_returns=result["monthly_returns"],
            )
            database.add_message(
                strategy_id=strat["id"],
                role="assistant",
                content=(
                    f"欢迎来到 **{strat['name']}** 策略工作台！\n\n"
                    f"我已基于 **Backtrader** 完成了初始基线回测（标的 `{strat['symbol']}` / `{strat['timeframe']}`）。"
                    "你可以直接告诉我你想如何改进它，例如：「加入 ADX 趋势过滤」、「改为 RSI 均值回归」或「把止损收紧到 1.5 倍 ATR」。"
                ),
                code_snapshot=code,
                backtest_run_id=run["id"],
            )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    database.init_db()
    _seed_initial_data()
    yield


app = FastAPI(title="EdgeFinder Quantitative Backtest API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "engine": "backtrader"}


@app.get("/api/instruments")
def get_instruments() -> dict[str, Any]:
    return {
        "known": list(data_loader.KNOWN_INSTRUMENTS.values()),
        "datasets": data_loader.list_datasets(),
    }


@app.post("/api/data/upload")
async def upload_dataset(
    symbol: str = Form(...),
    timeframe: str = Form("1h"),
    file: UploadFile = File(...),
) -> dict[str, Any]:
    try:
        content = await file.read()
        info = data_loader.save_uploaded_dataset(symbol, timeframe, file.filename or "data.csv", content)
        return {"status": "ok", "dataset": info}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/data/sync-binance")
async def sync_binance(req: BinanceSyncRequest) -> dict[str, Any]:
    try:
        info = await data_loader.sync_binance_klines(req.symbol, req.timeframe, req.limit)
        return {"status": "ok", "dataset": info}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"拉取 Binance 数据失败: {exc}")


@app.get("/api/settings/llm")
def get_llm_settings() -> dict[str, Any]:
    cfg = database.get_llm_settings()
    masked = ""
    if cfg.get("api_key"):
        k = cfg["api_key"]
        masked = f"{k[:6]}...{k[-4:]}" if len(k) > 12 else "****"
    return {
        "base_url": cfg["base_url"],
        "model": cfg["model"],
        "temperature": cfg["temperature"],
        "has_api_key": cfg["has_api_key"],
        "api_key_masked": masked,
    }


@app.put("/api/settings/llm")
def update_llm_settings(req: LLMSettingsUpdate) -> dict[str, Any]:
    saved = database.save_llm_settings(req.api_key, req.base_url, req.model, req.temperature)
    return {
        "status": "ok",
        "base_url": saved["base_url"],
        "model": saved["model"],
        "temperature": saved["temperature"],
        "has_api_key": saved["has_api_key"],
    }


@app.get("/api/strategies")
def list_strategies() -> list[dict[str, Any]]:
    return database.list_strategies()


@app.post("/api/strategies")
def create_strategy(req: StrategyCreate) -> dict[str, Any]:
    strat = database.create_strategy(req.model_dump())
    database.add_message(
        strategy_id=strat["id"],
        role="assistant",
        content=(
            f"策略 **{strat['name']}** 已创建（`{strat['symbol']}` · `{strat['timeframe']}` · 初始资金 `${strat['initial_capital']:,.0f}`）。\n\n"
            "请描述你的交易想法（入场信号、过滤条件、止盈止损等），我会自动编写 Backtrader 代码并立即执行历史回测。"
        ),
    )
    return strat


@app.get("/api/strategies/compare")
def compare_strategies() -> list[dict[str, Any]]:
    return database.list_comparison_data()


@app.get("/api/strategies/{strategy_id}")
def get_strategy_detail(strategy_id: str) -> dict[str, Any]:
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise HTTPException(status_code=404, detail="策略不存在")
    return {
        "strategy": strat,
        "messages": database.list_messages(strategy_id),
        "runs": database.list_backtest_runs(strategy_id),
    }


@app.patch("/api/strategies/{strategy_id}")
def patch_strategy(strategy_id: str, req: StrategyUpdate) -> dict[str, Any]:
    strat = database.update_strategy(strategy_id, req.model_dump(exclude_none=True))
    if not strat:
        raise HTTPException(status_code=404, detail="策略不存在")
    return strat


@app.delete("/api/strategies/{strategy_id}")
def remove_strategy(strategy_id: str) -> dict[str, Any]:
    if not database.delete_strategy(strategy_id):
        raise HTTPException(status_code=404, detail="策略不存在")
    return {"status": "deleted"}


@app.post("/api/strategies/{strategy_id}/backtest")
def run_manual_backtest(strategy_id: str, req: RunBacktestRequest) -> dict[str, Any]:
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise HTTPException(status_code=404, detail="策略不存在")
    code = req.code if req.code is not None else strat.get("current_code", "")
    if not code.strip():
        raise HTTPException(status_code=400, detail="策略代码为空，请先让 AI 编写策略或手动输入代码。")

    try:
        result = backtest_engine.run_backtest(
            strat, code, start_date=req.start_date, end_date=req.end_date
        )
    except Exception as exc:
        result = {"status": "error", "error_message": str(exc)}

    run = database.save_backtest_run(
        strategy_id=strategy_id,
        status=result["status"],
        code=code,
        notes=req.notes,
        error_message=result.get("error_message"),
        metrics=result.get("metrics"),
        equity_curve=result.get("equity_curve"),
        drawdown_curve=result.get("drawdown_curve"),
        trades=result.get("trades"),
        monthly_returns=result.get("monthly_returns"),
    )
    return run


@app.post("/api/strategies/{strategy_id}/chat")
async def chat_with_agent(strategy_id: str, req: ChatRequest) -> dict[str, Any]:
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise HTTPException(status_code=404, detail="策略不存在")

    history = database.list_messages(strategy_id)
    runs = database.list_backtest_runs(strategy_id)
    latest_metrics = runs[0]["metrics"] if runs and runs[0]["status"] == "success" else None

    user_msg = database.add_message(strategy_id, "user", req.message)
    llm_cfg = database.get_llm_settings()

    try:
        reply_text, code, used_demo = await agent.generate_strategy_response(
            strategy=strat,
            history=history,
            user_message=req.message,
            llm_cfg=llm_cfg,
            latest_metrics=latest_metrics,
        )
    except Exception as exc:
        err_msg = database.add_message(
            strategy_id,
            "assistant",
            f"调用 AI 模型失败：`{exc}`\n\n请检查左下角「设置」中的 Base URL、API Key 与 Model 名称是否正确。",
        )
        return {"user_message": user_msg, "assistant_message": err_msg, "backtest_run": None, "demo_mode": False}

    run_record: dict[str, Any] | None = None
    final_code = code
    final_reply = reply_text

    if code and req.auto_backtest:
        try:
            result = backtest_engine.run_backtest(strat, code)
        except Exception as exc:
            result = {"status": "error", "error_message": str(exc)}

        # Self-healing loop (up to 2 attempts) when using a real LLM
        attempts = 0
        while result["status"] == "error" and not used_demo and attempts < 2:
            attempts += 1
            try:
                fix_reply, fixed_code = await agent.repair_strategy_code(
                    strat, final_code or code, result.get("error_message", ""), llm_cfg
                )
                if not fixed_code:
                    break
                final_code = fixed_code
                result = backtest_engine.run_backtest(strat, final_code)
                if result["status"] == "success":
                    final_reply = f"{reply_text}\n\n---\n*（自动修复了代码运行报错并重新完成回测）*\n{fix_reply}"
                    break
            except Exception:
                break

        run_record = database.save_backtest_run(
            strategy_id=strategy_id,
            status=result["status"],
            code=final_code or code,
            notes=f"AI Agent: {req.message[:48]}",
            error_message=result.get("error_message"),
            metrics=result.get("metrics"),
            equity_curve=result.get("equity_curve"),
            drawdown_curve=result.get("drawdown_curve"),
            trades=result.get("trades"),
            monthly_returns=result.get("monthly_returns"),
        )

    assistant_msg = database.add_message(
        strategy_id=strategy_id,
        role="assistant",
        content=final_reply,
        code_snapshot=final_code,
        backtest_run_id=run_record["id"] if run_record else None,
    )

    return {
        "user_message": user_msg,
        "assistant_message": assistant_msg,
        "backtest_run": run_record,
        "demo_mode": used_demo,
    }
