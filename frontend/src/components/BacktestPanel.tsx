"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  PanelRightOpen,
  Play,
  PlayCircle,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { BacktestProgress, BacktestRun, Strategy, TradeRecord } from "@/lib/api";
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

function fmtSignedUsd(v: number | undefined): string {
  if (v === undefined || Number.isNaN(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

interface DiffLine {
  kind: "ctx" | "add" | "del" | "sep";
  oldLine?: number;
  newLine?: number;
  text: string;
}

function computeCodeDiff(oldCode: string, newCode: string, contextLines = 3): {
  lines: DiffLine[];
  added: number;
  removed: number;
} {
  const a = oldCode.replace(/\r\n/g, "\n").split("\n");
  const b = newCode.replace(/\r\n/g, "\n").split("\n");
  const m = a.length;
  const n = b.length;

  const raw: DiffLine[] = [];
  let added = 0;
  let removed = 0;

  // Trim common prefix & suffix to keep DP tiny
  let start = 0;
  while (start < m && start < n && a[start] === b[start]) start++;
  let endA = m - 1;
  let endB = n - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  for (let i = 0; i < start; i++) {
    raw.push({ kind: "ctx", oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const lm = midA.length;
  const ln = midB.length;

  if (lm * ln <= 250000) {
    const dp: Int32Array[] = Array.from({ length: lm + 1 }, () => new Int32Array(ln + 1));
    for (let i = lm - 1; i >= 0; i--) {
      for (let j = ln - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < lm && j < ln) {
      if (midA[i] === midB[j]) {
        raw.push({ kind: "ctx", oldLine: start + i + 1, newLine: start + j + 1, text: midA[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        raw.push({ kind: "del", oldLine: start + i + 1, text: midA[i] });
        removed++;
        i++;
      } else {
        raw.push({ kind: "add", newLine: start + j + 1, text: midB[j] });
        added++;
        j++;
      }
    }
    while (i < lm) {
      raw.push({ kind: "del", oldLine: start + i + 1, text: midA[i] });
      removed++;
      i++;
    }
    while (j < ln) {
      raw.push({ kind: "add", newLine: start + j + 1, text: midB[j] });
      added++;
      j++;
    }
  } else {
    for (let i = 0; i < lm; i++) {
      raw.push({ kind: "del", oldLine: start + i + 1, text: midA[i] });
      removed++;
    }
    for (let j = 0; j < ln; j++) {
      raw.push({ kind: "add", newLine: start + j + 1, text: midB[j] });
      added++;
    }
  }

  for (let i = endA + 1, j = endB + 1; i < m && j < n; i++, j++) {
    raw.push({ kind: "ctx", oldLine: i + 1, newLine: j + 1, text: a[i] });
  }

  if (added === 0 && removed === 0) {
    return { lines: raw.slice(0, 40), added: 0, removed: 0 };
  }

  // Keep only changed lines + contextLines neighbors
  const keep = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].kind === "add" || raw[i].kind === "del") {
      const lo = Math.max(0, i - contextLines);
      const hi = Math.min(raw.length - 1, i + contextLines);
      for (let k = lo; k <= hi; k++) keep[k] = 1;
    }
  }

  const collapsed: DiffLine[] = [];
  let hidden = 0;
  for (let i = 0; i < raw.length; i++) {
    if (keep[i]) {
      if (hidden > 0) {
        collapsed.push({ kind: "sep", text: `··· 省略 ${hidden} 行未变更代码 ···` });
        hidden = 0;
      }
      collapsed.push(raw[i]);
    } else {
      hidden++;
    }
  }
  if (hidden > 0) {
    collapsed.push({ kind: "sep", text: `··· 省略 ${hidden} 行未变更代码 ···` });
  }

  return { lines: collapsed, added, removed };
}

type StudioTab = "overview" | "trades" | "code" | "history";
type LedgerFilter = "all" | "long" | "short" | "win" | "loss";

const LEDGER_PAGE_SIZE = 20;

export function BacktestPanel({
  strategy,
  strategies,
  runs,
  selectedRun,
  runningManual,
  backtestProgress,
  isRatio,
  copilotOpen,
  copilotWidth,
  copilotSlot,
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
  copilotWidth?: number;
  copilotSlot?: React.ReactNode;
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
  const [tab, setTab] = useState<StudioTab>("overview");
  const [editableCode, setEditableCode] = useState(strategy.current_code || "");
  const [extractingCard, setExtractingCard] = useState(false);
  const [activeTradeIdx, setActiveTradeIdx] = useState<number | null>(null);
  const [showDeepAnalytics, setShowDeepAnalytics] = useState(false);

  // Trade Ledger filter & pagination state
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>("all");
  const [ledgerQuery, setLedgerQuery] = useState("");
  const [ledgerPage, setLedgerPage] = useState(1);

  // Code History diff selection & copy feedback
  const [copiedDiff, setCopiedDiff] = useState(false);

  useEffect(() => {
    setEditableCode(selectedRun?.code || strategy.current_code || "");
  }, [strategy.id, strategy.current_code, selectedRun?.id, selectedRun?.code]);

  useEffect(() => {
    setLedgerPage(1);
  }, [ledgerFilter, ledgerQuery, selectedRun?.id]);

  // Keep onChangeIsRatio referenced so callers stay cleanly wired
  void onChangeIsRatio;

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

  // Group identical-code runs (IS / OOS / FULL) into Code Revisions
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

  const oosStale =
    latestOOSRun?.metrics?.is_ratio !== undefined &&
    Math.abs(latestOOSRun.metrics.is_ratio - isRatio) > 0.01;

  // Per-regime Payoff Ratio and Net R enrichment from full trades list
  const regimeExtras = useMemo(() => {
    const map = new Map<string, { payoff: number | null; netR: number }>();
    if (!selectedRun?.trades?.length) return map;

    const buckets = new Map<string, TradeRecord[]>();
    for (const t of selectedRun.trades) {
      const k = t.entry_regime || "";
      if (!k) continue;
      const arr = buckets.get(k);
      if (arr) arr.push(t);
      else buckets.set(k, [t]);
    }

    buckets.forEach((list, k) => {
      const wins = list.filter((t) => t.net_pnl > 0);
      const losses = list.filter((t) => t.net_pnl < 0);
      const avgWin = wins.length ? wins.reduce((s, t) => s + t.net_pnl, 0) / wins.length : 0;
      const avgLoss = losses.length
        ? Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0) / losses.length)
        : 0;
      const payoff = avgLoss > 1e-6 ? avgWin / avgLoss : null;
      const netR = list.reduce((s, t) => s + (t.r_multiple ?? 0), 0);
      map.set(k, { payoff, netR });
    });
    return map;
  }, [selectedRun?.trades]);

  // Full-table ledger statistics (never computed on paginated subset)
  const ledgerSummary = useMemo(() => {
    const trades = selectedRun?.trades || [];
    const total = trades.length;
    let longCount = 0;
    let shortCount = 0;
    let winCount = 0;
    let lossCount = 0;
    let winRSum = 0;
    let lossRSum = 0;
    for (const t of trades) {
      if (t.side === "LONG") longCount++;
      else shortCount++;
      if (t.net_pnl >= 0) {
        winCount++;
        winRSum += t.r_multiple ?? 0;
      } else {
        lossCount++;
        lossRSum += t.r_multiple ?? 0;
      }
    }
    return {
      total,
      longCount,
      shortCount,
      winCount,
      lossCount,
      winRatePct: total > 0 ? (winCount / total) * 100 : 0,
      avgWinR: winCount > 0 ? winRSum / winCount : 0,
      avgLossR: lossCount > 0 ? lossRSum / lossCount : 0,
    };
  }, [selectedRun?.trades]);

  // Filtered & indexed ledger rows (preserve original index for TradeChartModal)
  const filteredLedgerRows = useMemo(() => {
    const trades = selectedRun?.trades || [];
    const q = ledgerQuery.trim().toLowerCase();
    const out: Array<{ trade: TradeRecord; origIdx: number }> = [];
    for (let i = trades.length - 1; i >= 0; i--) {
      const t = trades[i];
      if (ledgerFilter === "long" && t.side !== "LONG") continue;
      if (ledgerFilter === "short" && t.side !== "SHORT") continue;
      if (ledgerFilter === "win" && t.net_pnl < 0) continue;
      if (ledgerFilter === "loss" && t.net_pnl >= 0) continue;
      if (q) {
        const hay = `${t.entry_time} ${t.exit_time} ${t.note || ""} ${t.user_note || ""} ${t.entry_regime || ""} #${i + 1}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({ trade: t, origIdx: i });
    }
    return out;
  }, [selectedRun?.trades, ledgerFilter, ledgerQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredLedgerRows.length / LEDGER_PAGE_SIZE));
  const safePage = Math.min(ledgerPage, totalPages);
  const pageStart = (safePage - 1) * LEDGER_PAGE_SIZE;
  const pagedLedgerRows = filteredLedgerRows.slice(pageStart, pageStart + LEDGER_PAGE_SIZE);

  const payoffRatio =
    m && Math.abs(m.avg_loss ?? 0) > 1e-6 ? Math.abs((m.avg_win ?? 0) / (m.avg_loss ?? 1)) : null;

  const studioBodyStyle: React.CSSProperties | undefined =
    copilotOpen && copilotWidth && copilotWidth !== 360
      ? { gridTemplateColumns: `minmax(0, 1fr) ${copilotWidth}px` }
      : undefined;

  const recentTrades = useMemo(() => {
    const trades = selectedRun?.trades || [];
    const out: Array<{ trade: TradeRecord; origIdx: number }> = [];
    for (let i = trades.length - 1; i >= Math.max(0, trades.length - 5); i--) {
      out.push({ trade: trades[i], origIdx: i });
    }
    return out;
  }, [selectedRun?.trades]);

  const codeFileName = `strategy_${strategy.symbol.toLowerCase().replace(/[^a-z0-9]/g, "_")}_${strategy.timeframe}.py`;

  return (
    <div
      style={{
        background: "var(--op-canvas)",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
      }}
    >
      {/* 1. Top 44px Contextual Strip (matches strategy-studio-zh.png) */}
      <header className="op-strip">
        <div className="op-strip-title" style={{ minWidth: 0 }}>
          <button
            type="button"
            onClick={onBackToHub}
            className="op-strip-sub"
            style={{
              background: "transparent",
              border: "none",
              cursor: "pointer",
              fontSize: 13,
              padding: 0,
              whiteSpace: "nowrap",
            }}
          >
            策略总览
          </button>
          <span className="op-strip-sub">/</span>
          {strategies.length > 1 ? (
            <select
              className="op-input"
              value={strategy.id}
              onChange={(e) => onSelectStrategy(e.target.value)}
              aria-label="切换策略"
              style={{
                width: "auto",
                maxWidth: 230,
                height: 28,
                fontSize: 13,
                fontWeight: 600,
                padding: "0 8px",
              }}
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : (
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {strategy.name}
            </span>
          )}
          <span className="op-badge-neutral op-mono">{strategy.symbol}</span>
          <span className="op-badge-neutral op-mono">{strategy.timeframe}</span>
          {runs.length > 1 && selectedRun ? (
            <select
              className="op-input op-mono"
              value={selectedRun.id}
              onChange={(e) => onSelectRun(e.target.value)}
              aria-label="切换回测版本"
              style={{
                width: "auto",
                height: 26,
                fontSize: 11.5,
                padding: "0 6px",
                color: "var(--op-ink-secondary)",
              }}
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  Run #{String(r.version).padStart(3, "0")} ({(r.metrics?.split_mode || "is").toUpperCase()})
                </option>
              ))}
            </select>
          ) : selectedRun ? (
            <span className="op-badge-neutral op-mono">
              Run #{String(selectedRun.version).padStart(3, "0")}
            </span>
          ) : null}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {/* 3-Step Verification Segmented Control */}
          <div className="op-pill-group" role="group" aria-label="三步验证流程">
            <button
              type="button"
              className={`op-pill op-mono ${activeSplitMode === "is" ? "active op-text-emerald" : ""}`}
              onClick={() =>
                latestISRun
                  ? onSelectRun(latestISRun.id)
                  : activeCode.trim() && onRunManualCode(activeCode, "is", isRatio)
              }
            >
              样本内 IS {isPct}%
            </button>
            <button
              type="button"
              className={`op-pill op-mono ${activeSplitMode === "oos" ? "active op-text-emerald" : ""}`}
              onClick={() =>
                latestOOSRun
                  ? onSelectRun(latestOOSRun.id)
                  : activeCode.trim() && onRunManualCode(activeCode, "oos", isRatio)
              }
              title={oosStale ? "IS 比例已变化，建议重跑 OOS" : "查看或运行样本外盲测"}
            >
              样本外盲测 OOS {oosPct}%{oosStale ? " !" : ""}
            </button>
            <button
              type="button"
              className={`op-pill op-mono ${activeSplitMode === "full" ? "active op-text-emerald" : ""}`}
              onClick={() =>
                latestFullRun
                  ? onSelectRun(latestFullRun.id)
                  : activeCode.trim() && onRunManualCode(activeCode, "full", isRatio)
              }
            >
              全样本 FULL
            </button>
          </div>

          <button
            type="button"
            className="op-btn-secondary"
            style={{ padding: "5px 10px", fontSize: 12 }}
            disabled={runningManual || !activeCode.trim()}
            onClick={() =>
              onRunManualCode(
                activeCode,
                activeSplitMode === "oos" ? "oos" : activeSplitMode === "full" ? "full" : "is",
                isRatio
              )
            }
            title={`重新运行当前 ${activeSplitMode.toUpperCase()} 回测`}
          >
            <Play size={11} /> {runningManual ? "运行中..." : `重跑 ${activeSplitMode.toUpperCase()}`}
          </button>

          {!copilotOpen && (
            <button
              type="button"
              className="op-btn-secondary"
              style={{ padding: "5px 10px", fontSize: 12 }}
              onClick={onToggleCopilot}
            >
              <PanelRightOpen size={12} /> AI 副驾驶
            </button>
          )}

          <button
            type="button"
            className="op-icon-btn"
            style={{ color: "var(--op-crimson)" }}
            title="删除此策略"
            aria-label="删除此策略"
            onClick={onDeleteStrategy}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </header>

      {/* 2. Single-Line Mono Telemetry Ribbon (matches strategy-studio-zh.png) */}
      {m && (
        <div className="op-telemetry-ribbon op-mono">
          <span>
            <span className="op-text-muted">盈利因子 </span>
            <strong
              className={
                (m.profit_factor ?? 0) >= 1.2
                  ? "op-text-emerald"
                  : (m.profit_factor ?? 0) < 1
                  ? "op-text-crimson"
                  : ""
              }
            >
              {(m.profit_factor ?? 0).toFixed(2)}
            </strong>
          </span>
          <span>
            <span className="op-text-muted">盈亏比 </span>
            <strong style={{ color: "var(--op-ink-primary)" }}>
              {payoffRatio !== null ? payoffRatio.toFixed(2) : "—"}
            </strong>
          </span>
          <span>
            <span className="op-text-muted">胜率 </span>
            <strong style={{ color: "var(--op-ink-primary)" }}>
              {(m.win_rate_pct ?? 0).toFixed(1)}%
            </strong>
          </span>
          <span>
            <span className="op-text-muted">夏普 </span>
            <strong className={(m.sharpe_ratio ?? 0) >= 1 ? "op-text-emerald" : ""}>
              {(m.sharpe_ratio ?? 0).toFixed(2)}
            </strong>
          </span>
          <span>
            <span className="op-text-muted">最大回撤 </span>
            <strong className="op-text-crimson">{(m.max_drawdown_pct ?? 0).toFixed(2)}%</strong>
          </span>
          {m.validation?.cpcv?.available && (
            <span>
              <span className="op-text-muted">15路径 CPCV </span>
              <strong className="op-text-emerald">
                {m.validation.cpcv.positive_oos_ratio_pct.toFixed(0)}%
              </strong>
            </span>
          )}
          {m.validation?.dsr?.dsr_pct !== undefined && (
            <span>
              <span className="op-text-muted">DSR </span>
              <strong style={{ color: "var(--op-ink-primary)" }}>
                {m.validation.dsr.dsr_pct.toFixed(1)}%
              </strong>
            </span>
          )}
          {m.validation?.queue_fill && (
            <span>
              <span className="op-text-muted">队列穿透 </span>
              <strong style={{ color: "var(--op-ink-primary)" }}>
                {(100 - m.validation.queue_fill.exact_touch_pct).toFixed(0)}%
              </strong>
            </span>
          )}
        </div>
      )}

      {/* 3. Main 70/30 Split Body (Left Analytical Stage + Right Docked AI Copilot Rail) */}
      <div
        className={`op-studio-body ${copilotOpen ? "" : "rail-collapsed"}`}
        style={studioBodyStyle}
      >
        {/* Left 70% Analytical Stage */}
        <section className="op-studio-main" aria-label="策略分析工作区">
          {/* 4 Frameless Underline Tabs */}
          <nav className="op-tabs" role="tablist" aria-label="策略分析视图" style={{ flexShrink: 0 }}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "overview"}
              className={`op-tab ${tab === "overview" ? "active" : ""}`}
              onClick={() => setTab("overview")}
            >
              概览与 6 体制
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "trades"}
              className={`op-tab ${tab === "trades" ? "active" : ""}`}
              onClick={() => setTab("trades")}
            >
              成交明细
              {selectedRun?.trades?.length ? (
                <span className="op-mono op-text-muted" style={{ marginLeft: 6, fontSize: 11.5 }}>
                  {selectedRun.trades.length}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "code"}
              className={`op-tab ${tab === "code" ? "active" : ""}`}
              onClick={() => setTab("code")}
            >
              Python 向量代码
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={`op-tab ${tab === "history" ? "active" : ""}`}
              onClick={() => setTab("history")}
            >
              代码历史
              <span className="op-badge-neutral op-mono" style={{ marginLeft: 6, padding: "1px 6px", fontSize: 11 }}>
                {groupedHistory.length}
              </span>
            </button>
          </nav>

          {/* Live Backtest Progress Bar */}
          {runningManual && (
            <div
              style={{
                padding: "8px 18px",
                borderBottom: "1px solid var(--op-border)",
                background: "var(--op-emerald-wash)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                flexShrink: 0,
              }}
            >
              <div
                className="op-mono"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: 12,
                }}
              >
                <span className="op-text-emerald" style={{ fontWeight: 600 }}>
                  {backtestProgress?.stage || "正在执行回测..."}
                </span>
                <span className="op-text-secondary">
                  {backtestProgress?.percent ?? 10}% · {(backtestProgress?.elapsed_sec ?? 0).toFixed(1)}s
                </span>
              </div>
              <div
                style={{
                  width: "100%",
                  height: 4,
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
                    background: "var(--op-emerald)",
                    transition: "width 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                />
              </div>
            </div>
          )}

          {/* Scrollable Tab Viewport */}
          <div className="op-scroll">
            {!selectedRun && tab !== "code" ? (
              <div className="empty-state" style={{ marginTop: 64 }}>
                <Activity size={30} className="op-text-muted" />
                <div style={{ fontSize: 15, fontWeight: 600, color: "var(--op-ink-primary)" }}>
                  尚未运行历史回测
                </div>
                <p className="op-text-secondary" style={{ maxWidth: 420, fontSize: 13 }}>
                  在右侧 AI 副驾驶中描述你的交易思路，或切换到「Python 向量代码」编写向量化策略并运行。
                </p>
              </div>
            ) : null}

            {selectedRun?.status === "error" && (
              <div style={{ padding: "14px 18px" }}>
                <div className="error-banner op-mono">
                  <strong>回测执行报错 (v{selectedRun.version})：</strong>
                  {"\n"}
                  {selectedRun.error_message}
                </div>
              </div>
            )}

            {/* TAB 1: 概览与 6 体制 (Strict Stitch strategy-studio-zh.png 3-section flat hairline layout) */}
            {tab === "overview" && selectedRun && selectedRun.status === "success" && analytics && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {/* Section (a): IS 与 OOS 累计净值及水下回撤 */}
                <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      marginBottom: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--op-ink-primary)" }}>
                        IS 与 OOS 累计净值及水下回撤
                      </span>
                      <span
                        className={
                          (m?.net_pnl ?? 0) >= 0 ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"
                        }
                      >
                        {fmtSignedUsd(m?.net_pnl)} 净盈亏
                      </span>
                      <span className="op-mono op-text-muted" style={{ fontSize: 11.5 }}>
                        {m?.start_date?.slice(0, 10)} → {m?.end_date?.slice(0, 10)}
                      </span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <span className="op-mono op-text-secondary" style={{ fontSize: 11.5, display: "inline-flex", alignItems: "center", gap: 10 }}>
                        <span>
                          <span className="op-text-emerald">—</span> 净值
                        </span>
                        <span>
                          <span className="op-text-crimson">—</span> 回撤
                        </span>
                      </span>
                      {onExtractExperienceCard && (
                        <button
                          type="button"
                          className="op-btn-secondary"
                          disabled={extractingCard}
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={async () => {
                            setExtractingCard(true);
                            try {
                              await onExtractExperienceCard();
                            } finally {
                              setExtractingCard(false);
                            }
                          }}
                        >
                          <BookmarkPlus size={12} />
                          {extractingCard ? "沉淀中..." : "沉淀经验卡"}
                        </button>
                      )}
                    </div>
                  </div>

                  <EdgeEquityChart
                    run={selectedRun}
                    analytics={analytics}
                    initialCapital={strategy.initial_capital}
                  />
                </div>

                {/* Section (b): 6 体制稳健性矩阵 */}
                <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                  <div className="op-section-kicker op-mono">
                    <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--op-ink-primary)", fontFamily: "inherit" }}>
                      6 体制稳健性矩阵
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <span className="op-text-muted">
                        {activeSplitMode.toUpperCase()} · {m?.total_trades ?? 0} 笔成交
                      </span>
                      {onSendDiagnosticsToAI && m?.diagnostics && (
                        <button
                          type="button"
                          className="op-btn-secondary"
                          style={{ padding: "3px 9px", fontSize: 11.5 }}
                          onClick={() => {
                            const d = m.diagnostics!;
                            const prompt =
                              `请根据当前 v${selectedRun.version} (${activeSplitMode.toUpperCase()}) 的反事实复盘诊断定向优化策略：\n` +
                              `- 总净 R: ${d.net_r_total >= 0 ? "+" : ""}${d.net_r_total}R，期望 R: ${d.expectancy_r >= 0 ? "+" : ""}${d.expectancy_r}R，利润捕获率: ${d.capture_ratio_pct}%\n` +
                              `- 扫损反转率: ${d.stop_hunt_rate_pct}%，追高/杀跌被套率: ${d.breakout_trap_rate_pct}%，提前止盈错失: +${d.premature_exit_r}R\n` +
                              `- 自动诊断结论：\n${d.weakness_summary.map((w) => `  * ${w}`).join("\n")}\n\n` +
                              `请针对上述主要弱点优化 generate_signals(df) 并保持参数简洁防过拟合。`;
                            onSendDiagnosticsToAI(prompt);
                          }}
                        >
                          <SlidersHorizontal size={11} /> 发给 AI 定向优化
                        </button>
                      )}
                    </div>
                  </div>

                  {!m?.diagnostics?.regime_breakdown?.length ? (
                    <div className="op-text-muted" style={{ fontSize: 12.5, padding: "14px 0" }}>
                      该历史版本未含 6 体制切片数据，点击右上角重跑回测即可自动生成。
                    </div>
                  ) : (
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
                        {m.diagnostics.regime_breakdown.map((row) => {
                          const extra = regimeExtras.get(row.regime);
                          const netR =
                            extra !== undefined ? extra.netR : row.expectancy_r * row.trades;
                          const rowPayoff = extra?.payoff ?? null;
                          const pfClass =
                            row.trades === 0
                              ? "op-text-muted"
                              : row.profit_factor >= 1.5
                              ? "op-text-emerald"
                              : row.profit_factor < 1
                              ? "op-text-crimson"
                              : "";
                          const wrClass =
                            row.trades === 0
                              ? "op-text-muted"
                              : row.win_rate_pct < 45
                              ? "op-text-crimson"
                              : "";
                          const netRClass =
                            row.trades === 0
                              ? "op-text-muted"
                              : netR >= 0
                              ? "op-text-emerald"
                              : "op-text-crimson";

                          return (
                            <tr key={row.regime} style={{ cursor: "default" }}>
                              <td style={{ fontWeight: 500, color: "var(--op-ink-primary)" }}>
                                {row.label}
                              </td>
                              <td className="num op-mono op-text-secondary">{row.trades}</td>
                              <td className={`num op-mono ${wrClass}`}>
                                {row.trades > 0 ? `${row.win_rate_pct.toFixed(1)}%` : "—"}
                              </td>
                              <td className={`num op-mono ${pfClass}`}>
                                {row.trades > 0 ? row.profit_factor.toFixed(2) : "—"}
                              </td>
                              <td className="num op-mono op-text-secondary">
                                {rowPayoff !== null ? rowPayoff.toFixed(2) : "—"}
                              </td>
                              <td className={`num op-mono ${netRClass}`}>
                                {row.trades > 0 ? fmtSigned(netR, "R", 1) : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Section (c): 近期成交记录 (L3 队列撮合) */}
                <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                  <div className="op-section-kicker op-mono">
                    <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--op-ink-primary)", fontFamily: "inherit" }}>
                      近期成交记录
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <span className="op-text-muted">L3 队列撮合</span>
                      <button
                        type="button"
                        className="op-pill op-mono"
                        onClick={() => setTab("trades")}
                        style={{ color: "var(--op-emerald)" }}
                      >
                        全部 {selectedRun.trades.length} 笔 →
                      </button>
                    </div>
                  </div>

                  {recentTrades.length === 0 ? (
                    <div className="op-text-muted" style={{ fontSize: 12.5, padding: "12px 0" }}>
                      本次回测未产生已平仓交易记录。
                    </div>
                  ) : (
                    <div>
                      {recentTrades.map(({ trade: t, origIdx }) => {
                        const isWin = t.net_pnl >= 0;
                        return (
                          <div
                            key={`${t.entry_time}-${origIdx}`}
                            role="button"
                            tabIndex={0}
                            className="op-recent-row"
                            onClick={() => setActiveTradeIdx(origIdx)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setActiveTradeIdx(origIdx);
                              }
                            }}
                          >
                            <span className="op-mono op-text-muted" style={{ fontSize: 12.5 }}>
                              #{String(origIdx + 1).padStart(3, "0")}
                            </span>
                            <span>
                              <span
                                className={
                                  t.side === "LONG"
                                    ? "op-badge-emerald op-mono"
                                    : "op-badge-crimson op-mono"
                                }
                              >
                                {t.side} {strategy.symbol}
                              </span>
                            </span>
                            <span className="op-mono op-text-secondary" style={{ fontSize: 13 }}>
                              {t.entry_price.toFixed(2)} → {t.exit_price.toFixed(2)}
                            </span>
                            <span
                              className={`op-mono ${isWin ? "op-text-emerald" : "op-text-crimson"}`}
                              style={{ textAlign: "right", fontWeight: 500, fontSize: 13 }}
                            >
                              {t.r_multiple !== undefined
                                ? fmtSigned(t.r_multiple, "R", 2)
                                : fmtSignedUsd(t.net_pnl)}
                            </span>
                            <span style={{ textAlign: "right" }}>
                              <button
                                type="button"
                                className="op-btn-secondary op-mono"
                                style={{ padding: "4px 8px", fontSize: 11.5 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveTradeIdx(origIdx);
                                }}
                              >
                                L3 复盘
                              </button>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Collapsible Fold: Counterfactual Diagnostics & Deep Statistical Matrix */}
                <div className="op-pane">
                  <button
                    type="button"
                    onClick={() => setShowDeepAnalytics((v) => !v)}
                    className="op-mono"
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                      color: "var(--op-ink-secondary)",
                      fontSize: 12,
                    }}
                  >
                    <span>
                      反事实诊断与完整统计矩阵
                      {m?.diagnostics && (
                        <span className="op-text-muted" style={{ marginLeft: 10 }}>
                          期望 {fmtSigned(m.diagnostics.expectancy_r, "R")} · 捕获率 {m.diagnostics.capture_ratio_pct.toFixed(0)}% · 扫损反转 {m.diagnostics.stop_hunt_rate_pct.toFixed(1)}%
                        </span>
                      )}
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--op-emerald)" }}>
                      {showDeepAnalytics ? "收起" : "展开"}
                      {showDeepAnalytics ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </span>
                  </button>

                  {showDeepAnalytics && (
                    <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 14 }}>
                      {m?.diagnostics && (
                        <div className="op-subcard">
                          <div className="op-section-kicker op-mono" style={{ marginBottom: 8 }}>
                            <span>反事实诊断指标 (1R = 1.5×ATR)</span>
                            <span>
                              总净 R{" "}
                              <strong className={m.diagnostics.net_r_total >= 0 ? "op-text-emerald" : "op-text-crimson"}>
                                {fmtSigned(m.diagnostics.net_r_total, "R")}
                              </strong>
                            </span>
                          </div>
                          <div
                            className="op-mono"
                            style={{
                              display: "grid",
                              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                              gap: 10,
                              fontSize: 12,
                              marginBottom: 10,
                            }}
                          >
                            <div>
                              <div className="op-text-muted">均 MAE / MFE</div>
                              <div>
                                <span className="op-text-crimson">{m.diagnostics.avg_mae_r.toFixed(2)}R</span> /{" "}
                                <span className="op-text-emerald">+{m.diagnostics.avg_mfe_r.toFixed(2)}R</span>
                              </div>
                            </div>
                            <div>
                              <div className="op-text-muted">扫损反转率</div>
                              <div className={m.diagnostics.stop_hunt_rate_pct >= 35 ? "op-text-crimson" : "op-text-emerald"}>
                                {m.diagnostics.stop_hunt_rate_pct.toFixed(1)}%
                              </div>
                            </div>
                            <div>
                              <div className="op-text-muted">追高被套率</div>
                              <div className={m.diagnostics.breakout_trap_rate_pct >= 28 ? "op-text-crimson" : "op-text-emerald"}>
                                {m.diagnostics.breakout_trap_rate_pct.toFixed(1)}%
                              </div>
                            </div>
                            <div>
                              <div className="op-text-muted">提前止盈错失</div>
                              <div>+{m.diagnostics.premature_exit_r.toFixed(2)}R</div>
                            </div>
                          </div>
                          {m.diagnostics.weakness_summary?.length > 0 && (
                            <ul
                              className="op-text-secondary"
                              style={{ margin: 0, paddingLeft: 16, fontSize: 12.5, lineHeight: 1.6 }}
                            >
                              {m.diagnostics.weakness_summary.map((w, idx) => (
                                <li key={idx}>{w}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      <div
                        className="op-mono"
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                          gap: 8,
                        }}
                      >
                        {[
                          ["期末净值", fmtUsd(m?.final_equity), ""],
                          ["总收益率", fmtSigned(m?.total_return_pct, "%"), (m?.total_return_pct ?? 0) >= 0 ? "op-text-emerald" : "op-text-crimson"],
                          ["CAGR 年化", fmtSigned(m?.cagr_pct, "%"), (m?.cagr_pct ?? 0) >= 0 ? "op-text-emerald" : "op-text-crimson"],
                          ["Sortino", (m?.sortino_ratio ?? 0).toFixed(2), ""],
                          ["Calmar", (m?.calmar_ratio ?? 0).toFixed(2), ""],
                          ["单笔期望", fmtUsd(m?.expectancy), (m?.expectancy ?? 0) >= 0 ? "op-text-emerald" : "op-text-crimson"],
                          ["t-stat", analytics.tStat.toFixed(2), analytics.tStat >= 2 ? "op-text-emerald" : ""],
                          ["最长连亏", `${analytics.maxLossStreak} 笔`, ""],
                          ["水下时间占比", `${analytics.timeUnderWaterPct.toFixed(1)}%`, "op-text-crimson"],
                          ["前5笔集中度", `${analytics.edgeConcentrationPct.toFixed(1)}%`, ""],
                          ["恢复因子", analytics.recoveryFactor.toFixed(2), ""],
                          ["平均持仓", `${m?.avg_bars_held ?? 0} K线`, ""],
                        ].map(([label, val, cls]) => (
                          <div key={label} className="op-subcard" style={{ padding: "8px 10px" }}>
                            <div className="op-text-muted" style={{ fontSize: 11 }}>{label}</div>
                            <div className={cls} style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>
                              {val}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: 成交明细 (Matches studio-ledger-zh.png) */}
            {tab === "trades" && selectedRun && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {/* Filter Toolbar + Full-Table Summary Strip */}
                <div
                  className="op-pane"
                  style={{
                    borderBottom: "1px solid var(--op-border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <div className="op-pill-group" role="group" aria-label="成交筛选">
                      {(
                        [
                          ["all", `全部 ${ledgerSummary.total}`],
                          ["long", `做多 ${ledgerSummary.longCount}`],
                          ["short", `做空 ${ledgerSummary.shortCount}`],
                          ["win", `盈利 ${ledgerSummary.winCount}`],
                          ["loss", `亏损 ${ledgerSummary.lossCount}`],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          className={`op-pill op-mono ${ledgerFilter === key ? "active op-text-emerald" : ""}`}
                          onClick={() => setLedgerFilter(key)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div style={{ position: "relative", minWidth: 210, flex: "0 1 260px" }}>
                      <Search
                        size={13}
                        className="op-text-muted"
                        style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}
                      />
                      <input
                        type="text"
                        className="op-input"
                        value={ledgerQuery}
                        onChange={(e) => setLedgerQuery(e.target.value)}
                        placeholder="搜索判定备注或日期..."
                        style={{ paddingLeft: 30, height: 30, fontSize: 12.5 }}
                      />
                    </div>
                  </div>

                  {/* Full-table stats (never truncated by pagination) */}
                  <div className="op-mono" style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 12, color: "var(--op-ink-secondary)", flexWrap: "wrap" }}>
                    <span>
                      胜率 <strong style={{ color: "var(--op-ink-primary)" }}>{ledgerSummary.winRatePct.toFixed(1)}%</strong>
                    </span>
                    <span>
                      均盈 <strong className="op-text-emerald">{fmtSigned(m?.diagnostics?.avg_win_r ?? ledgerSummary.avgWinR, "R")}</strong>
                    </span>
                    <span>
                      均亏 <strong className="op-text-crimson">{fmtSigned(m?.diagnostics?.avg_loss_r ?? ledgerSummary.avgLossR, "R")}</strong>
                    </span>
                    {m?.diagnostics?.capture_ratio_pct !== undefined && (
                      <span>
                        MFE 捕获率 <strong className="op-text-emerald">{m.diagnostics.capture_ratio_pct.toFixed(0)}%</strong>
                      </span>
                    )}
                  </div>
                </div>

                {/* Borderless Trade Ledger Table */}
                <div className="op-pane" style={{ paddingTop: 6 }}>
                  {filteredLedgerRows.length === 0 ? (
                    <div className="op-text-muted" style={{ padding: 36, textAlign: "center", fontSize: 13 }}>
                      无匹配的成交记录。
                    </div>
                  ) : (
                    <table className="op-table">
                      <thead>
                        <tr>
                          <th>单号 / 时间</th>
                          <th>方向</th>
                          <th>入场 → 出场</th>
                          <th>MAE / MFE</th>
                          <th className="num">净 R / 盈亏</th>
                          <th>判定备注</th>
                          <th className="num">订单流</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedLedgerRows.map(({ trade: t, origIdx }) => {
                          const isWin = t.net_pnl >= 0;
                          const noteText = t.user_note || t.note || t.entry_regime || "—";
                          return (
                            <tr
                              key={`${t.entry_time}-${origIdx}`}
                              onClick={() => setActiveTradeIdx(origIdx)}
                              title="点击打开 L3 逐笔订单流复盘"
                            >
                              <td className="op-mono">
                                <div style={{ fontWeight: 500 }}>#{String(origIdx + 1).padStart(3, "0")}</div>
                                <div className="op-text-muted" style={{ fontSize: 11 }}>
                                  {t.entry_time.slice(5, 16)}
                                </div>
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
                              <td className="op-mono op-text-secondary" style={{ whiteSpace: "nowrap" }}>
                                {t.entry_price.toFixed(2)} → {t.exit_price.toFixed(2)}
                              </td>
                              <td className="op-mono op-text-secondary" style={{ whiteSpace: "nowrap", fontSize: 12 }}>
                                {t.mae_r !== undefined && t.mfe_r !== undefined
                                  ? `${t.mae_r.toFixed(2)}R / +${t.mfe_r.toFixed(2)}R`
                                  : `${t.bars_held} 根`}
                              </td>
                              <td className={`num op-mono ${isWin ? "op-text-emerald" : "op-text-crimson"}`}>
                                <div style={{ fontWeight: 600 }}>
                                  {t.r_multiple !== undefined ? fmtSigned(t.r_multiple, "R", 2) : fmtSignedUsd(t.net_pnl)}
                                </div>
                                <div className="op-text-muted" style={{ fontSize: 11 }}>
                                  {fmtSignedUsd(t.net_pnl)}
                                </div>
                              </td>
                              <td
                                className="op-text-secondary"
                                style={{
                                  maxWidth: 220,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  fontSize: 12.5,
                                }}
                                title={noteText}
                              >
                                {noteText}
                              </td>
                              <td className="num">
                                <button
                                  type="button"
                                  className="op-btn-secondary op-mono"
                                  style={{ padding: "4px 8px", fontSize: 11.5, whiteSpace: "nowrap" }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveTradeIdx(origIdx);
                                  }}
                                >
                                  <PlayCircle size={12} />
                                  <span>L3 复盘</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}

                  {/* Pagination Footer */}
                  {filteredLedgerRows.length > LEDGER_PAGE_SIZE && (
                    <div
                      className="op-mono"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingTop: 14,
                        fontSize: 12,
                        color: "var(--op-ink-muted)",
                      }}
                    >
                      <span>
                        显示第 {pageStart + 1}–{Math.min(pageStart + LEDGER_PAGE_SIZE, filteredLedgerRows.length)} 笔 / 共{" "}
                        {filteredLedgerRows.length} 笔 (全表统计未截断)
                      </span>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <button
                          type="button"
                          className="op-btn-secondary"
                          disabled={safePage <= 1}
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                        >
                          上一页
                        </button>
                        <span style={{ color: "var(--op-ink-primary)", padding: "0 4px" }}>
                          {safePage} / {totalPages}
                        </span>
                        <button
                          type="button"
                          className="op-btn-secondary"
                          disabled={safePage >= totalPages}
                          style={{ padding: "4px 9px", fontSize: 11.5 }}
                          onClick={() => setLedgerPage((p) => Math.min(totalPages, p + 1))}
                        >
                          下一页
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 3: Python 向量代码 (Matches studio-code-zh.png, preserving PythonCodeEditor) */}
            {tab === "code" && (
              <div className="op-pane" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="op-mono" style={{ fontWeight: 600, fontSize: 13, color: "var(--op-ink-primary)" }}>
                      {codeFileName}
                    </span>
                    <span className="op-badge-emerald op-mono">零未来函数守卫</span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="op-btn-secondary"
                      style={{ padding: "5px 10px", fontSize: 12 }}
                      onClick={() => setEditableCode(selectedRun?.code || strategy.current_code || "")}
                    >
                      <RotateCcw size={12} /> 重置
                    </button>
                    <button
                      type="button"
                      className="op-btn-secondary"
                      style={{ padding: "5px 10px", fontSize: 12 }}
                      disabled={runningManual}
                      onClick={() => onRunManualCode(editableCode, "oos", isRatio)}
                    >
                      <Play size={12} /> 盲测 OOS ({oosPct}%)
                    </button>
                    <button
                      type="button"
                      className="op-btn-secondary"
                      style={{ padding: "5px 10px", fontSize: 12 }}
                      disabled={runningManual}
                      onClick={() => onRunManualCode(editableCode, "full", isRatio)}
                    >
                      <Play size={12} /> 全样本 FULL
                    </button>
                    <button
                      type="button"
                      className="op-btn-primary"
                      style={{ padding: "5px 12px", fontSize: 12 }}
                      disabled={runningManual}
                      onClick={() => onRunManualCode(editableCode, "is", isRatio)}
                    >
                      <Play size={12} /> {runningManual ? "回测中..." : `在样本内 IS (${isPct}%) 运行`}
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    border: "1px solid var(--op-border)",
                    borderRadius: "var(--op-radius-sub)",
                    overflow: "hidden",
                    background: "var(--op-surface)",
                  }}
                >
                  <PythonCodeEditor value={editableCode} onChange={setEditableCode} minHeight={480} />
                </div>
              </div>
            )}

            {/* TAB 4: 代码历史 (Matches studio-history-zh.png: version table + live code diff pane) */}
            {tab === "history" && (() => {
              const selectedGroupIdx = Math.max(
                0,
                groupedHistory.findIndex((g) => g.runs.some((r) => r.id === selectedRun?.id))
              );
              const currGroup = groupedHistory[selectedGroupIdx] || null;
              const prevGroup = groupedHistory[selectedGroupIdx + 1] || null;

              const currRun =
                currGroup?.runs.find((r) => r.id === selectedRun?.id) || currGroup?.primaryRun || null;
              const prevRun = prevGroup?.primaryRun || null;

              const currLabel = currRun ? `#${String(currRun.version).padStart(3, "0")}` : "";
              const prevLabel = prevRun ? `#${String(prevRun.version).padStart(3, "0")}` : "";

              const diffData =
                currRun && prevRun
                  ? computeCodeDiff(prevRun.code || "", currRun.code || "", 3)
                  : null;

              const stageOrder: Array<"is" | "oos" | "full"> = ["is", "oos", "full"];

              const getPayoff = (r: BacktestRun): number | null => {
                const avgLoss = Math.abs(r.metrics?.avg_loss ?? 0);
                if (avgLoss <= 1e-6) return null;
                return Math.abs((r.metrics?.avg_win ?? 0) / avgLoss);
              };

              return (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {/* Top Section: 回测与代码迭代历史 table */}
                  <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
                    <div className="op-section-kicker op-mono">
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: "var(--op-ink-primary)",
                          fontFamily: "inherit",
                        }}
                      >
                        回测与代码迭代历史
                      </span>
                      <span className="op-text-muted">
                        共 {groupedHistory.length} 个版本
                        {prevRun && currRun ? ` · 已选对比 ${prevLabel} → ${currLabel}` : ""}
                      </span>
                    </div>

                    {groupedHistory.length === 0 ? (
                      <div className="op-text-muted" style={{ padding: 32, textAlign: "center", fontSize: 13 }}>
                        暂无历史回测版本
                      </div>
                    ) : (
                      <div
                        style={{
                          border: "1px solid var(--op-border)",
                          borderRadius: "var(--op-radius-sub)",
                          overflowX: "auto",
                        }}
                      >
                        <table className="op-table">
                          <thead>
                            <tr>
                              <th style={{ whiteSpace: "nowrap" }}>版本 / 时间</th>
                              <th style={{ whiteSpace: "nowrap" }}>验证阶段</th>
                              <th className="num" style={{ whiteSpace: "nowrap" }}>盈利因子</th>
                              <th className="num" style={{ whiteSpace: "nowrap" }}>盈亏比</th>
                              <th className="num" style={{ whiteSpace: "nowrap" }}>胜率</th>
                              <th className="num" style={{ whiteSpace: "nowrap" }}>夏普</th>
                              <th>变更摘要</th>
                            </tr>
                          </thead>
                          <tbody>
                            {groupedHistory.map((g, gIdx) => {
                              const isGroupSelected = gIdx === selectedGroupIdx;
                              const displayRun =
                                (isGroupSelected && g.runs.find((r) => r.id === selectedRun?.id)) ||
                                g.primaryRun;
                              const olderGroup = groupedHistory[gIdx + 1];
                              const olderRun = olderGroup?.primaryRun;

                              const pf = displayRun.status === "success" ? displayRun.metrics?.profit_factor ?? 0 : null;
                              const oldPf =
                                olderRun && olderRun.status === "success"
                                  ? olderRun.metrics?.profit_factor ?? 0
                                  : null;
                              const pfDelta =
                                isGroupSelected && pf !== null && oldPf !== null ? pf - oldPf : null;

                              const wr = displayRun.status === "success" ? displayRun.metrics?.win_rate_pct ?? 0 : null;
                              const oldWr =
                                olderRun && olderRun.status === "success"
                                  ? olderRun.metrics?.win_rate_pct ?? 0
                                  : null;
                              const wrDelta =
                                isGroupSelected && wr !== null && oldWr !== null ? wr - oldWr : null;

                              const rowPayoff = displayRun.status === "success" ? getPayoff(displayRun) : null;
                              const srVal =
                                displayRun.status === "success" ? displayRun.metrics?.sharpe_ratio ?? 0 : null;

                              const availableStages = stageOrder.filter((sk) => Boolean(g.stages[sk]));

                              return (
                                <tr
                                  key={g.key}
                                  onClick={() => onSelectRun(displayRun.id)}
                                  style={{
                                    background: isGroupSelected ? "var(--op-surface)" : undefined,
                                    boxShadow: isGroupSelected
                                      ? "inset 2px 0 0 var(--op-emerald)"
                                      : undefined,
                                  }}
                                >
                                  <td className="op-mono" style={{ whiteSpace: "nowrap" }}>
                                    <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                                      {isGroupSelected && (
                                        <span
                                          style={{
                                            width: 6,
                                            height: 6,
                                            borderRadius: 999,
                                            background: "var(--op-emerald)",
                                            flexShrink: 0,
                                          }}
                                        />
                                      )}
                                      <span
                                        style={{
                                          fontWeight: isGroupSelected ? 600 : 500,
                                          color: isGroupSelected
                                            ? "var(--op-ink-primary)"
                                            : "var(--op-ink-secondary)",
                                        }}
                                      >
                                        Run #{String(displayRun.version).padStart(3, "0")}
                                      </span>
                                      <span className="op-text-muted" style={{ fontSize: 11.5 }}>
                                        {g.latestAt.replace("T", " ").slice(5, 16)}
                                      </span>
                                    </div>
                                  </td>

                                  <td style={{ whiteSpace: "nowrap" }}>
                                    <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                      {availableStages.map((sk) => {
                                        const stageRun = g.stages[sk]!;
                                        const isStageSelected = selectedRun?.id === stageRun.id;
                                        return (
                                          <button
                                            key={sk}
                                            type="button"
                                            className={
                                              isStageSelected || (isGroupSelected && sk === "full")
                                                ? "op-badge-emerald op-mono"
                                                : "op-badge-neutral op-mono"
                                            }
                                            style={{
                                              cursor: "pointer",
                                              padding: "1px 6px",
                                              fontSize: 11,
                                            }}
                                            title={`切换到 ${sk.toUpperCase()} (v${stageRun.version})`}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onSelectRun(stageRun.id);
                                            }}
                                          >
                                            {sk.toUpperCase()}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </td>

                                  <td className="num op-mono" style={{ whiteSpace: "nowrap" }}>
                                    {pf !== null ? (
                                      <>
                                        <span
                                          className={
                                            isGroupSelected && pf >= 1.2
                                              ? "op-text-emerald"
                                              : pf < 1
                                              ? "op-text-crimson"
                                              : "op-text-secondary"
                                          }
                                        >
                                          {pf.toFixed(2)}
                                        </span>
                                        {pfDelta !== null && Math.abs(pfDelta) >= 0.005 && (
                                          <span
                                            className={
                                              pfDelta >= 0 ? "op-text-emerald" : "op-text-crimson"
                                            }
                                            style={{ marginLeft: 5, fontSize: 11.5 }}
                                          >
                                            {pfDelta >= 0 ? "+" : ""}
                                            {pfDelta.toFixed(2)}
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      <span className="op-text-crimson">报错</span>
                                    )}
                                  </td>

                                  <td
                                    className="num op-mono"
                                    style={{
                                      whiteSpace: "nowrap",
                                      color: isGroupSelected
                                        ? "var(--op-ink-primary)"
                                        : "var(--op-ink-secondary)",
                                    }}
                                  >
                                    {rowPayoff !== null ? rowPayoff.toFixed(2) : "—"}
                                  </td>

                                  <td className="num op-mono" style={{ whiteSpace: "nowrap" }}>
                                    {wr !== null ? (
                                      <>
                                        <span
                                          style={{
                                            color: isGroupSelected
                                              ? "var(--op-ink-primary)"
                                              : "var(--op-ink-secondary)",
                                          }}
                                        >
                                          {wr.toFixed(1)}%
                                        </span>
                                        {wrDelta !== null && Math.abs(wrDelta) >= 0.05 && (
                                          <span
                                            className={
                                              wrDelta >= 0 ? "op-text-emerald" : "op-text-crimson"
                                            }
                                            style={{ marginLeft: 5, fontSize: 11.5 }}
                                          >
                                            {wrDelta >= 0 ? "+" : ""}
                                            {wrDelta.toFixed(1)}%
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      "—"
                                    )}
                                  </td>

                                  <td
                                    className={`num op-mono ${
                                      isGroupSelected && srVal !== null && srVal >= 1
                                        ? "op-text-emerald"
                                        : "op-text-secondary"
                                    }`}
                                    style={{ whiteSpace: "nowrap" }}
                                  >
                                    {srVal !== null ? srVal.toFixed(2) : "—"}
                                  </td>

                                  <td
                                    style={{
                                      color: isGroupSelected
                                        ? "var(--op-ink-primary)"
                                        : "var(--op-ink-secondary)",
                                      fontSize: 13,
                                      maxWidth: 260,
                                    }}
                                  >
                                    {g.title}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Bottom Section: 代码差异对比 pane (matches studio-history-zh.png) */}
                  {currRun && (
                    <div className="op-pane" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--op-ink-primary)" }}>
                            {prevRun
                              ? `代码差异对比 · Run ${prevLabel} → Run ${currLabel}`
                              : `初始版本代码 · Run ${currLabel}`}
                          </span>
                          {diffData ? (
                            <span className="op-badge-neutral op-mono" style={{ gap: 4 }}>
                              <span className="op-text-emerald">+{diffData.added} 行</span>
                              <span className="op-text-muted">/</span>
                              <span className="op-text-crimson">-{diffData.removed} 行</span>
                            </span>
                          ) : (
                            <span className="op-badge-neutral op-mono">
                              {(currRun.code || "").split("\n").length} 行
                            </span>
                          )}
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <button
                            type="button"
                            className="op-btn-secondary op-mono"
                            style={{ padding: "4px 10px", fontSize: 12 }}
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(currRun.code || "");
                                setCopiedDiff(true);
                                setTimeout(() => setCopiedDiff(false), 1600);
                              } catch {
                                // ignore
                              }
                            }}
                          >
                            {copiedDiff ? (
                              <>
                                <Check size={12} className="op-text-emerald" /> 已复制
                              </>
                            ) : (
                              <>
                                <Copy size={12} /> 复制代码
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            className="op-btn-secondary op-mono"
                            style={{ padding: "4px 10px", fontSize: 12 }}
                            onClick={() => {
                              onSelectRun(currRun.id);
                              setTab("overview");
                            }}
                          >
                            查看回测
                          </button>

                          {prevRun && (
                            <button
                              type="button"
                              className="op-mono"
                              style={{
                                padding: "4px 10px",
                                fontSize: 12,
                                borderRadius: "var(--op-radius-btn)",
                                background: "var(--op-surface)",
                                border: "1px solid var(--op-emerald-ring)",
                                color: "var(--op-emerald)",
                                cursor: "pointer",
                              }}
                              onClick={() => {
                                setEditableCode(prevRun.code || "");
                                onSelectRun(prevRun.id);
                                setTab("code");
                              }}
                            >
                              回滚至 {prevLabel}
                            </button>
                          )}
                        </div>
                      </div>

                      <div
                        className="op-mono"
                        style={{
                          background: "#0B0C0E",
                          border: "1px solid var(--op-border)",
                          borderRadius: "var(--op-radius-sub)",
                          overflowX: "auto",
                          maxHeight: 360,
                          overflowY: "auto",
                          padding: "8px 0",
                          fontSize: 12,
                          lineHeight: 1.65,
                        }}
                      >
                        {diffData ? (
                          diffData.lines.map((dl, idx) => {
                            if (dl.kind === "sep") {
                              return (
                                <div
                                  key={`sep-${idx}`}
                                  className="op-text-muted"
                                  style={{
                                    padding: "3px 14px",
                                    fontSize: 11,
                                    borderTop: "1px dashed var(--op-border)",
                                    borderBottom: "1px dashed var(--op-border)",
                                    margin: "4px 0",
                                  }}
                                >
                                  {dl.text}
                                </div>
                              );
                            }
                            const isAdd = dl.kind === "add";
                            const isDel = dl.kind === "del";
                            return (
                              <div
                                key={idx}
                                style={{
                                  display: "flex",
                                  alignItems: "baseline",
                                  padding: "1px 12px",
                                  background: isAdd
                                    ? "rgba(52, 211, 153, 0.12)"
                                    : isDel
                                    ? "rgba(225, 91, 100, 0.12)"
                                    : "transparent",
                                  color: isAdd
                                    ? "var(--op-emerald)"
                                    : isDel
                                    ? "var(--op-crimson)"
                                    : dl.text.trim().startsWith("#")
                                    ? "var(--op-ink-muted)"
                                    : "var(--op-ink-secondary)",
                                }}
                              >
                                <span
                                  style={{
                                    width: 34,
                                    textAlign: "right",
                                    paddingRight: 8,
                                    color: isDel ? "var(--op-crimson)" : "var(--op-ink-muted)",
                                    userSelect: "none",
                                    flexShrink: 0,
                                  }}
                                >
                                  {dl.oldLine ?? ""}
                                </span>
                                <span
                                  style={{
                                    width: 34,
                                    textAlign: "right",
                                    paddingRight: 10,
                                    color: isAdd ? "var(--op-emerald)" : "var(--op-ink-muted)",
                                    userSelect: "none",
                                    flexShrink: 0,
                                  }}
                                >
                                  {dl.newLine ?? ""}
                                </span>
                                <span style={{ width: 16, userSelect: "none", flexShrink: 0 }}>
                                  {isAdd ? "+" : isDel ? "-" : " "}
                                </span>
                                <span style={{ whiteSpace: "pre" }}>{dl.text}</span>
                              </div>
                            );
                          })
                        ) : (
                          (currRun.code || "")
                            .replace(/\r\n/g, "\n")
                            .split("\n")
                            .slice(0, 60)
                            .map((line, idx) => (
                              <div
                                key={idx}
                                style={{
                                  display: "flex",
                                  alignItems: "baseline",
                                  padding: "1px 12px",
                                  color: line.trim().startsWith("#")
                                    ? "var(--op-ink-muted)"
                                    : "var(--op-ink-secondary)",
                                }}
                              >
                                <span
                                  style={{
                                    width: 36,
                                    textAlign: "right",
                                    paddingRight: 12,
                                    color: "var(--op-ink-muted)",
                                    userSelect: "none",
                                    flexShrink: 0,
                                  }}
                                >
                                  {idx + 1}
                                </span>
                                <span style={{ whiteSpace: "pre" }}>{line}</span>
                              </div>
                            ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </section>

        {/* Right 30% Docked AI Copilot & Reflexion Memory Rail */}
        {copilotSlot}
      </div>

      {/* Per-Trade L3 Orderflow Replay Modal */}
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
