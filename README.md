# EdgeFinder — AI 量化策略研发与极速回测工作台

EdgeFinder 是一款面向期货与加密货币交易员的 AI 量化策略研发与回测平台，内置 **200x 极速 NumPy 向量化引擎**、**IS / OOS / FULL 三步防过拟合验证体系**、**Level 1 / Level 2 (10 档+) / Level 3 (MBO 逐笔委托)** 全层级行情支持、**TradingView v5 专业图表** 以及 **MCP Server** 外部 Agent 接入能力。

---

## 核心特性

### 1. 200x 极速回测引擎（FastVector + Backtrader 双引擎）
- **FastVector 纯 NumPy 向量化引擎**：通过编写 `generate_signals(df)` 返回 `{-1, 0, 1}` 信号数组（支持自定义手数、动态止盈止损与盘口撮合），相比传统事件驱动回测提速约 **200 倍**——380 万行 1m 期货数据回测 `< 1s`，39 万行 1s MBO 数据回测 `~100ms`。
- **Backtrader 完整兼容**：保留独立子进程沙箱执行 `class UserStrategy(bt.Strategy)` 的能力，兼容既有 Backtrader 策略代码。
- **内置多市场合约规格**：原生支持 CME 期货（`ES` / `NQ` / `GC`，含合约乘数、点值、固定手续费与滑点）、波动率指数（`VIX`）及加密货币（`BTCUSDT` / `ETHUSDT` / `SOLUSDT`，按比例手续费与滑点）。

### 2. 三步防过拟合验证流水线（IS → OOS → FULL）
- **Step 1 · IS 样本内研发**：在训练集上迭代策略逻辑与参数，支持 `70/30`、`75/25`、`80/20` 切分比例。
- **Step 2 · OOS 样本外盲测**：在保留的未见数据上独立验证泛化能力，自动检测过拟合风险。
- **Step 3 · FULL 全样本复盘**：在 100% 全量历史数据上输出完整净值曲线与成交明细。
- **统计显著性裁决**：基于 t-statistic、期望收益、达标交易门槛与 95% 随机运气置信带给出 `Edge Proven` 统计裁决，所有历史版本持久化存储于 SQLite，不再重复跑测。

### 3. 全层级行情数据：L1 / 跨品种 / L2 深度 / L3 MBO 逐笔委托
- **跨品种无未来函数信号**：内置 `align_symbol(df, 'VIX')` 与 `load_symbol('VIX')` 零前瞻时间对齐助手，支持跨标的共振过滤（如 NQ 策略结合 VIX 波动率体制）。
- **Level 2 深度盘口（10 档+）**：内置 C 级速率 `compute_l2_features(df, levels=10)` 提取盘口失衡/价差/深度斜率等微结构特征，并在回测撮合中执行真实深度吃单（Depth-Walk Execution），保持与 L1 相当的向量化速度。
- **Level 3 MBO（Market-By-Order）逐笔委托流**：
  - **流式编译引擎**：100 万行分批流式编译（恒定约 200MB 内存，吞吐 `3.1–3.6M 行/秒`），支持 `.parquet` / `.csv` / `.csv.gz`。自动识别 Databento `1e-9` 定点价、过滤跨期价差合约并锁定主力合约、分离主动成交（`action=='T'`）与被动成交（`action=='F'`），编译为高频 1s MBO 因子表。
  - **开箱即用 MBO 因子**：策略内调用 `compute_mbo_features(df)` 即可直接获取 `mbo_ofi`（订单流失衡）、`mbo_delta`、`mbo_cvd`、`mbo_cancel_ratio`、`mbo_add_imbalance`、`mbo_cancel_imbalance`、`mbo_aggressor_ratio`、`mbo_intensity`、`mbo_spread` 等微结构指标。

