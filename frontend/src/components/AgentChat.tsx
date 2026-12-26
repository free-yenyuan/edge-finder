"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  CornerDownLeft,
  PanelRightClose,
  Sparkles,
  Trash2,
  Zap,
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
        <strong key={idx} style={{ color: "var(--text-primary)", fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={idx} className="md-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={idx} style={{ color: "var(--text-secondary)", fontStyle: "italic" }}>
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
  const [showMemory, setShowMemory] = useState(false);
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
        label: "⚡ 转为向量化高速版",
        prompt: "请将当前策略完整改写为 `generate_signals(df)` 纯 NumPy/Pandas 向量化高速版本，保持原有交易逻辑不变。",
        autoRun: true,
      });
    }
    if (!latestRun) {
      chips.push(
        {
          label: "📈 双均线趋势 + ATR 止损",
          prompt: `为 ${strategy.symbol} (${strategy.timeframe}) 编写 EMA(20/60) 趋势跟踪策略，结合 2 倍 ATR 追踪止损。`,
          autoRun: true,
        },
        {
          label: "🎯 开盘区间突破 (ORB)",
          prompt: `为 ${strategy.symbol} (${strategy.timeframe}) 编写美盘开盘 30 分钟区间突破策略，1R 止盈、区间反向止损、日内平仓。`,
          autoRun: true,
        },
        {
          label: "🔄 RSI + EMA 回调回归",
          prompt: `为 ${strategy.symbol} (${strategy.timeframe}) 编写 EMA(100) 顺势过滤的 RSI(14) 回调均值回归策略。`,
          autoRun: true,
        }
      );
    } else {
      chips.push(
        {
          label: "🛡️ 压缩最大回撤",
          prompt: "分析当前策略产生最大回撤的原因，加入趋势/波动率过滤或动态止损以明显降低最大回撤。",
          autoRun: true,
        },
        {
          label: "📊 提升夏普与盈亏比",
          prompt: "在不增加过度拟合风险的前提下，优化入场过滤与出场止盈结构以提升夏普比率和盈亏比。",
          autoRun: true,
        },
        {
          label: "🔍 仅诊断当前弱点",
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

  return (
    <section className="cp-pane" aria-label="AI 策略副驾驶">
      {/* Compact Header aligned to 48px sd-topbar */}
      <header className="cp-header">
        <div className="cp-header-left">
          <Sparkles size={14} className="text-emerald" />
          <span className="cp-title">AI 策略副驾驶</span>
          <span className="oos-mode-pill is mono">IS {isPct}%</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowMemory((v) => !v)}
            title="查看/管理策略研发经验记忆库（自动按相似度注入 AI 上下文）"
            style={{
              padding: "3px 7px",
              fontSize: 11.5,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              color: showMemory ? "var(--emerald)" : undefined,
            }}
          >
            <BookOpen size={13} />
            <span className="mono">{memoryCards.length}</span>
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={onCloseCopilot}
            title="收起 AI 副驾驶"
            aria-label="收起 AI 副驾驶"
            style={{ padding: 5 }}
          >
            <PanelRightClose size={15} />
          </button>
        </div>
      </header>

      {/* Collapsible Research Experience Memory Drawer */}
      {showMemory && (
        <div
          style={{
            borderBottom: "1px solid var(--border-subtle)",
            background: "rgba(255,255,255,0.02)",
            padding: "10px 12px",
            maxHeight: 240,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="mono text-muted" style={{ fontSize: 10.5, letterSpacing: "0.05em" }}>
              RESEARCH MEMORY · 经验卡片库 ({memoryCards.length})
            </span>
            <span className="text-muted" style={{ fontSize: 10.5 }}>
              对话时自动按相似度注入
            </span>
          </div>
          {memoryCards.length === 0 ? (
            <div className="text-muted" style={{ fontSize: 12, padding: "6px 0" }}>
              暂无经验卡。可在左侧「反事实诊断」点击「沉淀为经验卡」，将本次成功范式或踩坑教训纳入记忆库。
            </div>
          ) : (
            memoryCards.map((c) => (
              <div
                key={c.id}
                style={{
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 6,
                  padding: "7px 9px",
                  fontSize: 11.5,
                  background: "var(--bg-surface)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span
                      className={`badge mono ${
                        c.outcome === "edge_proven" ? "badge-futures" : "badge-crypto"
                      }`}
                      style={{ fontSize: 10, padding: "1px 5px" }}
                    >
                      {c.outcome === "edge_proven" ? "EDGE" : "PITFALL"}
                    </span>
                    <strong
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={c.title}
                    >
                      {c.title}
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ padding: 2 }}
                    title="删除此经验卡"
                    onClick={async () => {
                      await api.deleteExperienceCard(c.id);
                      setMemoryCards((prev) => prev.filter((item) => item.id !== c.id));
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <div className="text-muted" style={{ marginTop: 4, lineHeight: 1.45 }}>
                  {c.lesson}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Editorial Thread Stream */}
      <div className="cp-thread-wrap">
        <div ref={listRef} className="cp-thread" onScroll={handleScroll}>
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
                  <div className="cp-user-pill">{m.content}</div>
                </div>
              );
            }

            return (
              <div key={m.id} className="cp-ai-turn">
                <div className="cp-ai-meta">
                  <span className="cp-ai-name">
                    <Sparkles size={11} className="text-emerald" /> Quant Agent
                  </span>
                  <button
                    type="button"
                    className="cp-copy-btn"
                    onClick={() => handleCopy(m.id, m.content)}
                    title="复制回复"
                  >
                    {copiedId === m.id ? <Check size={11} className="text-emerald" /> : <Copy size={11} />}
                  </button>
                </div>

                <div className="cp-ai-body">{renderMarkdown(m.content)}</div>

                {linkedRun && (
                  <button
                    type="button"
                    className={`cp-run-card ${isSelected ? "selected" : ""}`}
                    onClick={() => onSelectRun(linkedRun.id)}
                  >
                    <div className="cp-run-left mono">
                      <span className="cp-ver-tag">v{linkedRun.version}</span>
                      <span className={`oos-mode-pill ${splitMode}`}>
                        {splitMode.toUpperCase()}
                      </span>
                      {linkedRun.status === "success" ? (
                        <>
                          <strong className={(ret ?? 0) >= 0 ? "text-emerald" : "text-crimson"}>
                            {(ret ?? 0) >= 0 ? "+" : ""}
                            {ret?.toFixed(2)}%
                          </strong>
                          <span className="text-muted">SR {sharpe?.toFixed(2)}</span>
                          <span className="text-crimson">DD {dd?.toFixed(1)}%</span>
                        </>
                      ) : (
                        <span className="text-crimson">运行报错</span>
                      )}
                    </div>
                    <ArrowRight size={13} className="text-muted" />
                  </button>
                )}
              </div>
            );
          })}

          {sending && (
            <div className="cp-ai-turn">
              <div className="cp-ai-meta">
                <span className="cp-ai-name">
                  <span className="spinner text-emerald" />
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

      {/* Single-Row Context-Aware Quick Actions */}
      <div className="cp-chips-row">
        {smartChips.map((chip) => (
          <button
            key={chip.label}
            type="button"
            className="cp-chip"
            disabled={sending}
            onClick={() => onSend(chip.prompt, chip.autoRun)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Cursor-Style Unified Composer */}
      <div className="cp-composer-wrap">
        <div className="cp-composer">
          <textarea
            className="cp-textarea"
            rows={2}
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
                ? `描述 ${strategy.symbol} 策略改进想法，回车自动写代码并回测...`
                : `向 AI 提问或诊断当前 ${strategy.symbol} 策略（不触发回测）...`
            }
          />
          <div className="cp-composer-bar">
            <button
              type="button"
              className={`cp-mode-toggle ${autoBacktest ? "on" : "off"}`}
              onClick={() => setAutoBacktest((v) => !v)}
              title="切换：自动编写代码并跑 IS 回测 / 仅对话分析"
            >
              <Zap size={11} />
              {autoBacktest ? `写代码 + IS(${isPct}%) 回测` : "仅对话诊断"}
            </button>

            <button
              type="button"
              className="cp-send-btn"
              disabled={sending || !input.trim()}
              onClick={handleSubmit}
              title="发送 (Enter)"
            >
              <span>{sending ? "处理中" : autoBacktest ? "回测" : "发送"}</span>
              <CornerDownLeft size={12} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
