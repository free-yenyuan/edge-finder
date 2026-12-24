"use client";

import React, { useMemo, useState } from "react";
import type { DrawdownPoint, EquityPoint } from "@/lib/api";

function fmtMoney(v: number): string {
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  return `${sign}$${abs.toFixed(2)}`;
}

function fmtShortDate(ts: string): string {
  return ts.slice(0, 10);
}

export function EquityChart({
  data,
  initialCapital,
}: {
  data: EquityPoint[];
  initialCapital: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const dims = { w: 760, h: 250, pl: 66, pr: 18, pt: 18, pb: 28 };
  const plotW = dims.w - dims.pl - dims.pr;
  const plotH = dims.h - dims.pt - dims.pb;

  const { minVal, maxVal, stratPath, areaPath, benchPath, yTicks } = useMemo(() => {
    if (!data.length) {
      return { minVal: 0, maxVal: 1, stratPath: "", areaPath: "", benchPath: "", yTicks: [] as number[] };
    }
    let minV = Infinity;
    let maxV = -Infinity;
    for (const d of data) {
      minV = Math.min(minV, d.equity, d.benchmark);
      maxV = Math.max(maxV, d.equity, d.benchmark);
    }
    const pad = Math.max((maxV - minV) * 0.08, initialCapital * 0.02);
    minV -= pad;
    maxV += pad;
    const span = Math.max(maxV - minV, 1);

    const xOf = (i: number) =>
      dims.pl + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
    const yOf = (v: number) => dims.pt + (1 - (v - minV) / span) * plotH;

    const sPts = data.map((d, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(d.equity).toFixed(1)}`);
    const bPts = data.map((d, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(d.benchmark).toFixed(1)}`);
    const sPath = sPts.join(" ");
    const aPath = `${sPath} L${xOf(data.length - 1).toFixed(1)},${(dims.pt + plotH).toFixed(1)} L${xOf(0).toFixed(1)},${(dims.pt + plotH).toFixed(1)} Z`;

    const ticks = Array.from({ length: 5 }, (_, k) => minV + (span * k) / 4);
    return { minVal: minV, maxVal: maxV, stratPath: sPath, areaPath: aPath, benchPath: bPts.join(" "), yTicks: ticks };
  }, [data, initialCapital, plotW, plotH, dims.pl, dims.pt]);

  if (!data.length) {
    return <div className="chart-empty">暂无净值曲线数据</div>;
  }

  const span = Math.max(maxVal - minVal, 1);
  const xOf = (i: number) => dims.pl + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const yOf = (v: number) => dims.pt + (1 - (v - minVal) / span) * plotH;

  const active = hoverIdx !== null ? data[hoverIdx] : data[data.length - 1];
  const activeStratRet = ((active.equity / initialCapital - 1) * 100).toFixed(2);
  const activeBenchRet = ((active.benchmark / initialCapital - 1) * 100).toFixed(2);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * dims.w;
    const ratio = Math.max(0, Math.min(1, (relX - dims.pl) / plotW));
    setHoverIdx(Math.round(ratio * (data.length - 1)));
  };

  return (
    <div className="chart-box">
      <div className="chart-header">
        <div className="chart-title-group">
          <span className="chart-title">净值曲线 (Equity Curve)</span>
          <span className="chart-legend">
            <span className="legend-dot emerald" /> 策略净值
            <span className="legend-dot blue" /> 买入持有基准
          </span>
        </div>
        <div className="chart-readout mono">
          <span>{fmtShortDate(active.timestamp)}</span>
          <span className="text-emerald">
            策略 {fmtMoney(active.equity)} ({Number(activeStratRet) >= 0 ? "+" : ""}
            {activeStratRet}%)
          </span>
          <span className="text-blue">
            基准 {fmtMoney(active.benchmark)} ({Number(activeBenchRet) >= 0 ? "+" : ""}
            {activeBenchRet}%)
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${dims.w} ${dims.h}`}
        className="chart-svg"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {yTicks.map((t, i) => {
          const y = yOf(t);
          return (
            <g key={i}>
              <line x1={dims.pl} y1={y} x2={dims.w - dims.pr} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
              <text x={dims.pl - 8} y={y + 4} textAnchor="end" className="chart-axis-text">
                {fmtMoney(t)}
              </text>
            </g>
          );
        })}

        {/* Initial capital baseline */}
        {initialCapital >= minVal && initialCapital <= maxVal && (
          <line
            x1={dims.pl}
            y1={yOf(initialCapital)}
            x2={dims.w - dims.pr}
            y2={yOf(initialCapital)}
            stroke="rgba(255,255,255,0.16)"
            strokeDasharray="4 4"
          />
        )}

        <path d={areaPath} fill="url(#eqFill)" />
        <path d={benchPath} fill="none" stroke="#38bdf8" strokeWidth="1.5" strokeDasharray="4 3" opacity="0.8" />
        <path d={stratPath} fill="none" stroke="#10b981" strokeWidth="2.1" />

        {/* X axis ticks */}
        {[0, Math.floor(data.length / 2), data.length - 1].map((idx, i) => (
          <text
            key={i}
            x={xOf(idx)}
            y={dims.h - 6}
            textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}
            className="chart-axis-text"
          >
            {fmtShortDate(data[idx].timestamp)}
          </text>
        ))}

        {hoverIdx !== null && (
          <g>
            <line
              x1={xOf(hoverIdx)}
              y1={dims.pt}
              x2={xOf(hoverIdx)}
              y2={dims.pt + plotH}
              stroke="rgba(255,255,255,0.28)"
              strokeWidth="1"
            />
            <circle cx={xOf(hoverIdx)} cy={yOf(data[hoverIdx].equity)} r="4" fill="#10b981" stroke="#0b0e14" strokeWidth="1.5" />
            <circle cx={xOf(hoverIdx)} cy={yOf(data[hoverIdx].benchmark)} r="3.5" fill="#38bdf8" stroke="#0b0e14" strokeWidth="1.5" />
          </g>
        )}
      </svg>
    </div>
  );
}

export function DrawdownChart({ data }: { data: DrawdownPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const dims = { w: 760, h: 120, pl: 66, pr: 18, pt: 12, pb: 24 };
  const plotW = dims.w - dims.pl - dims.pr;
  const plotH = dims.h - dims.pt - dims.pb;

  const { minDD, linePath, areaPath } = useMemo(() => {
    if (!data.length) return { minDD: -10, linePath: "", areaPath: "" };
    const m = Math.min(-1, ...data.map((d) => d.drawdown_pct));
    const minVal = m * 1.12;
    const xOf = (i: number) => dims.pl + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
    const yOf = (v: number) => dims.pt + (v / minVal) * plotH;

    const pts = data.map((d, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(d.drawdown_pct).toFixed(1)}`);
    const lp = pts.join(" ");
    const ap = `${lp} L${xOf(data.length - 1).toFixed(1)},${dims.pt.toFixed(1)} L${xOf(0).toFixed(1)},${dims.pt.toFixed(1)} Z`;
    return { minDD: minVal, linePath: lp, areaPath: ap };
  }, [data, plotW, plotH, dims.pl, dims.pt]);

  if (!data.length) return null;

  const xOf = (i: number) => dims.pl + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const yOf = (v: number) => dims.pt + (v / minDD) * plotH;
  const active = hoverIdx !== null ? data[hoverIdx] : data[data.length - 1];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * dims.w;
    const ratio = Math.max(0, Math.min(1, (relX - dims.pl) / plotW));
    setHoverIdx(Math.round(ratio * (data.length - 1)));
  };

  return (
    <div className="chart-box compact">
      <div className="chart-header">
        <span className="chart-title">水下回撤 (Underwater Drawdown)</span>
        <div className="chart-readout mono">
          <span>{fmtShortDate(active.timestamp)}</span>
          <span className="text-crimson">{active.drawdown_pct.toFixed(2)}%</span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${dims.w} ${dims.h}`}
        className="chart-svg"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="ddFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ef4444" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#ef4444" stopOpacity="0.28" />
          </linearGradient>
        </defs>
        {[0, minDD / 2, minDD].map((val, i) => (
          <g key={i}>
            <line x1={dims.pl} y1={yOf(val)} x2={dims.w - dims.pr} y2={yOf(val)} stroke="rgba(255,255,255,0.06)" />
            <text x={dims.pl - 8} y={yOf(val) + 4} textAnchor="end" className="chart-axis-text">
              {val.toFixed(1)}%
            </text>
          </g>
        ))}
        <path d={areaPath} fill="url(#ddFill)" />
        <path d={linePath} fill="none" stroke="#ef4444" strokeWidth="1.5" />
        {hoverIdx !== null && (
          <line
            x1={xOf(hoverIdx)}
            y1={dims.pt}
            x2={xOf(hoverIdx)}
            y2={dims.pt + plotH}
            stroke="rgba(255,255,255,0.28)"
          />
        )}
      </svg>
    </div>
  );
}

const COMPARE_COLORS = ["#10b981", "#38bdf8", "#f59e0b", "#f43f5e", "#14b8a6", "#eab308"];

export function CompareEquityChart({
  series,
}: {
  series: Array<{ id: string; name: string; symbol: string; initialCapital: number; curve: EquityPoint[] }>;
}) {
  const dims = { w: 860, h: 270, pl: 62, pr: 20, pt: 18, pb: 26 };
  const plotW = dims.w - dims.pl - dims.pr;
  const plotH = dims.h - dims.pt - dims.pb;

  const valid = series.filter((s) => s.curve.length > 1);
  if (!valid.length) {
    return <div className="chart-empty">暂无可对比的成功回测曲线</div>;
  }

  let minR = 0;
  let maxR = 0;
  const normSeries = valid.map((s, idx) => {
    const pts = s.curve.map((p) => ((p.equity / s.initialCapital) - 1) * 100);
    for (const r of pts) {
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
    }
    return { ...s, color: COMPARE_COLORS[idx % COMPARE_COLORS.length], rets: pts };
  });

  const pad = Math.max((maxR - minR) * 0.1, 2);
  minR -= pad;
  maxR += pad;
  const span = Math.max(maxR - minR, 1);
  const yOf = (r: number) => dims.pt + (1 - (r - minR) / span) * plotH;
  const ticks = Array.from({ length: 5 }, (_, k) => minR + (span * k) / 4);

  return (
    <div className="chart-box">
      <div className="chart-header">
        <span className="chart-title">多策略归一化收益率叠加对比 (%)</span>
        <div className="compare-legend">
          {normSeries.map((s) => (
            <span key={s.id} className="compare-legend-item">
              <span className="legend-dot" style={{ background: s.color }} />
              {s.name} ({s.symbol})
            </span>
          ))}
        </div>
      </div>
      <svg viewBox={`0 0 ${dims.w} ${dims.h}`} className="chart-svg">
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={dims.pl} y1={yOf(t)} x2={dims.w - dims.pr} y2={yOf(t)} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
            <text x={dims.pl - 8} y={yOf(t) + 4} textAnchor="end" className="chart-axis-text">
              {t >= 0 ? "+" : ""}{t.toFixed(0)}%
            </text>
          </g>
        ))}
        <line x1={dims.pl} y1={yOf(0)} x2={dims.w - dims.pr} y2={yOf(0)} stroke="rgba(255,255,255,0.18)" strokeDasharray="4 4" />
        {normSeries.map((s) => {
          const d = s.rets
            .map((r, i) => {
              const x = dims.pl + (i / (s.rets.length - 1)) * plotW;
              return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${yOf(r).toFixed(1)}`;
            })
            .join(" ");
          return <path key={s.id} d={d} fill="none" stroke={s.color} strokeWidth="2" />;
        })}
      </svg>
    </div>
  );
}
