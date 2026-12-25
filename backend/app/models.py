from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class StrategyCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = ""
    symbol: str = Field(default="ES", description="ES, NQ, GC, BTCUSDT, ETHUSDT, or custom")
    market_type: Literal["futures", "crypto"] = "futures"
    timeframe: str = Field(default="1h", description="1s, 5s, 15s, 30s, 1m, 5m, 15m, 30m, 1h, 4h, 1d")
    initial_capital: float = Field(default=100000.0, gt=0)
    commission: float | None = None
    slippage: float | None = None
    point_value: float | None = None
    position_size: float = Field(default=1.0, gt=0, description="Contracts for futures, or capital fraction/units for crypto")


class StrategyUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    symbol: str | None = None
    market_type: Literal["futures", "crypto"] | None = None
    timeframe: str | None = None
    initial_capital: float | None = None
    commission: float | None = None
    slippage: float | None = None
    point_value: float | None = None
    position_size: float | None = None
    current_code: str | None = None


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1)
    auto_backtest: bool = True
    split_mode: Literal["is", "oos", "full"] = "is"
    is_ratio: float = Field(default=0.7, ge=0.5, le=0.9)


class RunBacktestRequest(BaseModel):
    code: str | None = None
    start_date: str | None = None
    end_date: str | None = None
    notes: str = "Manual run"
    split_mode: Literal["is", "oos", "full"] = "is"
    is_ratio: float = Field(default=0.7, ge=0.5, le=0.9)


class LLMSettingsUpdate(BaseModel):
    api_key: str | None = None
    base_url: str = "https://api.openai.com/v1"
    model: str = "gpt-4o-mini"
    temperature: float = 0.2


class LLMModelsRequest(BaseModel):
    base_url: str | None = None
    api_key: str | None = None


class BinanceSyncRequest(BaseModel):
    symbol: str = "BTCUSDT"
    timeframe: str = "1h"
    limit: int = Field(default=1000, ge=100, le=3000)


class BacktestSummary(BaseModel):
    id: str
    strategy_id: str
    version: int
    status: str
    error_message: str | None = None
    created_at: str
    notes: str = ""
    metrics: dict[str, Any] = Field(default_factory=dict)
    code: str = ""
    equity_curve: list[dict[str, Any]] = Field(default_factory=list)
    drawdown_curve: list[dict[str, Any]] = Field(default_factory=list)
    trades: list[dict[str, Any]] = Field(default_factory=list)
    monthly_returns: list[dict[str, Any]] = Field(default_factory=list)
