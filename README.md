# EdgeFinder — Point-in-Time 量化研究、微观结构撮合与 Reflexion 回测平台

EdgeFinder 是一个面向 CME 期货（`GLBX.MDP3` **Market-by-Order / L3** 逐笔委托流）与加密货币的 **Point-in-Time (PIT)** 量化研究、微观结构撮合与 **Reflexion** 情景记忆回测平台。它以纯 NumPy 向量化内核（`FastVectorEngine`）在千万级数据上执行带盘中 **Limit-TP / Stop-SL 撮合与队列成交模型**的精确仿真（`\$0.00` 资金对账），结合 **Order Flow Imbalance (OFI)**、盘口吸收/冰山补墙等 L3 因子、**Volatility Targeting** 动态定仓与 **Regime-Conditional** 切片诊断；面向统计稳健性引入 **CPCV（Purged & Embargoed）** 与 **Deflated Sharpe Ratio (DSR)** 防范多重检验选择偏差；并内置 **First-Hitting-Time** 双屏障蒙特卡洛评估模块，分别支持面向 Prop Firm 考核的高频高胜率组合与面向实盘复利的低频高盈亏比策略。

---

## 核心特性

### 1. 极速回测引擎（FastVector + Backtrader 双引擎 & 实时进度条）
- **FastVector 纯 NumPy 向量化引擎**：通过编写 `generate_signals(df)` 返回 `{-1, 0, 1}` 信号数组（支持自定义手数、动态止盈止损与盘口撮合），相比传统事件驱动回测提速约 **200 倍**——380 万行 1m 数据 `< 1s`，**4,056 万行（2 年）1s MBO 全量回测仅 `~3.9s`（IS 70% 仅 `~2.8s`）**。
- **实时分阶段回测进度条**：异步回测通道实时反馈行情加载、样本切分、信号生成、盘口撮合、体制与反事实诊断等阶段进度与耗时。
- **Backtrader 完整兼容**：保留独立子进程沙箱执行 `class UserStrategy(bt.Strategy)` 的能力，兼容既有 Backtrader 策略代码。
- **内置多市场合约规格**：原生支持 CME 期货（`ES` / `NQ` / `GC`，含合约乘数、点值、固定手续费与滑点）、波动率指数（`VIX`）及加密货币（`BTCUSDT` / `ETHUSDT` / `SOLUSDT`，按比例手续费与滑点）。

### 2. 三步防过拟合验证 + 净 R 反事实复盘 & 6 体制切片
- **IS → OOS → FULL 三步验证**：支持 `70/30`、`75/25`、`80/20` 切分，基于 t-statistic、期望收益、达标交易门槛与 95% 随机运气置信带给出 `Edge Proven` 统计裁决，所有历史版本持久化存储于 SQLite。
- **净 R 结算与反事实复盘诊断（Counterfactual Review）**：自动计算每笔交易的净 R 倍数（1R = 1.5×ATR）、`MAE / MFE`、利润捕获率，并回放平仓后行情诊断**扫损反转率**、**追高/杀跌被套率**与**提前止盈错失 R**，支持一键将诊断结论发给 AI 副驾驶定向优化。
- **周期自适应 6 市场体制切片（R² + 对数波动率）**：采用严格零未来函数的标准 Wilder True Range、尺度无关滚动线性回归 $R^2$、Donchian 防抖结构与对数波动率 Z-Score，将行情切分为 **强单边上涨 / 震荡偏多 / 低波窄幅盘整 / 高波宽幅震荡 / 震荡偏空 / 强单边下跌** 6 种体制，清晰识别策略的盈利体制与磨损体制。

### 3. 全层级微观结构数据：L1 / L2 / L3 MBO / Volume Profile / OPT 期权雷达
- **跨品种无未来函数信号**：内置 `align_symbol(df, 'VIX')` 与 `load_symbol('VIX')` 零前瞻时间对齐助手。
- **Volume Profile 成交量分布（零未来函数）**：内置 `compute_volume_profile_features(df, window=240, bins=24)`，输出 `vp_poc`、`vp_vah`、`vp_val`、`vp_hvn_dist`、`vp_in_va`、`vp_acceptance`（价值区突破接受）与 `vp_rejection`（假突破拒绝）。
- **Level 2 深度盘口（10 档+）**：内置 C 级速率 `compute_l2_features(df, levels=10)`，除盘口失衡/价差/微价格外，新增多档 `dynamic_ofi_5` 与 `ask_refill_score` / `bid_refill_score` 动态补墙评分，并在撮合中执行真实深度吃单（Depth-Walk Execution）。
- **Level 3 MBO（Market-By-Order）逐笔委托流**：
  - **54.7M 行/秒多核流式编译引擎**：采用零拷贝 `uint8` ASCII 字节视图 + 单遍 6 通道 `np.bincount` + 12 线程低内存流式并行编译（兼容 Databento `GLBX.MDP3` 的 `contract` / `symbol` 列、自动剔除跨期价差与 `F_SNAPSHOT` 快照行、递归跳过 `_` 辅助目录、按真实成交构建 OHLC 杜绝远价挂单污染）。实测 **8.1 亿行（整月）仅 `~14.8s`**，**128 亿行（2 年 499 天）仅 `~3.9 分钟`**。
  - **开箱即用 12 维 MBO 因子（4,000 万+ 行零拷贝惰性计算）**：调用 `compute_mbo_features(df)` 即可获取 `mbo_ofi`、`mbo_delta`、`mbo_cvd`、`mbo_cancel_ratio`、`mbo_add_imbalance`、`mbo_cancel_imbalance`、`mbo_aggressor_ratio`、`mbo_intensity`、`mbo_spread`，以及新增的 `mbo_absorption`（主动买/卖吸收）、`mbo_wall_refill`（冰山补墙）与 `mbo_spoof_pressure`（假墙撤单异动）。
