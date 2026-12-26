from __future__ import annotations

import argparse
import math
from typing import Any, Literal

try:
    from mcp.server.mcpserver import MCPServer as _MCPServer
except ImportError:
    from mcp.server.fastmcp import FastMCP as _MCPServer  # type: ignore

from . import agent, backtest_engine, data_loader, database

mcp = _MCPServer(
    "edge-finder",
    instructions=(
        "EdgeFinder quantitative strategy research & high-speed backtesting MCP server. "
        "Supports CME Futures (ES/NQ/GC), VIX (CBOE Volatility Index), and Crypto (BTCUSDT/ETHUSDT), "
        "automatic finer-to-coarser timeframe aggregation, 3-step IS/OOS/FULL validation, "
        "200x-faster NumPy vectorized backtesting via `generate_signals(df)` (with built-in zero-lookahead "
        "cross-instrument helpers `align_symbol(df, 'VIX')` / `load_symbol('VIX')`, full Level 2 orderbook "
        "depth execution + C-speed `compute_l2_features(df, levels=10)`, AND Level 3 MBO order-flow "
        "streaming compilation + C-speed `compute_mbo_features(df)` returning mbo_ofi/mbo_delta/mbo_cvd/mbo_cancel_ratio), "
        "per-trade review notes & TradingView chart overlays (strategies may emit `df.attrs['trade_annotations'][signal_bar]` "
        "with `note` and `overlays` of type `level` [anchored horizontal ray], `zone` [shaded box + dashed mid_price], "
        "and `text` [bar callout], or post-process any trade via `update_trade_annotations` / inspect schema via "
        "`get_trade_annotations_schema`), plus Backtrader `bt.Strategy` compatibility."
    ),
)


def _compute_quick_verdict(run: dict[str, Any]) -> dict[str, Any]:
    if run.get("status") != "success":
        return {"verdict": "error", "error_message": run.get("error_message")}
    trades = run.get("trades") or []
    pnls = [float(t["net_pnl"]) for t in trades]
    n = len(pnls)
    mean_pnl = sum(pnls) / n if n > 0 else 0.0
    var = sum((x - mean_pnl) ** 2 for x in pnls) / (n - 1) if n > 1 else 0.0
    std = math.sqrt(var)
    t_stat = (mean_pnl / (std / math.sqrt(n))) if (n > 1 and std > 0) else 0.0
    trades_needed = (
        max(20, min(999, math.ceil(((1.96 * std) / mean_pnl) ** 2)))
        if (mean_pnl > 0 and std > 0)
        else max(100, n + 50)
    )
    verdict = (
        "edge_proven"
        if (n >= 15 and t_stat >= 1.96)
        else "promising_need_more_samples"
        if (n >= 5 and mean_pnl > 0)
        else "negative_or_no_edge"
        if n >= 5
        else "insufficient_samples"
    )
    return {
        "verdict": verdict,
        "t_stat": round(t_stat, 2),
        "trades_needed_95pct": trades_needed,
        "mean_trade_pnl": round(mean_pnl, 2),
    }


def _compact_run(run: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": run["id"],
        "version": run["version"],
        "status": run["status"],
        "notes": run.get("notes", ""),
        "error_message": run.get("error_message"),
        "metrics": run.get("metrics", {}),
        "statistical_verdict": _compute_quick_verdict(run),
        "monthly_returns": run.get("monthly_returns", []),
        "recent_trades": (run.get("trades") or [])[-10:],
        "created_at": run.get("created_at"),
    }


@mcp.tool()
def list_datasets() -> dict[str, Any]:
    """List all local market datasets (CSV/Parquet) with bar counts, date ranges, and gap diagnostics, plus known instruments."""
    database.init_db()
    return {
        "known_instruments": list(data_loader.KNOWN_INSTRUMENTS.values()),
        "datasets": data_loader.list_datasets(),
    }


@mcp.tool()
async def sync_binance_data(
    symbol: str,
    timeframe: str = "1h",
    limit: int = 1000,
) -> dict[str, Any]:
    """Fetch public OHLCV klines from Binance REST API (e.g. BTCUSDT, ETHUSDT; 1s/1m/5m/15m/30m/1h/4h/1d) and save locally."""
    database.init_db()
    return await data_loader.sync_binance_klines(symbol=symbol, timeframe=timeframe, limit=limit)


