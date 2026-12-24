"use client";

import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Bot, Send, Sparkles, Trash2 } from "lucide-react";
import type { BacktestRun, ChatMessage, Strategy } from "@/lib/api";

const QUICK_PROMPTS = [
  "做一个双均线 EMA(20/60) 趋势跟踪策略，带 2.5 倍 ATR 移动止损",
  "用 RSI(14) + EMA(100) 趋势过滤做回调均值回归",
  "写一个布林带突破策略，突破上轨做多、跌破下轨做空",
  "做一个 MACD 金叉死叉动能策略，结合 2 倍 ATR 止损",
];

function stripCodeBlocks(text: string): string {
  return text
    .replace(/```(?:python)?[\s\S]*?```/gi, "\n[已生成 Backtrader 策略代码，请在右侧「策略代码」标签查看或编辑]\n")
    .trim();
}

export function AgentChat({
  strategy,
  messages,
  runs,
  selectedRunId,
  sending,
  onSend,
  onSelectRun,
  onDeleteStrategy,
}: {
  strategy: Strategy;
  messages: ChatMessage[];
  runs: BacktestRun[];
  selectedRunId: string | null;
  sending: boolean;
  onSend: (msg: string) => void;
  onSelectRun: (runId: string) => void;
  onDeleteStrategy: () => void;
}) {
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, sending]);

  const runMap = new Map(runs.map((r) => [r.id, r]));

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setInput("");
    onSend(trimmed);
  };

  return (
    <section className="chat-pane" aria-label="AI 策略研发对话">
      <div className="pane-header">
        <div className="pane-header-title">
          <Bot size={16} className="text-emerald" />
          <h2 title={strategy.name}>{strategy.name}</h2>
          <span
            className={`badge mono ${
              strategy.market_type === "futures" ? "badge-futures" : "badge-crypto"
            }`}
          >
            {strategy.symbol} · {strategy.timeframe}
          </span>
        </div>
        <button
          className="btn-ghost"
          onClick={onDeleteStrategy}
          title="删除此策略"
          aria-label="删除策略"
        >
          <Trash2 size={14} />
        </button>
      </div>

      <div className="chat-messages">
        {messages.map((m) => {
          const linkedRun = m.backtest_run_id ? runMap.get(m.backtest_run_id) : undefined;
          const ret = linkedRun?.metrics?.total_return_pct;
          const sharpe = linkedRun?.metrics?.sharpe_ratio;
          const dd = linkedRun?.metrics?.max_drawdown_pct;

          return (
            <div key={m.id} className={`msg-row ${m.role}`}>
              <span className="msg-role-label">
                {m.role === "user" ? "交易员" : "Quant AI Agent"}
              </span>
              <div className="msg-bubble">
                {m.role === "assistant" ? stripCodeBlocks(m.content) : m.content}
              </div>

              {linkedRun && (
                <button
                  type="button"
                  className="msg-run-card"
                  style={
                    selectedRunId === linkedRun.id
                      ? { borderColor: "var(--emerald)" }
                      : undefined
                  }
                  onClick={() => onSelectRun(linkedRun.id)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="badge badge-neutral mono">v{linkedRun.version}</span>
                    {linkedRun.status === "success" ? (
                      <div className="msg-run-stats mono">
                        <span
                          className={
                            (ret ?? 0) >= 0 ? "text-emerald" : "text-crimson"
                          }
                        >
                          {(ret ?? 0) >= 0 ? "+" : ""}
                          {ret?.toFixed(2)}%
                        </span>
                        <span className="text-muted">SR {sharpe?.toFixed(2)}</span>
                        <span className="text-crimson">DD {dd?.toFixed(1)}%</span>
                      </div>
                    ) : (
                      <span className="text-crimson" style={{ fontSize: 12 }}>
                        回测执行出错
                      </span>
                    )}
                  </div>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, color: "var(--text-secondary)" }}>
                    查看结果 <ArrowRight size={12} />
                  </span>
                </button>
              )}
            </div>
          );
        })}

        {sending && (
          <div className="msg-row assistant">
            <span className="msg-role-label">Quant AI Agent</span>
            <div className="msg-bubble" style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span className="spinner text-emerald" />
              <span>正在分析交易思路、编写 Backtrader 代码并运行历史回测...</span>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {messages.length <= 2 && (
        <div className="quick-prompts">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              className="prompt-chip"
              disabled={sending}
              onClick={() => onSend(q)}
            >
              <Sparkles size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />
              {q}
            </button>
          ))}
        </div>
      )}

      <div className="chat-composer">
        <div className="composer-box">
          <textarea
            id="agent-chat-input"
            className="composer-textarea"
            placeholder={`描述你的 ${strategy.symbol} 策略想法或迭代方向，例如：「加入 200 周期均线过滤并收紧止损到 1.8 倍 ATR」...`}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            disabled={sending}
          />
          <div className="composer-footer">
            <span className="composer-hint">Enter 发送 · 自动生成 Backtrader 代码并回测</span>
            <button
              type="button"
              id="agent-send-btn"
              className="btn-primary"
              onClick={handleSubmit}
              disabled={sending || !input.trim()}
            >
              {sending ? <span className="spinner" /> : <Send size={13} />}
              {sending ? "回测中" : "发送并回测"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
