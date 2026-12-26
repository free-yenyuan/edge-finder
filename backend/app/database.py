from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DB_PATH = Path(__file__).resolve().parent.parent / "edge_finder.db"

DEFAULT_SPECS: dict[str, dict[str, Any]] = {
    "ES": {"market_type": "futures", "point_value": 50.0, "commission": 2.5, "slippage": 0.25, "position_size": 1.0},
    "NQ": {"market_type": "futures", "point_value": 20.0, "commission": 2.5, "slippage": 0.50, "position_size": 1.0},
    "GC": {"market_type": "futures", "point_value": 100.0, "commission": 2.5, "slippage": 0.10, "position_size": 1.0},
    "VIX": {"market_type": "futures", "point_value": 1000.0, "commission": 2.25, "slippage": 0.05, "position_size": 1.0},
    "BTCUSDT": {"market_type": "crypto", "point_value": 1.0, "commission": 0.0004, "slippage": 0.0002, "position_size": 0.95},
    "ETHUSDT": {"market_type": "crypto", "point_value": 1.0, "commission": 0.0004, "slippage": 0.0002, "position_size": 0.95},
    "SOLUSDT": {"market_type": "crypto", "point_value": 1.0, "commission": 0.0004, "slippage": 0.0002, "position_size": 0.95},
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS strategies (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                symbol TEXT NOT NULL DEFAULT 'ES',
                market_type TEXT NOT NULL DEFAULT 'futures',
                timeframe TEXT NOT NULL DEFAULT '1h',
                initial_capital REAL NOT NULL DEFAULT 100000.0,
                commission REAL NOT NULL DEFAULT 2.5,
                slippage REAL NOT NULL DEFAULT 0.25,
                point_value REAL NOT NULL DEFAULT 50.0,
                position_size REAL NOT NULL DEFAULT 1.0,
                current_code TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                strategy_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                code_snapshot TEXT,
                backtest_run_id TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (strategy_id) REFERENCES strategies(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS backtest_runs (
                id TEXT PRIMARY KEY,
                strategy_id TEXT NOT NULL,
                version INTEGER NOT NULL,
                status TEXT NOT NULL,
                error_message TEXT,
                notes TEXT NOT NULL DEFAULT '',
                code TEXT NOT NULL,
                metrics_json TEXT NOT NULL DEFAULT '{}',
                equity_curve_json TEXT NOT NULL DEFAULT '[]',
                drawdown_curve_json TEXT NOT NULL DEFAULT '[]',
                trades_json TEXT NOT NULL DEFAULT '[]',
                monthly_returns_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                FOREIGN KEY (strategy_id) REFERENCES strategies(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS experience_cards (
                id TEXT PRIMARY KEY,
                strategy_id TEXT,
                symbol TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                outcome TEXT NOT NULL,
                regime_tags_json TEXT NOT NULL DEFAULT '[]',
                title TEXT NOT NULL,
                summary TEXT NOT NULL,
                lesson TEXT NOT NULL,
                metrics_json TEXT NOT NULL DEFAULT '{}',
                tokens_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );
            """
        )
        conn.commit()
    finally:
        conn.close()


def get_setting(key: str, default: str = "") -> str:
    conn = get_conn()
    try:
        row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default
    finally:
        conn.close()


def set_setting(key: str, value: str) -> None:
    conn = get_conn()
    try:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
        conn.commit()
    finally:
        conn.close()


def get_llm_settings() -> dict[str, Any]:
    raw = get_setting("llm_config", "")
    if not raw:
        return {
            "api_key": "",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-4o-mini",
            "temperature": 0.2,
            "has_api_key": False,
        }
    data = json.loads(raw)
    data["has_api_key"] = bool(data.get("api_key"))
    return data


def save_llm_settings(api_key: str | None, base_url: str, model: str, temperature: float) -> dict[str, Any]:
    existing = get_llm_settings()
    final_key = existing.get("api_key", "") if api_key is None else api_key.strip()
    payload = {
        "api_key": final_key,
        "base_url": base_url.strip().rstrip("/"),
        "model": model.strip(),
        "temperature": temperature,
    }
    set_setting("llm_config", json.dumps(payload))
    return {**payload, "has_api_key": bool(final_key)}


def list_strategies() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM strategies ORDER BY updated_at DESC").fetchall()
        result: list[dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            latest = conn.execute(
                """
                SELECT id, version, status, metrics_json, equity_curve_json, created_at
                FROM backtest_runs
                WHERE strategy_id = ?
                ORDER BY version DESC LIMIT 1
                """,
                (item["id"],),
            ).fetchone()
            if latest:
                sparkline: list[float] = []
                try:
                    curve = json.loads(latest["equity_curve_json"] or "[]")
                    if curve:
                        step = max(1, len(curve) // 36)
                        sampled = curve[::step]
                        if sampled[-1] != curve[-1]:
                            sampled.append(curve[-1])
                        sparkline = [float(p["equity"]) for p in sampled if "equity" in p]
                except Exception:
                    sparkline = []
                item["latest_run"] = {
                    "id": latest["id"],
                    "version": latest["version"],
                    "status": latest["status"],
                    "metrics": json.loads(latest["metrics_json"]),
                    "sparkline": sparkline,
                    "created_at": latest["created_at"],
                }
            else:
                item["latest_run"] = None
            result.append(item)
        return result
    finally:
        conn.close()


def get_strategy(strategy_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM strategies WHERE id = ?", (strategy_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def create_strategy(data: dict[str, Any]) -> dict[str, Any]:
    symbol = data["symbol"].upper()
    spec = DEFAULT_SPECS.get(symbol, DEFAULT_SPECS["ES"] if data.get("market_type") == "futures" else DEFAULT_SPECS["BTCUSDT"])
    strategy_id = str(uuid.uuid4())[:12]
    ts = now_iso()
    record = {
        "id": strategy_id,
        "name": data["name"],
        "description": data.get("description", ""),
        "symbol": symbol,
        "market_type": data.get("market_type") or spec["market_type"],
        "timeframe": data.get("timeframe", "1h"),
        "initial_capital": float(data.get("initial_capital", 100000.0)),
        "commission": float(data["commission"]) if data.get("commission") is not None else float(spec["commission"]),
        "slippage": float(data["slippage"]) if data.get("slippage") is not None else float(spec["slippage"]),
        "point_value": float(data["point_value"]) if data.get("point_value") is not None else float(spec["point_value"]),
        "position_size": float(data.get("position_size", spec["position_size"])),
        "current_code": data.get("current_code", ""),
        "created_at": ts,
        "updated_at": ts,
    }
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO strategies (
                id, name, description, symbol, market_type, timeframe,
                initial_capital, commission, slippage, point_value,
                position_size, current_code, created_at, updated_at
            ) VALUES (
                :id, :name, :description, :symbol, :market_type, :timeframe,
                :initial_capital, :commission, :slippage, :point_value,
                :position_size, :current_code, :created_at, :updated_at
            )
            """,
            record,
        )
        conn.commit()
    finally:
        conn.close()
    return record


def update_strategy(strategy_id: str, updates: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {
        "name",
        "description",
        "symbol",
        "market_type",
        "timeframe",
        "initial_capital",
        "commission",
        "slippage",
        "point_value",
        "position_size",
        "current_code",
    }
    filtered = {k: v for k, v in updates.items() if k in allowed and v is not None}
    if not filtered:
        return get_strategy(strategy_id)
    filtered["updated_at"] = now_iso()
    sets = ", ".join(f"{k} = :{k}" for k in filtered)
    filtered["id"] = strategy_id
    conn = get_conn()
    try:
        conn.execute(f"UPDATE strategies SET {sets} WHERE id = :id", filtered)
        conn.commit()
    finally:
        conn.close()
    return get_strategy(strategy_id)


def delete_strategy(strategy_id: str) -> bool:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM strategies WHERE id = ?", (strategy_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def list_messages(strategy_id: str) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM messages WHERE strategy_id = ? ORDER BY created_at ASC",
            (strategy_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def add_message(
    strategy_id: str,
    role: str,
    content: str,
    code_snapshot: str | None = None,
    backtest_run_id: str | None = None,
) -> dict[str, Any]:
    msg = {
        "id": str(uuid.uuid4())[:12],
        "strategy_id": strategy_id,
        "role": role,
        "content": content,
        "code_snapshot": code_snapshot,
        "backtest_run_id": backtest_run_id,
        "created_at": now_iso(),
    }
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO messages (id, strategy_id, role, content, code_snapshot, backtest_run_id, created_at)
            VALUES (:id, :strategy_id, :role, :content, :code_snapshot, :backtest_run_id, :created_at)
            """,
            msg,
        )
        conn.execute("UPDATE strategies SET updated_at = ? WHERE id = ?", (msg["created_at"], strategy_id))
        conn.commit()
    finally:
        conn.close()
    return msg


def save_backtest_run(
    strategy_id: str,
    status: str,
    code: str,
    notes: str = "",
    error_message: str | None = None,
    metrics: dict[str, Any] | None = None,
    equity_curve: list[dict[str, Any]] | None = None,
    drawdown_curve: list[dict[str, Any]] | None = None,
    trades: list[dict[str, Any]] | None = None,
    monthly_returns: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT COALESCE(MAX(version), 0) AS max_v FROM backtest_runs WHERE strategy_id = ?",
            (strategy_id,),
        ).fetchone()
        version = int(row["max_v"]) + 1
        run_id = str(uuid.uuid4())[:12]
        ts = now_iso()
        conn.execute(
            """
            INSERT INTO backtest_runs (
                id, strategy_id, version, status, error_message, notes, code,
                metrics_json, equity_curve_json, drawdown_curve_json,
                trades_json, monthly_returns_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                run_id,
                strategy_id,
                version,
                status,
                error_message,
                notes,
                code,
                json.dumps(metrics or {}),
                json.dumps(equity_curve or []),
                json.dumps(drawdown_curve or []),
                json.dumps(trades or []),
                json.dumps(monthly_returns or []),
                ts,
            ),
        )
        conn.execute(
            "UPDATE strategies SET current_code = ?, updated_at = ? WHERE id = ?",
            (code, ts, strategy_id),
        )
        conn.commit()
        return {
            "id": run_id,
            "strategy_id": strategy_id,
            "version": version,
            "status": status,
            "error_message": error_message,
            "notes": notes,
            "code": code,
            "metrics": metrics or {},
            "equity_curve": equity_curve or [],
            "drawdown_curve": drawdown_curve or [],
            "trades": trades or [],
            "monthly_returns": monthly_returns or [],
            "created_at": ts,
        }
    finally:
        conn.close()


def _parse_run_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "strategy_id": row["strategy_id"],
        "version": row["version"],
        "status": row["status"],
        "error_message": row["error_message"],
        "notes": row["notes"],
        "code": row["code"],
        "metrics": json.loads(row["metrics_json"]),
        "equity_curve": json.loads(row["equity_curve_json"]),
        "drawdown_curve": json.loads(row["drawdown_curve_json"]),
        "trades": json.loads(row["trades_json"]),
        "monthly_returns": json.loads(row["monthly_returns_json"]),
        "created_at": row["created_at"],
    }


def list_backtest_runs(strategy_id: str) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM backtest_runs WHERE strategy_id = ? ORDER BY version DESC",
            (strategy_id,),
        ).fetchall()
        return [_parse_run_row(r) for r in rows]
    finally:
        conn.close()


def get_backtest_run(run_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM backtest_runs WHERE id = ?", (run_id,)).fetchone()
        return _parse_run_row(row) if row else None
    finally:
        conn.close()


def update_trade_annotations(
    run_id: str,
    trade_index: int,
    user_note: str | None = None,
    overlays: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Persist per-trade review notes & chart overlays (levels, zones, text) into backtest_runs.trades_json."""
    conn = get_conn()
    try:
        row = conn.execute("SELECT trades_json FROM backtest_runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            return None
        trades = json.loads(row["trades_json"] or "[]")
        if not isinstance(trades, list) or trade_index < 0 or trade_index >= len(trades):
            return None
        tr = dict(trades[trade_index])
        if user_note is not None:
            tr["user_note"] = user_note
        if overlays is not None:
            tr["overlays"] = overlays
        trades[trade_index] = tr
        conn.execute(
            "UPDATE backtest_runs SET trades_json = ? WHERE id = ?",
            (json.dumps(trades, ensure_ascii=False), run_id),
        )
        conn.commit()
        return tr
    finally:
        conn.close()


def list_comparison_data() -> list[dict[str, Any]]:
    """Return every strategy with its latest successful backtest run for side-by-side comparison."""
    conn = get_conn()
    try:
        strategies = conn.execute("SELECT * FROM strategies ORDER BY updated_at DESC").fetchall()
        out: list[dict[str, Any]] = []
        for s in strategies:
            run = conn.execute(
                """
                SELECT * FROM backtest_runs
                WHERE strategy_id = ? AND status = 'success'
                ORDER BY version DESC LIMIT 1
                """,
                (s["id"],),
            ).fetchone()
            out.append({
                "strategy": dict(s),
                "latest_success_run": _parse_run_row(run) if run else None,
            })
        return out
    finally:
        conn.close()


def _parse_experience_card(row: sqlite3.Row, include_tokens: bool = False) -> dict[str, Any]:
    d = dict(row)
    out = {
        "id": d["id"],
        "strategy_id": d["strategy_id"],
        "symbol": d["symbol"],
        "timeframe": d["timeframe"],
        "outcome": d["outcome"],
        "regime_tags": json.loads(d.get("regime_tags_json") or "[]"),
        "title": d["title"],
        "summary": d["summary"],
        "lesson": d["lesson"],
        "metrics": json.loads(d.get("metrics_json") or "{}"),
        "created_at": d["created_at"],
    }
    if include_tokens:
        out["tokens"] = json.loads(d.get("tokens_json") or "{}")
    return out


def list_experience_cards(
    symbol: str | None = None,
    outcome: str | None = None,
    include_tokens: bool = False,
) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        clauses: list[str] = []
        params: list[Any] = []
        if symbol:
            clauses.append("UPPER(symbol) = UPPER(?)")
            params.append(symbol)
        if outcome:
            clauses.append("outcome = ?")
            params.append(outcome)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = conn.execute(
            f"SELECT * FROM experience_cards {where} ORDER BY created_at DESC",
            tuple(params),
        ).fetchall()
        return [_parse_experience_card(r, include_tokens=include_tokens) for r in rows]
    finally:
        conn.close()


def create_experience_card(data: dict[str, Any]) -> dict[str, Any]:
    card_id = uuid.uuid4().hex[:12]
    now = now_iso()
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO experience_cards (
                id, strategy_id, symbol, timeframe, outcome,
                regime_tags_json, title, summary, lesson,
                metrics_json, tokens_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                card_id,
                data.get("strategy_id"),
                str(data.get("symbol", "ES")).upper(),
                str(data.get("timeframe", "1h")),
                str(data.get("outcome", "regime_dependent")),
                json.dumps(data.get("regime_tags") or [], ensure_ascii=False),
                str(data.get("title", "")),
                str(data.get("summary", "")),
                str(data.get("lesson", "")),
                json.dumps(data.get("metrics") or {}, ensure_ascii=False),
                json.dumps(data.get("tokens") or {}, ensure_ascii=False),
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM experience_cards WHERE id = ?", (card_id,)).fetchone()
        return _parse_experience_card(row)
    finally:
        conn.close()


def delete_experience_card(card_id: str) -> bool:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM experience_cards WHERE id = ?", (card_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()
