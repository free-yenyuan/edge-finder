"use client";

import React, { useEffect, useState } from "react";
import { Activity, Code2, History, ListOrdered, Play } from "lucide-react";
import type { BacktestRun, Strategy } from "@/lib/api";
import { DrawdownChart, EquityChart } from "./Charts";

type TabKey = "performance" | "code" | "trades" | "history";

function fmtSignedPct(v?: number): string {
  if (v === undefined || Number.isNaN(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtUsd(v?: number): string {
  if (v === undefined || Number.isNaN(v)) return "—";
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function BacktestPanel({
  strategy,
  runs,
  selectedRun,
  runningManual,
  onSelectRun,
  onRunManualCode,
}: {
  strategy: Strategy;
  runs: BacktestRun[];
  selectedRun: BacktestRun | null;
  runningManual: boolean;
  onSelectRun: (runId: string) => void;
  onRunManualCode: (code: string) => void;
}) {
  const [tab, setTab] = useState<TabKey>("performance");
  const [codeDraft, setCodeDraft] = useState(selectedRun?.code || strategy.current_code || "");

  useEffect(() => {
    setCodeDraft(selectedRun?.code || strategy.current_code || "");
  }, [selectedRun?.id, strategy.id, strategy.current_code, selectedRun?.code]);

  const m = selectedRun?.metrics;

  return (
    <section className="workbench-pane" aria-label="策略回测结果分析工作台">
      <div className="pane-header">
        <div className="tab-bar">
          <button
            className={`tab-btn ${tab === "performance" ? "active" : ""}`}
            onClick={() => setTab("performance")}
          >
            <Activity size={14} /> 回测表现
          </button>
          <button
            className={`tab-btn ${tab === "code" ? "active" : ""}`}
            onClick={() => setTab("code")}
          >
            <Code2 size={14} /> 策略代码
          </button>
          <button
            className={`tab-btn ${tab === "trades" ? "active" : ""}`}
            onClick={() => setTab("trades")}
          >
            <ListOrdered size={14} /> 交易明细
            {selectedRun?.trades ? (
              <span className="badge badge-neutral mono">{selectedRun.trades.length}</span>
            ) : null}
          </button>
          <button
            className={`tab-btn ${tab === "history" ? "active" : ""}`}
            onClick={() => setTab("history")}
          >
            <History size={14} /> 历史版本
            <span className="badge badge-neutral mono">{runs.length}</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {selectedRun && (
            <span className="badge badge-neutral mono">
              v{selectedRun.version} · {m?.engine || "Backtrader"}
            </span>
          )}
        </div>
      </div>

      <div className="workbench-body">
        {!selectedRun && tab !== "code" ? (
          <div className="empty-state">
            <Activity size={32} className="text-muted" />
            <div style={{ fontSize: 15, fontWeight: 500, color: "var(--text-primary)" }}>
              尚未运行历史回测
            </div>
            <p style={{ maxWidth: 400, fontSize: 13 }}>
              在左侧对话框中向 AI Agent 描述你的交易想法，或切换到「策略代码」直接编写 Backtrader 策略并运行。
            </p>
          </div>
        ) : null}

        {selectedRun?.status === "error" && (
          <div className="error-banner mono">
            <strong>回测执行报错 (v{selectedRun.version})：</strong>
            {"\n"}
            {selectedRun.error_message}
          </div>
        )}

        {tab === "performance" && selectedRun && selectedRun.status === "success" && (
          <>
            <div className="kpi-strip">
              <div className="kpi-card">
                <span className="kpi-label">总收益率</span>
                <span
                  className={`kpi-value mono ${
                    (m?.total_return_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"
                  }`}
                >
                  {fmtSignedPct(m?.total_return_pct)}
                </span>
                <span className="kpi-sub mono">净盈亏 {fmtUsd(m?.net_pnl)}</span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">夏普比率 (Sharpe)</span>
                <span className="kpi-value mono">{m?.sharpe_ratio?.toFixed(2) ?? "—"}</span>
                <span className="kpi-sub mono">Sortino {m?.sortino_ratio?.toFixed(2) ?? "—"}</span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">最大回撤</span>
                <span className="kpi-value mono text-crimson">
                  {m?.max_drawdown_pct !== undefined ? `${m.max_drawdown_pct.toFixed(2)}%` : "—"}
                </span>
                <span className="kpi-sub mono">{fmtUsd(m?.max_drawdown_abs)}</span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">胜率 (Win Rate)</span>
                <span className="kpi-value mono">
                  {m?.win_rate_pct !== undefined ? `${m.win_rate_pct.toFixed(1)}%` : "—"}
                </span>
                <span className="kpi-sub mono">
                  多 {m?.long_trades ?? 0} / 空 {m?.short_trades ?? 0}
                </span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">盈亏比 (Profit Factor)</span>
                <span className="kpi-value mono">{m?.profit_factor?.toFixed(2) ?? "—"}</span>
                <span className="kpi-sub mono">单笔期望 {fmtUsd(m?.expectancy)}</span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">成交笔数</span>
                <span className="kpi-value mono">{m?.total_trades ?? 0}</span>
                <span className="kpi-sub mono">均持 {m?.avg_bars_held ?? 0} 根K线</span>
              </div>
            </div>

            <EquityChart
              data={selectedRun.equity_curve}
              initialCapital={m?.initial_capital || strategy.initial_capital}
            />
            <DrawdownChart data={selectedRun.drawdown_curve} />

            <div className="stats-grid">
              <div className="stat-row-card">
                <span className="text-muted">期末权益</span>
                <span className="mono">{fmtUsd(m?.final_equity)}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">年化收益 (CAGR)</span>
                <span className="mono">{fmtSignedPct(m?.cagr_pct)}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">买入持有基准</span>
                <span className="mono text-blue">{fmtSignedPct(m?.benchmark_return_pct)}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">Calmar 比率</span>
                <span className="mono">{m?.calmar_ratio?.toFixed(2) ?? "—"}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">平均盈利单</span>
                <span className="mono text-emerald">{fmtUsd(m?.avg_win)}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">平均亏损单</span>
                <span className="mono text-crimson">{fmtUsd(m?.avg_loss)}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">回测 K 线数</span>
                <span className="mono">{m?.bars_count?.toLocaleString() ?? "—"}</span>
              </div>
              <div className="stat-row-card">
                <span className="text-muted">测试区间</span>
                <span className="mono" style={{ fontSize: 11.5 }}>
                  {m?.start_date?.slice(0, 10)} → {m?.end_date?.slice(0, 10)}
                </span>
              </div>
            </div>

            {selectedRun.monthly_returns.length > 0 && (
              <div className="monthly-strip">
                <div className="chart-title">月度收益率分布 (Monthly Returns)</div>
                <div className="monthly-grid">
                  {selectedRun.monthly_returns.map((mr) => (
                    <div
                      key={mr.month}
                      className={`month-cell ${mr.return_pct >= 0 ? "pos" : "neg"}`}
                    >
                      <span className="month-label mono">{mr.month}</span>
                      <span className="month-val mono">
                        {mr.return_pct >= 0 ? "+" : ""}
                        {mr.return_pct.toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {tab === "code" && (
          <div className="code-panel">
            <div className="code-toolbar">
              <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                基于 <strong style={{ color: "var(--text-primary)" }}>Backtrader</strong> 引擎 · 需定义{" "}
                <code className="mono">class UserStrategy(bt.Strategy)</code>
              </div>
              <button
                type="button"
                id="manual-run-btn"
                className="btn-primary"
                disabled={runningManual || !codeDraft.trim()}
                onClick={() => onRunManualCode(codeDraft)}
              >
                {runningManual ? <span className="spinner" /> : <Play size={13} />}
                {runningManual ? "正在运行回测..." : "运行 Backtrader 回测"}
              </button>
            </div>
            <textarea
              className="code-textarea"
              value={codeDraft}
              onChange={(e) => setCodeDraft(e.target.value)}
              spellCheck={false}
              placeholder="在此编辑 Backtrader 策略代码，或直接在左侧与 AI Agent 对话生成..."
            />
          </div>
        )}

        {tab === "trades" && selectedRun && (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>方向</th>
                  <th>开仓时间</th>
                  <th>平仓时间</th>
                  <th>数量</th>
                  <th>开仓价</th>
                  <th>平仓价</th>
                  <th>手续费</th>
                  <th>净盈亏 (USD)</th>
                  <th>持仓 K 线</th>
                </tr>
              </thead>
              <tbody>
                {selectedRun.trades.map((t, idx) => (
                  <tr key={idx}>
                    <td className="mono text-muted">{idx + 1}</td>
                    <td>
                      <span
                        className={`badge mono ${
                          t.side === "LONG" ? "badge-crypto" : "badge-futures"
                        }`}
                      >
                        {t.side}
                      </span>
                    </td>
                    <td className="mono">{t.entry_time}</td>
                    <td className="mono">{t.exit_time}</td>
                    <td className="mono">{t.qty}</td>
                    <td className="mono">{t.entry_price.toLocaleString()}</td>
                    <td className="mono">{t.exit_price.toLocaleString()}</td>
                    <td className="mono text-muted">${t.commission.toFixed(2)}</td>
                    <td
                      className={`mono ${
                        t.net_pnl >= 0 ? "text-emerald" : "text-crimson"
                      }`}
                    >
                      {t.net_pnl >= 0 ? "+" : ""}
                      {fmtUsd(t.net_pnl)}
                    </td>
                    <td className="mono text-muted">{t.bars_held}</td>
                  </tr>
                ))}
                {selectedRun.trades.length === 0 && (
                  <tr>
                    <td colSpan={10} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                      本次回测未产生已平仓交易记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === "history" && (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>版本</th>
                  <th>状态</th>
                  <th>说明</th>
                  <th>总收益率</th>
                  <th>Sharpe</th>
                  <th>最大回撤</th>
                  <th>交易数</th>
                  <th>时间</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr
                    key={r.id}
                    style={{
                      cursor: "pointer",
                      background:
                        selectedRun?.id === r.id ? "rgba(16,185,129,0.08)" : undefined,
                    }}
                    onClick={() => {
                      onSelectRun(r.id);
                      setTab("performance");
                    }}
                  >
                    <td className="mono">v{r.version}</td>
                    <td>
                      <span
                        className={`badge ${
                          r.status === "success" ? "badge-crypto" : "badge-futures"
                        }`}
                      >
                        {r.status === "success" ? "成功" : "报错"}
                      </span>
                    </td>
                    <td style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {r.notes || "—"}
                    </td>
                    <td
                      className={`mono ${
                        (r.metrics?.total_return_pct ?? 0) >= 0
                          ? "text-emerald"
                          : "text-crimson"
                      }`}
                    >
                      {fmtSignedPct(r.metrics?.total_return_pct)}
                    </td>
                    <td className="mono">{r.metrics?.sharpe_ratio?.toFixed(2) ?? "—"}</td>
                    <td className="mono text-crimson">
                      {r.metrics?.max_drawdown_pct !== undefined
                        ? `${r.metrics.max_drawdown_pct.toFixed(2)}%`
                        : "—"}
                    </td>
                    <td className="mono">{r.metrics?.total_trades ?? "—"}</td>
                    <td className="mono text-muted">{r.created_at.slice(0, 19).replace("T", " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
