from __future__ import annotations

import re
from typing import Any
import httpx

SYSTEM_PROMPT = """你是一位资深的量化交易研究员与高性能策略工程师，专注于芝加哥期货（CME ES/NQ/GC）与加密货币（BTCUSDT/ETHUSDT）策略研发。

你的任务是：
1. 理解用户的交易想法、风控要求与改进反馈，用简洁专业的中文解释策略逻辑、入场/出场条件、止损风控以及可能存在的风险点。
2. 输出完整、可直接运行的 **高性能 NumPy/Pandas 向量化策略代码**，放在单个 ```python ... ``` 代码块中。

严格的代码规范（百倍加速向量化引擎）：
- 必须定义函数 `def generate_signals(df: pd.DataFrame) -> pd.Series:`（可直接用 `np` 和 `pd`）。
- 输入 `df` 包含列：`timestamp`（datetime64）、`open`、`high`、`low`、`close`、`volume`（可能是数百万根 1m/1s K 线）。
- 返回与 `df` 等长的目标持仓序列（`1` = 做多，`-1` = 做空，`0` = 空仓）。回测引擎会自动将信号向后平移 1 根 K 线（防未来函数），并在信号变化时按开盘价撮合、计算期货合约乘数/固定滑点/手续费或加密比例费率。
- **严禁使用 Python `for` 循环遍历几百万行 `df`！** 必须全程使用 Pandas / NumPy 向量化运算（如 `.ewm()`, `.rolling()`, `groupby(date)`, `np.where()`, `.ffill()` 等），确保 300 万根 K 线在 1 秒内跑完。
- **跨品种信号支持（防未来函数）**：全局命名空间已注入 `align_symbol(df, symbol, timeframe=None, prefix=None, shift_daily=True)` 与 `load_symbol(symbol, timeframe=None)`。例如：
  ```python
  vix = align_symbol(df, "VIX")  # 自动用 merge_asof(backward) 对齐到 df，日线对齐日内时自动滞后1日防未来函数，返回 vix_open/vix_high/vix_low/vix_close/vix_volume
  ```
- **Level 2 盘口深度回测支持（10 档+，与 L1 同速）**：当行情包含 L2 盘口列（如 `bid_px_00..09`, `ask_px_00..09`, `bid_sz_00..09`, `ask_sz_00..09` 或 `bid1..10`）时，引擎会自动按真实买卖盘深度撮合，并在命名空间中注入 C 级向量化函数 `compute_l2_features(df, levels=10)`，直接返回 `mid / spread / microprice / obi_1 / obi_5 / obi_10 / obi_k / ofi_1 / dynamic_ofi_5 / bid_depth / ask_depth / book_pressure / ask_refill_score / bid_refill_score`。
- **Level 3 MBO (Market-By-Order) 逐笔订单流回测支持（与 L1 同速）**：上传的 MBO 原始逐笔数据会在入库时流式编译为目标周期的 14 维订单流特征列（`mbo_add_bid_vol`, `mbo_add_ask_vol`, `mbo_cancel_bid_vol`, `mbo_cancel_ask_vol`, `mbo_trade_buy_vol`, `mbo_trade_sell_vol`, `mbo_ofi`, `mbo_delta`, `mbo_cancel_ratio`, `mbo_bid_px`, `mbo_ask_px` 等）。命名空间已注入 C 级向量化函数 `compute_mbo_features(df)`，直接返回 `mbo_ofi / mbo_delta / mbo_cvd / mbo_cancel_ratio / mbo_add_imbalance / mbo_cancel_imbalance / mbo_aggressor_ratio / mbo_intensity / mbo_spread / mbo_absorption / mbo_wall_refill / mbo_spoof_pressure`。
- **Volume Profile 成交量分布（零未来函数）**：全局命名空间已注入 `compute_volume_profile_features(df, window=240, bins=24, value_area_pct=0.70)`，直接返回 `vp_poc / vp_vah / vp_val / vp_hvn_dist / vp_in_va / vp_acceptance / vp_rejection`，可用于识别关键支撑阻力、价值区突破接受（Acceptance）与假突破拒绝（Rejection）。
- **期权微结构雷达（零未来函数）**：当本地存在期权数据（`OPT` 层级，如 `BTCOPT`）时，可调用 `compute_options_features(df, opt_symbol)` 获取 `opt_atm_iv / opt_iv_term_slope / opt_rr25 / opt_call_wall_dist / opt_put_wall_dist / opt_gamma_regime` 进行波动率体制与期权阻力墙过滤。
- **每笔交易自动备注与 TradingView 图表标注（强烈推荐，用于验证策略关键位与判定有效性）**：
  可在 `generate_signals(df)` 返回信号前，通过 `df.attrs["trade_annotations"] = annotations`（键为**触发信号的 K 线下标 `t`**，回测引擎会自动对齐 1-bar shift 后的入场成交单）或直接返回 `{"signal": sig, "trade_annotations": annotations}`，为每笔交易挂载 `note`（判定备注文字）与 `overlays`（TradingView 图表叠加层，支持三类图元）：
  1. `level`（水平射线/关键位线）：`{"type": "level", "price": 21450.5, "label": "IVB VAH", "color": "#38bdf8", "style": "solid"|"dashed"|"dotted", "start_time": "2026-03-10 14:30:00", "source": "strategy"}`（带 `start_time` 渲染为带锚点圆点的水平射线+右侧价格标签；不带则全宽水平线）。
  2. `zone`（阴影区域+可选中轴虚线）：`{"type": "zone", "price_low": 21380.0, "price_high": 21420.0, "mid_price": 21400.0, "label": "Prev RTH VA", "color": "#22c55e", "start_time": "2026-03-10 13:30:00", "source": "strategy"}`。
  3. `text`（K 线文字标注）：`{"type": "text", "time": "2026-03-10 14:35:00", "text": "2-bar Absorption", "color": "#f59e0b", "position": "belowBar"|"aboveBar", "source": "strategy"}`。
  当策略依赖关键位（VAH/VAL/POC、IVB、箱体、Delta 防线、SL/TP）或特定入场形态时，**应主动输出 `trade_annotations`**，方便用户在交易回放图表中直观校验策略判定。
- 避免未来函数，所有指标与开盘区间均仅使用当前及历史 K 线。
"""

