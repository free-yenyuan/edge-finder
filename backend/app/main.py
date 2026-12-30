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


import threading
import time
import uuid

_UPLOAD_LOCKS: dict[str, threading.Lock] = {}
_UPLOAD_LOCKS_GUARD = threading.Lock()
_INGEST_JOBS: dict[str, dict[str, Any]] = {}


def _get_upload_lock(upload_id: str) -> threading.Lock:
    with _UPLOAD_LOCKS_GUARD:
        lock = _UPLOAD_LOCKS.get(upload_id)
        if lock is None:
            lock = threading.Lock()
            _UPLOAD_LOCKS[upload_id] = lock
        return lock


@app.post("/api/data/upload/init")
def init_chunked_upload(payload: dict[str, Any]) -> dict[str, Any]:
    from pathlib import Path
    import json

    upload_id = uuid.uuid4().hex
    filename = str(payload.get("filename", "data.parquet")).strip()
    chunk_size = int(payload.get("chunk_size", 16 * 1024 * 1024))
    total_size = int(payload.get("total_size", 0))
    name_low = filename.lower()
    ext = ".csv.gz" if name_low.endswith(".csv.gz") else (Path(filename).suffix.lower() or ".parquet")

    upload_dir = data_loader.DATA_DIR / ".uploads" / upload_id
    upload_dir.mkdir(parents=True, exist_ok=True)
    target_file = upload_dir / f"assembled{ext}"
    # Create single target file upfront (1x disk space, 0s assembly copy!)
    with target_file.open("wb"):
        pass
    (upload_dir / "meta.json").write_text(
        json.dumps({"filename": filename, "ext": ext, "chunk_size": chunk_size, "total_size": total_size}),
        encoding="utf-8",
    )
    return {"status": "ok", "upload_id": upload_id}


@app.post("/api/data/upload/chunk")
async def upload_chunk(
    upload_id: str = Form(...),
    chunk_index: int = Form(...),
    offset: int | None = Form(None),
    chunk: UploadFile = File(...),
) -> dict[str, Any]:
    import json

    if "/" in upload_id or "\\" in upload_id or ".." in upload_id:
        raise HTTPException(status_code=400, detail="非法 upload_id")
    upload_dir = data_loader.DATA_DIR / ".uploads" / upload_id
    meta_path = upload_dir / "meta.json"
    if not meta_path.exists():
        raise HTTPException(status_code=404, detail="上传会话不存在或已过期")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    target_file = upload_dir / f"assembled{meta['ext']}"
    write_offset = int(offset) if offset is not None else int(chunk_index) * int(meta["chunk_size"])

    data = await chunk.read()
    lock = _get_upload_lock(upload_id)
    with lock:
        with target_file.open("r+b") as f:
            f.seek(write_offset)
            f.write(data)
    return {"status": "ok", "chunk_index": chunk_index, "bytes_written": len(data)}


@app.post("/api/data/upload/complete")
def complete_chunked_upload(payload: dict[str, Any]) -> dict[str, Any]:
    import json
    import shutil

    upload_id = str(payload.get("upload_id", "")).strip()
    symbol = str(payload.get("symbol", "")).strip().upper()
    timeframe = str(payload.get("timeframe", "1s")).strip()
    filename = str(payload.get("filename", "data.parquet")).strip()
    merge_mode = str(payload.get("merge_mode", "merge")).strip().lower()
    if merge_mode not in {"merge", "replace"}:
        merge_mode = "merge"

    if not upload_id or "/" in upload_id or "\\" in upload_id or ".." in upload_id:
        raise HTTPException(status_code=400, detail="非法 upload_id")
    upload_dir = data_loader.DATA_DIR / ".uploads" / upload_id
    meta_path = upload_dir / "meta.json"
    if not meta_path.exists():
        raise HTTPException(status_code=404, detail="上传会话不存在")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assembled = upload_dir / f"assembled{meta['ext']}"
    if not assembled.exists():
        raise HTTPException(status_code=400, detail="未找到已上传的文件数据")

    job_id = uuid.uuid4().hex
    t_start = time.perf_counter()
    job: dict[str, Any] = {
        "job_id": job_id,
        "status": "running",
        "phase": "compiling",
        "file_index": 1,
        "total_files": 1,
        "current_file": filename,
        "rows_processed": 0,
        "total_rows": 0,
        "percent": 0,
        "bars_compiled": 0,
        "rows_per_sec": 0,
        "elapsed_sec": 0.0,
        "dataset": None,
        "error": None,
    }
    _INGEST_JOBS[job_id] = job

    def _worker() -> None:
        def _cb(rows_done: int, total_rows: int, bars_so_far: int) -> None:
            elapsed = max(0.05, time.perf_counter() - t_start)
            job["rows_processed"] = rows_done
            job["total_rows"] = total_rows
            job["bars_compiled"] = bars_so_far
            job["elapsed_sec"] = round(elapsed, 1)
            job["rows_per_sec"] = int(rows_done / elapsed)
            job["percent"] = min(99, int((rows_done / total_rows) * 100)) if total_rows > 0 else 50

        try:
            info = data_loader.ingest_file_from_disk(
                assembled,
                symbol,
                timeframe,
                filename,
                merge_mode=merge_mode,
                progress_cb=_cb,
            )
            job["status"] = "done"
            job["phase"] = "done"
            job["percent"] = 100
            job["bars_compiled"] = info["bars"]
            job["elapsed_sec"] = round(time.perf_counter() - t_start, 1)
            job["dataset"] = info
        except Exception as exc:
            job["status"] = "error"
            job["phase"] = "error"
            job["error"] = str(exc)
        finally:
            shutil.rmtree(upload_dir, ignore_errors=True)
            with _UPLOAD_LOCKS_GUARD:
                _UPLOAD_LOCKS.pop(upload_id, None)

    threading.Thread(target=_worker, daemon=True).start()
    return {"status": "compiling", "job_id": job_id}