@mcp.tool()
def list_strategies() -> list[dict[str, Any]]:
    """List all strategies in EdgeFinder along with their latest backtest metrics."""
    database.init_db()
    strats = database.list_strategies()
    out: list[dict[str, Any]] = []
    for s in strats:
        latest = s.get("latest_run")
        out.append({
            "id": s["id"],
            "name": s["name"],
            "description": s["description"],
            "symbol": s["symbol"],
            "market_type": s["market_type"],
            "timeframe": s["timeframe"],
            "initial_capital": s["initial_capital"],
            "updated_at": s["updated_at"],
            "latest_run": (
                {
                    "id": latest["id"],
                    "version": latest["version"],
                    "status": latest["status"],
                    "metrics": latest["metrics"],
                }
                if latest
                else None
            ),
        })
    return out


@mcp.tool()
def get_strategy(strategy_id: str) -> dict[str, Any]:
    """Get full details for a strategy: parameters, current code, recent messages, and backtest run summaries."""
    database.init_db()
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise ValueError(f"Strategy not found: {strategy_id}")
    runs = database.list_backtest_runs(strategy_id)
    messages = database.list_messages(strategy_id)
    return {
        "strategy": strat,
        "runs": [_compact_run(r) for r in runs[:15]],
        "recent_messages": messages[-10:],
    }


@mcp.tool()
def create_strategy(
    name: str,
    symbol: str,
    timeframe: str = "1h",
    market_type: Literal["futures", "crypto"] | None = None,
    description: str = "",
    initial_capital: float = 100000.0,
    position_size: float | None = None,
    commission: float | None = None,
    slippage: float | None = None,
    point_value: float | None = None,
    code: str = "",
) -> dict[str, Any]:
    """Create a new trading strategy in EdgeFinder. Returns the created strategy record including its ID."""
    database.init_db()
    payload: dict[str, Any] = {
        "name": name,
        "symbol": symbol.upper(),
        "timeframe": timeframe,
        "description": description,
        "initial_capital": initial_capital,
        "current_code": code,
    }
    if market_type is not None:
        payload["market_type"] = market_type
    if position_size is not None:
        payload["position_size"] = position_size
    if commission is not None:
        payload["commission"] = commission
    if slippage is not None:
        payload["slippage"] = slippage
    if point_value is not None:
        payload["point_value"] = point_value

    strat = database.create_strategy(payload)
    return strat


@mcp.tool()
def delete_strategy(strategy_id: str) -> dict[str, Any]:
    """Delete a strategy and all of its backtest runs and chat messages."""
    database.init_db()
    deleted = database.delete_strategy(strategy_id)
    if not deleted:
        raise ValueError(f"Strategy not found: {strategy_id}")
    return {"status": "deleted", "strategy_id": strategy_id}