CODE_BLOCK_RE = re.compile(r"```(?:python)?\s*\n(.*?)```", re.DOTALL | re.IGNORECASE)


def extract_python_code(text: str) -> str | None:
    matches = CODE_BLOCK_RE.findall(text)
    if not matches:
        return None
    for block in reversed(matches):
        if "def generate_signals" in block or "bt.Strategy" in block or "Strategy" in block:
            return block.strip()
    return matches[-1].strip()


def _demo_generate_reply(strategy: dict[str, Any], user_message: str) -> tuple[str, str]:
    """Built-in intelligent fallback so users can experience the full Backtrader pipeline before setting an API key."""
    msg = user_message.lower()
    sym = strategy["symbol"]
    tf = strategy["timeframe"]

    if any(k in msg for k in ["rsi", "超买", "超卖", "均值回归", "震荡", "mean reversion"]):
        code = """import backtrader as bt


class UserStrategy(bt.Strategy):
    params = (
        ("rsi_period", 14),
        ("rsi_low", 38),
        ("rsi_high", 62),
        ("ema_trend", 100),
        ("atr_period", 14),
        ("atr_stop_mult", 2.0),
    )

    def __init__(self):
        self.rsi = bt.indicators.RSI(self.data.close, period=self.p.rsi_period)
        self.ema = bt.indicators.EMA(self.data.close, period=self.p.ema_trend)
        self.atr = bt.indicators.ATR(self.data, period=self.p.atr_period)
        self.entry_price = None

    def next(self):
        price = self.data.close[0]
        atr_val = self.atr[0]

        if not self.position:
            # 顺大趋势做回调均值回归
            if price > self.ema[0] and self.rsi[0] < self.p.rsi_low:
                self.buy()
                self.entry_price = price
            elif price < self.ema[0] and self.rsi[0] > self.p.rsi_high:
                self.sell()
                self.entry_price = price
        else:
            if self.position.size > 0:
                stop_hit = self.entry_price is not None and price <= self.entry_price - self.p.atr_stop_mult * atr_val
                if self.rsi[0] >= 60 or stop_hit:
                    self.close()
                    self.entry_price = None
            elif self.position.size < 0:
                stop_hit = self.entry_price is not None and price >= self.entry_price + self.p.atr_stop_mult * atr_val
                if self.rsi[0] <= 40 or stop_hit:
                    self.close()
                    self.entry_price = None
"""
        reply = (
            f"已为你构建适用于 **{sym} ({tf})** 的 **RSI 趋势过滤均值回归策略**（Backtrader 实现）：\n\n"
            "- **趋势过滤**：使用 100 周期 EMA 判断大方向，避免逆势抄底/摸顶。\n"
            "- **入场条件**：价格在 EMA(100) 上方且 RSI(14) < 30 做多；价格在 EMA(100) 下方且 RSI(14) > 70 做空。\n"
            "- **风控出场**：RSI 回归中轴（多单 ≥ 60 / 空单 ≤ 40）止盈，同时配备 2×ATR 硬止损。\n\n"
            "> 💡 当前处于**内置演示模式**（未配置外部大模型 API Key）。你可在左下角「设置」中填入 OpenAI / DeepSeek / Gemini / OpenRouter Key 解锁完整自由对话研发。"
        )
        return reply, code

    if any(k in msg for k in ["布林", "bollinger", "boll", "通道", "突破", "海龟", "donchian", "breakout"]):
        code = """import backtrader as bt


class UserStrategy(bt.Strategy):
    params = (
        ("bb_period", 20),
        ("bb_dev", 2.0),
        ("atr_period", 14),
        ("trail_mult", 2.5),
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
                trail_stop = self.extreme_price - self.p.trail_mult * atr_val
                if price < trail_stop or price < self.bb.lines.mid[0]:
                    self.close()
                    self.extreme_price = None
            elif self.position.size < 0:
                self.extreme_price = min(self.extreme_price or price, self.data.low[0])
                trail_stop = self.extreme_price + self.p.trail_mult * atr_val
                if price > trail_stop or price > self.bb.lines.mid[0]:
                    self.close()
                    self.extreme_price = None
"""
        reply = (
            f"已为你构建适用于 **{sym} ({tf})** 的 **布林带突破 + ATR 移动止损策略**（Backtrader 实现）：\n\n"
            "- **突破入场**：收盘价突破 20 周期 2 倍标准差上轨做多，跌破下轨做空。\n"
            "- **动态风控**：入场后持续跟踪最高/最低价，触发 2.5×ATR 移动止损或回落至中轨时平仓。\n\n"
            "> 💡 当前处于**内置演示模式**（未配置外部大模型 API Key）。你可在左下角「设置」中填入 OpenAI / DeepSeek / Gemini / OpenRouter Key 解锁完整自由对话研发。"
        )
        return reply, code

    if any(k in msg for k in ["macd", "动能", "动量", "momentum"]):
        code = """import backtrader as bt


class UserStrategy(bt.Strategy):
    params = (
        ("fast", 12),
        ("slow", 26),
        ("signal", 9),
        ("ema_filter", 50),
        ("atr_period", 14),
        ("stop_mult", 2.0),
    )

    def __init__(self):
        self.macd = bt.indicators.MACD(
            self.data.close,
            period_me1=self.p.fast,
            period_me2=self.p.slow,
            period_signal=self.p.signal,
        )
        self.cross = bt.indicators.CrossOver(self.macd.macd, self.macd.signal)
        self.ema = bt.indicators.EMA(self.data.close, period=self.p.ema_filter)
        self.atr = bt.indicators.ATR(self.data, period=self.p.atr_period)
        self.entry_price = None

    def next(self):
        price = self.data.close[0]
        if not self.position:
            if self.cross[0] > 0 and price > self.ema[0]:
                self.buy()
                self.entry_price = price
            elif self.cross[0] < 0 and price < self.ema[0]:
                self.sell()
                self.entry_price = price
        else:
            if self.position.size > 0:
                if self.cross[0] < 0 or (self.entry_price and price < self.entry_price - self.p.stop_mult * self.atr[0]):
                    self.close()
                    self.entry_price = None
            elif self.position.size < 0:
                if self.cross[0] > 0 or (self.entry_price and price > self.entry_price + self.p.stop_mult * self.atr[0]):
                    self.close()
                    self.entry_price = None
"""
        reply = (
            f"已为你构建适用于 **{sym} ({tf})** 的 **MACD 动能趋势策略**（Backtrader 实现）：\n\n"
            "- **入场逻辑**：MACD 金叉且价格位于 EMA(50) 上方做多；MACD 死叉且价格位于 EMA(50) 下方做空。\n"
            "- **风控出场**：反向交叉或触发 2×ATR 止损平仓。\n\n"
            "> 💡 当前处于**内置演示模式**（未配置外部大模型 API Key）。你可在左下角「设置」中填入 OpenAI / DeepSeek / Gemini / OpenRouter Key 解锁完整自由对话研发。"
        )
        return reply, code

    # Default: Dual EMA Trend Following with ATR Trailing Stop
    code = """import backtrader as bt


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
"""
    reply = (
        f"已为你构建适用于 **{sym} ({tf})** 的 **双均线 EMA(20/60) 趋势跟踪 + ATR 移动止损策略**（Backtrader 实现）：\n\n"
        "- **入场逻辑**：快线 EMA(20) 上穿慢线 EMA(60) 做多；下穿做空。\n"
        "- **止损/出场**：实时跟踪持仓后的极值价，触发 2.5×ATR 移动止损或均线反向交叉时平仓。\n\n"
        "> 💡 当前处于**内置演示模式**（未配置外部大模型 API Key）。你可在左下角「设置」中填入 OpenAI / DeepSeek / Gemini / OpenRouter Key 解锁完整自由对话研发。"
    )
    return reply, code