@app.post("/api/data/import-local")
def import_local_path(payload: dict[str, Any]) -> dict[str, Any]:
    """Zero-copy direct streaming import from a local file or folder of multi-GB daily MBO/L2/L1 files."""
    from pathlib import Path

    raw_path_str = str(payload.get("path", "")).strip().strip('"').strip("'")
    symbol = str(payload.get("symbol", "")).strip().upper()
    timeframe = str(payload.get("timeframe", "1s")).strip()
    merge_mode = str(payload.get("merge_mode", "merge")).strip().lower()
    if merge_mode not in {"merge", "replace"}:
        merge_mode = "merge"
    if not raw_path_str or not symbol:
        raise HTTPException(status_code=400, detail="请提供本地文件/文件夹路径和标的代码")

    try:
        files = data_loader.collect_local_market_files(Path(raw_path_str))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    job_id = uuid.uuid4().hex
    t_start = time.perf_counter()
    job: dict[str, Any] = {
        "job_id": job_id,
        "status": "running",
        "phase": "compiling",
        "file_index": 1,
        "total_files": len(files),
        "current_file": files[0].name,
        "rows_processed": 0,
        "total_rows": 0,
        "percent": 0,
        "bars_compiled": 0,
        "rows_per_sec": 0,
        "elapsed_sec": 0.0,
        "dataset": None,
        "error": None,
    }
    _INGEST_JOBS[job_id] = job

    def _worker() -> None:
        total_rows_cumulative = 0
        last_info: dict[str, Any] | None = None
        try:
            # Fast multi-core parallel path for multi-file raw MBO Parquet directories (40x-80x faster)
            use_parallel_mbo = False
            if len(files) > 1 and all(fp.name.lower().endswith(".parquet") for fp in files):
                try:
                    import pyarrow.parquet as pq
                    first_cols = pq.read_schema(files[0]).names
                    use_parallel_mbo = data_loader.detect_mbo_raw_schema(first_cols)
                except Exception:
                    use_parallel_mbo = False

            if use_parallel_mbo:
                def _par_cb(
                    files_done: int,
                    total_files_n: int,
                    cur_name: str,
                    rows_done: int,
                    total_rows_all: int,
                    bars_done: int,
                ) -> None:
                    elapsed = max(0.05, time.perf_counter() - t_start)
                    job["file_index"] = files_done
                    job["current_file"] = cur_name
                    job["rows_processed"] = rows_done
                    job["total_rows"] = total_rows_all
                    job["bars_compiled"] = bars_done
                    job["elapsed_sec"] = round(elapsed, 1)
                    job["rows_per_sec"] = int(rows_done / elapsed)
                    job["percent"] = min(99, int((files_done / max(1, total_files_n)) * 100))

                last_info = data_loader.ingest_mbo_files_parallel(
                    files=files,
                    symbol=symbol,
                    timeframe=timeframe,
                    merge_mode=merge_mode,
                    progress_cb=_par_cb,
                )
            else:
                for idx, fp in enumerate(files):
                    job["file_index"] = idx + 1
                    job["current_file"] = fp.name
                    file_mode = merge_mode if idx == 0 else "merge"
                    file_base_rows = total_rows_cumulative

                    def _cb(rows_done: int, total_rows: int, bars_so_far: int) -> None:
                        elapsed = max(0.05, time.perf_counter() - t_start)
                        cum_rows = file_base_rows + rows_done
                        job["rows_processed"] = cum_rows
                        job["total_rows"] = total_rows
                        job["bars_compiled"] = bars_so_far
                        job["elapsed_sec"] = round(elapsed, 1)
                        job["rows_per_sec"] = int(cum_rows / elapsed)
                        file_frac = (rows_done / total_rows) if total_rows > 0 else 0.5
                        job["percent"] = min(99, int(((idx + file_frac) / len(files)) * 100))

                    last_info = data_loader.ingest_file_from_disk(
                        fp,
                        symbol,
                        timeframe,
                        fp.name,
                        merge_mode=file_mode,
                        progress_cb=_cb,
                    )
                    total_rows_cumulative = job["rows_processed"]

            job["status"] = "done"
            job["phase"] = "done"
            job["percent"] = 100
            job["bars_compiled"] = last_info["bars"] if last_info else 0
            job["elapsed_sec"] = round(time.perf_counter() - t_start, 1)
            job["dataset"] = last_info
        except Exception as exc:
            job["status"] = "error"
            job["phase"] = "error"
            job["error"] = str(exc)

    threading.Thread(target=_worker, daemon=True).start()
    return {"status": "compiling", "job_id": job_id, "total_files": len(files)}


@app.get("/api/data/jobs/{job_id}")
def get_ingest_job(job_id: str) -> dict[str, Any]:
    job = _INGEST_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="编译任务不存在或已过期")
    return job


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