### 4. 本地数据中心与 4GB+/天 超大文件入库
- **7 周期覆盖率矩阵 & 自动周期聚合**：直观展示 `1s / 1m / 5m / 15m / 1h / 4h / 1d` 数据区间、数据层级徽标（`L2` / `MBO·L3`）与时间缺口诊断；低周期数据自动聚合为高周期供回测使用。
- **16MB×4 并发分片上传**：前端分片直传 FastAPI 后端（绕过代理瓶颈），后端零拷贝 offset 写入并转入异步后台编译任务，界面实时展示上传速率（MB/s）与编译进度（行/秒）。
- **本地直读（零拷贝）**：针对 4GB+/天 的多日 MBO 数据或本地大文件夹，支持直接粘贴磁盘路径原地流式编译，并支持**追加合并**（按日增量拼接）与**覆盖替换**。
- **Binance 公开 K 线一键同步**：直接拉取加密主流币种各周期行情。

### 5. Dark Editorial 量化工作台 & AI 策略副驾驶
- **策略总览 Hub**：一屏总览所有策略的最新收益、夏普、最大回撤、样本状态与迷你净值预览。
- **策略研发详情页**：采用 **TradingView Lightweight Charts v5** 渲染双面板 Canvas（主图净值 + 基准对比 + 95% 运气带，副图水下回撤），支持 `% / $` 切换、15 项统计矩阵、月度收益热力图与逐笔成交明细。
- **可拖拽调宽 AI 策略副驾驶**：接入任意 OpenAI 兼容接口（OpenAI / DeepSeek / Gemini / OpenRouter / 本地模型），自动拉取模型列表下拉选择，支持 Markdown 渲染、一键写代码并回测、报错自动诊断修复；未配置 API Key 时内置演示模式。
- **多策略横向对比**：基于 TradingView v5 叠加展示多策略归一化净值曲线、收益/风控指标排行与筛选对比。

### 6. MCP Server（外部 Agent / Harness 集成）
- 内置符合 Model Context Protocol 标准的 MCP Server（支持 `stdio` / `streamable-http` / `sse`），顶部导航栏可直接查看连接状态与配置代码。
- 暴露工具：`list_datasets`、`sync_binance_data`、`list_strategies`、`get_strategy`、`create_strategy`、`delete_strategy`、`run_backtest`、`run_three_step_validation`、`compare_strategies`、`chat_with_agent`。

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

    # 2. Level 2 10档盘口特征示例
    # l2 = compute_l2_features(df, levels=10)

    # 3. Level 3 MBO 订单流特征示例
    # mbo = compute_mbo_features(df)
    # ofi = mbo["mbo_ofi"]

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
   - **L3 MBO**：Databento 等标准逐笔委托表（含 `ts_event`、`action`、`side`、`price`、`size`、`symbol`/`instrument_id`）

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
│   │   ├── main.py             # FastAPI 接口、分片上传、本地直读与异步编译任务
│   │   ├── backtest_engine.py  # FastVector 200x NumPy 引擎、L2/MBO 撮合与 Backtrader 兼容层
│   │   ├── data_loader.py      # 多周期聚合、缺口诊断、L2 识别、MBO 流式编译与 Binance 同步
│   │   ├── agent.py            # OpenAI 兼容 AI 策略副驾驶与自动修错
│   │   ├── mcp_server.py       # MCP Server（10 个量化研发与回测工具）
│   │   ├── database.py         # SQLite 持久化（策略、版本、对话、配置）
│   │   └── models.py           # Pydantic 数据模型
│   └── scripts/                # 示例数据生成脚本
├── frontend/
│   └── src/
│       ├── app/                # Next.js 页面与 Dark Editorial 样式系统
│       ├── components/         # StrategyHub、BacktestPanel、EdgeEquityChart、AgentChat、
│       │                       # DataCenterView、CompareView、McpModal、ModelPicker、SettingsModal
│       └── lib/                # API 客户端（含并发分片上传）与统计显著性计算
├── start.bat                   # Windows 一键启动脚本
└── start.sh                    # macOS / Linux 一键启动脚本
```