- **OPT 期权微结构雷达**：自动识别 `OPT` 层级数据集（含 `atm_iv`、`iv_near`、`iv_far`、`rr25`、`call_wall`、`put_wall`、`net_gamma`），调用 `compute_options_features(df, 'BTCOPT')` 零前瞻获取 `opt_atm_iv`、`opt_iv_term_slope`、`opt_rr25`、`opt_call_wall_dist`、`opt_put_wall_dist`、`opt_gamma_regime`。

### 4. 本地数据中心与 100GB+ 超大数据集极速入库
- **O(1) 秒开数据目录**：超大 Parquet 直接读取文件脚统计信息，含 4,056 万行 1.15GB MBO 文件时首页初始化仅 `~69ms`。
- **7 周期覆盖率矩阵 & 自动周期聚合**：直观展示 `1s / 1m / 5m / 15m / 1h / 4h / 1d` 数据区间、数据层级徽标（`L2` / `MBO·L3` / `OPT`）与纯 NumPy 缺口诊断。
- **16MB×4 并发分片上传 & 本地直读（零拷贝）**：支持直接粘贴磁盘目录路径（如 100GB 级多月 MBO 根目录）原地多核流式编译，单次合并落盘。
- **Binance 公开 K 线一键同步**：直接拉取加密主流币种各周期行情。

### 5. Dark Editorial 量化工作台、AI 副驾驶与研发经验记忆库
- **策略研发详情页**：采用 **TradingView Lightweight Charts v5** 渲染双面板 Canvas（主图净值 + 基准对比 + 95% 运气带，副图水下回撤），支持 **反事实诊断 & 6 体制切片**、15 项统计矩阵、月度收益热力图与逐笔成交明细（含 `净 R` 与 `体制` 列）；**点击任意成交记录可弹出 TradingView K 线复盘图**（展示开/平仓箭头、价位虚线与成交量，支持 `1s`–`1d` 实时切换周期与键盘 `←/→` 快速翻单）。
- **AI 策略副驾驶 + 研发经验记忆库（Research Memory）**：支持任意 OpenAI 兼容接口（OpenAI / DeepSeek / Gemini / OpenRouter / 本地模型）；支持从历史回测自动沉淀成功范式（`EDGE`）与过拟合/磨损教训（`PITFALL`）卡片，对话时按零依赖余弦相似度自动召回最相似的正反经验注入上下文，形成自我进化闭环。
- **多策略横向对比**：基于 TradingView v5 叠加展示多策略归一化净值曲线、收益/风控指标排行与筛选对比。

### 6. MCP Server（外部 Agent / Harness 集成）
- 内置符合 Model Context Protocol 标准的 MCP Server（支持 `stdio` / `streamable-http` / `sse`），顶部导航栏可直接查看连接状态与配置代码。
- 暴露 12 个工具：`list_datasets`、`sync_binance_data`、`list_strategies`、`get_strategy`、`create_strategy`、`delete_strategy`、`run_backtest`、`run_three_step_validation`、`compare_strategies`、`chat_with_agent`、`search_experience_cards`、`save_experience_card`。

---

## 快速启动

### 方式一：一键脚本启动
- **Windows**：双击或运行根目录下的 `start.bat`
- **macOS / Linux**：运行 `./start.sh`

### 方式二：手动分别启动

#### 1. 启动后端（FastAPI + NumPy / Backtrader）

```bash
cd backend
python -m venv .venv

# Windows (PowerShell)
.\.venv\Scripts\Activate.ps1
# macOS / Linux
# source .venv/bin/activate

pip install -r requirements.txt
python scripts/generate_sample_data.py   # 可选：生成示例行情数据
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

#### 2. 启动前端（Next.js）

```bash
cd frontend
npm install
npm run dev
# 注：部分 Windows 环境如遇 Turbopack/SWC 原生绑定异常，请使用：
# npx next dev --webpack
```

启动完成后打开浏览器访问 `http://localhost:3000`（后端 API 文档位于 `http://localhost:8000/docs`）。

---

## 策略编写范式（FastVector）

推荐使用向量化入口 `generate_signals(df)` 以获得 200x 回测速度：