@app.post("/api/strategies/lint")
def lint_strategy_code(payload: dict[str, Any]) -> dict[str, Any]:
    """AST-based Python syntax & EdgeFinder quant rules linter."""
    import ast

    code = str(payload.get("code") or "")
    diagnostics: list[dict[str, Any]] = []
    if not code.strip():
        return {"diagnostics": diagnostics}

    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        diagnostics.append(
            {
                "line": int(exc.lineno or 1),
                "col": int(exc.offset or 1),
                "severity": "error",
                "code": "PY-SYNTAX",
                "message": f"语法错误: {exc.msg}",
            }
        )
        return {"diagnostics": diagnostics}

    has_entry = False
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == "generate_signals":
            has_entry = True
        elif isinstance(node, ast.ClassDef) and node.name == "UserStrategy":
            has_entry = True

    if not has_entry:
        diagnostics.append(
            {
                "line": 1,
                "col": 1,
                "severity": "warning",
                "code": "EF-ENTRY",
                "message": "未检测到 def generate_signals(df) 或 class UserStrategy(bt.Strategy) 入口",
            }
        )

    for node in ast.walk(tree):
        # 1. Lookahead bias checks: shift(-N), bfill(), fillna(method="bfill")
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            attr = node.func.attr
            if attr == "shift" and node.args:
                arg0 = node.args[0]
                if isinstance(arg0, ast.UnaryOp) and isinstance(arg0.op, ast.USub):
                    diagnostics.append(
                        {
                            "line": int(getattr(node, "lineno", 1)),
                            "col": int(getattr(node, "col_offset", 0)) + 1,
                            "severity": "warning",
                            "code": "EF-LOOKAHEAD",
                            "message": "检测到 shift(-N) 负偏移，可能引入未来函数泄露",
                        }
                    )
            elif attr == "bfill":
                diagnostics.append(
                    {
                        "line": int(getattr(node, "lineno", 1)),
                        "col": int(getattr(node, "col_offset", 0)) + 1,
                        "severity": "warning",
                        "code": "EF-LOOKAHEAD",
                        "message": "检测到 bfill() 向后填充，会引入未来函数泄露，请改用 ffill()",
                    }
                )
            elif attr == "fillna":
                for kw in node.keywords:
                    if kw.arg == "method" and isinstance(kw.value, ast.Constant) and kw.value.value in ("bfill", "backfill"):
                        diagnostics.append(
                            {
                                "line": int(getattr(node, "lineno", 1)),
                                "col": int(getattr(node, "col_offset", 0)) + 1,
                                "severity": "warning",
                                "code": "EF-LOOKAHEAD",
                                "message": "检测到 fillna(method='bfill')，会引入未来函数泄露",
                            }
                        )
            elif attr in ("iterrows", "itertuples"):
                diagnostics.append(
                    {
                        "line": int(getattr(node, "lineno", 1)),
                        "col": int(getattr(node, "col_offset", 0)) + 1,
                        "severity": "warning",
                        "code": "EF-PERF",
                        "message": f"不建议在百万级 K 线上使用 .{attr}()，请改用纯 NumPy 向量化计算",
                    }
                )
            elif attr == "resample":
                diagnostics.append(
                    {
                        "line": int(getattr(node, "lineno", 1)),
                        "col": int(getattr(node, "col_offset", 0)) + 1,
                        "severity": "warning",
                        "code": "EF-PERF",
                        "message": "检测到 .resample()，高频 1s/MBO 数据上耗时较高，建议用整数时间戳分桶",
                    }
                )

        # 2. Pandas 2.x datetime64[us] .asi8 & .dt.date guardrails
        if isinstance(node, ast.Attribute):
            if node.attr == "asi8":
                diagnostics.append(
                    {
                        "line": int(getattr(node, "lineno", 1)),
                        "col": int(getattr(node, "col_offset", 0)) + 1,
                        "severity": "warning",
                        "code": "EF-TS-UNIT",
                        "message": "Pandas 2.x 下 .asi8 可能是微秒而非纳秒，建议用 to_numpy(dtype='datetime64[ns]').astype(np.int64)",
                    }
                )
            elif node.attr == "date" and isinstance(node.value, ast.Attribute) and node.value.attr == "dt":
                diagnostics.append(
                    {
                        "line": int(getattr(node, "lineno", 1)),
                        "col": int(getattr(node, "col_offset", 0)) + 1,
                        "severity": "warning",
                        "code": "EF-PERF",
                        "message": "检测到 .dt.date，大数据量下较慢，建议直接用 ns 时间戳整除 86400_000_000_000 计算日 ID",
                    }
                )

    diagnostics.sort(key=lambda d: (0 if d["severity"] == "error" else 1, d["line"], d["col"]))
    return {"diagnostics": diagnostics}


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


_BACKTEST_JOBS: dict[str, dict[str, Any]] = {}


def _execute_and_persist_backtest(
    strategy_id: str,
    req: RunBacktestRequest,
    progress_cb: Any | None = None,
) -> dict[str, Any]:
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
            progress_cb=progress_cb,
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


@app.post("/api/strategies/{strategy_id}/backtest")
def run_manual_backtest(strategy_id: str, req: RunBacktestRequest) -> dict[str, Any]:
    return _execute_and_persist_backtest(strategy_id, req)


