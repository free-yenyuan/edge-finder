"use client";

import React, { useEffect, useState } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import {
  DELTA_VP_HISTOGRAM,
  DELTA_VP_TOTALS,
  FOOTPRINT_BARS,
  ORDERFLOW_LEVELS,
} from "../data/mockData";

export interface OrderflowFootprintStageProps {
  readonly strategySymbol: string;
}

const CHART_TIMEFRAMES = ["1s", "5s", "15s", "1m", "5m", "15m", "1h"] as const;

export function OrderflowFootprintStage({ strategySymbol }: OrderflowFootprintStageProps) {
  const [stepIdx, setStepIdx] = useState<number>(FOOTPRINT_BARS.length - 1);
  const [playing, setPlaying] = useState<boolean>(false);
  const [chartTf, setChartTf] = useState<(typeof CHART_TIMEFRAMES)[number]>("1s");

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setStepIdx((cur) => {
        if (cur >= FOOTPRINT_BARS.length - 1) {
          setPlaying(false);
          return cur;
        }
        return cur + 1;
      });
    }, 900);
    return () => window.clearInterval(timer);
  }, [playing]);

  const handleTogglePlay = () => {
    setPlaying((p) => {
      if (!p && stepIdx >= FOOTPRINT_BARS.length - 1) {
        setStepIdx(0);
      }
      return !p;
    });
  };

  const visibleBars = FOOTPRINT_BARS.slice(0, stepIdx + 1);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "10px 18px",
          borderBottom: "1px solid var(--op-border)",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="op-icon-btn"
            aria-label="Previous Bar"
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
          >
            <SkipBack size={13} />
          </button>
          <button
            type="button"
            className="op-icon-btn"
            aria-label={playing ? "Pause Replay" : "Play Replay"}
            onClick={handleTogglePlay}
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button
            type="button"
            className="op-icon-btn"
            aria-label="Next Bar"
            onClick={() => setStepIdx((i) => Math.min(FOOTPRINT_BARS.length - 1, i + 1))}
          >
            <SkipForward size={13} />
          </button>
          <span className="op-mono op-text-muted" style={{ marginLeft: 8, fontSize: 11.5 }}>
            {visibleBars[visibleBars.length - 1]?.time}.250 EST · {strategySymbol} L3 MBO
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="op-pill-group" role="group" aria-label="切换 K 线周期">
            {CHART_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                className={`op-pill op-mono ${chartTf === tf ? "active op-text-emerald" : ""}`}
                onClick={() => setChartTf(tf)}
              >
                {tf}
              </button>
            ))}
          </div>
          <span className="op-badge-emerald op-mono">Trade #042 · +2.31R</span>
        </div>
      </div>

      <div
        style={{
          position: "relative",
          flex: 1,
          minHeight: 420,
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) 108px",
        }}
      >
        {/* Main Bid x Ask Footprint Canvas */}
        <div
          style={{
            position: "relative",
            padding: "24px 18px",
            borderRight: "1px solid var(--op-border)",
            overflowX: "auto",
          }}
        >
          {/* Key Levels VAH / VWAP / POC / VAL */}
          {ORDERFLOW_LEVELS.map((lvl) => (
            <div
              key={lvl.label}
              style={{
                position: "absolute",
                left: 16,
                right: 16,
                top: `${lvl.topPct}%`,
                borderTop:
                  lvl.kind === "val"
                    ? "1px dashed var(--op-crimson)"
                    : lvl.kind === "vwap"
                    ? "1px solid var(--op-emerald-ring)"
                    : "1px solid var(--op-border)",
                pointerEvents: "none",
              }}
            >
              <span
                className={`op-mono ${
                  lvl.kind === "vwap"
                    ? "op-text-emerald"
                    : lvl.kind === "val"
                    ? "op-text-crimson"
                    : "op-text-muted"
                }`}
                style={{
                  position: "absolute",
                  right: 0,
                  top: -9,
                  zIndex: 2,
                  fontSize: 10.5,
                  background: "var(--op-canvas)",
                  paddingLeft: 8,
                }}
              >
                {lvl.label} {lvl.price}
              </span>
            </div>
          ))}

          {/* Footprint Candle Clusters */}
          <div
            style={{
              position: "relative",
              zIndex: 1,
              display: "flex",
              alignItems: "flex-end",
              gap: 18,
              height: "100%",
              paddingTop: 28,
              paddingRight: 118,
            }}
          >
            {visibleBars.map((bar, idx) => (
              <div
                key={bar.time}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  minWidth: 108,
                  marginBottom: `${idx * 34}px`,
                }}
              >
                {bar.signalTag && (
                  <div
                    className={
                      bar.signalTag.side === "long" ? "op-badge-emerald" : "op-badge-neutral"
                    }
                    style={{ flexDirection: "column", alignItems: "flex-start", padding: "4px 7px" }}
                  >
                    <span className="op-mono" style={{ fontWeight: 600 }}>
                      {bar.signalTag.title}
                    </span>
                    <span style={{ fontSize: 10, opacity: 0.85 }}>{bar.signalTag.detail}</span>
                  </div>
                )}

                <div
                  style={{
                    border: "1px solid var(--op-border-strong)",
                    borderRadius: 6,
                    background: "var(--op-surface)",
                    overflow: "hidden",
                  }}
                >
                  {bar.rows.map((row, rIdx) => (
                    <div
                      key={rIdx}
                      className="op-mono"
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr",
                        padding: "3px 7px",
                        fontSize: 11,
                        background:
                          row.imbalance === "buy"
                            ? "var(--op-emerald-wash)"
                            : row.imbalance === "sell"
                            ? "var(--op-crimson-wash)"
                            : "transparent",
                      }}
                    >
                      <span className={row.imbalance === "sell" ? "op-text-crimson" : "op-text-secondary"}>
                        {row.bid}
                      </span>
                      <span
                        className={row.imbalance === "buy" ? "op-text-emerald" : "op-text-secondary"}
                        style={{ textAlign: "right" }}
                      >
                        {row.ask}
                      </span>
                    </div>
                  ))}
                </div>
                <span className="op-mono op-text-muted" style={{ fontSize: 10.5, textAlign: "center" }}>
                  {bar.time}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Right Back-to-Back Delta & Volume Profile Histogram */}
        <div
          style={{
            padding: "12px 10px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div className="op-mono op-text-muted" style={{ display: "flex", justifyContent: "space-between", fontSize: 10 }}>
            <span>Delta</span>
            <span>Vol</span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {DELTA_VP_HISTOGRAM.map((row, idx) => (
              <div
                key={idx}
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 4,
                  alignItems: "center",
                }}
              >
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <div
                    style={{
                      height: 8,
                      width: `${Math.abs(row.delta)}%`,
                      borderRadius: 2,
                      background: row.delta >= 0 ? "var(--op-emerald)" : "var(--op-crimson)",
                      opacity: 0.78,
                    }}
                  />
                </div>
                <div>
                  <div
                    style={{
                      height: 8,
                      width: `${row.vol}%`,
                      borderRadius: 2,
                      background: "var(--op-ink-muted)",
                      opacity: 0.55,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="op-mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 10.5 }}>
            <span className="op-text-emerald">{DELTA_VP_TOTALS.netDelta}</span>
            <span className="op-text-secondary">{DELTA_VP_TOTALS.totalVolume}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
