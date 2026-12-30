"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  PanelRightClose,
  Terminal,
  Trash2,
} from "lucide-react";
import { api, type BacktestRun, type ChatMessage, type ExperienceCard, type Strategy } from "@/lib/api";

function stripCodeBlocks(text: string): string {
  return text
    .replace(
      /```(?:python)?[\s\S]*?```/gi,
      "\n> 已生成策略代码并同步至左侧「策略代码」编辑器。\n"
    )
    .trim();
}

function renderInlineMarkdown(line: string): React.ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={idx} style={{ color: "var(--op-ink-primary)", fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={idx}
          className="op-mono"
          style={{
            padding: "1px 5px",
            borderRadius: 4,
            background: "var(--op-canvas)",
            border: "1px solid var(--op-border)",
            color: "var(--op-emerald)",
            fontSize: "0.92em",
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={idx} style={{ color: "var(--op-ink-secondary)", fontStyle: "italic" }}>
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
}

function renderMarkdown(text: string): React.ReactNode {
  const lines = stripCodeBlocks(text).split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      blocks.push(<hr key={`hr-${i}`} className="md-hr" />);
      i++;
      continue;
    }

    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      blocks.push(
        <div key={`h-${i}`} className={`md-heading md-h${level}`}>
          {renderInlineMarkdown(hMatch[2])}
        </div>
      );
      i++;
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && !isTableSeparator(lines[i])) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>{renderInlineMarkdown(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>{renderInlineMarkdown(row[ci] ?? "")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s*/, ""));
        i++;
      }
      blocks.push(
        <div key={`q-${i}`} className="md-quote">
          {quoteLines.map((ql, qi) => (
            <div key={qi}>{renderInlineMarkdown(ql)}</div>
          ))}
        </div>
      );
      continue;
    }

    if (/^[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ""));
        i++;
      }
      blocks.push(
        <div key={`ul-${i}`} className="md-list">
          {items.map((it, idx) => (
            <div key={idx} className="md-bullet">
              <span className="md-bullet-dot">•</span>
              <span>{renderInlineMarkdown(it)}</span>
            </div>
          ))}
        </div>
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: Array<{ num: string; body: string }> = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const m = lines[i].trim().match(/^(\d+)\.\s+(.*)$/);
        if (m) items.push({ num: m[1], body: m[2] });
        i++;
      }
      blocks.push(
        <div key={`ol-${i}`} className="md-list">
          {items.map((it, idx) => (
            <div key={idx} className="md-bullet">
              <span className="md-ol-num mono">{it.num}.</span>
              <span>{renderInlineMarkdown(it.body)}</span>
            </div>
          ))}
        </div>
      );
      continue;
    }

    blocks.push(
      <p key={`p-${i}`} className="md-p">
        {renderInlineMarkdown(line)}
      </p>
    );
    i++;
  }

  return <div className="md-root">{blocks}</div>;
}

