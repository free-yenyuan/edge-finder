"use client";

import React, { useState } from "react";
import { ArrowUp, Menu, PlayCircle, X } from "lucide-react";
import {
  CODE_HISTORY_VERSIONS,
  EXECUTION_TRADES,
  PYTHON_SNIPPET,
  REFLEXION_CARDS,
  REGIME_BREAKDOWN,
  STRATEGY_LEDGER,
  STUDIO_AUDIT_EXTRA,
  type ExecutionTradeRow,
  type StrategyLedgerItem,
} from "../data/mockData";
import { EquityOverlayChart } from "./EquityOverlayChart";
import { OrderflowFootprintStage } from "./OrderflowFootprintStage";

export interface StrategyStudioViewProps {
  readonly strategyId: string;
  readonly onBackToHub: () => void;
  readonly onToggleMobileDock: () => void;
}

type StudioTab = "overview" | "ledger" | "code" | "history";
type RailTab = "copilot" | "memory";

export function StrategyStudioView({
  strategyId,
  onBackToHub,
  onToggleMobileDock,
}: StrategyStudioViewProps) {
  const strategy: StrategyLedgerItem =
    STRATEGY_LEDGER.find((s) => s.id === strategyId) ?? STRATEGY_LEDGER[0];

  const [activeTab, setActiveTab] = useState<StudioTab>("overview");
  const [railTab, setRailTab] = useState<RailTab>("copilot");
  const [activeStep, setActiveStep] = useState<"is" | "oos" | "full">("is");
  const [rangeWindow, setRangeWindow] = useState<"3M" | "6M" | "1Y" | "ALL">("1Y");
  const [autoBacktest, setAutoBacktest] = useState<boolean>(true);
  const [promptText, setPromptText] = useState<string>("");
  const [replayTrade, setReplayTrade] = useState<ExecutionTradeRow | null>(null);

  return (
    <section className="op-viewport" aria-label="Strategy Studio">
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "8px 16px" }}>
        <div className="op-strip-title">
          <button
            type="button"
            className="op-icon-btn op-mobile-toggle"
            onClick={onToggleMobileDock}
            aria-label="Toggle Navigation"
          >
            <Menu size={15} />
          </button>
          <button
            type="button"
            onClick={onBackToHub}
            className="op-strip-sub"
            style={{ background: "none", border: "none", cursor: "pointer", fontSize: 13 }}
          >
            策略总览
          </button>
          <span className="op-strip-sub">/</span>
          <span>
            {strategy.instrument} {strategy.timeframe} · {strategy.name}
          </span>
          <span className="op-badge-neutral op-mono">Run #042</span>
        </div>

        <div className="op-pill-group" role="group" aria-label="三步验证流程">
          <button
            type="button"
            className={`op-pill op-mono ${activeStep === "is" ? "active op-text-emerald" : ""}`}
            onClick={() => setActiveStep("is")}
          >
            样本内 IS 70%
          </button>
          <button
            type="button"
            className={`op-pill op-mono ${activeStep === "oos" ? "active op-text-emerald" : ""}`}
            onClick={() => setActiveStep("oos")}
          >
            样本外盲测 OOS 30%
          </button>
          <button
            type="button"
            className={`op-pill op-mono ${activeStep === "full" ? "active op-text-emerald" : ""}`}
            onClick={() => setActiveStep("full")}
          >
            全样本 FULL
          </button>
        </div>
      </header>

      {/* Inline Statistical Audit Strip */}
      <div
        className="op-mono"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 18,
          padding: "7px 18px",
          borderBottom: "1px solid var(--op-border)",
          fontSize: 11.5,
          flexWrap: "wrap",
        }}
      >
        <span>
          <span className="op-text-muted">盈利因子 </span>
          <span className="op-text-emerald">{strategy.profitFactor.toFixed(2)}</span>
        </span>
        <span>
          <span className="op-text-muted">盈亏比 </span>
          <span>{strategy.payoffRatio.toFixed(2)}</span>
        </span>
        <span>
          <span className="op-text-muted">胜率 </span>
          <span>{strategy.winRatePct.toFixed(1)}%</span>
        </span>
        <span>
          <span className="op-text-muted">夏普 </span>
          <span className="op-text-emerald">{strategy.sharpe.toFixed(2)}</span>
        </span>
        <span>
          <span className="op-text-muted">15路径 CPCV </span>
          <span className="op-text-emerald">{STUDIO_AUDIT_EXTRA.cpcvPassRate}</span>
        </span>
        <span>
          <span className="op-text-muted">队列滑点 </span>
          <span>{STUDIO_AUDIT_EXTRA.queueFillSensitivity}</span>
        </span>
      </div>

      <div className="op-scroll">
        <div className="op-grid-70-30">
          {/* Left 70% Analytical Stage — 3 Core Tabs (Per-Trade L3 Replay opens from Trade rows) */}
          <div className="op-pane-border-r" style={{ display: "flex", flexDirection: "column" }}>
            <div className="op-tabs" role="tablist">
              {(
                [
                  ["overview", "概览与 6 体制"],
                  ["ledger", "成交明细"],
                  ["code", "Python 向量代码"],
                  ["history", "代码历史"],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tabId}
                  className={`op-tab ${activeTab === tabId ? "active" : ""}`}
                  onClick={() => setActiveTab(tabId)}
                >
                  {label}
                  {tabId === "history" && (
                    <span className="op-mono op-text-muted" style={{ marginLeft: 6, fontSize: 10.5 }}>
                      42
                    </span>
                  )}
                </button>
              ))}
            </div>

            {activeTab === "overview" ? (
              <div style={{ display: "flex", flexDirection: "column" }}>
                <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                  <EquityOverlayChart
                    strategies={[strategy]}
                    rangeWindow={rangeWindow}
                    onChangeRange={setRangeWindow}
                  />
                </div>

                <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                  <div className="op-section-kicker op-mono">
                    <span>6 体制稳健性矩阵</span>
                    <span className="op-text-emerald">样本外审计通过</span>
                  </div>
                  <table className="op-table">
                    <thead>
                      <tr>
                        <th>市场体制</th>
                        <th className="num">笔数</th>
                        <th className="num">胜率</th>
                        <th className="num">盈利因子</th>
                        <th className="num">盈亏比</th>
                        <th className="num">净 R</th>
                      </tr>
                    </thead>
                    <tbody>
                      {REGIME_BREAKDOWN.map((row) => (
                        <tr key={row.label}>
                          <td style={{ fontWeight: 500 }}>{row.label}</td>
                          <td className="num op-mono op-text-secondary">{row.trades}</td>
                          <td className="num op-mono">{row.winRatePct.toFixed(1)}%</td>
                          <td className={`num op-mono ${row.strong ? "op-text-emerald" : ""}`}>
                            {row.pf.toFixed(2)}
                          </td>
                          <td className="num op-mono op-text-secondary">{row.payoff.toFixed(2)}</td>
                          <td className="num op-mono op-text-emerald">+{row.netR.toFixed(1)}R</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="op-pane">
                  <div className="op-section-kicker op-mono">
                    <span>Recent Executions (Click Replay L3 for Per-Trade Orderflow)</span>
                    <button
                      type="button"
                      className="op-pill op-mono"
                      onClick={() => setActiveTab("ledger")}
                    >
                      View All
                    </button>
                  </div>
                  <table className="op-table">
                    <thead>
                      <tr>
                        <th>Trade</th>
                        <th>Side</th>
                        <th className="num">Entry / Exit</th>
                        <th className="num">Net R</th>
                        <th className="num">Orderflow</th>
                      </tr>
                    </thead>
                    <tbody>
                      {EXECUTION_TRADES.map((t) => (
                        <tr key={t.id} onClick={() => setReplayTrade(t)}>
                          <td className="op-mono">
                            {t.id} <span className="op-text-muted">{t.time}</span>
                          </td>
                          <td>
                            <span
                              className={
                                t.side === "LONG"
                                  ? "op-badge-emerald op-mono"
                                  : "op-badge-crimson op-mono"
                              }
                            >
                              {t.side}
                            </span>
                          </td>
                          <td className="num op-mono op-text-secondary">
                            {t.entry} → {t.exit}
                          </td>
                          <td
                            className={`num op-mono ${
                              t.netR >= 0 ? "op-text-emerald" : "op-text-crimson"
                            }`}
                          >
                            {t.netR >= 0 ? `+${t.netR.toFixed(2)}R` : `${t.netR.toFixed(2)}R`}
                          </td>
                          <td className="num">
                            <button
                              type="button"
                              className="op-btn-secondary op-mono"
                              style={{ padding: "4px 8px", fontSize: 11 }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setReplayTrade(t);
                              }}
                            >
                              <PlayCircle size={12} />
                              <span>Replay L3</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : activeTab === "ledger" ? (
              <div className="op-pane">
                <div className="op-section-kicker op-mono">
                  <span>成交明细 · 单笔点击「L3 复盘」查看逐笔订单流</span>
                  <span>胜率 58.4% · 均盈 +1.94R · MFE 捕获率 74%</span>
                </div>
                <table className="op-table">
                  <thead>
                    <tr>
                      <th>单号 / 时间</th>
                      <th>方向</th>
                      <th className="num">入场 → 出场</th>
                      <th className="num">净 R / 盈亏</th>
                      <th>判定备注</th>
                      <th className="num">订单流</th>
                    </tr>
                  </thead>
                  <tbody>
                    {EXECUTION_TRADES.map((t) => (
                      <tr key={t.id} onClick={() => setReplayTrade(t)}>
                        <td className="op-mono">
                          <div>{t.id}</div>
                          <div className="op-text-muted" style={{ fontSize: 10.5 }}>{t.time}</div>
                        </td>
                        <td>
                          <span
                            className={
                              t.side === "LONG"
                                ? "op-badge-emerald op-mono"
                                : "op-badge-crimson op-mono"
                            }
                          >
                            {t.side}
                          </span>
                        </td>
                        <td className="num op-mono op-text-secondary">
                          {t.entry} → {t.exit}
                        </td>
                        <td
                          className={`num op-mono ${
                            t.pnlUsd >= 0 ? "op-text-emerald" : "op-text-crimson"
                          }`}
                        >
                          <div>{t.netR >= 0 ? `+${t.netR.toFixed(2)}R` : `${t.netR.toFixed(2)}R`}</div>
                          <div className="op-text-muted" style={{ fontSize: 10.5 }}>
                            {t.pnlUsd >= 0 ? `+$${t.pnlUsd}` : `-$${Math.abs(t.pnlUsd)}`}
                          </div>
                        </td>
                        <td className="op-text-secondary">{t.note}</td>
                        <td className="num">
                          <button
                            type="button"
                            className="op-btn-secondary op-mono"
                            style={{ padding: "4px 8px", fontSize: 11, whiteSpace: "nowrap" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setReplayTrade(t);
                            }}
                          >
                            <PlayCircle size={12} />
                            <span>L3 复盘</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : activeTab === "history" ? (
              <div style={{ display: "flex", flexDirection: "column" }}>
                <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                  <div className="op-section-kicker op-mono">
                    <span>回测与代码迭代历史</span>
                    <span className="op-text-emerald">共 42 个版本 · 对比 #041 → #042</span>
                  </div>
                  <table className="op-table">
                    <thead>
                      <tr>
                        <th>版本 / 时间</th>
                        <th>阶段</th>
                        <th className="num">盈利因子</th>
                        <th className="num">胜率</th>
                        <th className="num">夏普</th>
                        <th>变更摘要</th>
                      </tr>
                    </thead>
                    <tbody>
                      {CODE_HISTORY_VERSIONS.map((rev) => (
                        <tr key={rev.runId} onClick={() => setActiveTab("code")}>
                          <td className="op-mono">
                            <div style={{ fontWeight: 600 }}>{rev.runId}</div>
                            <div className="op-text-muted" style={{ fontSize: 11 }}>
                              {rev.timestamp}
                            </div>
                          </td>
                          <td>
                            <span
                              className={
                                rev.stage === "FULL"
                                  ? "op-badge-emerald op-mono"
                                  : "op-badge-neutral op-mono"
                              }
                            >
                              {rev.stage}
                            </span>
                          </td>
                          <td className="num op-mono op-text-emerald">{rev.profitFactor.toFixed(2)}</td>
                          <td className="num op-mono">{rev.winRatePct.toFixed(1)}%</td>
                          <td className="num op-mono">{rev.sharpe.toFixed(2)}</td>
                          <td className="op-text-secondary">{rev.summary}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="op-pane">
                  <div className="op-section-kicker op-mono">
                    <span>代码差异对比 · Run #041 → Run #042 (+6 / -2)</span>
                    <button
                      type="button"
                      className="op-badge-emerald op-mono"
                      style={{ cursor: "pointer" }}
                      onClick={() => setActiveTab("code")}
                    >
                      回滚至 #041
                    </button>
                  </div>
                  <pre
                    className="op-subcard op-mono"
                    style={{ fontSize: 11.5, lineHeight: 1.65, overflowX: "auto" }}
                  >
                    <div className="op-text-muted">43  # 2. 零未来函数守卫: 盘口吸收与点差过滤</div>
                    <div className="op-text-crimson" style={{ background: "var(--op-crimson-wash)", padding: "1px 6px" }}>
                      -   long_cond = (df[&quot;low&quot;] &lt;= vp[&quot;val&quot;] + 1.5) &amp; (mbo[&quot;mbo_absorption&quot;] &gt; 2.1)
                    </div>
                    <div className="op-text-emerald" style={{ background: "var(--op-emerald-wash)", padding: "1px 6px" }}>
                      +   spread_ok = (df[&quot;ask_px_00&quot;] - df[&quot;bid_px_00&quot;]) &lt;= 0.50
                    </div>
                    <div className="op-text-emerald" style={{ background: "var(--op-emerald-wash)", padding: "1px 6px" }}>
                      +   long_cond = (df[&quot;low&quot;] &lt;= vp[&quot;val&quot;] + 1.5) &amp; (mbo[&quot;mbo_absorption&quot;] &gt; 2.1) &amp; spread_ok
                    </div>
                  </pre>
                </div>
              </div>
            ) : (
              <div className="op-pane">
                <div className="op-section-kicker op-mono">
                  <span>strategy_nq_opening_drive.py · 零未来函数守卫</span>
                  <span className="op-badge-emerald">AST 语法校验通过 · 0 错误</span>
                </div>
                <pre
                  className="op-subcard op-mono"
                  style={{
                    overflowX: "auto",
                    fontSize: 12,
                    lineHeight: 1.65,
                    color: "var(--op-ink-primary)",
                  }}
                >
                  {PYTHON_SNIPPET}
                </pre>
              </div>
            )}
          </div>

          {/* Right 30% Docked AI Copilot & Reflexion Memory Rail */}
          <aside style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div>
              <div className="op-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === "copilot"}
                  className={`op-tab ${railTab === "copilot" ? "active" : ""}`}
                  onClick={() => setRailTab("copilot")}
                >
                  AI 副驾驶
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === "memory"}
                  className={`op-tab ${railTab === "memory" ? "active" : ""}`}
                  onClick={() => setRailTab("memory")}
                >
                  Reflexion 经验库
                </button>
              </div>

              <div className="op-pane" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {railTab === "copilot" && (
                  <div className="op-subcard">
                    <div className="op-section-kicker op-mono" style={{ marginBottom: 6 }}>
                      <span className="op-text-emerald">Diagnostic · IS vs OOS</span>
                      <span>Run #042</span>
                    </div>
                    <p className="op-text-secondary" style={{ fontSize: 12.5, maxWidth: "65ch" }}>
                      OOS regime decay is minimal (<span className="op-mono">-4.2% PF</span>). Absorption edge
                      holds during NY Open high-volatility imbalance, but degrades when 1s spread widens
                      beyond <span className="op-mono">2t</span>.
                    </p>
                  </div>
                )}

                {REFLEXION_CARDS.map((card) => (
                  <div key={card.id} className="op-subcard">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 6,
                      }}
                    >
                      <span
                        className={
                          card.kind === "EDGE" ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"
                        }
                      >
                        {card.kind}
                      </span>
                      <span className="op-mono op-text-muted" style={{ fontSize: 11 }}>
                        {card.similarity.toFixed(2)} sim
                      </span>
                    </div>
                    <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 12.5 }}>{card.title}</div>
                    <p className="op-text-secondary" style={{ fontSize: 12, lineHeight: 1.5 }}>
                      {card.summary}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setPromptText("");
              }}
              style={{
                padding: "12px 16px",
                borderTop: "1px solid var(--op-border)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={autoBacktest}
                    onChange={(e) => setAutoBacktest(e.target.checked)}
                    style={{ accentColor: "var(--op-emerald)" }}
                  />
                  <span className="op-text-secondary">Auto-Backtest on IS</span>
                </label>
                <span className="op-mono op-text-muted">PIT Isolated</span>
              </div>

              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  className="op-input"
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder="Ask Copilot to refine entry..."
                  aria-label="Ask AI Copilot"
                />
                <button type="submit" className="op-btn-primary" aria-label="Send Prompt" style={{ padding: "0 10px" }}>
                  <ArrowUp size={14} />
                </button>
              </div>
            </form>
          </aside>
        </div>
      </div>

      {/* Per-Trade L3 Orderflow Replay Modal */}
      {replayTrade && (
        <div
          className="op-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Trade ${replayTrade.id} Orderflow Replay`}
          style={{ paddingTop: "6vh" }}
          onClick={() => setReplayTrade(null)}
        >
          <div
            className="op-modal"
            style={{ width: "min(960px, 94vw)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="op-strip">
              <div className="op-strip-title op-mono">
                <span>Trade {replayTrade.id}</span>
                <span className="op-badge-emerald">{replayTrade.side}</span>
                <span className="op-strip-sub">{replayTrade.note}</span>
              </div>
              <button
                type="button"
                className="op-icon-btn"
                aria-label="Close Orderflow Replay"
                onClick={() => setReplayTrade(null)}
              >
                <X size={15} />
              </button>
            </div>
            <OrderflowFootprintStage strategySymbol={strategy.instrument} />
          </div>
        </div>
      )}
    </section>
  );
}
