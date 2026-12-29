---
description: EdgeFinder 量化引擎性能、MBO 数据规范与统计建模硬约束
---

# EdgeFinder Engineering Rules

## 1. 千万级 1s/MBO 数据性能护栏
- 严禁对百万行以上数据使用 Pandas 逐行操作、`ts.dt.date`、`DatetimeIndex.resample()`、`to_pandas()` 全表转换、`tbl.filter()` 全表拷贝或 Python `for` 循环遍历成交记录。
- 特征计算与回测聚合必须使用纯 NumPy（`np.cumsum` 滑窗、`np.bincount` 直接下标、惰性列代理 `_LazyMboFrame`、宏观块降维体制分类）及 PyArrow 零拷贝 `uint8` 视图。
- 大文件（>20MB Parquet）元数据扫描必须优先走 Parquet 文件脚 $O(1)$ 统计读取，避免首页或列表接口卡顿。
- 多文件 MBO 并行编译须采用低内存流式批处理（约 250 万行/批），防止多进程/多线程整文件 `read_table` 触发 OS 换页。

## 2. Databento CME MBO (`GLBX.MDP3`) 入库规范
- 合约列同时兼容 `contract` 与 `symbol`；过滤含 `-` 的跨期价差，并优先按主动成交（`action == 'T'`）次数锁定主力单腿合约。
- 聚合前必须过滤 `F_SNAPSHOT`（`flags & 32 != 0`）快照行，防止其携带的历史下单时间戳污染时间线。
- 递归扫描本地目录时，必须跳过 `_` 或 `.` 开头的辅助目录（`_context` / `_batch_context` / `_replaced` / `_dbn` / `_meta`）以及 `manifest` / `ledger` 元数据文件。
- 构建 MBO K 线 OHLC 时必须严格使用真实成交价，无成交秒顺延上一笔成交收盘价，严禁回退读取深层盘口远价挂单价污染 `high/low`。

## 3. 量化指标与市场体制建模校验
- 任何新特征或体制分类器必须严格零未来函数，交付前须通过“篡改未来 K 线不改变历史输出”自动化校验。
- 跨周期（`1s`–`1d`）体制判别严禁使用随窗口尺度退化的固定阈值（如原始 Kaufman ER）；应使用尺度无关指标（标准 Wilder True Range、对数价格滚动 OLS $R^2$、对数波动率 $\ln(\text{ATR}/\text{close})$ Z-Score 及周期自适应窗口），并在多个周期上实测分布。
- Pandas 2.x 在本机可能返回 `datetime64[us]`，严禁直接用 `ts.asi8` 假设纳秒精度；统一使用 `ts.to_numpy(dtype="datetime64[ns]").astype(np.int64)` 转换时间戳。

## 4. 前端与本机 Windows 构建约定
- 本仓库在当前 Windows 环境下使用 `npx next build --webpack`（Turbopack 原生 SWC 绑定不可用）。
- 首页初始化不得用 `Promise.all` 将策略列表渲染阻塞在慢速数据源扫描接口上，各模块应独立回填状态。
- TradingView Lightweight Charts 步进/回放视图须将「图表初始化（仅依赖 `id`）」与「数据增量更新（原地 `setData` 并保留可见逻辑区间）」拆分为独立 `useEffect`，禁止点击上一步/下一步销毁重建图表。

## 5. 回测与策略代码强制独立子 Agent 盲审门禁
- 凡编写或重构回测引擎（`backtest_engine.py`）、策略信号引擎、入场 Trigger 或仓位/风控模块，**严禁仅由编写者自查自证**；交付最终回测结论前，**必须派出独立的只读 `research` 子 Agent 执行盲审**。
- 盲审必查清单：
  1. **零未来函数与会话边界**：防跨日 `day_id` 守卫、节假日半日盘强制日内清仓、禁止同 bar 平仓后无缝重入。
  2. **撮合与资金精确对账**：部分止盈/加减仓/反手及 `position_size` 缩放须满足 `sum(trades) == realized_equity_pnl`（`$0.00` 对账）；凡使用固定点位或结构价位 Limit TP / Stop SL 的策略（尤其 `5m` 及以上周期），必须通过 `df.attrs["bracket_trades"]` 走盘中精确挂单通道（同棒冲突保守 SL 优先、限价 TP 零滑点），严禁仅用 `sig` 下一棒开盘平仓近似。
  3. **特征符号与多 Bar 触发同步**：核对 MBO 特征符号定义（如 `mbo_absorption` 与 `delta` 同号、`wall_refill` 方向）、多 Bar Trigger 与关键位触碰窗口及结构止损低/高点对齐。
  4. **策略原著忠实度对照**：若策略源自外部 Playbook、论文、文档或视频，须另派（或同轮指派）子 Agent 对照原始出处逐模型核验规则、关键位与触发器，不得靠记忆臆断。
- 若盲审检出 P0/P1 缺陷，须全部修复后**再次派出子 Agent 复审放行**，方可输出正式排行榜与策略结论。

## 6. 每笔交易自动备注与 TradingView 图表标注协议
- 凡编写依赖关键价位、价值区（VAH/VAL/POC、IVB、盘整箱体）或特定订单流触发形态的策略，应在 `generate_signals(df)` 中通过 `df.attrs["trade_annotations"][signal_bar] = {"note": str, "overlays": [...]}`（或返回 `{"signal": sig, "trade_annotations": ...}`）自动输出每笔交易的判定备注与图表叠加层（支持 `level` 水平射线、`zone` 阴影区域+可选 `mid_price` 虚线、`text` K 线文字标注），以便在 TradingView 回放图表中直观校验策略判定。
- 已落盘回测支持通过 `PATCH /api/runs/{run_id}/trades/{trade_index}/annotations` 或 MCP 工具 `update_trade_annotations` 追加人工/Agent 复盘备注与叠加层（完整协议见 MCP 工具 `get_trade_annotations_schema`）。
- 叠加层（`overlays`）中的 `start_time` / `end_time` 必须统一输出标准 UTC ISO 字符串（`YYYY-MM-DD HH:MM:SS`），禁止直接传整数时间戳（前端 `isoToUnixSec` 同步保持数字兼容作为防御）。

## 7. 量化统计口径、以损定仓与 SQLite 并发规范
- **指标术语红线**：严格区分 **盈利因子（PF / Profit Factor = 总盈利 ÷ 总亏损）** 与 **盈亏比（Payoff Ratio = 均盈 ÷ |均亏|）**，在 UI、Prompt 与分析报告中严禁将 PF 称作盈亏比。
- **严禁基于分页/截断子集算汇总与显著性**：列表接口汇总指标（如 Episode 顶栏 KPI）必须走全表聚合查询；回测落盘 `trades` 保留上限至少 `5,000` 笔，防止 `t-stat` / 达标门槛统计裁决因截断失真。
- **固定风险以损定仓不变量**：按固定 1R 美元风险动态定仓（`qty = floor(risk_usd / (sl_dist * point_value) / step) * step`，如 NQ `step = 0.1` 对应 1 MNQ）时，策略库配置必须保持 `position_size = 1.0`，避免二次缩放。
- **SQLite 并发与经验卡因果隔离**：多线程并发回测须保持 `PRAGMA journal_mode = WAL`、`busy_timeout` 及写锁 `_DB_WRITE_LOCK`；AI 自进化经验卡检索必须严格按 `end_time != '' AND end_time < cur_bar` 过滤，杜绝跨周末/休盘未来信息泄露。
