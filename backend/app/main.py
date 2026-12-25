from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from . import agent, backtest_engine, data_loader, database
from .models import (
    BinanceSyncRequest,
    ChatRequest,
    LLMModelsRequest,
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


@app.get("/api/mcp/info")
def get_mcp_info() -> dict[str, Any]:
    import sys
    from pathlib import Path

    backend_dir = str(Path(__file__).resolve().parent.parent)
    python_path = sys.executable
    available = False
    tools: list[dict[str, str]] = []
    try:
        from . import mcp_server

        available = True
        # Inspect registered tool list cleanly
        raw_tools = [
            ("list_datasets", "列出本地行情数据集、周期覆盖与缺口诊断"),
            ("sync_binance_data", "从 Binance 公开接口同步加密 K 线"),
            ("list_strategies", "列出全部策略与最新回测核心指标"),
            ("get_strategy", "获取单策略参数、代码、对话与历史版本"),
            ("create_strategy", "创建新的期货/加密量化策略"),
            ("delete_strategy", "删除指定策略及其回测记录"),
            ("run_backtest", "执行 IS / OOS / FULL 高速回测"),
            ("run_three_step_validation", "一键执行 Step1 IS → Step2 OOS → Step3 FULL 三步验证"),
            ("compare_strategies", "横向对比所有策略最新绩效"),
            ("chat_with_agent", "通过自然语言让 AI 迭代策略并自动回测"),
        ]
        tools = [{"name": n, "description": d} for n, d in raw_tools]
        _ = mcp_server.mcp
    except Exception:
        available = False

    stdio_config = {
        "mcpServers": {
            "edge-finder": {
                "command": python_path,
                "args": ["-m", "app.mcp_server"],
                "cwd": backend_dir,
            }
        }
    }
    http_command = f'cd "{backend_dir}"; "{python_path}" -m app.mcp_server --transport streamable-http --host 127.0.0.1 --port 8001'
    sse_command = f'cd "{backend_dir}"; "{python_path}" -m app.mcp_server --transport sse --host 127.0.0.1 --port 8001'

    return {
        "available": available,
        "server_name": "edge-finder",
        "tool_count": len(tools),
        "tools": tools,
        "stdio_config": stdio_config,
        "http_command": http_command,
        "sse_command": sse_command,
    }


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


@app.delete("/api/data/{filename}")
def delete_dataset(filename: str) -> dict[str, Any]:
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="非法文件名")
    target = data_loader.DATA_DIR / filename
    if not target.exists() or target.suffix.lower() not in {".csv", ".parquet"}:
        raise HTTPException(status_code=404, detail="数据文件不存在")
    target.unlink()
    return {"status": "ok", "deleted": filename}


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


