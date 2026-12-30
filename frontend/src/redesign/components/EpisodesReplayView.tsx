"use client";

import React, { useEffect, useState } from "react";
import { Menu, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import {
  EPISODE_KPI_TOTALS,
  EPISODE_SUMMARIES,
  REFLEXION_CARDS,
  type InstrumentCode,
} from "../data/mockData";

export interface EpisodesReplayViewProps {
  readonly onToggleMobileDock: () => void;
}

const HTF_CANDLES = [
  { o: 68, h: 74, l: 64, c: 72 },
  { o: 72, h: 76, l: 69, c: 75 },
  { o: 75, h: 80, l: 72, c: 78 },
  { o: 78, h: 82, l: 74, c: 76 },
  { o: 76, h: 79, l: 71, c: 73 },
  { o: 73, h: 77, l: 70, c: 76 },
  { o: 76, h: 84, l: 75, c: 82 },
  { o: 82, h: 86, l: 78, c: 80 },
] as const;

const LTF_CANDLES = [
  { o: 42, h: 48, l: 38, c: 46 },
  { o: 46, h: 52, l: 44, c: 50 },
  { o: 50, h: 54, l: 45, c: 47 },
  { o: 47, h: 49, l: 40, c: 42 },
  { o: 42, h: 45, l: 36, c: 39 },
  { o: 39, h: 43, l: 35, c: 41 },
  { o: 41, h: 47, l: 39, c: 46 },
  { o: 46, h: 51, l: 44, c: 49 },
  { o: 49, h: 55, l: 47, c: 54 },
  { o: 54, h: 60, l: 52, c: 58 },
  { o: 58, h: 63, l: 55, c: 61 },
  { o: 61, h: 68, l: 59, c: 66 },
] as const;

export function EpisodesReplayView({ onToggleMobileDock }: EpisodesReplayViewProps) {
  const [selectedEpId, setSelectedEpId] = useState<string>(EPISODE_SUMMARIES[0].id);
  const [symbol, setSymbol] = useState<InstrumentCode>("NQ");
  const [tf, setTf] = useState<"5m" | "15m">("5m");
  const [mode, setMode] = useState<"LLM" | "规则">("LLM");
  const [useCards, setUseCards] = useState<boolean>(true);
  const [barIdx, setBarIdx] = useState<number>(8);
  const [playing, setPlaying] = useState<boolean>(false);

  const activeEp = EPISODE_SUMMARIES.find((e) => e.id === selectedEpId) ?? EPISODE_SUMMARIES[0];

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setBarIdx((cur) => {
        if (cur >= LTF_CANDLES.length - 1) {
          setPlaying(false);
          return cur;
        }
        return cur + 1;
      });
    }, 850);
    return () => window.clearInterval(timer);
  }, [playing]);

  const visibleLtf = LTF_CANDLES.slice(0, barIdx + 1);
  const visibleHtf = HTF_CANDLES.slice(0, Math.max(3, Math.ceil(((barIdx + 1) / LTF_CANDLES.length) * HTF_CANDLES.length)));

  return (
    <section className="op-viewport" aria-label="AI 逐棒回放">
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "8px 16px" }}>
        <div className="op-strip-title">
          <button
            type="button"
            className="op-icon-btn op-mobile-toggle"
            onClick={onToggleMobileDock}
            aria-label="切换导航"
          >
            <Menu size={15} />
          </button>
          <span>AI 逐棒回放</span>
          <span className="op-strip-sub">/ Reflexion 自进化推演</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value as InstrumentCode)}
            aria-label="品种"
            className="op-input op-mono"
            style={{ width: "auto", padding: "4px 8px", fontSize: 11.5 }}
          >
            <option value="NQ">NQ</option>
            <option value="ES">ES</option>
            <option value="GC">GC</option>
          </select>

          <select
            value={tf}
            onChange={(e) => setTf(e.target.value as "5m" | "15m")}
            aria-label="周期"
            className="op-input op-mono"
            style={{ width: "auto", padding: "4px 8px", fontSize: 11.5 }}
          >
            <option value="5m">5m</option>
            <option value="15m">15m</option>
          </select>

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as "LLM" | "规则")}
            aria-label="推演模式"
            className="op-input op-mono"
            style={{ width: "auto", padding: "4px 8px", fontSize: 11.5 }}
          >
            <option value="LLM">LLM AI</option>
            <option value="规则">规则基准</option>
          </select>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={useCards}
              onChange={(e) => setUseCards(e.target.checked)}
              style={{ accentColor: "var(--op-emerald)" }}
            />
            <span className="op-text-secondary">经验卡自进化</span>
          </label>

          <button
            type="button"
            className="op-btn-primary"
            style={{ padding: "5px 11px", fontSize: 12 }}
            onClick={() => {
              setBarIdx(3);
              setPlaying(true);
            }}
          >
            <Play size={12} />
            <span>运行新局</span>
          </button>
        </div>
      </header>

      {/* Full-table Aggregated Episode KPI Strip */}
      <div
        className="op-mono"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          padding: "7px 18px",
          borderBottom: "1px solid var(--op-border)",
          fontSize: 11.5,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
          <span>
            <span className="op-text-muted">总回合数 </span>
            <span>{EPISODE_KPI_TOTALS.totalEpisodes}</span>
          </span>
          <span>
            <span className="op-text-muted">综合胜率 </span>
            <span>{EPISODE_KPI_TOTALS.winRatePct}%</span>
          </span>
          <span>
            <span className="op-text-muted">累计净 R </span>
            <span className="op-text-emerald">+{EPISODE_KPI_TOTALS.cumulativeNetR}R</span>
          </span>
          <span>
            <span className="op-text-muted">盈利因子 </span>
            <span className="op-text-emerald">{EPISODE_KPI_TOTALS.profitFactor}</span>
          </span>
          <span>
            <span className="op-text-muted">经验卡命中率 </span>
            <span>{EPISODE_KPI_TOTALS.cardHitRatePct}%</span>
          </span>
        </div>
        <span className="op-badge-emerald op-mono">因果隔离 PIT 零前瞻</span>
      </div>

      <div className="op-scroll">
        <div className="op-grid-68-32" style={{ minHeight: "calc(100dvh - 116px)" }}>
          {/* Left 68%: Synchronized HTF / LTF Bar-by-Bar Replay Canvas */}
          <div className="op-pane-border-r" style={{ display: "flex", flexDirection: "column" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "10px 16px",
                borderBottom: "1px solid var(--op-border)",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="op-mono" style={{ fontWeight: 600 }}>
                  {activeEp.id} · {activeEp.symbol} {activeEp.timeframe}
                </span>
                <span
                  className={
                    activeEp.netR >= 0 ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"
                  }
                >
                  {activeEp.netR >= 0 ? `+${activeEp.netR.toFixed(2)}R` : `${activeEp.netR.toFixed(2)}R`}
                </span>
                <button
                  type="button"
                  className="op-icon-btn"
                  aria-label="上一根 K 线"
                  onClick={() => setBarIdx((i) => Math.max(0, i - 1))}
                >
                  <SkipBack size={13} />
                </button>
                <button
                  type="button"
                  className="op-icon-btn"
                  aria-label={playing ? "暂停推演" : "播放推演"}
                  onClick={() => {
                    if (!playing && barIdx >= LTF_CANDLES.length - 1) setBarIdx(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <button
                  type="button"
                  className="op-icon-btn"
                  aria-label="下一根 K 线"
                  onClick={() => setBarIdx((i) => Math.min(LTF_CANDLES.length - 1, i + 1))}
                >
                  <SkipForward size={13} />
                </button>
              </div>

              <div className="op-mono" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5 }}>
                <span className="op-text-muted">
                  第 {barIdx + 1} / {LTF_CANDLES.length} 根 · 10:15 EST
                </span>
                <span className="op-badge-emerald">{activeEp.decision} @ 18,414.50</span>
              </div>
            </div>

            {/* Upper HTF 15m Context Chart */}
            <div className="op-pane" style={{ borderBottom: "1px solid var(--op-border)" }}>
              <div className="op-section-kicker op-mono">
                <span>HTF 15m 结构背景 · EMA20</span>
                <span>截断至 10:15 EST · 未来数据不可见</span>
              </div>
              <svg viewBox="0 0 640 120" style={{ width: "100%", height: 120, display: "block" }} role="img" aria-label="HTF 15m chart">
                <rect x="0" y="14" width="640" height="16" fill="var(--op-crimson)" fillOpacity="0.1" />
                <text x="8" y="25" fill="var(--op-crimson)" fontSize="10" className="op-mono">阻力带 18,440 - 18,448</text>
                <rect x="0" y="88" width="640" height="16" fill="var(--op-emerald)" fillOpacity="0.1" />
                <text x="8" y="99" fill="var(--op-emerald)" fontSize="10" className="op-mono">支撑带 18,402 - 18,410</text>
                {visibleHtf.map((c, idx) => {
                  const x = 36 + idx * 52;
                  const up = c.c >= c.o;
                  const color = up ? "var(--op-emerald)" : "var(--op-crimson)";
                  const yTop = 110 - Math.max(c.o, c.c);
                  const h = Math.max(4, Math.abs(c.c - c.o));
                  return (
                    <g key={idx}>
                      <line x1={x} y1={110 - c.h} x2={x} y2={110 - c.l} stroke={color} strokeWidth="1.2" />
                      <rect x={x - 5} y={yTop} width="10" height={h} fill={color} rx="1" />
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Lower LTF 5m Execution Chart */}
            <div className="op-pane" style={{ flex: 1 }}>
              <div className="op-section-kicker op-mono">
                <span>
                  LTF 5m 执行周期 · <span className="op-text-emerald">止盈 18,441.50 ({activeEp.targetTicks})</span> ·{" "}
                  <span className="op-text-crimson">止损 18,402.00 (-{activeEp.riskTicks})</span>
                </span>
                <span>{activeEp.symbol}1! · 18,414.50</span>
              </div>
              <svg viewBox="0 0 640 220" style={{ width: "100%", height: 230, display: "block" }} role="img" aria-label="LTF 5m execution chart">
                <line x1="0" y1="36" x2="640" y2="36" stroke="var(--op-emerald)" strokeDasharray="4 4" strokeWidth="1" />
                <text x="632" y="28" textAnchor="end" fill="var(--op-emerald)" fontSize="10.5" className="op-mono">止盈 18,441.50</text>
                <line x1="0" y1="186" x2="640" y2="186" stroke="var(--op-crimson)" strokeDasharray="4 4" strokeWidth="1" />
                <text x="632" y="178" textAnchor="end" fill="var(--op-crimson)" fontSize="10.5" className="op-mono">止损 18,402.00</text>
                {visibleLtf.map((c, idx) => {
                  const x = 32 + idx * 44;
                  const up = c.c >= c.o;
                  const color = up ? "var(--op-emerald)" : "var(--op-crimson)";
                  const yTop = 210 - Math.max(c.o, c.c) * 2.1;
                  const h = Math.max(5, Math.abs(c.c - c.o) * 2.1);
                  return (
                    <g key={idx}>
                      <line x1={x} y1={210 - c.h * 2.1} x2={x} y2={210 - c.l * 2.1} stroke={color} strokeWidth="1.2" />
                      <rect x={x - 5} y={yTop} width="10" height={h} fill={color} rx="1" />
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Right 32%: Episode History + AI Decision Reasoning + Causal Reflexion Cards */}
          <aside className="op-pane" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <div className="op-section-kicker op-mono">
                <span>历史推演回合</span>
                <span>最近 {EPISODE_SUMMARIES.length} 局</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {EPISODE_SUMMARIES.map((ep) => (
                  <button
                    key={ep.id}
                    type="button"
                    className={`op-pinned-item ${ep.id === activeEp.id ? "active" : ""}`}
                    style={{ padding: "8px 10px" }}
                    onClick={() => setSelectedEpId(ep.id)}
                  >
                    <span className="op-mono" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span>
                        {ep.id} {ep.symbol} {ep.timeframe}
                      </span>
                      <span className="op-badge-neutral">{ep.mode}</span>
                    </span>
                    <span className={`op-mono ${ep.netR >= 0 ? "op-text-emerald" : "op-text-crimson"}`}>
                      {ep.netR >= 0 ? `+${ep.netR.toFixed(2)}R` : `${ep.netR.toFixed(2)}R`}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="op-subcard">
              <div className="op-section-kicker op-mono" style={{ marginBottom: 8 }}>
                <span>当前棒 AI 决策推演</span>
                <span>10:15 EST</span>
              </div>
              <div style={{ marginBottom: 8 }}>
                <span className="op-badge-emerald op-mono">
                  {activeEp.decision} · 置信度 {activeEp.confidence.toFixed(2)}
                </span>
              </div>
              <p className="op-text-secondary" style={{ fontSize: 12.5, lineHeight: 1.55, marginBottom: 10 }}>
                {activeEp.reasoning}
              </p>
              <div className="op-mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                <span>
                  <span className="op-text-muted">风险 </span>
                  <span className="op-text-crimson">{activeEp.riskTicks}</span>
                </span>
                <span>
                  <span className="op-text-muted">目标 </span>
                  <span className="op-text-emerald">{activeEp.targetTicks}</span>
                </span>
                <span>
                  <span className="op-text-muted">盈亏比 </span>
                  <span>{activeEp.payoffRatio.toFixed(2)}</span>
                </span>
              </div>
            </div>

            <div>
              <div className="op-section-kicker op-mono">
                <span>召回的因果隔离经验卡</span>
                <span>end_time &lt; 当前棒</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {REFLEXION_CARDS.map((card) => (
                  <div key={card.id} className="op-subcard">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <span className={card.kind === "EDGE" ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"}>
                        {card.kind === "EDGE" ? "优势 EDGE" : "陷阱 PITFALL"}
                      </span>
                      <span className="op-mono op-text-muted" style={{ fontSize: 11 }}>
                        {card.similarity.toFixed(2)} 相似
                      </span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 4 }}>{card.title}</div>
                    <p className="op-text-secondary" style={{ fontSize: 12, lineHeight: 1.5 }}>
                      {card.summary}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