@app.post("/api/strategies/{strategy_id}/backtest/async")
def run_manual_backtest_async(strategy_id: str, req: RunBacktestRequest) -> dict[str, Any]:
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise HTTPException(status_code=404, detail="策略不存在")
    code = req.code if req.code is not None else strat.get("current_code", "")
    if not code.strip():
        raise HTTPException(status_code=400, detail="策略代码为空，请先让 AI 编写策略或手动输入代码。")

    job_id = uuid.uuid4().hex[:12]
    t_start = time.perf_counter()
    job: dict[str, Any] = {
        "job_id": job_id,
        "status": "running",
        "percent": 5,
        "stage": "初始化回测任务...",
        "elapsed_sec": 0.0,
        "run": None,
        "error": None,
    }
    _BACKTEST_JOBS[job_id] = job

    def _worker() -> None:
        def _cb(pct: int, stage: str) -> None:
            job["percent"] = max(job["percent"], min(99, int(pct)))
            job["stage"] = stage
            job["elapsed_sec"] = round(time.perf_counter() - t_start, 2)

        try:
            run = _execute_and_persist_backtest(strategy_id, req, progress_cb=_cb)
            job["percent"] = 100
            job["stage"] = "回测完成"
            job["elapsed_sec"] = round(time.perf_counter() - t_start, 2)
            job["run"] = run
            job["status"] = "done"
        except Exception as exc:
            job["status"] = "error"
            job["error"] = str(exc)
            job["elapsed_sec"] = round(time.perf_counter() - t_start, 2)

    threading.Thread(target=_worker, daemon=True).start()
    return {"job_id": job_id}


@app.get("/api/backtest/jobs/{job_id}")
def get_backtest_job(job_id: str) -> dict[str, Any]:
    job = _BACKTEST_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="回测任务不存在")
    if job["status"] == "running":
        # Keep elapsed timer ticking smoothly on polls
        return {**job}
    return job


