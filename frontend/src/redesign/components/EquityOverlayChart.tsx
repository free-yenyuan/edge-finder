"use client";

import React, { useState } from "react";
import type { StrategyLedgerItem } from "../data/mockData";

export interface EquityOverlayChartProps {
  readonly strategies: readonly StrategyLedgerItem[];
  readonly rangeWindow: "3M" | "6M" | "1Y" | "ALL";
  readonly onChangeRange: (range: "3M" | "6M" | "1Y" | "ALL") => void;
}

const RANGES: readonly ("3M" | "6M" | "1Y" | "ALL")[] = ["3M", "6M", "1Y", "ALL"];
const X_LABELS = ["Jan", "Mar", "May", "Jul", "Sep", "Nov"] as const;

function buildSmoothPath(pts: readonly { readonly x: number; readonly y: number }[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function EquityOverlayChart({
  strategies,
  rangeWindow,
  onChangeRange,
}: EquityOverlayChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const count = strategies.length || 1;
  const rawLen = strategies[0]?.equityCurve.length ?? 24;
  const sliceCount =
    rangeWindow === "3M" ? 8 : rangeWindow === "6M" ? 14 : rangeWindow === "1Y" ? 20 : rawLen;
  const startIdx = Math.max(0, rawLen - sliceCount);

  const combinedCurve = Array.from({ length: rawLen - startIdx }, (_, offset) => {
    const idx = startIdx + offset;
    const sum = strategies.reduce((acc, s) => acc + (s.equityCurve[idx] ?? 0), 0);
    return Number(((sum / count) * 1.48).toFixed(2));
  });

  const baseVal = combinedCurve[0] ?? 0;
  const normalizedCombined = combinedCurve.map((v) => Number((v - baseVal).toFixed(2)));

  let peak = 0;
  const drawdownSeries = normalizedCombined.map((v) => {
    peak = Math.max(peak, v);
    return Number((v - peak).toFixed(2));
  });

  const maxVal = Math.max(15, ...normalizedCombined) * 1.12;
  const width = 660;
  const plotRight = 608;
  const plotLeft = 8;
  const plotTop = 14;
  const plotBottom = 152;
  const ddTop = 160;
  const ddBottom = 186;

  const toCoords = (vals: readonly number[]) =>
    vals.map((v, i) => ({
      x: plotLeft + (i / Math.max(1, vals.length - 1)) * (plotRight - plotLeft),
      y: plotBottom - (Math.max(0, v) / maxVal) * (plotBottom - plotTop),
    }));

  const combinedPts = toCoords(normalizedCombined);
  const combinedPath = buildSmoothPath(combinedPts);
  const areaPath =
    combinedPts.length > 1
      ? `${combinedPath} L ${combinedPts[combinedPts.length - 1].x.toFixed(1)} ${plotBottom} L ${combinedPts[0].x.toFixed(1)} ${plotBottom} Z`
      : "";

  const ddPts = drawdownSeries.map((d, i) => ({
    x: plotLeft + (i / Math.max(1, drawdownSeries.length - 1)) * (plotRight - plotLeft),
    y: ddTop + Math.min(1, Math.abs(d) / 5) * (ddBottom - ddTop),
  }));
  const ddArea =
    ddPts.length > 1
      ? `M ${ddPts[0].x.toFixed(1)} ${ddTop} ${ddPts.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ")} L ${ddPts[ddPts.length - 1].x.toFixed(1)} ${ddTop} Z`
      : "";

  const activeIdx = hoverIdx ?? normalizedCombined.length - 1;
  const activePt = combinedPts[activeIdx];
  const activeReturn = normalizedCombined[activeIdx] ?? 0;
  const activeDd = drawdownSeries[activeIdx] ?? 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div className="op-section-kicker">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="op-mono">组合累计净值与水下回撤</span>
          <span className="op-badge-emerald op-mono">+{activeReturn.toFixed(1)}%</span>
          {activeDd < 0 && (
            <span className="op-mono op-text-crimson" style={{ fontSize: 11 }}>
              回撤 {activeDd.toFixed(2)}%
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div className="op-mono" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11 }}>
            <span className="op-text-emerald">— 组合净值</span>
            {strategies.slice(0, 3).map((s) => (
              <span key={s.id} className="op-text-muted">
                — {s.instrument} {s.timeframe.split(" ")[0]}
              </span>
            ))}
          </div>
          <div className="op-pill-group">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                className={`op-pill op-mono ${rangeWindow === r ? "active" : ""}`}
                onClick={() => onChangeRange(r)}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div style={{ position: "relative", flex: 1, minHeight: 204 }}>
        <svg
          viewBox={`0 0 ${width} 206`}
          style={{ width: "100%", height: "100%", display: "block" }}
          role="img"
          aria-label="Multi-strategy cumulative equity and underwater drawdown chart"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="opEquityFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--op-emerald)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--op-emerald)" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Horizontal Y-Axis Gridlines + Right Ticks */}
          {[0, 0.33, 0.66, 1].map((frac) => {
            const y = plotBottom - frac * (plotBottom - plotTop);
            const labelVal = Math.round(frac * maxVal);
            return (
              <g key={frac}>
                <line
                  x1={plotLeft}
                  y1={y}
                  x2={plotRight}
                  y2={y}
                  stroke="var(--op-border)"
                  strokeDasharray={frac === 0 ? undefined : "2 4"}
                  strokeWidth="1"
                />
                <text
                  x={width - 4}
                  y={y + 3}
                  textAnchor="end"
                  fill="var(--op-ink-muted)"
                  fontSize="10"
                  className="op-mono"
                >
                  {labelVal === 0 ? "0%" : `+${labelVal}%`}
                </text>
              </g>
            );
          })}

          {/* Individual Constituent Strategy Curves */}
          {strategies.map((s, idx) => {
            const sub = s.equityCurve.slice(startIdx);
            const s0 = sub[0] ?? 0;
            const pts = toCoords(sub.map((v) => Math.max(0, v - s0)));
            return (
              <path
                key={s.id}
                d={buildSmoothPath(pts)}
                fill="none"
                stroke={idx === 0 ? "var(--op-ink-secondary)" : "var(--op-ink-muted)"}
                strokeWidth={idx === 0 ? "1.3" : "1"}
                strokeOpacity={idx === 0 ? "0.65" : "0.42"}
              />
            );
          })}

          {/* Combined Portfolio Gradient Area + Smooth Curve */}
          <path d={areaPath} fill="url(#opEquityFill)" />
          <path
            d={combinedPath}
            fill="none"
            stroke="var(--op-emerald)"
            strokeWidth="2.1"
            strokeLinecap="round"
          />

          {/* Underwater Drawdown Micro-Strip */}
          <line x1={plotLeft} y1={ddTop} x2={plotRight} y2={ddTop} stroke="var(--op-border)" strokeWidth="1" />
          <path d={ddArea} fill="var(--op-crimson)" fillOpacity="0.28" />
          <text
            x={width - 4}
            y={ddTop + 14}
            textAnchor="end"
            fill="var(--op-crimson)"
            fontSize="9.5"
            className="op-mono"
          >
            DD
          </text>

          {/* Active / Hover Crosshair & Endpoint Marker */}
          {activePt && (
            <g>
              <line
                x1={activePt.x}
                y1={plotTop}
                x2={activePt.x}
                y2={ddBottom}
                stroke="var(--op-border-strong)"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <circle
                cx={activePt.x}
                cy={activePt.y}
                r="6"
                fill="var(--op-emerald)"
                fillOpacity="0.22"
              />
              <circle cx={activePt.x} cy={activePt.y} r="3" fill="var(--op-emerald)" />
            </g>
          )}

          {/* X-Axis Month Labels */}
          {X_LABELS.map((lbl, idx) => {
            const x = plotLeft + (idx / (X_LABELS.length - 1)) * (plotRight - plotLeft);
            return (
              <text
                key={lbl}
                x={x}
                y={202}
                textAnchor={idx === 0 ? "start" : idx === X_LABELS.length - 1 ? "end" : "middle"}
                fill="var(--op-ink-muted)"
                fontSize="10"
                className="op-mono"
              >
                {lbl}
              </text>
            );
          })}

          {/* Invisible Interactive Hover Columns */}
          {combinedPts.map((pt, idx) => (
            <rect
              key={idx}
              x={pt.x - 14}
              y={plotTop}
              width="28"
              height={ddBottom - plotTop}
              fill="transparent"
              style={{ cursor: "crosshair" }}
              onMouseEnter={() => setHoverIdx(idx)}
            />
          ))}
        </svg>
      </div>
    </div>
  );
}
