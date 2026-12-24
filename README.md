# EdgeFinder — AI 量化策略研发与 Backtrader 回测工作台

EdgeFinder 是一款面向期货与加密货币交易员的 AI 量化策略回测平台：
- **新建策略**：支持芝加哥期货（CME `ES` / `NQ` / `GC`，内置合约乘数、点值与固定滑点/手续费）及加密货币（`BTCUSDT` / `ETHUSDT` 等，按比例手续费与滑点）。
- **AI Agent 对话研发**：接入任意 OpenAI 兼容大模型（OpenAI / DeepSeek / Gemini / OpenRouter / 本地模型），自动将交易想法编写为 **Backtrader** 策略代码并即时回测；代码运行报错时支持自动修复重试。未配置 API Key 时内置演示模式开箱即用。
- **Backtrader 事件驱动回测引擎**：独立子进程安全执行，输出净值曲线、Buy & Hold 基准对比、水下回撤曲线、月度收益热力格、完整成交明细及 Sharpe / Sortino / Calmar / Profit Factor / 胜率 / 期望收益等核心指标。
- **多策略横向对比**：一屏对比所有策略的收益、夏普、回撤与叠加归一化净值曲线。
- **本地期货数据 & 加密数据同步**：支持直接将本地 CSV / Parquet 行情放入 `backend/data/` 或在界面中上传，也支持一键拉取 Binance 公开 K 线数据。

## 快速启动

### 1. 启动后端（FastAPI + Backtrader）

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python scripts/generate_sample_data.py   # 可选：生成示例本地数据
uvicorn app.main:app --reload --port 8000
```

### 2. 启动前端（Next.js）

```bash
cd frontend
npm install
npm run dev
```

打开浏览器访问 `http://localhost:3000`。

## 导入自己的本地 CME 期货数据

将你的 `ES` / `NQ` / `GC` 等历史行情文件（`.csv` 或 `.parquet`）命名为 `<SYMBOL>_<TIMEFRAME>.csv`（例如 `ES_1h.csv`、`NQ_15m.csv`、`GC_1d.csv`）放入 `backend/data/` 目录，或在网页左下角 **设置 → 数据源管理** 中直接上传。

支持的列名（大小写不敏感）：`timestamp`（或 `datetime` / `date` / `time`）、`open`、`high`、`low`、`close`、`volume`。