@app.post("/api/settings/llm/models")
async def list_llm_models(req: LLMModelsRequest) -> dict[str, Any]:
    import httpx

    saved = database.get_llm_settings()
    base_url = (req.base_url or saved.get("base_url") or "https://api.openai.com/v1").strip().rstrip("/")
    api_key = (req.api_key if req.api_key is not None and req.api_key.strip() else saved.get("api_key") or "").strip()

    headers: dict[str, str] = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    url = f"{base_url}/models"
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            payload = resp.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"获取模型列表失败 ({url}): {exc}")

    raw_items = payload.get("data") if isinstance(payload, dict) else payload
    models: list[str] = []
    if isinstance(raw_items, list):
        for item in raw_items:
            if isinstance(item, dict) and item.get("id"):
                mid = str(item["id"]).strip()
                if mid.startswith("models/"):
                    mid = mid[len("models/"):]
                models.append(mid)
            elif isinstance(item, str) and item.strip():
                models.append(item.strip())

    models = sorted(set(models))
    return {"models": models, "count": len(models)}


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

    existing_runs = database.list_backtest_runs(strategy_id)
    try:
        result = backtest_engine.run_backtest(
            strat,
            code,
            start_date=req.start_date,
            end_date=req.end_date,
            split_mode=req.split_mode,
            is_ratio=req.is_ratio,
        )
    except Exception as exc:
        result = {"status": "error", "error_message": str(exc)}

    mode_label = (
        f"Step 2 · OOS 样本外盲测 (后 {int(round((1 - req.is_ratio) * 100))}%)"
        if req.split_mode == "oos"
        else f"Step 1 · IS 样本内回测 (前 {int(round(req.is_ratio * 100))}%)"
        if req.split_mode == "is"
        else "Step 3 · FULL 全样本回测 (100%)"
    )
    run_notes = req.notes if req.notes and req.notes != "Manual run" else mode_label

    run = database.save_backtest_run(
        strategy_id=strategy_id,
        status=result["status"],
        code=code,
        notes=run_notes,
        error_message=result.get("error_message"),
        metrics=result.get("metrics"),
        equity_curve=result.get("equity_curve"),
        drawdown_curve=result.get("drawdown_curve"),
        trades=result.get("trades"),
        monthly_returns=result.get("monthly_returns"),
    )

    if req.split_mode == "oos" and run["status"] == "success":
        om = run["metrics"]
        latest_is = next(
            (
                r
                for r in existing_runs
                if r["status"] == "success" and r.get("metrics", {}).get("split_mode", "is") == "is"
            ),
            None,
        )
        oos_ret = om.get("total_return_pct", 0.0)
        oos_sr = om.get("sharpe_ratio", 0.0)
        oos_dd = om.get("max_drawdown_pct", 0.0)
        if latest_is:
            im = latest_is["metrics"]
            is_sr = im.get("sharpe_ratio", 0.0)
            is_ret = im.get("total_return_pct", 0.0)
            verdict = (
                "OOS 样本外保持正向收益且夏普稳健，策略泛化能力通过检验。"
                if oos_ret > 0 and oos_sr >= 0.8
                else "OOS 样本外收益为正但较样本内有所衰减，建议放宽参数或降低仓位复测。"
                if oos_ret > 0
                else "⚠️ 疑似过拟合：OOS 样本外转为亏损，建议返回 Step 1 简化策略逻辑，切勿针对 OOS 调参。"
            )
            msg = (
                f"**Step 2 · OOS 样本外盲测完成**（`{om.get('start_date')} → {om.get('end_date')}`，保留后 {int(round((1 - req.is_ratio) * 100))}% 数据）：\n\n"
                f"- **IS 样本内 (v{latest_is['version']})**：收益 `{is_ret:+.2f}%` · Sharpe `{is_sr:.2f}`\n"
                f"- **OOS 样本外 (v{run['version']})**：收益 `{oos_ret:+.2f}%` · Sharpe `{oos_sr:.2f}` · 最大回撤 `{oos_dd:.2f}%` · 成交 `{om.get('total_trades', 0)}` 笔\n\n"
                f"> {verdict}"
            )
        else:
            msg = (
                f"**Step 2 · OOS 样本外盲测完成**（`{om.get('start_date')} → {om.get('end_date')}`）：\n\n"
                f"- 收益 `{oos_ret:+.2f}%` · Sharpe `{oos_sr:.2f}` · 最大回撤 `{oos_dd:.2f}%` · 成交 `{om.get('total_trades', 0)}` 笔"
            )
        database.add_message(
            strategy_id=strategy_id,
            role="assistant",
            content=msg,
            code_snapshot=code,
            backtest_run_id=run["id"],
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
            result = backtest_engine.run_backtest(
                strat, code, split_mode=req.split_mode, is_ratio=req.is_ratio
            )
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
                result = backtest_engine.run_backtest(
                    strat, final_code, split_mode=req.split_mode, is_ratio=req.is_ratio
                )
                if result["status"] == "success":
                    final_reply = f"{reply_text}\n\n---\n*（自动修复了代码运行报错并重新完成回测）*\n{fix_reply}"
                    break
            except Exception:
                break

        step_prefix = (
            f"Step 1 · IS ({int(round(req.is_ratio * 100))}%)"
            if req.split_mode == "is"
            else f"Step 2 · OOS ({int(round((1 - req.is_ratio) * 100))}%)"
            if req.split_mode == "oos"
            else "全样本"
        )
        run_record = database.save_backtest_run(
            strategy_id=strategy_id,
            status=result["status"],
            code=final_code or code,
            notes=f"{step_prefix} · {req.message[:42]}",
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
