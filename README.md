<div align="center">

<img src="frontend/src/app/icon.svg" alt="EdgeFinder Logo" width="60" height="60" />

# EdgeFinder

[![GitHub stars](https://img.shields.io/github/stars/free-yenyuan/edge-finder?style=social)](https://github.com/free-yenyuan/edge-finder/stargazers)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=next.js&logoColor=white)](https://nextjs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![CME MBO L3](https://img.shields.io/badge/CME-GLBX.MDP3%20L3%20MBO-34D399)](https://databento.com/)
[![MCP Ready](https://img.shields.io/badge/MCP-Server%20Ready-34D399)](https://modelcontextprotocol.io/)

> ⚡ **面向 CME 期货（`GLBX.MDP3` L3 逐笔委托流）与加密货币的极速量化回测、订单流足迹复盘与 AI 自进化研究平台**

[**产品预览**](#-产品预览) · [**核心能力**](#-核心能力) · [**性能实测**](#-性能实测) · [**快速开始**](#-快速开始) · [**策略范式**](#-策略编写范式) · [**数据接入**](#-数据接入与市场支持) · [**MCP 集成**](#-mcp-server-接入)

</div>

> [!TIP]
> **为什么做 EdgeFinder？** 传统回测框架（如 Backtrader）跑 4,000 万行 1s MBO 数据动辄数十分钟，且缺乏 L3 盘口撮合、订单流足迹复盘与过拟合统计审计。EdgeFinder 用纯 NumPy 向量化内核将 2 年 1s 全量回测压到 **3.9 秒**，并把 **策略研发 → 盘中精确撮合 → 订单流复盘 → Prop 蒙特卡洛评估 → AI 经验进化** 串成一个闭环工作台。

---

## 🖥️ 产品预览

<p align="center">
  <img src="docs/assets/preview-hub.png" alt="EdgeFinder Research Hub" width="900" /><br>
  <sub><b>策略总览 · Research Hub（Obsidian Precision）</b> — 悬浮垂直空间导航 + 策略注册库叠加对比 + 实时 Prop FHT 双屏障快检</sub>
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/preview-studio.png" alt="Strategy Studio" width="100%" /><br>
      <sub><b>策略工作台 · Strategy Studio（70/30 非对称）</b><br>IS/OOS/FULL 验证、6 体制稳健性矩阵、Python AST Lint 编辑器、代码 Diff 历史与常驻 AI 副驾驶</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/preview-orderflow.png" alt="OpenMarket Orderflow Canvas" width="100%" /><br>
      <sub><b>单笔 L3 订单流复盘 · Orderflow Modal</b><br>原生 Tick 步进 Bid×Ask 足迹图、L3 挂单热图、背靠背 Delta+VP（VAH/VWAP/POC/VAL）与策略标注</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/preview-prop-lab.png" alt="Prop & Portfolio Lab" width="100%" /><br>
      <sub><b>Prop 组合实验室 · Dual-Barrier Monte Carlo</b><br>多策略相关性热力图 + 真实分位路径 FHT 双屏障扇形图（含日内限亏硬熔断与 Micro/Mini 仓位推荐）</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/preview-episodes.png" alt="AI Episode Replay" width="100%" /><br>
      <sub><b>AI 逐棒自进化回放 · Reflexion Episodes</b><br>严格零未来函数 HTF/LTF 逐棒推演 + 因果隔离经验卡召回与自我进化</sub>
    </td>
  </tr>
</table>

---

## ✨ 核心能力

| 模块 | 核心亮点 |
|------|----------|
| **⚡ 极速回测内核** | 纯 NumPy 向量化 `FastVectorEngine`（兼容 `Backtrader`），支持盘中精确 `Limit-TP / Stop-SL` 挂单撮合、`$0.00` 资金对账、固定 1R 以损定仓与实时分阶段进度条 |
| **🛡️ 机构级防过拟合审计** | `IS → OOS → FULL` 三步切分、**DSR（Deflated Sharpe Ratio）**、**15-Path Purged & Embargoed CPCV**、95% 随机运气置信带、盘口限价队列成交敏感性测试 |
| **📊 订单流足迹与 L3 热图** | 自研高分 Canvas 订单流引擎：品种最小 Tick 价格轴缩放、动态聚合 Bid×Ask 足迹图、Bookmap 风格 L3 挂单热图、背靠背 Delta + Volume Profile、自动绘制策略关键位/区域标注 |
| **🔬 全层级微结构因子** | 开箱即用 **L1 OHLCV / L2 10 档盘口 / L3 MBO 逐笔委托流（12 维因子：OFI、吸收、冰山补墙、假墙撤单） / 滚动 Volume Profile / OPT 期权微结构雷达** |
| **🧭 反事实复盘与 6 体制切片** | 净 R 结算、MAE/MFE 利润捕获率、平仓后扫损反转/提前止盈诊断；基于尺度无关 $R^2$ 与对数波动率 Z-Score 切分 6 种市场体制 |
| **📝 Python 策略编辑器与代码历史** | 内置 JetBrains Mono 语法高亮、实时 Python `ast.parse` 语法与防未来函数 Lint、EdgeFinder 量化 API 自动补全、相同代码 IS/OOS/FULL 自动合并与逐行 LCS 代码 Diff 回滚 |
| **🎯 Prop Firm 双屏障蒙特卡洛** | 基于 First-Hitting-Time 双屏障与日内限亏硬熔断模型，输出真实 `P10–P90` 分位路径扇形图、通关/爆仓概率、相关性矩阵与 Micro/Mini 合约仓位推荐 |
| **🤖 AI 副驾驶 & Reflexion 记忆库** | 支持任意 OpenAI 兼容模型；内置逐棒自进化回测与因果隔离经验卡（`EDGE` / `PITFALL`），按余弦相似度自动召回历史经验辅助迭代 |
| **🔌 MCP Server 外部集成** | 原生支持 Model Context Protocol（`stdio` / `streamable-http` / `sse`），外部 Agent 可直接查数、写策略、跑三步验证、追加图表标注与读写经验卡 |

---

## ⚡ 性能实测

| 场景 | 数据规模 | 实测耗时 | 核心技术 |
|------|---------|----------|----------|
| **Databento MBO 流式编译** | **128 亿行**（2 年 499 天 `GLBX.MDP3`） | **`~3.9 分钟`**（`54.7M 行/秒`） | 零拷贝 `uint8` ASCII 视图 + 单遍 6 通道 `np.bincount` + 12 线程低内存批处理 |
| **1s MBO 全量向量化回测** | **4,056 万行**（2 年 NQ 1s） | **`~3.9 秒`**（IS 70% `~2.8 秒`） | 纯 NumPy `cumsum` / 惰性列代理 `_LazyMboFrame`（较事件驱动提速 ~200×） |
| **1m 常规回测** | **380 万行** | **`< 1 秒`** | 向量化信号 + 盘中精确 Bracket 撮合 |
| **超大 Parquet 元数据扫描** | **1.15 GB**（4,056 万行） | **`~69 ms`** | Parquet 文件脚 $O(1)$ 统计信息直读 |

---

## 🚀 快速开始

### 方式一：一键脚本启动（推荐）

- **Windows**：双击或运行根目录下的 `start.bat`
- **macOS / Linux**：运行 `./start.sh`

### 方式二：手动启动前后端

#### 1. 启动后端（FastAPI + NumPy / PyArrow）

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

#### 2. 启动前端（Next.js 16）

```bash
cd frontend
npm install
npm run dev
# 注：Windows 环境如遇 Turbopack/SWC 原生绑定异常，请使用：
# npx next dev --webpack
```

启动完成后访问：
- **量化工作台**：`http://localhost:3000`
- **后端 API 文档**：`http://localhost:8000/docs`

---

## 🧩 策略编写范式

推荐使用纯向量化入口 `generate_signals(df)`（仍完全兼容传统 `class UserStrategy(bt.Strategy):`）：

```python
import numpy as np
import pandas as pd

def generate_signals(df: pd.DataFrame) -> np.ndarray:
    # 可直接调用内置零未来函数微结构特征：
    # mbo = compute_mbo_features(df)                  # L3 MBO 12 维订单流因子（OFI/吸收/冰山补墙）
    # vp  = compute_volume_profile_features(df)       # 滚动 Volume Profile（POC/VAH/VAL/接受/拒绝）
    # l2  = compute_l2_features(df, levels=10)        # L2 10 档动态 OFI 与补墙评分
    # opt = compute_options_features(df, "BTCOPT")    # OPT 期权微结构雷达（IV/RR25/Gamma Wall）
    # vix = align_symbol(df, "VIX")                   # 跨品种零前瞻对齐

    fast = df["close"].rolling(10).mean()
    slow = df["close"].rolling(30).mean()
    sig = np.zeros(len(df), dtype=np.int8)
    sig[fast > slow] = 1
    sig[fast < slow] = -1
    return sig
```

> [!NOTE]
> 如需在逐笔订单流复盘图中自动绘制关键价位（`level`）、价值区/箱体（`zone`）与文字判定理由（`text`），可在 `generate_signals(df)` 中写入 `df.attrs["trade_annotations"][bar_idx]`；盘中精确固定止盈止损挂单可写入 `df.attrs["bracket_trades"]`。

---

## 📦 数据接入与市场支持

| 数据层级 | 支持格式 / 来源 | 核心字段与特性 |
|---------|----------------|----------------|
| **L1 OHLCV** | CSV / Parquet / **Binance 一键同步** | `timestamp, open, high, low, close, volume`，内置 CME 期货（`NQ/ES/GC`）与加密合约规格 |
| **L2 深度盘口** | CSV / Parquet（10 档+） | `bid_px_00..09` / `ask_px_00..09` / `bid_sz` / `ask_sz`，支持真实深度吃单撮合 |
| **L3 MBO 逐笔委托** | Databento `GLBX.MDP3`（支持 **100GB+ 本地目录零拷贝直读**） | 自动过滤跨期价差与 `F_SNAPSHOT` 快照行、锁定主力合约，按真实成交构建 OHLC 与原生 Tick 足迹 |
| **OPT 期权雷达** | CSV / Parquet | `atm_iv, iv_near, iv_far, rr25, call_wall, put_wall, net_gamma` |

> 进入网页 **数据源** 页面即可拖拽上传（大文件自动 `16MB×4` 并发分片直传），或直接粘贴本机目录路径原地流式入库；也可手动将 `<SYMBOL>_<TIMEFRAME>.parquet` 放入 `backend/data/` 目录自动识别。

---

## 🔌 MCP Server 接入

点击界面左侧导航栏的 **MCP** 按钮可一键复制当前环境的接入配置，或直接命令行启动：

```bash
cd backend

# stdio 模式（适用于 Claude Desktop / Cursor / Codex 等 Agent 客户端）
./.venv/Scripts/python -m app.mcp_server --transport stdio

# Streamable HTTP 模式（默认监听 127.0.0.1:8001）
./.venv/Scripts/python -m app.mcp_server --transport streamable-http --host 127.0.0.1 --port 8001
```

<details>
<summary><strong>查看 MCP 暴露的工具清单</strong></summary>

- **数据管理**：`list_datasets`、`sync_binance_data`
- **策略与回测**：`list_strategies`、`get_strategy`、`create_strategy`、`delete_strategy`、`run_backtest`、`run_three_step_validation`、`compare_strategies`
- **复盘标注与 AI 记忆**：`get_trade_annotations_schema`、`update_trade_annotations`、`chat_with_agent`、`search_experience_cards`、`save_experience_card`

</details>

---

## 📁 项目结构

<details>
<summary><strong>点击展开完整目录树</strong></summary>

```text
edge-finder/
├── backend/
│   ├── app/
│   │   ├── main.py             # FastAPI 接口、异步回测进度、MBO 足迹 K 线、Prop 模拟与分片上传
│   │   ├── backtest_engine.py  # FastVector 引擎、盘中精确挂单撮合、VP/L2/MBO/OPT 因子与 6 体制切片
│   │   ├── quant_validation.py # DSR/PSR、15-Path CPCV、盘口队列敏感性与 Prop 双屏障蒙特卡洛
│   │   ├── episode_engine.py   # AI 逐棒自进化回测引擎（零未来函数 + Reflexion 因果隔离经验卡）
│   │   ├── data_loader.py      # O(1) Parquet 元数据、54.7M/s 多核 MBO 编译与 Binance 同步
│   │   ├── memory.py           # 零依赖研发经验记忆库（自动沉淀与余弦相似度召回）
│   │   ├── agent.py            # OpenAI 兼容 AI 策略副驾驶
│   │   ├── mcp_server.py       # Model Context Protocol Server
│   │   └── database.py         # SQLite WAL 并发持久化层
│   └── scripts/                # 示例数据生成脚本
├── frontend/
│   └── src/
│       ├── app/                # Next.js 16 页面、Obsidian Precision 悬浮空间导航与品牌图标
│       ├── components/         # StrategyHub、BacktestPanel、PythonCodeEditor、CompareView、EpisodeReplayView、
│       │                       # OpenMarketOrderflowCanvas、TradeChartModal、DataCenterView、AgentChat
│       └── redesign/           # Obsidian Precision 样式令牌（obsidian-precision.css）与设计规范
│       └── lib/                # API 客户端与统计显著性工具
├── docs/assets/                # README 产品实拍截图
├── start.bat                   # Windows 一键启动
└── start.sh                    # macOS / Linux 一键启动
```

</details>

---

## ⚠️ 免责声明

本项目仅供量化研究与学习交流使用，不构成任何投资或交易建议。期货与加密货币交易具有高杠杆与高波动风险，请谨慎评估并自行承担风险。