async def call_openai_compatible(
    llm_cfg: dict[str, Any],
    messages: list[dict[str, str]],
) -> str:
    url = f"{llm_cfg['base_url'].rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {llm_cfg['api_key']}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": llm_cfg["model"],
        "messages": messages,
        "temperature": float(llm_cfg.get("temperature", 0.2)),
    }
    async with httpx.AsyncClient(timeout=90.0) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise RuntimeError(f"LLM API 请求失败 ({resp.status_code}): {resp.text[:400]}")
        data = resp.json()
    return data["choices"][0]["message"]["content"]


async def generate_strategy_response(
    strategy: dict[str, Any],
    history: list[dict[str, Any]],
    user_message: str,
    llm_cfg: dict[str, Any],
    latest_metrics: dict[str, Any] | None = None,
) -> tuple[str, str | None, bool]:
    """Return (assistant_markdown, extracted_code, used_demo_mode)."""
    if not llm_cfg.get("api_key"):
        reply, code = _demo_generate_reply(strategy, user_message)
        return reply, code, True

    from . import data_loader

    avail_ds = data_loader.list_datasets()
    avail_summary = (
        ", ".join(
            f"{d['symbol']}({d['timeframe']}{'·MBO' if d.get('data_level') == 'MBO' else ('·L2 ' + str(d.get('l2_depth', '')) + '档' if d.get('data_level') == 'L2' else '')})"
            for d in avail_ds
        )
        if avail_ds
        else "无"
    )
    context_lines = [
        f"当前策略名称: {strategy['name']}",
        f"标的: {strategy['symbol']} ({strategy['market_type']}), 周期: {strategy['timeframe']}",
        f"当前本地可用跨品种数据: {avail_summary}（可在 generate_signals 中直接调用 align_symbol(df, 'VIX') 等读取）",
        f"初始资金: ${strategy['initial_capital']:,.2f}, 手续费: {strategy['commission']}, 滑点: {strategy['slippage']}, 合约乘数: {strategy['point_value']}, 默认仓位: {strategy['position_size']}",
        "研发流程约束（严格两步法）：当前处于【第一步：样本内 (IS) 研发阶段】，回测仅使用数据集前半段（默认前 70%）；数据集后半段（后 30%）严格保留作为【第二步：OOS 样本外盲测】。请保持参数简洁、避免过度拟合，以便策略在 OOS 样本外保持稳健。",
    ]
    if strategy.get("current_code"):
        context_lines.append(f"\n当前策略代码:\n```python\n{strategy['current_code']}\n```")
    if latest_metrics:
        context_lines.append(
            f"\n最近一次回测表现: 总收益 {latest_metrics.get('total_return_pct')}%, "
            f"Sharpe {latest_metrics.get('sharpe_ratio')}, 最大回撤 {latest_metrics.get('max_drawdown_pct')}%, "
            f"胜率 {latest_metrics.get('win_rate_pct')}%, 盈利因子(PF) {latest_metrics.get('profit_factor')}, "
            f"交易次数 {latest_metrics.get('total_trades')}。"
        )
        diag = latest_metrics.get("diagnostics")
        if isinstance(diag, dict):
            weaknesses = diag.get("weakness_summary") or []
            context_lines.append(
                f"反事实复盘诊断: 净R {diag.get('net_r_total')}R (期望 {diag.get('expectancy_r')}R), "
                f"扫损反转率 {diag.get('stop_hunt_rate_pct')}%, 追高被套率 {diag.get('breakout_trap_rate_pct')}%, "
                f"提前止盈错失 +{diag.get('premature_exit_r')}R。"
                + (" 主要诊断: " + " | ".join(weaknesses[:3]) if weaknesses else "")
            )

    # Retrieve similar historical winning & pitfall experience cards from Research Memory
    try:
        from . import memory

        retrieved = memory.retrieve_similar_cards(
            query_text=f"{strategy.get('name', '')} {user_message}",
            symbol=strategy.get("symbol"),
            timeframe=strategy.get("timeframe"),
        )
        mem_block = memory.format_memory_prompt_block(retrieved)
        if mem_block:
            context_lines.append(mem_block)
    except Exception:
        pass

    messages: list[dict[str, str]] = [
        {"role": "system", "content": SYSTEM_PROMPT + "\n\n---\n" + "\n".join(context_lines)}
    ]
    # Keep last 12 turns for context efficiency
    for m in history[-12:]:
        messages.append({"role": m["role"], "content": m["content"]})
    messages.append({"role": "user", "content": user_message})

    reply = await call_openai_compatible(llm_cfg, messages)
    code = extract_python_code(reply)
    return reply, code, False


async def repair_strategy_code(
    strategy: dict[str, Any],
    broken_code: str,
    error_message: str,
    llm_cfg: dict[str, Any],
) -> tuple[str, str | None]:
    """Ask the LLM to fix a Backtrader runtime/syntax error."""
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                f"以下 Backtrader 策略在回测 {strategy['symbol']} ({strategy['timeframe']}) 时报错：\n\n"
                f"```python\n{broken_code}\n```\n\n"
                f"错误信息：\n```\n{error_message[-1500:]}\n```\n\n"
                "请修复上述错误，简述修复点，并在 ```python ... ``` 代码块中返回完整可运行的 `UserStrategy` 代码。"
            ),
        },
    ]
    reply = await call_openai_compatible(llm_cfg, messages)
    return reply, extract_python_code(reply)
