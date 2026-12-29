"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  Code2,
  Grid3X3,
  History,
  ListOrdered,
  Microscope,
  PanelRightOpen,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { BacktestProgress, BacktestRun, Strategy } from "@/lib/api";
import { computeQuantAnalytics } from "@/lib/quantStats";
import { EdgeEquityChart } from "@/components/EdgeEquityChart";
import { TradeChartModal } from "@/components/TradeChartModal";
import { PythonCodeEditor } from "@/components/PythonCodeEditor";

function fmtSigned(v: number | undefined, suffix = "", digits = 2): string {
  if (v === undefined || Number.isNaN(v)) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(digits)}${suffix}`;
}

function fmtUsd(v: number | undefined): string {
  if (v === undefined || Number.isNaN(v)) return "—";
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

function CellSparkline({
  values,
  color = "#10b981",
  area = false,
}: {
  values: number[];
  color?: string;
  area?: boolean;
}) {
  if (!values || values.length < 2) {
    return (
      <svg viewBox="0 0 92 28" width="92" height="28" className="cal-spark">
        <line x1="2" y1="14" x2="90" y2="14" stroke="rgba(255,255,255,0.12)" strokeDasharray="3 3" />
      </svg>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const w = 92;
  const h = 28;
  const pts = values.map((v, i) => {
    const x = 2 + (i / (values.length - 1)) * (w - 4);
    const y = h - 3 - ((v - min) / range) * (h - 6);
    return { x, y };
  });
  const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const fillD = `${d} L${pts[pts.length - 1].x.toFixed(1)},${h} L${pts[0].x.toFixed(1)},${h} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="cal-spark">
      {area && <path d={fillD} fill={color} fillOpacity="0.14" />}
      <path d={d} fill="none" stroke={color} strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function CellBarChart({ values }: { values: number[] }) {
  if (!values || values.length === 0) return null;
  const maxAbs = Math.max(...values.map((v) => Math.abs(v)), 1);
  const w = 92;
  const h = 28;
  const barW = Math.max(1.5, (w - 4) / values.length - 1);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="cal-spark">
      <line x1="2" y1={h / 2} x2={w - 2} y2={h / 2} stroke="rgba(255,255,255,0.1)" />
      {values.map((v, i) => {
        const bh = Math.max(2, (Math.abs(v) / maxAbs) * (h / 2 - 2));
        const x = 2 + i * (barW + 1);
        const y = v >= 0 ? h / 2 - bh : h / 2;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={barW}
            height={bh}
            rx="0.5"
            fill={v >= 0 ? "#10b981" : "#ef4444"}
            opacity="0.85"
          />
        );
      })}
    </svg>
  );
}

type DetailTab = "overview" | "diagnostics" | "matrix" | "trades" | "code" | "history";