```python
import numpy as np
import pandas as pd

def generate_signals(df: pd.DataFrame) -> np.ndarray:
    # 1. 跨品种信号示例（零未来函数对齐 VIX）
    # vix = align_symbol(df, "VIX")

    # 2. Volume Profile 成交量分布示例（POC / VAH / VAL / Acceptance / Rejection）
    # vp = compute_volume_profile_features(df, window=240, bins=24)

    # 3. Level 2 10档盘口特征示例（含动态 OFI 与补墙评分）
    # l2 = compute_l2_features(df, levels=10)

    # 4. Level 3 MBO 订单流特征示例（4,000万+行零拷贝惰性计算，含吸收/冰山补墙/假墙）
    # mbo = compute_mbo_features(df)
    # ofi = mbo["mbo_ofi"]

    # 5. OPT 期权微结构雷达示例（ATM IV / 期限结构 / RR25 / Call & Put Wall / Gamma）
    # opt = compute_options_features(df, "BTCOPT")

    fast = df["close"].rolling(10).mean()
    slow = df["close"].rolling(30).mean()
    sig = np.zeros(len(df), dtype=np.int8)
    sig[fast > slow] = 1
    sig[fast < slow] = -1
    return sig
```

> 仍完全支持传统 `class UserStrategy(bt.Strategy):` 写法，引擎会自动识别并调度。

---

## 导入本地行情数据（L1 / L2 / MBO）

1. **网页端导入**：进入顶部 **数据源** 页面：
   - **拖拽上传**：支持单个或多个 `.csv` / `.csv.gz` / `.parquet` 文件（大文件自动启用 16MB×4 并发分片直传 + 异步流式编译）。
   - **本地直读**：粘贴本机单个文件路径或包含多日 MBO 文件的目录路径，零拷贝原地流式入库，支持 `追加合并` 或 `覆盖替换`。
2. **手动放入目录**：将文件命名为 `<SYMBOL>_<TIMEFRAME>.parquet` 或 `.csv`（如 `NQ_1s.parquet`、`ES_1m.parquet`、`VIX_1d.csv`）放入 `backend/data/` 目录即可自动识别。
3. **支持列名**（大小写不敏感）：
   - **L1 OHLCV**：`timestamp`（或 `datetime` / `date` / `time`）、`open`、`high`、`low`、`close`、`volume`
   - **L2 深度**：额外包含 `bid_px_00..09` / `ask_px_00..09`、`bid_sz_00..09` / `ask_sz_00..09`（兼容常见交易所命名）
   - **L3 MBO**：Databento 等标准逐笔委托表（含 `ts_event`、`action`、`side`、`price`、`size`、`contract`/`symbol`/`instrument_id`、`flags`）
   - **OPT 期权雷达**：包含 `atm_iv`、`iv_near`、`iv_far`、`rr25`、`call_wall`、`put_wall`、`net_gamma`/`gex` 等期权微结构列

---

## 接入 MCP Server

点击网页顶部导航栏的 **MCP** 按钮可一键复制当前环境的接入配置，或直接通过以下命令启动：

```bash
# stdio 模式（适用于 Claude Desktop / Cursor / 本地 Agent Harness）
cd backend
./.venv/Scripts/python -m app.mcp_server --transport stdio

# Streamable HTTP 模式（默认监听 127.0.0.1:8001）
./.venv/Scripts/python -m app.mcp_server --transport streamable-http --host 127.0.0.1 --port 8001
```

---

## 项目结构

```text
edge-finder/
├── backend/
│   ├── app/
│   │   ├── main.py             # FastAPI 接口、异步回测进度、分片上传、本地直读与经验卡 API
│   │   ├── backtest_engine.py  # FastVector 极速引擎、VP/L2/MBO/OPT 特征、R² 6体制与反事实复盘
│   │   ├── data_loader.py      # O(1) Parquet 元数据、54.7M/s 多核 MBO 编译、OPT 识别与 Binance 同步
│   │   ├── memory.py           # 零依赖策略研发经验记忆库（经验卡自动沉淀与余弦相似度召回）
│   │   ├── agent.py            # OpenAI 兼容 AI 策略副驾驶（自动注入反事实诊断与经验卡）
│   │   ├── mcp_server.py       # MCP Server（12 个量化研发、回测与经验记忆工具）
│   │   ├── database.py         # SQLite 持久化（策略、版本、对话、配置、经验卡）
│   │   └── models.py           # Pydantic 数据模型
│   └── scripts/                # 示例数据生成脚本
├── frontend/
│   └── src/
│       ├── app/                # Next.js 页面与 Dark Editorial 样式系统
│       ├── components/         # StrategyHub、BacktestPanel、EdgeEquityChart、TradeChartModal、
│       │                       # AgentChat、DataCenterView、CompareView、McpModal、ModelPicker、SettingsModal
│       └── lib/                # API 客户端（含并发分片上传）与统计显著性计算
├── start.bat                   # Windows 一键启动脚本
└── start.sh                    # macOS / Linux 一键启动脚本
```