@mcp.tool()
def run_backtest(
    strategy_id: str,
    code: str | None = None,
    split_mode: Literal["is", "oos", "full"] = "is",
    is_ratio: float = 0.7,
    notes: str = "",
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict[str, Any]:
    """Execute a backtest for a strategy and persist the run to EdgeFinder's database.

    - Prefer defining `def generate_signals(df):` returning {-1, 0, 1} (or signed contract sizes like ±2, ±1.4) for 200x-faster NumPy vectorized execution (~0.5s on 3.8M bars).
    - Recommended: attach per-trade judgment notes and TradingView chart overlays via `df.attrs["trade_annotations"][signal_bar] = {"note": str, "overlays": [...]}` (or return `{"signal": sig, "trade_annotations": ...}`) so users can visually verify key levels (`level`), shaded Value Area / demand zones (`zone`), and trigger callouts (`text`) in the trade replay chart. Call `get_trade_annotations_schema()` for exact field formats.
    - Also supports legacy `class UserStrategy(bt.Strategy):` (Backtrader Turbo).
    - `split_mode`: 'is' (Step 1 In-Sample), 'oos' (Step 2 Out-of-Sample), or 'full' (Step 3 Full 100% dataset).
    """
    database.init_db()
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise ValueError(f"Strategy not found: {strategy_id}")
    final_code = code if code is not None else strat.get("current_code", "")
    if not final_code.strip():
        raise ValueError("Strategy code is empty. Provide `code` or set strategy code first.")

    try:
        result = backtest_engine.run_backtest(
            strat,
            final_code,
            start_date=start_date,
            end_date=end_date,
            split_mode=split_mode,
            is_ratio=is_ratio,
        )
    except Exception as exc:
        result = {"status": "error", "error_message": str(exc)}

    default_note = (
        f"MCP Step 2 · OOS ({int(round((1 - is_ratio) * 100))}%)"
        if split_mode == "oos"
        else f"MCP Step 1 · IS ({int(round(is_ratio * 100))}%)"
        if split_mode == "is"
        else "MCP Step 3 · FULL (100%)"
    )
    run = database.save_backtest_run(
        strategy_id=strategy_id,
        status=result["status"],
        code=final_code,
        notes=notes or default_note,
        error_message=result.get("error_message"),
        metrics=result.get("metrics"),
        equity_curve=result.get("equity_curve"),
        drawdown_curve=result.get("drawdown_curve"),
        trades=result.get("trades"),
        monthly_returns=result.get("monthly_returns"),
    )
    return _compact_run(run)


@mcp.tool()
def run_three_step_validation(
    strategy_id: str,
    code: str | None = None,
    is_ratio: float = 0.7,
) -> dict[str, Any]:
    """Run the full 3-step quantitative validation pipeline (Step 1 IS -> Step 2 OOS -> Step 3 FULL) in one call and return a structured generalization report."""
    is_run = run_backtest(strategy_id=strategy_id, code=code, split_mode="is", is_ratio=is_ratio)
    oos_run = run_backtest(strategy_id=strategy_id, code=code, split_mode="oos", is_ratio=is_ratio)
    full_run = run_backtest(strategy_id=strategy_id, code=code, split_mode="full", is_ratio=is_ratio)

    is_m = is_run.get("metrics", {})
    oos_m = oos_run.get("metrics", {})
    oos_ret = oos_m.get("total_return_pct", 0.0)
    oos_sr = oos_m.get("sharpe_ratio", 0.0)
    generalization = (
        "PASS_ROBUST"
        if (oos_run["status"] == "success" and oos_ret > 0 and oos_sr >= 0.8)
        else "PASS_WEAK"
        if (oos_run["status"] == "success" and oos_ret > 0)
        else "FAIL_OVERFIT_OR_ERROR"
    )

    return {
        "strategy_id": strategy_id,
        "is_ratio": is_ratio,
        "generalization_verdict": generalization,
        "summary": {
            "is_return_pct": is_m.get("total_return_pct"),
            "is_sharpe": is_m.get("sharpe_ratio"),
            "oos_return_pct": oos_m.get("total_return_pct"),
            "oos_sharpe": oos_m.get("sharpe_ratio"),
            "full_return_pct": full_run.get("metrics", {}).get("total_return_pct"),
            "full_sharpe": full_run.get("metrics", {}).get("sharpe_ratio"),
        },
        "step1_is": is_run,
        "step2_oos": oos_run,
        "step3_full": full_run,
    }


@mcp.tool()
def compare_strategies() -> list[dict[str, Any]]:
    """Compare the latest successful backtest metrics across all strategies."""
    database.init_db()
    items = database.list_comparison_data()
    return [
        {
            "id": it["strategy"]["id"],
            "name": it["strategy"]["name"],
            "symbol": it["strategy"]["symbol"],
            "timeframe": it["strategy"]["timeframe"],
            "latest_metrics": (it["latest_success_run"] or {}).get("metrics", {}),
        }
        for it in items
    ]


@mcp.tool()
async def chat_with_agent(
    strategy_id: str,
    message: str,
    auto_backtest: bool = True,
    split_mode: Literal["is", "oos", "full"] = "is",
    is_ratio: float = 0.7,
) -> dict[str, Any]:
    """Send a natural-language strategy request to EdgeFinder's AI Agent, optionally auto-running the generated code."""
    database.init_db()
    strat = database.get_strategy(strategy_id)
    if not strat:
        raise ValueError(f"Strategy not found: {strategy_id}")

    history = database.list_messages(strategy_id)
    runs = database.list_backtest_runs(strategy_id)
    latest_metrics = runs[0]["metrics"] if runs and runs[0]["status"] == "success" else None
    llm_cfg = database.get_llm_settings()

    database.add_message(strategy_id, "user", message)
    reply_text, code, used_demo = await agent.generate_strategy_response(
        strategy=strat,
        history=history,
        user_message=message,
        llm_cfg=llm_cfg,
        latest_metrics=latest_metrics,
    )

    run_record: dict[str, Any] | None = None
    if code and auto_backtest:
        run_record = run_backtest(
            strategy_id=strategy_id,
            code=code,
            split_mode=split_mode,
            is_ratio=is_ratio,
            notes=f"MCP Agent ({split_mode.upper()}): {message[:40]}",
        )

    database.add_message(
        strategy_id=strategy_id,
        role="assistant",
        content=reply_text,
        code_snapshot=code,
        backtest_run_id=run_record["id"] if run_record else None,
    )

    return {
        "reply": reply_text,
        "extracted_code": code,
        "demo_mode": used_demo,
        "backtest_run": run_record,
    }


@mcp.tool()
def search_experience_cards(
    query: str,
    symbol: str | None = None,
    timeframe: str | None = None,
    top_k_win: int = 3,
    top_k_loss: int = 3,
) -> dict[str, Any]:
    """Retrieve similar historical winning (edge_proven) and pitfall research experience cards."""
    from . import memory

    return memory.retrieve_similar_cards(
        query_text=query,
        symbol=symbol,
        timeframe=timeframe,
        top_k_win=top_k_win,
        top_k_loss=top_k_loss,
    )


@mcp.tool()
def save_experience_card(
    strategy_id: str | None = None,
    symbol: str = "ES",
    timeframe: str = "1h",
    outcome: Literal["edge_proven", "overfit_trap", "slippage_killed", "regime_dependent"] = "regime_dependent",
    title: str = "",
    summary: str = "",
    lesson: str = "",
    regime_tags: list[str] | None = None,
) -> dict[str, Any]:
    """Save a research experience card (or auto-extract one if only strategy_id is supplied)."""
    from . import memory

    if strategy_id and not title and not lesson:
        strategy = database.get_strategy(strategy_id)
        if not strategy:
            return {"error": f"Strategy not found: {strategy_id}"}
        runs = database.list_backtest_runs(strategy_id)
        return memory.extract_experience_card_from_strategy(strategy, runs)

    tags = regime_tags or []
    tokens = memory.build_card_tokens(symbol, timeframe, outcome, tags, title, summary, lesson)
    return database.create_experience_card(
        {
            "strategy_id": strategy_id,
            "symbol": symbol,
            "timeframe": timeframe,
            "outcome": outcome,
            "regime_tags": tags,
            "title": title or f"{symbol} {timeframe} 研发经验",
            "summary": summary,
            "lesson": lesson,
            "tokens": tokens,
        }
    )


@mcp.tool()
def get_trade_annotations_schema() -> dict[str, Any]:
    """Return the exact schema and Python snippet for emitting per-trade notes & TradingView chart overlays (level rays, shaded zones, text markers) from `generate_signals(df)` or via `update_trade_annotations`."""
    return {
        "how_to_emit_in_strategy": (
            "Inside `generate_signals(df)`, populate `df.attrs['trade_annotations'] = {signal_bar_idx: {'note': '...', 'overlays': [...]}}` "
            "(keyed by the signal bar `t`, automatically aligned to the 1-bar-shifted entry fill at `t+1`), "
            "or return `{'signal': sig, 'trade_annotations': annotations}`."
        ),
        "overlay_types": {
            "level": {
                "type": "level",
                "price": 21450.5,
                "label": "IVB VAH",
                "color": "#38bdf8",
                "style": "solid | dashed | dotted",
                "start_time": "2026-03-10 14:30:00 (optional; if set, draws an anchored horizontal ray with dot + right-side label & price pill)",
                "source": "strategy | user",
            },
            "zone": {
                "type": "zone",
                "price_low": 21380.0,
                "price_high": 21420.0,
                "mid_price": "21400.0 (optional; draws dashed midline such as POC / 50%)",
                "label": "Prev RTH VA",
                "color": "#22c55e",
                "start_time": "2026-03-10 13:30:00 (optional)",
                "end_time": "2026-03-10 16:00:00 (optional; defaults to right edge)",
                "source": "strategy | user",
            },
            "text": {
                "type": "text",
                "time": "2026-03-10 14:35:00",
                "text": "2-bar Absorption",
                "color": "#f59e0b",
                "position": "belowBar | aboveBar",
                "source": "strategy | user",
            },
        },
        "post_trade_api": "PATCH /api/runs/{run_id}/trades/{trade_index}/annotations (or MCP tool `update_trade_annotations`)",
    }


@mcp.tool()
def update_trade_annotations(
    run_id: str,
    trade_index: int,
    user_note: str | None = None,
    overlays: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Attach or update post-trade review notes (`user_note`) and TradingView chart overlays (`overlays`: level rays, shaded zones, text markers) for a specific trade in a saved backtest run."""
    database.init_db()
    updated = database.update_trade_annotations(
        run_id=run_id,
        trade_index=trade_index,
        user_note=user_note,
        overlays=overlays,
    )
    if updated is None:
        raise ValueError(f"Backtest run or trade index not found: run_id={run_id}, trade_index={trade_index}")
    return {"run_id": run_id, "trade_index": trade_index, "trade": updated}


def main() -> None:
    parser = argparse.ArgumentParser(description="EdgeFinder MCP Server")
    parser.add_argument(
        "--transport",
        choices=["stdio", "streamable-http", "sse"],
        default="stdio",
        help="MCP transport protocol (default: stdio)",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host for HTTP/SSE transport")
    parser.add_argument("--port", type=int, default=8001, help="Bind port for HTTP/SSE transport")
    args = parser.parse_args()

    database.init_db()
    if args.transport == "stdio":
        mcp.run(transport="stdio")
    else:
        if hasattr(mcp, "settings"):
            mcp.settings.host = args.host
            mcp.settings.port = args.port
            mcp.run(transport=args.transport)
        else:
            mcp.run(transport=args.transport, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