@app.get("/api/strategies/{strategy_id}/candles")
def get_trade_candles(
    strategy_id: str,
    entry_time: str,
    exit_time: str | None = None,
    bars_before: int = 60,
    bars_after: int = 60,
    timeframe: str | None = None,
) -> dict[str, Any]:
    """Return an O(log N) OHLCV candle slice around a trade's entry/exit window for TradingView chart replay."""
    import numpy as np
    import pandas as pd

    strat = database.get_strategy(strategy_id)
    if not strat:
        raise HTTPException(status_code=404, detail="策略不存在")

    target_tf = (timeframe or strat["timeframe"]).strip().lower()
    try:
        df = data_loader.load_market_data(strat["symbol"], target_tf)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    n = len(df)
    if n == 0:
        raise HTTPException(status_code=404, detail="行情数据为空")

    ts_ns = df["timestamp"].to_numpy(dtype="datetime64[ns]", copy=False).astype(np.int64, copy=False)
    e_ns = int(pd.Timestamp(entry_time).value)
    x_ns = int(pd.Timestamp(exit_time).value) if exit_time else e_ns

    # Use side="right" - 1 so any intraday timestamp (e.g. 04:15:21) maps to the exact containing bar (04:15:00),
    # rather than jumping forward to the next bar (04:16:00).
    e_idx = int(np.searchsorted(ts_ns, e_ns, side="right")) - 1
    e_idx = max(0, min(n - 1, e_idx))
    x_idx = int(np.searchsorted(ts_ns, x_ns, side="right")) - 1
    x_idx = max(e_idx, min(n - 1, x_idx))

    before = max(10, min(300, int(bars_before)))
    after = max(10, min(300, int(bars_after)))
    start_i = max(0, e_idx - before)
    end_i = min(n, x_idx + after + 1)

    # Cap total returned candles to <= 1500 so long-held 1s trades render smoothly at 60fps
    span = end_i - start_i
    if span > 1500:
        step = max(1, span // 1200)
        idx_arr = np.unique(
            np.concatenate([np.arange(start_i, end_i, step), np.array([e_idx, x_idx, end_i - 1])])
        )
        idx_arr = idx_arr[(idx_arr >= start_i) & (idx_arr < end_i)]
    else:
        idx_arr = np.arange(start_i, end_i, dtype=np.int64)

    sub_ts = (ts_ns[idx_arr] // 1_000_000_000).astype(np.int64)
    sub_o = df["open"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
    sub_h = df["high"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
    sub_l = df["low"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
    sub_c = df["close"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
    sub_v = df["volume"].to_numpy(dtype=np.float64, copy=False)[idx_arr]

    has_mbo = "mbo_trade_buy_vol" in df.columns and "mbo_trade_sell_vol" in df.columns
    if has_mbo:
        sub_buy = df["mbo_trade_buy_vol"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
        sub_sell = df["mbo_trade_sell_vol"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
        sub_add_b = (
            df["mbo_add_bid_vol"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
            if "mbo_add_bid_vol" in df.columns
            else np.zeros_like(sub_v)
        )
        sub_add_a = (
            df["mbo_add_ask_vol"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
            if "mbo_add_ask_vol" in df.columns
            else np.zeros_like(sub_v)
        )
        sub_cxl_b = (
            df["mbo_cancel_bid_vol"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
            if "mbo_cancel_bid_vol" in df.columns
            else np.zeros_like(sub_v)
        )
        sub_cxl_a = (
            df["mbo_cancel_ask_vol"].to_numpy(dtype=np.float64, copy=False)[idx_arr]
            if "mbo_cancel_ask_vol" in df.columns
            else np.zeros_like(sub_v)
        )
    else:
        # Fallback L1 bar-direction buy/sell approximation
        bar_rng = np.maximum(sub_h - sub_l, 1e-9)
        buy_frac = np.clip((sub_c - sub_l) / bar_rng, 0.1, 0.9)
        sub_buy = sub_v * buy_frac
        sub_sell = sub_v * (1.0 - buy_frac)
        sub_add_b = np.zeros_like(sub_v)
        sub_add_a = np.zeros_like(sub_v)
        sub_cxl_b = np.zeros_like(sub_v)
        sub_cxl_a = np.zeros_like(sub_v)

    # Determine exact instrument tick_size so MBO 1s footprint preserves native tick resolution (e.g. 0.25 for NQ/ES)
    sym_u = strat["symbol"].upper()
    if any(k in sym_u for k in ("NQ", "MNQ", "ES", "MES", "RTY")):
        tick_size = 0.25
    elif any(k in sym_u for k in ("GC", "MGC")):
        tick_size = 0.1
    elif any(k in sym_u for k in ("YM", "MYM", "BTC")):
        tick_size = 1.0
    elif any(k in sym_u for k in ("ETH",)):
        tick_size = 0.1
    else:
        tick_size = 0.01

    p_min = float(np.nanmin(sub_l)) if len(sub_l) else 0.0
    p_max = float(np.nanmax(sub_h)) if len(sub_h) else 1.0
    p_span = max(p_max - p_min, tick_size)
    if has_mbo:
        cluster_step = tick_size
    else:
        raw_step = p_span / 160.0
        mag = 10.0 ** np.floor(np.log10(max(raw_step, 1e-6)))
        norm = raw_step / mag
        if norm <= 1.25:
            cluster_step = 1.0 * mag
        elif norm <= 2.5:
            cluster_step = 2.0 * mag
        elif norm <= 5.5:
            cluster_step = 5.0 * mag
        else:
            cluster_step = 10.0 * mag
        cluster_step = max(tick_size, round(cluster_step / tick_size) * tick_size)

    # Aggregate real 1s MBO ticks into exact tick-aligned per-bar Bid×Ask Footprint + Heatmap buckets
    bar_footprints: dict[int, dict[int, list[float]]] = {}
    if has_mbo and target_tf != "1s" and len(sub_ts) <= 600:
        try:
            df_1s = data_loader.load_market_data(strat["symbol"], "1s")
            if len(df_1s) > 0 and "mbo_trade_buy_vol" in df_1s.columns:
                ts1 = df_1s["timestamp"].to_numpy(dtype="datetime64[ns]", copy=False).astype(np.int64, copy=False)
                w_start = int(ts_ns[int(idx_arr[0])])
                if len(sub_ts) > 1:
                    _diffs = np.diff(sub_ts)
                    _pos_diffs = _diffs[_diffs > 0]
                    tf_sec = int(np.min(_pos_diffs)) if len(_pos_diffs) > 0 else 60
                else:
                    tf_sec = 60
                w_end = int(ts_ns[int(idx_arr[-1])]) + max(1, tf_sec) * 1_000_000_000
                i0 = int(np.searchsorted(ts1, w_start, side="left"))
                i1 = int(np.searchsorted(ts1, w_end, side="right"))
                if 0 <= i0 < i1 and (i1 - i0) <= 1_200_000:
                    s_ts = (ts1[i0:i1] // 1_000_000_000).astype(np.int64)
                    s_c = df_1s["close"].to_numpy(dtype=np.float64, copy=False)[i0:i1]
                    s_bv = df_1s["mbo_trade_buy_vol"].to_numpy(dtype=np.float64, copy=False)[i0:i1]
                    s_sv = df_1s["mbo_trade_sell_vol"].to_numpy(dtype=np.float64, copy=False)[i0:i1]
                    s_ab = (
                        df_1s["mbo_add_bid_vol"].to_numpy(dtype=np.float64, copy=False)[i0:i1]
                        if "mbo_add_bid_vol" in df_1s.columns
                        else np.zeros_like(s_c)
                    )
                    s_aa = (
                        df_1s["mbo_add_ask_vol"].to_numpy(dtype=np.float64, copy=False)[i0:i1]
                        if "mbo_add_ask_vol" in df_1s.columns
                        else np.zeros_like(s_c)
                    )
                    bar_pos = np.searchsorted(sub_ts, s_ts, side="right") - 1
                    valid = (bar_pos >= 0) & (bar_pos < len(sub_ts))
                    if np.any(valid):
                        bp = bar_pos[valid]
                        buckets = np.floor((s_c[valid] + cluster_step * 1e-4) / cluster_step).astype(np.int64)
                        vbv = s_bv[valid]
                        vsv = s_sv[valid]
                        vab = s_ab[valid]
                        vaa = s_aa[valid]
                        b_min = int(buckets.min())
                        b_span = int(buckets.max() - b_min) + 1
                        keys = bp * b_span + (buckets - b_min)
                        order = np.argsort(keys, kind="mergesort")
                        s_keys = keys[order]
                        uniq_mask = np.empty(len(s_keys), dtype=bool)
                        uniq_mask[0] = True
                        uniq_mask[1:] = s_keys[1:] != s_keys[:-1]
                        starts = np.flatnonzero(uniq_mask)
                        g_keys = s_keys[starts]
                        g_bv = np.add.reduceat(vbv[order], starts)
                        g_sv = np.add.reduceat(vsv[order], starts)
                        g_ab = np.add.reduceat(vab[order], starts)
                        g_aa = np.add.reduceat(vaa[order], starts)
                        for k_val, bv_val, sv_val, ab_val, aa_val in zip(g_keys, g_bv, g_sv, g_ab, g_aa):
                            bi = int(k_val // b_span)
                            bk = int(k_val % b_span) + b_min
                            if bv_val + sv_val + ab_val + aa_val <= 0:
                                continue
                            bar_footprints.setdefault(bi, {})[bk] = [
                                float(bv_val),
                                float(sv_val),
                                float(ab_val),
                                float(aa_val),
                            ]
        except Exception:
            bar_footprints = {}

    # Build exact tick-aligned Footprint & Volume Profile
    vp_bins: dict[int, list[float]] = {}
    candles: list[dict[str, Any]] = []
    last_t = -1
    cvd_acc = 0.0
    eps = cluster_step * 1e-4
    for i in range(len(sub_ts)):
        t_sec = int(sub_ts[i])
        if t_sec <= last_t:
            continue
        last_t = t_sec
        bv = float(sub_buy[i])
        sv = float(sub_sell[i])
        vol_i = float(sub_v[i])
        if bv + sv <= 0.0 and vol_i > 0.0:
            bar_rng_i = max(float(sub_h[i]) - float(sub_l[i]), 1e-9)
            buy_frac_i = min(0.9, max(0.1, (float(sub_c[i]) - float(sub_l[i])) / bar_rng_i))
            bv = vol_i * buy_frac_i
            sv = vol_i * (1.0 - buy_frac_i)
        delta = bv - sv
        cvd_acc += delta
        ofi = float((sub_add_b[i] - sub_cxl_b[i]) - (sub_add_a[i] - sub_cxl_a[i]))

        bk_lo = int(np.floor((float(sub_l[i]) + eps) / cluster_step))
        bk_hi = max(bk_lo, int(np.floor((float(sub_h[i]) + eps) / cluster_step)))

        fp_map = bar_footprints.get(i)
        fp_cells: list[dict[str, float]] = []
        used_real_fp = False
        if fp_map:
            clamped_fp: dict[int, list[float]] = {}
            fp_trade_vol = 0.0
            for bk, vals in fp_map.items():
                if vals[0] + vals[1] + vals[2] + vals[3] <= 0:
                    continue
                cbk = max(bk_lo, min(bk_hi, bk))
                acc_c = clamped_fp.setdefault(cbk, [0.0, 0.0, 0.0, 0.0])
                acc_c[0] += vals[0]
                acc_c[1] += vals[1]
                acc_c[2] += vals[2]
                acc_c[3] += vals[3]
                fp_trade_vol += vals[0] + vals[1]
            if fp_trade_vol > 0.0 or (bv + sv <= 0.0):
                used_real_fp = True
                for bk in sorted(clamped_fp.keys()):
                    vals = clamped_fp[bk]
                    fp_cells.append({
                        "p": round(bk * cluster_step, 4),
                        "b": round(vals[0], 1),
                        "s": round(vals[1], 1),
                        "ab": round(vals[2], 1),
                        "aa": round(vals[3], 1),
                    })
                    acc = vp_bins.setdefault(bk, [0.0, 0.0, 0.0, 0.0])
                    acc[0] += vals[0]
                    acc[1] += vals[1]
                    acc[2] += vals[2]
                    acc[3] += vals[3]

        if not used_real_fp:
            # Distribute bar buy/sell across the FULL [low, high] using an adaptive tick-aligned step (never truncate bk_hi)
            bar_span = max(0.0, float(sub_h[i]) - float(sub_l[i]))
            fb_step = max(cluster_step, bar_span / 40.0)
            fb_mult = max(1, int(np.ceil(fb_step / cluster_step)))
            fb_bks = list(range(bk_lo, bk_hi + 1, fb_mult))
            if not fb_bks or fb_bks[-1] != bk_hi:
                fb_bks.append(bk_hi)
            mid_bk = (float(sub_o[i]) + float(sub_c[i])) / (2.0 * cluster_step)
            half_span_bk = max(1.0, (bk_hi - bk_lo) * 0.5)
            weights = [max(0.25, 1.0 - 0.75 * abs(bk - mid_bk) / half_span_bk) for bk in fb_bks]
            w_sum = sum(weights) or 1.0
            for idx_b, bk in enumerate(fb_bks):
                frac = weights[idx_b] / w_sum
                cb = bv * frac
                cs = sv * frac
                cab = float(sub_add_b[i]) * frac
                caa = float(sub_add_a[i]) * frac
                fp_cells.append({
                    "p": round(bk * cluster_step, 4),
                    "b": round(cb, 1),
                    "s": round(cs, 1),
                    "ab": round(cab, 1),
                    "aa": round(caa, 1),
                })
                acc = vp_bins.setdefault(bk, [0.0, 0.0, 0.0, 0.0])
                acc[0] += cb
                acc[1] += cs
                acc[2] += cab
                acc[3] += caa

        row: dict[str, Any] = {
            "time": t_sec,
            "open": round(float(sub_o[i]), 4),
            "high": round(float(sub_h[i]), 4),
            "low": round(float(sub_l[i]), 4),
            "close": round(float(sub_c[i]), 4),
            "volume": round(float(sub_v[i]), 4),
            "buy_vol": round(bv, 2),
            "sell_vol": round(sv, 2),
            "delta": round(delta, 2),
            "cvd": round(cvd_acc, 2),
            "ofi": round(ofi, 2),
            "add_bid": round(float(sub_add_b[i]), 1),
            "add_ask": round(float(sub_add_a[i]), 1),
        }
        if fp_cells:
            row["fp"] = fp_cells
        candles.append(row)

    # Sort Volume Profile & compute POC / VAH / VAL (70% value area)
    vp_list = [
        {
            "price": round(bk * cluster_step, 4),
            "buy": round(vals[0], 1),
            "sell": round(vals[1], 1),
            "total": round(vals[0] + vals[1], 1),
            "add_bid": round(vals[2], 1),
            "add_ask": round(vals[3], 1),
        }
        for bk, vals in sorted(vp_bins.items())
        if (vals[0] + vals[1]) > 0
    ]
    poc_price = None
    vah_price = None
    val_price = None
    if vp_list:
        poc_idx = max(range(len(vp_list)), key=lambda k: vp_list[k]["total"])
        poc_price = vp_list[poc_idx]["price"]
        tot_vol = sum(x["total"] for x in vp_list)
        target_va = tot_vol * 0.70
        lo_i = hi_i = poc_idx
        acc_v = vp_list[poc_idx]["total"]
        while acc_v < target_va and (lo_i > 0 or hi_i < len(vp_list) - 1):
            v_lo = vp_list[lo_i - 1]["total"] if lo_i > 0 else -1.0
            v_hi = vp_list[hi_i + 1]["total"] if hi_i < len(vp_list) - 1 else -1.0
            if v_hi >= v_lo and hi_i < len(vp_list) - 1:
                hi_i += 1
                acc_v += v_hi
            elif lo_i > 0:
                lo_i -= 1
                acc_v += v_lo
            else:
                break
        val_price = vp_list[lo_i]["price"]
        vah_price = vp_list[hi_i]["price"]

    return {
        "symbol": strat["symbol"],
        "timeframe": target_tf,
        "entry_unix": int(ts_ns[e_idx] // 1_000_000_000),
        "exit_unix": int(ts_ns[x_idx] // 1_000_000_000),
        "has_mbo": has_mbo,
        "cluster_step": round(float(cluster_step), 4),
        "candles": candles,
        "volume_profile": {
            "poc": poc_price,
            "vah": vah_price,
            "val": val_price,
            "bins": vp_list,
        },
    }


@app.patch("/api/runs/{run_id}/trades/{trade_index}/annotations")
def patch_trade_annotations(
    run_id: str,
    trade_index: int,
    payload: dict[str, Any],
) -> dict[str, Any]:
    user_note = payload.get("user_note")
    overlays = payload.get("overlays")
    if user_note is not None and not isinstance(user_note, str):
        raise HTTPException(status_code=400, detail="user_note 必须为字符串")
    if overlays is not None and not isinstance(overlays, list):
        raise HTTPException(status_code=400, detail="overlays 必须为数组")
    updated = database.update_trade_annotations(
        run_id=run_id,
        trade_index=trade_index,
        user_note=user_note,
        overlays=overlays,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="回测记录或交易序号不存在")
    return {"trade": updated}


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


# ---------------------------------------------------------------------------
# Research Experience Memory Cards (Phase 3)
# ---------------------------------------------------------------------------
@app.get("/api/memory/cards")
def get_experience_cards(
    symbol: str | None = None,
    outcome: str | None = None,
    query: str | None = None,
) -> list[dict[str, Any]]:
    from . import memory

    if query and query.strip():
        res = memory.retrieve_similar_cards(query_text=query, symbol=symbol, top_k_win=10, top_k_loss=10)
        combined = res["winning"] + res["pitfalls"]
        combined.sort(key=lambda c: float(c.get("similarity") or 0.0), reverse=True)
        return combined
    return database.list_experience_cards(symbol=symbol, outcome=outcome)


@app.post("/api/memory/cards")
def create_experience_card_api(payload: dict[str, Any]) -> dict[str, Any]:
    from . import memory

    symbol = str(payload.get("symbol", "ES")).upper()
    timeframe = str(payload.get("timeframe", "1h"))
    outcome = str(payload.get("outcome", "regime_dependent"))
    regime_tags = list(payload.get("regime_tags") or [])
    title = str(payload.get("title", "")).strip()
    summary = str(payload.get("summary", "")).strip()
    lesson = str(payload.get("lesson", "")).strip()
    if not title or not lesson:
        raise HTTPException(status_code=400, detail="title 和 lesson 不能为空")

    tokens = memory.build_card_tokens(
        symbol=symbol,
        timeframe=timeframe,
        outcome=outcome,
        regime_tags=regime_tags,
        title=title,
        summary=summary,
        lesson=lesson,
    )
    return database.create_experience_card(
        {
            "strategy_id": payload.get("strategy_id"),
            "symbol": symbol,
            "timeframe": timeframe,
            "outcome": outcome,
            "regime_tags": regime_tags,
            "title": title,
            "summary": summary,
            "lesson": lesson,
            "metrics": payload.get("metrics") or {},
            "tokens": tokens,
        }
    )


@app.post("/api/strategies/{strategy_id}/extract-card")
def extract_experience_card_api(strategy_id: str) -> dict[str, Any]:
    from . import memory

    strategy = database.get_strategy(strategy_id)
    if not strategy:
        raise HTTPException(status_code=404, detail="策略不存在")
    runs = database.list_backtest_runs(strategy_id)
    try:
        return memory.extract_experience_card_from_strategy(strategy, runs)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/memory/cards/{card_id}")
def delete_experience_card_api(card_id: str) -> dict[str, Any]:
    if not database.delete_experience_card(card_id):
        raise HTTPException(status_code=404, detail="经验卡不存在")
    return {"status": "ok", "deleted": card_id}


# ---- AI Bar-by-Bar Self-Evolving Episode Backtest Endpoints ----

_EPISODE_TASKS: dict[str, dict[str, Any]] = {}


@app.get("/api/episodes")
def list_episodes_api(symbol: str | None = None, limit: int = 500) -> dict[str, Any]:
    items = database.list_ai_episodes(symbol=symbol, limit=limit)
    summary = database.get_ai_episode_summary(symbol=symbol)
    return {
        "episodes": items,
        "summary": summary,
    }


@app.post("/api/episodes/run")
def run_episodes_api(payload: dict[str, Any]) -> dict[str, Any]:
    import threading
    from . import episode_engine

    symbol = str(payload.get("symbol", "NQ")).upper()
    timeframe = str(payload.get("timeframe", "5m"))
    htf_timeframe = payload.get("htf_timeframe") or None
    count = max(1, min(20, int(payload.get("count", 3))))
    mode = "llm" if str(payload.get("mode", "rule")).lower() == "llm" else "rule"
    use_cards = bool(payload.get("use_cards", True))
    start_date = payload.get("start_date") or None
    raw_max_bars = payload.get("max_bars")
    if raw_max_bars in (None, "", 0, "0"):
        max_bars = None
    else:
        parsed_mb = int(raw_max_bars)
        max_bars = max(20, parsed_mb) if parsed_mb > 0 else None

    raw_max_workers = payload.get("max_workers")
    max_workers = max(1, min(16, int(raw_max_workers))) if raw_max_workers not in (None, "", 0, "0") else None

    task_id = f"eptask_{uuid.uuid4().hex[:10]}"
    _EPISODE_TASKS[task_id] = {
        "task_id": task_id,
        "status": "running",
        "progress": 2,
        "stage": "初始化 AI 逐棒回测引擎...",
        "completed": [],
        "error": None,
    }

    def _worker() -> None:
        try:
            def _cb(pct: int, msg: str, done_list: list[dict[str, Any]]) -> None:
                _EPISODE_TASKS[task_id]["progress"] = pct
                _EPISODE_TASKS[task_id]["stage"] = msg
                _EPISODE_TASKS[task_id]["completed"] = list(done_list)

            done = episode_engine.run_episode_batch(
                symbol=symbol,
                timeframe=timeframe,
                htf_timeframe=htf_timeframe,
                count=count,
                mode=mode,
                use_cards=use_cards,
                start_date=start_date,
                max_bars=max_bars,
                max_workers=max_workers,
                progress_cb=_cb,
            )
            _EPISODE_TASKS[task_id]["status"] = "done"
            _EPISODE_TASKS[task_id]["progress"] = 100
            _EPISODE_TASKS[task_id]["completed"] = done
        except Exception as exc:
            _EPISODE_TASKS[task_id]["status"] = "error"
            _EPISODE_TASKS[task_id]["error"] = str(exc)

    threading.Thread(target=_worker, daemon=True).start()
    return _EPISODE_TASKS[task_id]


@app.get("/api/episodes/tasks/{task_id}")
def get_episode_task_api(task_id: str) -> dict[str, Any]:
    t = _EPISODE_TASKS.get(task_id)
    if not t:
        raise HTTPException(status_code=404, detail="任务不存在")
    return t


@app.get("/api/episodes/{episode_id}")
def get_episode_api(episode_id: str) -> dict[str, Any]:
    ep = database.get_ai_episode(episode_id)
    if not ep:
        raise HTTPException(status_code=404, detail="回测局不存在")
    return ep


@app.delete("/api/episodes/{episode_id}")
def delete_episode_api(episode_id: str) -> dict[str, Any]:
    if not database.delete_ai_episode(episode_id):
        raise HTTPException(status_code=404, detail="回测局不存在")
    return {"status": "ok", "deleted": episode_id}


# ---- First-Hitting-Time Prop Firm Dual-Barrier Monte Carlo Simulator ----

@app.post("/api/prop/simulate")
def simulate_prop_api(payload: dict[str, Any]) -> dict[str, Any]:
    from . import quant_validation

    strategy_ids = payload.get("strategy_ids") or []
    if not isinstance(strategy_ids, list) or not strategy_ids:
        raise HTTPException(status_code=400, detail="请至少选择一个已完成回测的策略")

    scales_in = payload.get("scales") or {}
    daily_pnls: dict[str, dict[str, float]] = {}
    scales_by_name: dict[str, float] = {}

    for sid in strategy_ids:
        strat = database.get_strategy(str(sid))
        if not strat:
            continue
        runs = database.list_backtest_runs(str(sid))
        succ = next((r for r in runs if r.get("status") == "success"), None)
        if not succ:
            continue
        full_run = database.get_backtest_run(succ["id"])
        if not full_run:
            continue
        m = full_run.get("metrics") or {}
        dp = m.get("daily_pnl")
        if not isinstance(dp, dict) or len(dp) < 5:
            # Fallback: reconstruct daily PnL from stored trades
            dp = {}
            for tr in full_run.get("trades") or []:
                day_k = str(tr.get("exit_time") or tr.get("entry_time") or "")[:10]
                if len(day_k) == 10:
                    dp[day_k] = round(dp.get(day_k, 0.0) + float(tr.get("net_pnl", 0.0)), 2)
        if dp:
            base_nm = str(strat["name"])
            nm = base_nm if base_nm not in daily_pnls else f"{base_nm} ({str(sid)[:6]})"
            daily_pnls[nm] = {str(k): float(v) for k, v in dp.items()}
            scales_by_name[nm] = float(scales_in.get(str(sid), scales_in.get(base_nm, 1.0)))

    if not daily_pnls:
        raise HTTPException(status_code=400, detail="所选策略暂无可用的成功回测日收益数据")

    try:
        return quant_validation.simulate_prop_firm_monte_carlo(
            strategy_daily_pnls=daily_pnls,
            scales=scales_by_name,
            account_size=float(payload.get("account_size", 50000.0)),
            profit_target=float(payload.get("profit_target", 3000.0)),
            max_drawdown=float(payload.get("max_drawdown", 2000.0)),
            drawdown_type=str(payload.get("drawdown_type", "trailing")),
            lock_trailing_at_initial=bool(payload.get("lock_trailing_at_initial", True)),
            daily_loss_limit=(
                float(payload["daily_loss_limit"])
                if payload.get("daily_loss_limit") not in (None, "", 0, "0")
                else None
            ),
            max_days=int(payload.get("max_days", 20)),
            n_sims=int(payload.get("n_sims", 10000)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
