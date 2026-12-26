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

## 4. 前端与本机 Windows 构建约定
- 本仓库在当前 Windows 环境下使用 `npx next build --webpack`（Turbopack 原生 SWC 绑定不可用）。
- 首页初始化不得用 `Promise.all` 将策略列表渲染阻塞在慢速数据源扫描接口上，各模块应独立回填状态。