export function AgentChat({
  strategy,
  messages,
  runs,
  selectedRunId,
  sending,
  isRatio = 0.7,
  memoryRefreshKey = 0,
  onSend,
  onSelectRun,
  onCloseCopilot,
}: {
  strategy: Strategy;
  messages: ChatMessage[];
  runs: BacktestRun[];
  selectedRunId: string | null;
  sending: boolean;
  isRatio?: number;
  memoryRefreshKey?: number;
  onSend: (msg: string, autoBacktest?: boolean) => void;
  onSelectRun: (runId: string) => void;
  onCloseCopilot: () => void;
}) {
  const [input, setInput] = useState("");
  const [autoBacktest, setAutoBacktest] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [railTab, setRailTab] = useState<"copilot" | "memory">("copilot");
  const [memoryCards, setMemoryCards] = useState<ExperienceCard[]>([]);

  useEffect(() => {
    let active = true;
    api
      .listExperienceCards()
      .then((cards) => {
        if (active) setMemoryCards(cards);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [strategy.id, memoryRefreshKey]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = (smooth = true) => {
    endRef.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto" });
  };

  useEffect(() => {
    scrollToBottom(false);
  }, [strategy.id]);

  useEffect(() => {
    scrollToBottom(true);
  }, [messages.length, sending]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBtn(distFromBottom > 140);
  };

  const runMap = useMemo(() => new Map(runs.map((r) => [r.id, r])), [runs]);
  const latestRun = runs[0] || null;
  const isLegacyBacktrader =
    !!strategy.current_code &&
    strategy.current_code.includes("bt.Strategy") &&
    !strategy.current_code.includes("def generate_signals");

  // Context-aware smart quick actions (compact 1-row scrollable strip)
  const smartChips = useMemo(() => {
    const chips: Array<{ label: string; prompt: string; autoRun: boolean }> = [];
    if (isLegacyBacktrader) {
      chips.push({
        label: "转为向量化高速版",
        prompt: "请将当前策略完整改写为 `generate_signals(df)` 纯 NumPy/Pandas 向量化高速版本，保持原有交易逻辑不变。",
        autoRun: true,
      });
    }
    if (!latestRun) {
      chips.push(
        {
          label: "双均线趋势 + ATR 止损",
          prompt: `为 ${strategy.symbol} (${strategy.timeframe}) 编写 EMA(20/60) 趋势跟踪策略，结合 2 倍 ATR 追踪止损。`,
          autoRun: true,
        },
        {
          label: "开盘区间突破 (ORB)",
          prompt: `为 ${strategy.symbol} (${strategy.timeframe}) 编写美盘开盘 30 分钟区间突破策略，1R 止盈、区间反向止损、日内平仓。`,
          autoRun: true,
        },
        {
          label: "RSI + EMA 回调回归",
          prompt: `为 ${strategy.symbol} (${strategy.timeframe}) 编写 EMA(100) 顺势过滤的 RSI(14) 回调均值回归策略。`,
          autoRun: true,
        }
      );
    } else {
      chips.push(
        {
          label: "压缩最大回撤",
          prompt: "分析当前策略产生最大回撤的原因，加入趋势/波动率过滤或动态止损以明显降低最大回撤。",
          autoRun: true,
        },
        {
          label: "提升夏普与盈亏比",
          prompt: "在不增加过度拟合风险的前提下，优化入场过滤与出场止盈结构以提升夏普比率和盈亏比。",
          autoRun: true,
        },
        {
          label: "仅诊断当前弱点",
          prompt: "请只分析当前版本策略的统计弱点、潜在过拟合风险和改进方向，暂时不要改代码。",
          autoRun: false,
        }
      );
    }
    return chips;
  }, [isLegacyBacktrader, latestRun, strategy.symbol, strategy.timeframe]);

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setInput("");
    onSend(trimmed, autoBacktest);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  const isPct = Math.round(isRatio * 100);
  const activeRun = (selectedRunId ? runMap.get(selectedRunId) : null) || latestRun;
  const diagSummary = activeRun?.metrics?.diagnostics?.weakness_summary;

  return (
    <section
      aria-label="AI 副驾驶与 Reflexion 经验库"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        background: "var(--op-canvas)",
      }}
    >
      {/* Frameless Emerald-Underline Rail Tabs (aligned with Left 70% Tabs) */}
      <div
        className="op-tabs"
        role="tablist"
        style={{
          justifyContent: "space-between",
          padding: "0 16px",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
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
            {memoryCards.length > 0 && (
              <span className="op-mono op-text-muted" style={{ marginLeft: 5, fontSize: 12 }}>
                {memoryCards.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          className="op-icon-btn"
          onClick={onCloseCopilot}
          title="收起 AI 副驾驶"
          aria-label="收起 AI 副驾驶"
        >
          <PanelRightClose size={14} />
        </button>
      </div>

      {/* Main Scrollable Rail Body */}
      {railTab === "memory" ? (
        <div
          className="op-scroll"
          style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}
        >
          <div className="op-section-kicker op-mono" style={{ marginBottom: 2 }}>
            <span>Reflexion 经验卡片库 ({memoryCards.length})</span>
            <span>PIT 因果注入</span>
          </div>
          {memoryCards.length === 0 ? (
            <div className="op-subcard op-text-secondary" style={{ fontSize: 13, lineHeight: 1.6 }}>
              暂无经验卡。可在左侧「概览与 6 体制」中点击「沉淀经验卡」，将本次成功范式或踩坑教训纳入记忆库。
            </div>
          ) : (
            memoryCards.map((c) => {
              const isEdge = c.outcome === "edge_proven";
              return (
                <div key={c.id} className="op-subcard" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span className={isEdge ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"}>
                      {isEdge ? "优势 EDGE" : "陷阱 PITFALL"}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {c.similarity !== undefined && (
                        <span className="op-mono op-text-muted" style={{ fontSize: 12 }}>
                          {c.similarity.toFixed(2)} sim
                        </span>
                      )}
                      <button
                        type="button"
                        className="op-icon-btn"
                        style={{ width: 22, height: 22 }}
                        title="删除此经验卡"
                        onClick={async () => {
                          await api.deleteExperienceCard(c.id);
                          setMemoryCards((prev) => prev.filter((item) => item.id !== c.id));
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--op-ink-primary)" }}>
                    {c.title}
                  </div>
                  <div className="op-text-secondary" style={{ fontSize: 13, lineHeight: 1.55 }}>
                    {c.lesson}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="cp-thread-wrap" style={{ flex: 1, minHeight: 0, position: "relative" }}>
          <div
            ref={listRef}
            className="cp-thread"
            onScroll={handleScroll}
            style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}
          >
            {/* Diagnostic Summary Card (matches strategy-studio-zh.png top right card) */}
            {activeRun && activeRun.status === "success" && (
              <div className="op-subcard">
                <div
                  className="op-mono"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: 12,
                    marginBottom: 6,
                  }}
                >
                  <span className="op-text-emerald">
                    诊断 · {(activeRun.metrics.split_mode || "is").toUpperCase()}
                  </span>
                  <span className="op-text-muted">Run #{String(activeRun.version).padStart(3, "0")}</span>
                </div>
                <p className="op-text-secondary" style={{ fontSize: 13, lineHeight: 1.55, margin: 0 }}>
                  {diagSummary && diagSummary.length > 0
                    ? diagSummary[0]
                    : `当前版本盈利因子 ${(activeRun.metrics.profit_factor ?? 0).toFixed(2)}，胜率 ${(activeRun.metrics.win_rate_pct ?? 0).toFixed(1)}%，夏普 ${(activeRun.metrics.sharpe_ratio ?? 0).toFixed(2)}，最大回撤 ${(activeRun.metrics.max_drawdown_pct ?? 0).toFixed(2)}%。`}
                </p>
              </div>
            )}

            {/* Top 2 Reflexion Cards Preview when conversation is short */}
            {messages.length === 0 &&
              memoryCards.slice(0, 2).map((c) => {
                const isEdge = c.outcome === "edge_proven";
                return (
                  <div key={c.id} className="op-subcard" style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className={isEdge ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"}>
                        {isEdge ? "优势 EDGE" : "陷阱 PITFALL"}
                      </span>
                      <span className="op-mono op-text-muted" style={{ fontSize: 12 }}>
                        {c.similarity !== undefined ? `${c.similarity.toFixed(2)} sim` : `${c.symbol} ${c.timeframe}`}
                      </span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--op-ink-primary)" }}>
                      {c.title}
                    </div>
                    <div className="op-text-secondary" style={{ fontSize: 13, lineHeight: 1.55 }}>
                      {c.lesson}
                    </div>
                  </div>
                );
              })}

            {messages.map((m) => {
              const linkedRun = m.backtest_run_id ? runMap.get(m.backtest_run_id) : undefined;
              const ret = linkedRun?.metrics?.total_return_pct;
              const sharpe = linkedRun?.metrics?.sharpe_ratio;
              const dd = linkedRun?.metrics?.max_drawdown_pct;
              const splitMode = linkedRun?.metrics?.split_mode || "is";
              const isSelected = linkedRun && selectedRunId === linkedRun.id;

              if (m.role === "user") {
                return (
                  <div key={m.id} className="cp-user-turn">
                    <div
                      className="cp-user-pill"
                      style={{
                        fontSize: 13.5,
                        lineHeight: 1.55,
                        background: "var(--op-surface)",
                        border: "1px solid var(--op-border-strong)",
                      }}
                    >
                      {m.content}
                    </div>
                  </div>
                );
              }

              return (
                <div key={m.id} className="op-subcard" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="cp-ai-meta" style={{ marginBottom: 0 }}>
                    <span className="cp-ai-name" style={{ fontSize: 12.5 }}>
                      <Terminal size={12} className="op-text-emerald" /> Quant Agent
                    </span>
                    <button
                      type="button"
                      className="cp-copy-btn"
                      onClick={() => handleCopy(m.id, m.content)}
                      title="复制回复"
                    >
                      {copiedId === m.id ? <Check size={12} className="op-text-emerald" /> : <Copy size={12} />}
                    </button>
                  </div>

                  <div className="cp-ai-body" style={{ fontSize: 13, lineHeight: 1.6 }}>
                    {renderMarkdown(m.content)}
                  </div>

                  {linkedRun && (
                    <button
                      type="button"
                      className={`cp-run-card ${isSelected ? "selected" : ""}`}
                      onClick={() => onSelectRun(linkedRun.id)}
                      style={{
                        background: isSelected ? "var(--op-emerald-wash)" : "var(--op-canvas)",
                        border: `1px solid ${isSelected ? "var(--op-emerald-ring)" : "var(--op-border)"}`,
                        borderRadius: "var(--op-radius-btn)",
                      }}
                    >
                      <div className="cp-run-left op-mono" style={{ fontSize: 12 }}>
                        <span
                          className="op-badge-emerald"
                          style={{ padding: "1px 6px", fontSize: 11 }}
                        >
                          v{linkedRun.version}
                        </span>
                        <span className="op-badge-neutral" style={{ padding: "1px 6px", fontSize: 11 }}>
                          {splitMode.toUpperCase()}
                        </span>
                        {linkedRun.status === "success" ? (
                          <>
                            <strong className={(ret ?? 0) >= 0 ? "op-text-emerald" : "op-text-crimson"}>
                              {(ret ?? 0) >= 0 ? "+" : ""}
                              {ret?.toFixed(2)}%
                            </strong>
                            <span className="op-text-muted">SR {sharpe?.toFixed(2)}</span>
                            <span className="op-text-crimson">DD {dd?.toFixed(1)}%</span>
                          </>
                        ) : (
                          <span className="op-text-crimson">运行报错</span>
                        )}
                      </div>
                      <ArrowRight size={13} className="op-text-muted" />
                    </button>
                  )}
                </div>
              );
            })}

            {sending && (
              <div className="op-subcard">
                <div className="cp-ai-meta" style={{ marginBottom: 0 }}>
                  <span className="cp-ai-name" style={{ fontSize: 13 }}>
                    <span className="spinner op-text-emerald" />
                    {autoBacktest
                      ? `正在编写向量化代码并执行 IS (${isPct}%) 回测...`
                      : "正在分析策略..."}
                  </span>
                </div>
              </div>
            )}

            <div ref={endRef} />
          </div>

          {showScrollBtn && (
            <button
              type="button"
              className="cp-scroll-btn"
              onClick={() => scrollToBottom(true)}
              title="跳到最新消息"
            >
              <ArrowDown size={13} /> 最新
            </button>
          )}
        </div>
      )}

      {/* Quick Action Chips */}
      <div
        className="cp-chips-row"
        style={{
          padding: "8px 16px 4px",
          borderTop: "1px solid var(--op-border)",
          background: "var(--op-canvas)",
        }}
      >
        {smartChips.map((chip) => (
          <button
            key={chip.label}
            type="button"
            className="op-pill"
            style={{
              border: "1px solid var(--op-border)",
              background: "var(--op-surface)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
            disabled={sending}
            onClick={() => onSend(chip.prompt, chip.autoRun)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Bottom Composer (matches strategy-studio-zh.png bottom right) */}
      <div
        style={{
          padding: "10px 16px 14px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
          background: "var(--op-canvas)",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 12,
          }}
        >
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              cursor: "pointer",
              color: "var(--op-ink-secondary)",
            }}
          >
            <input
              type="checkbox"
              checked={autoBacktest}
              onChange={(e) => setAutoBacktest(e.target.checked)}
              style={{ accentColor: "var(--op-emerald)", width: 14, height: 14 }}
            />
            <span>IS 自动回测</span>
          </label>
          <span className="op-mono op-text-muted">PIT 因果隔离</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="text"
            className="op-input"
            value={input}
            disabled={sending}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              autoBacktest
                ? "向 AI 副驾驶提出优化建议..."
                : `诊断 ${strategy.symbol} 策略（不触发回测）...`
            }
            aria-label="向 AI 副驾驶提问"
          />
          <button
            type="button"
            className="op-btn-primary"
            disabled={sending || !input.trim()}
            onClick={handleSubmit}
            title="发送 (Enter)"
            aria-label="发送"
            style={{ width: 36, height: 36, padding: 0, flexShrink: 0 }}
          >
            <ArrowUp size={16} strokeWidth={2.2} />
          </button>
        </div>
      </div>
    </section>
  );
}