export function BacktestPanel({
  strategy,
  strategies,
  runs,
  selectedRun,
  runningManual,
  backtestProgress,
  isRatio,
  copilotOpen,
  onBackToHub,
  onSelectStrategy,
  onDeleteStrategy,
  onToggleCopilot,
  onChangeIsRatio,
  onSelectRun,
  onRunManualCode,
  onSendDiagnosticsToAI,
  onExtractExperienceCard,
}: {
  strategy: Strategy;
  strategies: Strategy[];
  runs: BacktestRun[];
  selectedRun: BacktestRun | null;
  runningManual: boolean;
  backtestProgress?: BacktestProgress | null;
  isRatio: number;
  copilotOpen: boolean;
  onBackToHub: () => void;
  onSelectStrategy: (id: string) => void;
  onDeleteStrategy: () => void;
  onToggleCopilot: () => void;
  onChangeIsRatio: (ratio: number) => void;
  onSelectRun: (runId: string) => void;
  onRunManualCode: (code: string, splitMode?: "is" | "oos" | "full", overrideRatio?: number) => void;
  onSendDiagnosticsToAI?: (prompt: string) => void;
  onExtractExperienceCard?: () => Promise<void> | void;
}) {
  const [tab, setTab] = useState<DetailTab>("overview");
  const [editableCode, setEditableCode] = useState(strategy.current_code || "");
  const [extractingCard, setExtractingCard] = useState(false);
  const [activeTradeIdx, setActiveTradeIdx] = useState<number | null>(null);

  useEffect(() => {
    setEditableCode(selectedRun?.code || strategy.current_code || "");
  }, [strategy.id, strategy.current_code, selectedRun?.id, selectedRun?.code]);

  const m = selectedRun?.metrics;
  const activeSplitMode = m?.split_mode || "is";

  const latestISRun = useMemo(
    () =>
      runs.find((r) => r.status === "success" && (r.metrics?.split_mode || "is") === "is") || null,
    [runs]
  );
  const latestOOSRun = useMemo(
    () => runs.find((r) => r.status === "success" && r.metrics?.split_mode === "oos") || null,
    [runs]
  );
  const latestFullRun = useMemo(
    () => runs.find((r) => r.status === "success" && r.metrics?.split_mode === "full") || null,
    [runs]
  );

  // Group identical-code runs (IS / OOS / FULL or repeated runs of unchanged code) into single Code Revisions
  const groupedHistory = useMemo(() => {
    const normCode = (c?: string) => (c || "").replace(/\r\n/g, "\n").trim();
    const isGenericNote = (n?: string) =>
      !n || /^Step\s*[123]\s*·/i.test(n.trim()) || n.trim() === "策略回测版本";

    type StageKey = "is" | "oos" | "full";
    interface HistoryGroup {
      key: string;
      revNum: number;
      runs: BacktestRun[];
      stages: Partial<Record<StageKey, BacktestRun>>;
      primaryRun: BacktestRun;
      title: string;
      latestAt: string;
      minVer: number;
      maxVer: number;
    }

    const sorted = [...runs].sort((a, b) => (b.version || 0) - (a.version || 0));
    const groups: HistoryGroup[] = [];
    const byCode = new Map<string, HistoryGroup>();

    for (const r of sorted) {
      const codeKey = normCode(r.code) || `__run_${r.id}`;
      const rawStage = r.metrics?.split_mode;
      const stage: StageKey = rawStage === "oos" ? "oos" : rawStage === "full" ? "full" : "is";

      let g = byCode.get(codeKey);
      if (!g) {
        g = {
          key: codeKey,
          revNum: 0,
          runs: [],
          stages: {},
          primaryRun: r,
          title: r.notes || "策略代码版本",
          latestAt: r.created_at,
          minVer: r.version,
          maxVer: r.version,
        };
        byCode.set(codeKey, g);
        groups.push(g);
      }

      g.runs.push(r);
      if (!g.stages[stage]) {
        g.stages[stage] = r;
      }
      g.minVer = Math.min(g.minVer, r.version);
      g.maxVer = Math.max(g.maxVer, r.version);
      if (isGenericNote(g.title) && !isGenericNote(r.notes)) {
        g.title = r.notes;
      }
    }

    const total = groups.length;
    groups.forEach((g, idx) => {
      g.revNum = total - idx;
      g.primaryRun = g.stages.full || g.stages.oos || g.stages.is || g.runs[0];
    });
    return groups;
  }, [runs]);

  const activeCode = selectedRun?.code || strategy.current_code || "";
  const isPct = Math.round(isRatio * 100);
  const oosPct = 100 - isPct;

  const analytics = useMemo(
    () =>
      selectedRun && selectedRun.status === "success"
        ? computeQuantAnalytics(selectedRun, strategy.initial_capital)
        : null,
    [selectedRun, strategy.initial_capital]
  );

  const ringRadius = 50;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringOffset = ringCirc * (1 - (analytics?.progressPct ?? 0) / 100);

  const oosStale =
    latestOOSRun?.metrics?.is_ratio !== undefined &&
    Math.abs(latestOOSRun.metrics.is_ratio - isRatio) > 0.01;

  return (
    <div className="vs-shell">
      {/* Single-Line Sub-Header (Zero Nested Left Sidebar!) */}
      <header className="vs-subbar">
        <div className="vs-subbar-left">
          {strategies.length > 1 && (
            <select
              className="ef-input"
              value={strategy.id}
              onChange={(e) => onSelectStrategy(e.target.value)}
              aria-label="切换策略"
              style={{ width: 220, height: 32, fontSize: 12.5, padding: "0 10px", borderRadius: 7 }}
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}

          <nav className="vs-tabs" aria-label="策略分析视图">
            <button type="button" className={`vs-tab ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
              总览
            </button>
            <button type="button" className={`vs-tab ${tab === "diagnostics" ? "active" : ""}`} onClick={() => setTab("diagnostics")}>
              反事实诊断
            </button>
            <button type="button" className={`vs-tab ${tab === "matrix" ? "active" : ""}`} onClick={() => setTab("matrix")}>
              统计矩阵
            </button>
            <button type="button" className={`vs-tab ${tab === "trades" ? "active" : ""}`} onClick={() => setTab("trades")}>
              交易明细 <span className="vs-tab-count mono">{selectedRun?.trades?.length ?? 0}</span>
            </button>
            <button type="button" className={`vs-tab ${tab === "code" ? "active" : ""}`} onClick={() => setTab("code")}>
              策略代码
            </button>
            <button type="button" className={`vs-tab ${tab === "history" ? "active" : ""}`} onClick={() => setTab("history")}>
              历史 <span className="vs-tab-count mono">{groupedHistory.length}</span>
            </button>
          </nav>
        </div>

        <div className="vs-subbar-right">
          <div className="desk-seg mono">
            <button
              type="button"
              className={`desk-seg-btn ${activeSplitMode === "is" ? "active" : ""}`}
              onClick={() =>
                latestISRun
                  ? onSelectRun(latestISRun.id)
                  : activeCode.trim() && onRunManualCode(activeCode, "is", isRatio)
              }
            >
              IS {isPct}%
            </button>
            <button
              type="button"
              className={`desk-seg-btn ${activeSplitMode === "oos" ? "active" : ""}`}
              onClick={() =>
                latestOOSRun
                  ? onSelectRun(latestOOSRun.id)
                  : activeCode.trim() && onRunManualCode(activeCode, "oos", isRatio)
              }
            >
              OOS {oosPct}%{oosStale ? " !" : ""}
            </button>
            <button
              type="button"
              className={`desk-seg-btn ${activeSplitMode === "full" ? "active" : ""}`}
              onClick={() =>
                latestFullRun
                  ? onSelectRun(latestFullRun.id)
                  : activeCode.trim() && onRunManualCode(activeCode, "full", isRatio)
              }
            >
              FULL
            </button>
          </div>

          <button
            type="button"
            className="btn-oos"
            style={{ padding: "5px 11px", fontSize: 12 }}
            disabled={runningManual || !activeCode.trim()}
            onClick={() => onRunManualCode(activeCode, "oos", isRatio)}
          >
            <Play size={12} /> {runningManual ? "运行中..." : latestOOSRun ? "重跑 OOS" : "盲测 OOS"}
          </button>

          <button
            type="button"
            className="btn-full"
            style={{ padding: "5px 11px", fontSize: 12 }}
            disabled={runningManual || !activeCode.trim()}
            onClick={() => onRunManualCode(activeCode, "full", isRatio)}
          >
            <Play size={12} /> 全样本
          </button>

          <button
            type="button"
            className="btn-ghost"
            style={{ padding: "5px 7px", color: "var(--crimson)" }}
            title="删除此策略"
            aria-label="删除此策略"
            onClick={onDeleteStrategy}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </header>

      {/* Main Content Stage */}
      <section className="sd-stage" style={{ flex: 1, minHeight: 0 }}>

        {/* Live Backtest Progress Bar */}
        {runningManual && (
          <div
            style={{
              padding: "8px 18px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "rgba(16, 185, 129, 0.05)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div
              className="mono"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                fontSize: 11.5,
              }}
            >
              <span style={{ color: "var(--emerald)", fontWeight: 600 }}>
                {backtestProgress?.stage || "正在执行回测..."}
              </span>
              <span className="text-muted">
                {backtestProgress?.percent ?? 10}% · {(backtestProgress?.elapsed_sec ?? 0).toFixed(1)}s
              </span>
            </div>
            <div
              style={{
                width: "100%",
                height: 5,
                borderRadius: 999,
                background: "rgba(255,255,255,0.08)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${Math.max(5, Math.min(100, backtestProgress?.percent ?? 10))}%`,
                  height: "100%",
                  borderRadius: 999,
                  background: "linear-gradient(90deg, #10b981, #34d399)",
                  transition: "width 180ms ease-out",
                }}
              />
            </div>
          </div>
        )}

        {/* Scrollable Editorial Body */}
        <div className="sd-body">
          {!selectedRun && tab !== "code" ? (
            <div className="empty-state" style={{ marginTop: 60 }}>
              <Activity size={32} className="text-muted" />
              <div style={{ fontSize: 16, fontWeight: 600, color: "var(--text-primary)" }}>
                尚未运行历史回测
              </div>
              <p style={{ maxWidth: 420, fontSize: 13 }}>
                在右侧 AI 策略副驾驶中描述你的交易思路，或切换到「策略代码」直接编写向量化 / Backtrader 策略并运行。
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

          {/* TAB 1: SHIFTR-INSPIRED MODERN MATTE DARK DASHBOARD */}
          {tab === "overview" && selectedRun && selectedRun.status === "success" && analytics && (
            <div className="vs-body" style={{ padding: 0 }}>
              {/* Row 1: 3 Hero Balance / Performance Cards (Shiftr Top Row) */}
              <div className="sh-top-grid">
                <div className="sh-card">
                  <div className="sh-card-head">
                    <span className="sh-card-title">期末净值 · {activeSplitMode.toUpperCase()} v{selectedRun.version}</span>
                    <span className={`sh-delta-pill mono ${(m?.total_return_pct ?? 0) < 0 ? "neg" : ""}`}>
                      {fmtSigned(m?.total_return_pct, "%")}
                    </span>
                  </div>
                  <div className="sh-hero-num mono">
                    {fmtUsd(m?.final_equity ?? strategy.initial_capital + (m?.net_pnl ?? 0))}
                  </div>
                  <div className="sh-card-foot mono">
                    <span>净盈亏 {fmtUsd(m?.net_pnl)}</span>
                    <span>初始 {fmtUsd(strategy.initial_capital)}</span>
                  </div>
                </div>

                <div className="sh-card">
                  <div className="sh-card-head">
                    <span className="sh-card-title">夏普比率 · 统计显著性</span>
                    <span className={`sh-delta-pill mono ${analytics.verdictLevel === "proven" ? "" : analytics.verdictLevel === "promising" ? "warm" : "neg"}`}>
                      {analytics.verdictLevel === "proven" ? "优势成立" : analytics.verdictLevel === "promising" ? "样本积累" : "待验证"}
                    </span>
                  </div>
                  <div className="sh-hero-num mono">
                    {(m?.sharpe_ratio ?? 0).toFixed(2)}
                  </div>
                  <div className="sh-card-foot mono">
                    <span>t-stat {analytics.tStat.toFixed(2)}</span>
                    <span>{analytics.tradeCount} / {analytics.tradesNeeded} 达标笔数</span>
                  </div>
                </div>

                <div className="sh-card">
                  <div className="sh-card-head">
                    <span className="sh-card-title">盈利因子 (PF) · 盈亏比</span>
                    <span className="sh-delta-pill warm mono">
                      Payoff {analytics.payoffRatio.toFixed(2)}×
                    </span>
                  </div>
                  <div className="sh-hero-num mono">
                    {(m?.profit_factor ?? 0).toFixed(2)}
                  </div>
                  <div className="sh-card-foot mono">
                    <span>胜率 {(m?.win_rate_pct ?? 0).toFixed(1)}%</span>
                    <span className="text-crimson">最大回撤 {(m?.max_drawdown_pct ?? 0).toFixed(2)}%</span>
                  </div>
                </div>
              </div>

              {/* Row 2: Shiftr 2-Column Asymmetric Main Grid */}
              <div className="sh-main-grid">
                {/* Left Column: Recent Executions (2x2 Mini-Cards) + IS/OOS/FULL Stages */}
                <div className="sh-col">
                  <div className="sh-card">
                    <div className="sh-card-head">
                      <span className="sh-card-title" style={{ color: "#ECEEF0", fontWeight: 500 }}>
                        最近成交记录（点击看 K 线）
                      </span>
                      <button
                        type="button"
                        onClick={() => setTab("trades")}
                        className="mono"
                        style={{ background: "transparent", border: "none", color: "#e5a95c", fontSize: 11.5, cursor: "pointer" }}
                      >
                        全部 {selectedRun.trades.length} 笔 →
                      </button>
                    </div>

                    <div className="sh-tx-grid mono">
                      {selectedRun.trades.slice(-6).reverse().map((tr, idx) => {
                        const origIdx = selectedRun.trades.length - 1 - idx;
                        const isWin = tr.net_pnl >= 0;
                        return (
                          <button
                            key={`${tr.entry_time}-${origIdx}`}
                            type="button"
                            className="sh-tx-card"
                            onClick={() => setActiveTradeIdx(origIdx)}
                          >
                            <div className="sh-tx-top">
                              <span style={{ color: tr.side === "LONG" ? "#2dd4bf" : "#fb7185", fontWeight: 500 }}>
                                {tr.side}
                              </span>
                              <span>{tr.entry_time.slice(5, 16)}</span>
                            </div>
                            <div className={`sh-tx-pnl ${isWin ? "text-emerald" : "text-crimson"}`}>
                              {tr.net_pnl >= 0 ? "+" : ""}{fmtUsd(tr.net_pnl)}
                            </div>
                            <div className="sh-tx-meta">
                              <span>{tr.qty} 手</span>
                              <span>{tr.r_multiple !== undefined ? `${tr.r_multiple >= 0 ? "+" : ""}${tr.r_multiple.toFixed(2)}R` : `${tr.bars_held} 根`}</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* IS / OOS / FULL Generalization Stages */}
                  <div className="sh-card">
                    <div className="sh-card-head">
                      <span className="sh-card-title" style={{ color: "#ECEEF0", fontWeight: 500 }}>
                        IS → OOS → FULL 泛化验证
                      </span>
                      <span className="mono text-muted" style={{ fontSize: 11.5 }}>
                        切分 {isPct}/{oosPct}
                      </span>
                    </div>
                    <div className="sh-stage-list mono">
                      <div
                        className={`sh-stage-row ${activeSplitMode === "is" ? "active" : ""}`}
                        onClick={() => latestISRun && onSelectRun(latestISRun.id)}
                      >
                        <div>
                          <div style={{ fontSize: 12, color: "#2dd4bf" }}>IS 样本内 ({isPct}%)</div>
                          <div style={{ fontSize: 11, color: "#8e95a2" }}>
                            {latestISRun ? `SR ${latestISRun.metrics.sharpe_ratio?.toFixed(2)} · DD ${latestISRun.metrics.max_drawdown_pct?.toFixed(1)}%` : "尚未运行"}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {latestISRun && (
                            <span className={(latestISRun.metrics.total_return_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"}>
                              {fmtSigned(latestISRun.metrics.total_return_pct, "%")}
                            </span>
                          )}
                          <button
                            type="button"
                            className="sd-mini-run"
                            disabled={runningManual || !activeCode.trim()}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRunManualCode(activeCode, "is", isRatio);
                            }}
                          >
                            重跑
                          </button>
                        </div>
                      </div>

                      <div
                        className={`sh-stage-row ${activeSplitMode === "oos" ? "active" : ""}`}
                        onClick={() => latestOOSRun && onSelectRun(latestOOSRun.id)}
                      >
                        <div>
                          <div style={{ fontSize: 12, color: "#e5a95c" }}>OOS 样本外 ({oosPct}%)</div>
                          <div style={{ fontSize: 11, color: "#8e95a2" }}>
                            {latestOOSRun ? `SR ${latestOOSRun.metrics.sharpe_ratio?.toFixed(2)} · DD ${latestOOSRun.metrics.max_drawdown_pct?.toFixed(1)}%` : "点击右侧盲测"}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {latestOOSRun && (
                            <span className={(latestOOSRun.metrics.total_return_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"}>
                              {fmtSigned(latestOOSRun.metrics.total_return_pct, "%")}
                            </span>
                          )}
                          <button
                            type="button"
                            className="sd-mini-run"
                            disabled={runningManual || !activeCode.trim()}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRunManualCode(activeCode, "oos", isRatio);
                            }}
                          >
                            {latestOOSRun ? "重跑" : "运行"}
                          </button>
                        </div>
                      </div>

                      <div
                        className={`sh-stage-row ${activeSplitMode === "full" ? "active" : ""}`}
                        onClick={() => latestFullRun && onSelectRun(latestFullRun.id)}
                      >
                        <div>
                          <div style={{ fontSize: 12, color: "#f3f4f6" }}>FULL 全样本 (100%)</div>
                          <div style={{ fontSize: 11, color: "#8e95a2" }}>
                            {latestFullRun ? `SR ${latestFullRun.metrics.sharpe_ratio?.toFixed(2)} · DD ${latestFullRun.metrics.max_drawdown_pct?.toFixed(1)}%` : "点击右侧运行"}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {latestFullRun && (
                            <span className={(latestFullRun.metrics.total_return_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"}>
                              {fmtSigned(latestFullRun.metrics.total_return_pct, "%")}
                            </span>
                          )}
                          <button
                            type="button"
                            className="sd-mini-run"
                            disabled={runningManual || !activeCode.trim()}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRunManualCode(activeCode, "full", isRatio);
                            }}
                          >
                            {latestFullRun ? "重跑" : "运行"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Right Column: Hero OpenMarket Carbon Equity Chart + Twin Validation Cards */}
                <div className="sh-col">
                  <div className="sh-card" style={{ padding: "16px 18px 12px" }}>
                    <div className="sh-card-head">
                      <div>
                        <span className="sh-card-title" style={{ color: "#ECEEF0", fontWeight: 500 }}>
                          策略净值与水下回撤曲线
                        </span>
                        <span className="mono text-muted" style={{ fontSize: 11.5, marginLeft: 10 }}>
                          {strategy.symbol} · {strategy.timeframe} · {m?.start_date?.slice(0, 10)} → {m?.end_date?.slice(0, 10)}
                        </span>
                      </div>
                      <span className="mono text-muted" style={{ fontSize: 11.5 }}>
                        单笔期望 <strong className={(m?.expectancy ?? 0) >= 0 ? "text-emerald" : "text-crimson"}>{fmtUsd(m?.expectancy)}</strong>
                      </span>
                    </div>

                    <EdgeEquityChart
                      run={selectedRun}
                      analytics={analytics}
                      initialCapital={strategy.initial_capital}
                    />
                  </div>

                  {/* Twin Institutional Validation Cards (Matching Shiftr Bottom-Right Twin Cards) */}
                  <div className="sh-twin-grid mono">
                    <div className="sh-card">
                      <div className="sh-card-head">
                        <span className="sh-card-title" style={{ color: "#ECEEF0", fontWeight: 500 }}>DSR &amp; CPCV 统计验真</span>
                        <span className="sh-delta-pill">
                          {m?.validation?.dsr ? `DSR ${m.validation.dsr.dsr_pct.toFixed(1)}%` : `t=${analytics.tStat.toFixed(2)}`}
                        </span>
                      </div>
                      <div className="sh-bar-row">
                        <div className="sh-bar-top">
                          <span>DSR 多重检验 (N={m?.validation?.dsr?.n_trials ?? 1})</span>
                          <span style={{ color: "#e5a95c" }}>{m?.validation?.dsr ? `${m.validation.dsr.dsr_pct.toFixed(1)}%` : "—"}</span>
                        </div>
                        <div className="sh-bar-track">
                          <div className="sh-bar-fill" style={{ width: `${Math.min(100, m?.validation?.dsr?.dsr_pct ?? 0)}%` }} />
                        </div>
                      </div>
                      <div className="sh-bar-row">
                        <div className="sh-bar-top">
                          <span>CPCV 正夏普路径 ({m?.validation?.cpcv?.n_paths ?? 15} 路径)</span>
                          <span className="text-emerald">
                            {m?.validation?.cpcv?.available ? `${m.validation.cpcv.positive_oos_ratio_pct.toFixed(0)}% · SR ${m.validation.cpcv.oos_sharpe_median.toFixed(2)}` : "—"}
                          </span>
                        </div>
                        <div className="sh-bar-track">
                          <div className="sh-bar-fill teal" style={{ width: `${Math.min(100, m?.validation?.cpcv?.positive_oos_ratio_pct ?? 0)}%` }} />
                        </div>
                      </div>
                      <div className="sh-card-foot" style={{ paddingTop: 6 }}>
                        <span>基准 SR {m?.validation?.dsr?.sr_benchmark_annualized?.toFixed(2) ?? "—"}</span>
                        <span>PBO 代理 {m?.validation?.cpcv?.available ? `${m.validation.cpcv.pbo_pct.toFixed(0)}%` : "—"}</span>
                      </div>
                    </div>

                    <div className="sh-card">
                      <div className="sh-card-head">
                        <span className="sh-card-title" style={{ color: "#ECEEF0", fontWeight: 500 }}>执行质量 · 队列敏感性</span>
                        <span className="sh-delta-pill warm">
                          {strategy.market_type === "futures" ? `$${strategy.point_value}/pt` : `${Math.round(strategy.position_size * 100)}%`}
                        </span>
                      </div>
                      <div className="sh-bar-row">
                        <div className="sh-bar-top">
                          <span>Limit-TP 穿价留存率</span>
                          <span className="text-emerald">
                            {m?.validation?.queue_fill
                              ? `${(100 - m.validation.queue_fill.exact_touch_pct).toFixed(0)}% (仅触价 ${m.validation.queue_fill.tp_exact_touch}/${m.validation.queue_fill.tp_total})`
                              : "市价/全穿透"}
                          </span>
                        </div>
                        <div className="sh-bar-track">
                          <div
                            className="sh-bar-fill teal"
                            style={{ width: `${m?.validation?.queue_fill ? Math.max(0, 100 - m.validation.queue_fill.exact_touch_pct) : 100}%` }}
                          />
                        </div>
                      </div>
                      <div className="sh-bar-row">
                        <div className="sh-bar-top">
                          <span>胜率 vs 盈亏平衡</span>
                          <span style={{ color: "#e5a95c" }}>
                            {(m?.win_rate_pct ?? 0).toFixed(1)}% / {analytics.breakevenWinRatePct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="sh-bar-track">
                          <div className="sh-bar-fill" style={{ width: `${Math.min(100, m?.win_rate_pct ?? 0)}%` }} />
                        </div>
                      </div>
                      <div className="sh-card-foot" style={{ paddingTop: 6 }}>
                        <span>50% 排队保守净利</span>
                        <span className="text-emerald">
                          {m?.validation?.queue_fill ? fmtUsd(m.validation.queue_fill.conservative_50pct_net_pnl) : fmtUsd(m?.net_pnl)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Below-the-fold Full 15-Metric Matrix */}
              <div className="sd-section-head" style={{ marginTop: 4 }}>
                <span className="sd-section-title">完整统计矩阵 (15 项指标)</span>
                <span className="mono text-muted" style={{ fontSize: 11.5 }}>
                  {analytics.verdictSummary}
                </span>
              </div>
              {renderMatrix(m, analytics, selectedRun)}
            </div>
          )}

          {/* TAB 1.5: COUNTERFACTUAL DIAGNOSTICS & 5-REGIME SLICING */}
          {tab === "diagnostics" && selectedRun && selectedRun.status === "success" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="sd-section-head">
                <div>
                  <span className="sd-section-title">反事实复盘诊断 & 市场体制切片 (R² + 波动率)</span>
                  <span className="mono text-muted" style={{ fontSize: 11.5, marginLeft: 10 }}>
                    v{selectedRun.version} · {activeSplitMode.toUpperCase()} · 风险基准 1R = 1.5×ATR
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {onExtractExperienceCard && (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={extractingCard}
                      style={{ padding: "5px 11px", fontSize: 12 }}
                      onClick={async () => {
                        setExtractingCard(true);
                        try {
                          await onExtractExperienceCard();
                        } finally {
                          setExtractingCard(false);
                        }
                      }}
                    >
                      <BookmarkPlus size={13} />{" "}
                      {extractingCard ? "沉淀中..." : "沉淀为经验卡"}
                    </button>
                  )}
                  {onSendDiagnosticsToAI && m?.diagnostics && (
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ padding: "5px 11px", fontSize: 12 }}
                      onClick={() => {
                        const d = m.diagnostics!;
                        const prompt =
                          `请根据当前 v${selectedRun.version} (${activeSplitMode.toUpperCase()}) 的反事实复盘诊断定向优化策略：\n` +
                          `- 总净 R: ${d.net_r_total >= 0 ? "+" : ""}${d.net_r_total}R，期望 R: ${d.expectancy_r >= 0 ? "+" : ""}${d.expectancy_r}R，利润捕获率: ${d.capture_ratio_pct}%\n` +
                          `- 扫损反转率: ${d.stop_hunt_rate_pct}%，追高/杀跌被套率: ${d.breakout_trap_rate_pct}%，提前止盈错失: +${d.premature_exit_r}R\n` +
                          `- 自动诊断结论：\n${d.weakness_summary.map((w) => `  * ${w}`).join("\n")}\n\n` +
                          `请针对上述主要弱点（如体制过滤、Volume Profile 接受/拒绝过滤、微结构吸收或动态止盈止损）优化 generate_signals(df) 并保持参数简洁防过拟合。`;
                        onSendDiagnosticsToAI(prompt);
                      }}
                    >
                      <Sparkles size={13} /> 发给 AI 定向优化
                    </button>
                  )}
                </div>
              </div>

              {!m?.diagnostics ? (
                <div className="empty-state" style={{ padding: 48 }}>
                  该历史版本在升级前生成，不含反事实诊断数据。点击右上角重新运行一次回测即可自动生成。
                </div>
              ) : (
                <>
                  {/* Net R & Counterfactual KPI Grid */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                      gap: 10,
                    }}
                  >
                    <div className="cal-card" style={{ padding: "12px 14px" }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        总净 R / 单笔期望 R
                      </div>
                      <div
                        className={`mono ${
                          m.diagnostics.net_r_total >= 0 ? "text-emerald" : "text-crimson"
                        }`}
                        style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}
                      >
                        {fmtSigned(m.diagnostics.net_r_total, "R")}
                      </div>
                      <div className="mono text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                        期望 {fmtSigned(m.diagnostics.expectancy_r, "R")} · 捕获率{" "}
                        {m.diagnostics.capture_ratio_pct}%
                      </div>
                    </div>

                    <div className="cal-card" style={{ padding: "12px 14px" }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        平均 MAE / MFE (R)
                      </div>
                      <div className="mono" style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                        <span className="text-crimson">{m.diagnostics.avg_mae_r.toFixed(2)}R</span>
                        <span className="text-muted"> / </span>
                        <span className="text-emerald">+{m.diagnostics.avg_mfe_r.toFixed(2)}R</span>
                      </div>
                      <div className="mono text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                        均盈 +{m.diagnostics.avg_win_r.toFixed(2)}R · 均亏{" "}
                        {m.diagnostics.avg_loss_r.toFixed(2)}R
                      </div>
                    </div>

                    <div className="cal-card" style={{ padding: "12px 14px" }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        扫损反转率 (平仓后 {m.diagnostics.counterfactual_horizon} K线)
                      </div>
                      <div
                        className={`mono ${
                          m.diagnostics.stop_hunt_rate_pct >= 35 ? "text-crimson" : "text-emerald"
                        }`}
                        style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}
                      >
                        {m.diagnostics.stop_hunt_rate_pct.toFixed(1)}%
                      </div>
                      <div className="text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                        亏损平仓后迅速顺向走出 ≥1R
                      </div>
                    </div>

                    <div className="cal-card" style={{ padding: "12px 14px" }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        追高/杀跌被套率
                      </div>
                      <div
                        className={`mono ${
                          m.diagnostics.breakout_trap_rate_pct >= 28 ? "text-crimson" : "text-emerald"
                        }`}
                        style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}
                      >
                        {m.diagnostics.breakout_trap_rate_pct.toFixed(1)}%
                      </div>
                      <div className="text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                        入场 5 根 K 线内即回撤 ≥0.75R
                      </div>
                    </div>

                    <div className="cal-card" style={{ padding: "12px 14px" }}>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        提前止盈错失延伸
                      </div>
                      <div
                        className="mono"
                        style={{
                          fontSize: 20,
                          fontWeight: 700,
                          marginTop: 4,
                          color: m.diagnostics.premature_exit_r >= 0.85 ? "#f59e0b" : undefined,
                        }}
                      >
                        +{m.diagnostics.premature_exit_r.toFixed(2)}R
                      </div>
                      <div className="text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                        盈利单平仓后平均继续延伸 R
                      </div>
                    </div>
                  </div>

                  {/* Weakness Summary Box */}
                  <div className="cal-card" style={{ padding: "14px 16px" }}>
                    <div
                      className="mono text-muted"
                      style={{ fontSize: 11, letterSpacing: "0.06em", marginBottom: 8 }}
                    >
                      COUNTERFACTUAL DIAGNOSTIC SUMMARY
                    </div>
                    <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                      {m.diagnostics.weakness_summary.map((item, i) => (
                        <li key={i} style={{ lineHeight: 1.55 }}>
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* 5-Regime Performance Breakdown Table */}
                  <div className="data-table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>市场体制 (Regime)</th>
                          <th>交易笔数</th>
                          <th>胜率</th>
                          <th>盈利因子 (PF)</th>
                          <th>单笔期望 R</th>
                          <th>净盈亏</th>
                        </tr>
                      </thead>
                      <tbody className="mono">
                        {m.diagnostics.regime_breakdown.map((row) => (
                          <tr key={row.regime}>
                            <td style={{ fontFamily: "inherit", fontWeight: 600 }}>
                              {row.label}
                              <span className="mono text-muted" style={{ fontSize: 10.5, marginLeft: 6 }}>
                                {row.regime}
                              </span>
                            </td>
                            <td>{row.trades}</td>
                            <td>{row.trades > 0 ? `${row.win_rate_pct.toFixed(1)}%` : "—"}</td>
                            <td>{row.trades > 0 ? row.profit_factor.toFixed(2) : "—"}</td>
                            <td
                              className={
                                row.expectancy_r > 0
                                  ? "text-emerald"
                                  : row.expectancy_r < 0
                                  ? "text-crimson"
                                  : "text-muted"
                              }
                            >
                              {row.trades > 0 ? fmtSigned(row.expectancy_r, "R") : "—"}
                            </td>
                            <td
                              className={
                                row.net_pnl > 0
                                  ? "text-emerald"
                                  : row.net_pnl < 0
                                  ? "text-crimson"
                                  : "text-muted"
                              }
                            >
                              {row.trades > 0 ? fmtUsd(row.net_pnl) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 2: FULL STATISTICAL MATRIX + MONTHLY */}
          {tab === "matrix" && selectedRun && selectedRun.status === "success" && analytics && (
            <>
              <div className="sd-section-head">
                <span className="sd-section-title">完整统计矩阵 (Statistical Matrix)</span>
                <span className="mono text-muted" style={{ fontSize: 11.5 }}>
                  v{selectedRun.version} · {activeSplitMode.toUpperCase()} · {m?.bars_count?.toLocaleString()} bars
                </span>
              </div>
              {renderMatrix(m, analytics, selectedRun)}
            </>
          )}

          {/* TAB 3: TRADES */}
          {tab === "trades" && selectedRun && (
            <div className="data-table-wrap">
              {selectedRun.trades.length === 0 ? (
                <div className="empty-state" style={{ padding: 48 }}>
                  本次回测未产生已平仓交易记录。
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>方向</th>
                      <th>开仓时间</th>
                      <th>平仓时间</th>
                      <th>开仓价</th>
                      <th>平仓价</th>
                      <th>数量</th>
                      <th>手续费</th>
                      <th>净盈亏</th>
                      <th>净 R</th>
                      <th>体制</th>
                      <th>持仓K线</th>
                    </tr>
                  </thead>
                  <tbody className="mono">
                    {selectedRun.trades.map((t, idx) => (
                      <tr
                        key={idx}
                        onClick={() => setActiveTradeIdx(idx)}
                        style={{ cursor: "pointer" }}
                        title="点击在 TradingView K 线图上查看此笔交易"
                      >
                        <td className="text-muted">{idx + 1}</td>
                        <td>
                          <span
                            className={`badge ${
                              t.side === "LONG" ? "badge-futures" : "badge-crypto"
                            }`}
                          >
                            {t.side}
                          </span>
                        </td>
                        <td>{t.entry_time.slice(0, 16)}</td>
                        <td>{t.exit_time.slice(0, 16)}</td>
                        <td>{t.entry_price.toFixed(2)}</td>
                        <td>{t.exit_price.toFixed(2)}</td>
                        <td>{t.qty}</td>
                        <td className="text-muted">${t.commission.toFixed(2)}</td>
                        <td className={t.net_pnl >= 0 ? "text-emerald" : "text-crimson"}>
                          {t.net_pnl >= 0 ? "+" : "-"}${Math.abs(t.net_pnl).toFixed(2)}
                        </td>
                        <td
                          className={
                            (t.r_multiple ?? 0) >= 0 ? "text-emerald" : "text-crimson"
                          }
                        >
                          {t.r_multiple !== undefined ? fmtSigned(t.r_multiple, "R") : "—"}
                        </td>
                        <td className="text-muted" style={{ fontSize: 11 }}>
                          {t.entry_regime || "—"}
                        </td>
                        <td className="text-muted">{t.bars_held}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* TAB 4: CODE */}
          {tab === "code" && (
            <div className="code-panel">
              <div className="code-toolbar">
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                  支持 <span className="mono text-emerald">generate_signals(df)</span> 向量化百倍引擎与{" "}
                  <span className="mono">bt.Strategy</span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setEditableCode(selectedRun?.code || strategy.current_code || "")}
                  >
                    <RotateCcw size={13} /> 重置
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={runningManual}
                    onClick={() => onRunManualCode(editableCode, "is", isRatio)}
                  >
                    <Play size={13} /> {runningManual ? "回测中..." : `Step 1 (IS ${isPct}%)`}
                  </button>
                  <button
                    type="button"
                    className="btn-oos"
                    disabled={runningManual}
                    onClick={() => onRunManualCode(editableCode, "oos", isRatio)}
                  >
                    <Play size={13} /> Step 2 (OOS {oosPct}%)
                  </button>
                  <button
                    type="button"
                    className="btn-full"
                    disabled={runningManual}
                    onClick={() => onRunManualCode(editableCode, "full", isRatio)}
                  >
                    <Play size={13} /> Step 3 (全样本)
                  </button>
                </div>
              </div>
              <PythonCodeEditor
                value={editableCode}
                onChange={setEditableCode}
                minHeight={460}
              />
            </div>
          )}

          {/* TAB 5: HISTORY (Grouped by Identical Code Revision, merging IS/OOS/FULL) */}
          {tab === "history" && (
            <div className="history-list">
              {groupedHistory.length === 0 && (
                <div className="text-muted" style={{ padding: 24, textAlign: "center", fontSize: 13 }}>
                  暂无历史回测版本
                </div>
              )}
              {groupedHistory.map((g) => {
                const isGroupSelected = g.runs.some((r) => r.id === selectedRun?.id);
                const verSpan = g.minVer === g.maxVer ? `v${g.maxVer}` : `v${g.minVer}–v${g.maxVer}`;
                const stageDefs: Array<{ key: "is" | "oos" | "full"; label: string }> = [
                  { key: "is", label: "IS 样本内" },
                  { key: "oos", label: "OOS 样本外" },
                  { key: "full", label: "FULL 全样本" },
                ];

                return (
                  <div
                    key={g.key}
                    role="button"
                    tabIndex={0}
                    className={`history-card ${isGroupSelected ? "selected" : ""}`}
                    onClick={() => {
                      onSelectRun(g.primaryRun.id);
                      setTab("overview");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectRun(g.primaryRun.id);
                        setTab("overview");
                      }
                    }}
                  >
                    <div className="history-card-head">
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
                        <span className="history-rev-pill mono">REV #{g.revNum}</span>
                        <span className="history-ver-span mono">{verSpan}</span>
                        {g.runs.length > 1 && (
                          <span className="history-merge-pill mono">已合并 {g.runs.length} 次运行</span>
                        )}
                        {isGroupSelected && <span className="history-active-pill mono">当前查看</span>}
                        <span className="history-card-title">{g.title}</span>
                      </div>
                      <div className="history-card-meta mono">
                        <span className="text-muted">{g.latestAt.replace("T", " ").slice(0, 19)}</span>
                        <span className="history-open-cue">
                          查看回测 <ArrowRight size={13} />
                        </span>
                      </div>
                    </div>

                    <div className="history-stage-grid">
                      {stageDefs.map(({ key, label }) => {
                        const sr = g.stages[key];
                        if (!sr) {
                          return (
                            <div key={key} className="history-stage-slot is-empty mono">
                              <span className={`oos-mode-pill ${key}`}>{key.toUpperCase()}</span>
                              <span className="text-muted" style={{ fontSize: 11.5 }}>未运行</span>
                            </div>
                          );
                        }
                        const isStageActive = selectedRun?.id === sr.id;
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`history-stage-slot is-ready mono ${isStageActive ? "is-active" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectRun(sr.id);
                              setTab("overview");
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                <span className={`oos-mode-pill ${key}`}>{key.toUpperCase()}</span>
                                <span style={{ fontSize: 11, color: "#94a3b8" }}>{label}</span>
                              </span>
                              <span style={{ fontSize: 10.5, color: "#64748b" }}>v{sr.version}</span>
                            </div>
                            {sr.status === "success" ? (
                              <div className="history-stage-metrics">
                                <span
                                  className={(sr.metrics.total_return_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"}
                                  style={{ fontWeight: 600 }}
                                >
                                  {fmtSigned(sr.metrics.total_return_pct, "%")}
                                </span>
                                <span>SR {sr.metrics.sharpe_ratio?.toFixed(2)}</span>
                                <span className="text-crimson">DD {sr.metrics.max_drawdown_pct?.toFixed(1)}%</span>
                                <span className="text-muted">{sr.metrics.total_trades} 笔</span>
                              </div>
                            ) : (
                              <span className="text-crimson" style={{ fontSize: 11.5 }}>运行报错</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {activeTradeIdx !== null && selectedRun && selectedRun.trades[activeTradeIdx] && (
        <TradeChartModal
          strategy={strategy}
          runId={selectedRun.id}
          trades={selectedRun.trades}
          tradeIndex={activeTradeIdx}
          onChangeIndex={(nextIdx) => setActiveTradeIdx(nextIdx)}
          onTradeUpdated={(idx, updatedTrade) => {
            selectedRun.trades[idx] = updatedTrade;
          }}
          onClose={() => setActiveTradeIdx(null)}
        />
      )}
    </div>
  );
}

function renderMatrix(
  m: BacktestRun["metrics"] | undefined,
  analytics: ReturnType<typeof computeQuantAnalytics>,
  selectedRun: BacktestRun
) {
  return (
    <>
      <div className="cal-matrix">
        <div className="cal-cell">
          <div className="cal-cell-head">NET RETURN</div>
          <div className="cal-cell-mid">
            <span
              className={`cal-cell-val mono ${
                (m?.total_return_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"
              }`}
            >
              {fmtSigned(m?.total_return_pct, "%")}
            </span>
            <CellSparkline
              values={analytics.equitySpark}
              color={(m?.total_return_pct ?? 0) >= 0 ? "#10b981" : "#ef4444"}
            />
          </div>
          <div className="cal-cell-sub">期末 {fmtUsd(m?.final_equity)}</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">CAGR 年化收益</div>
          <div className="cal-cell-mid">
            <span
              className={`cal-cell-val mono ${
                (m?.cagr_pct ?? 0) >= 0 ? "text-emerald" : "text-crimson"
              }`}
            >
              {fmtSigned(m?.cagr_pct, "%")}
            </span>
            <CellSparkline values={analytics.equitySpark} color="#94a3b8" />
          </div>
          <div className="cal-cell-sub">基准 {fmtSigned(m?.benchmark_return_pct, "%")}</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">SHARPE</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{(m?.sharpe_ratio ?? 0).toFixed(2)}</span>
            <CellSparkline values={analytics.rollingExpSpark} color="#10b981" />
          </div>
          <div className="cal-cell-sub">风险调整后年化收益</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">SORTINO</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{(m?.sortino_ratio ?? 0).toFixed(2)}</span>
            <CellSparkline values={analytics.rollingExpSpark} color="#34d399" />
          </div>
          <div className="cal-cell-sub">仅惩罚下行波动</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">PROFIT FACTOR</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{(m?.profit_factor ?? 0).toFixed(2)}</span>
            <CellSparkline values={analytics.rollingPfSpark} color="#10b981" />
          </div>
          <div className="cal-cell-sub">总盈利 ÷ 总亏损</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">MAX DRAWDOWN</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono text-crimson">
              {(m?.max_drawdown_pct ?? 0).toFixed(2)}%
            </span>
            <CellSparkline values={analytics.drawdownSpark} color="#ef4444" area />
          </div>
          <div className="cal-cell-sub">峰值最大回落 {fmtUsd(m?.max_drawdown_abs)}</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">TIME UNDER WATER</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono text-crimson">
              {analytics.timeUnderWaterPct.toFixed(1)}%
            </span>
            <CellSparkline values={analytics.drawdownSpark} color="#f87171" />
          </div>
          <div className="cal-cell-sub">处于历史高点下方占比</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">WIN RATE</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{(m?.win_rate_pct ?? 0).toFixed(1)}%</span>
            <CellSparkline values={analytics.rollingWinSpark} color="#10b981" />
          </div>
          <div className="cal-cell-sub">
            多 {m?.long_trades ?? 0} / 空 {m?.short_trades ?? 0}
          </div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">EXPECTANCY</div>
          <div className="cal-cell-mid">
            <span
              className={`cal-cell-val mono ${
                (m?.expectancy ?? 0) >= 0 ? "text-emerald" : "text-crimson"
              }`}
            >
              {fmtUsd(m?.expectancy)}
            </span>
            <CellSparkline values={analytics.rollingExpSpark} color="#10b981" />
          </div>
          <div className="cal-cell-sub">单笔平均净期望</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">PAYOFF RATIO</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{analytics.payoffRatio.toFixed(2)}×</span>
            <CellBarChart values={analytics.tradePnlBars} />
          </div>
          <div className="cal-cell-sub">
            均盈 {fmtUsd(m?.avg_win)} / 均亏 {fmtUsd(m?.avg_loss)}
          </div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">MAX LOSS STREAK</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono text-amber">{analytics.maxLossStreak} 连亏</span>
            <CellBarChart values={analytics.tradePnlBars} />
          </div>
          <div className="cal-cell-sub">历史最长连续亏损笔数</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">CALMAR</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{(m?.calmar_ratio ?? 0).toFixed(2)}</span>
            <CellSparkline values={analytics.drawdownSpark} color="#f59e0b" />
          </div>
          <div className="cal-cell-sub">CAGR ÷ 最大回撤</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">EDGE CONCENTRATION</div>
          <div className="cal-cell-mid">
            <span
              className={`cal-cell-val mono ${
                analytics.edgeConcentrationPct > 60 ? "text-amber" : ""
              }`}
            >
              {analytics.edgeConcentrationPct.toFixed(1)}%
            </span>
            <CellBarChart values={analytics.tradePnlBars} />
          </div>
          <div className="cal-cell-sub">前 5 笔大赚占总盈利比</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">RECOVERY FACTOR</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{analytics.recoveryFactor.toFixed(2)}</span>
            <CellSparkline values={analytics.equitySpark} color="#10b981" />
          </div>
          <div className="cal-cell-sub">总收益 ÷ 最大回撤</div>
        </div>

        <div className="cal-cell">
          <div className="cal-cell-head">SAMPLE &amp; HOLD</div>
          <div className="cal-cell-mid">
            <span className="cal-cell-val mono">{m?.total_trades ?? 0} 笔</span>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              {m?.bars_count?.toLocaleString()} bars
            </span>
          </div>
          <div className="cal-cell-sub">平均持仓 {m?.avg_bars_held ?? 0} 根 K 线</div>
        </div>
      </div>

      {selectedRun.monthly_returns && selectedRun.monthly_returns.length > 0 && (
        <div className="monthly-strip">
          <div className="chart-title">月度收益率分布 (Monthly Returns)</div>
          <div className="monthly-grid">
            {selectedRun.monthly_returns.map((mr) => (
              <div
                key={mr.month}
                className={`month-cell mono ${mr.return_pct >= 0 ? "pos" : "neg"}`}
              >
                <span className="month-label">{mr.month}</span>
                <span className="month-val">
                  {mr.return_pct >= 0 ? "+" : ""}
                  {mr.return_pct.toFixed(2)}%
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
