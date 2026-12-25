"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries,
  BaselineSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { RotateCcw } from "lucide-react";
import type { BacktestRun } from "@/lib/api";
import type { QuantAnalytics } from "@/lib/quantStats";

function fmtAxisVal(v: number, mode: "usd" | "pct"): string {
  if (mode === "pct") {
    return `${v > 0 ? "+" : ""}${v.toFixed(Math.abs(v) < 10 ? 1 : 0)}%`;
  }
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtUsdFull(v: number): string {
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

function parseTimestampToUnix(ts: string): number {
  const iso = ts.includes("T") ? ts : ts.replace(" ", "T");
  const ms = Date.parse(iso.endsWith("Z") ? iso : `${iso}Z`);
  if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
  const fallback = Date.parse(iso);
  return Number.isNaN(fallback) ? 0 : Math.floor(fallback / 1000);
}

interface HoverReadout {
  timeLabel: string;
  equityUsd: number;
  retPct: number;
  benchUsd: number;
  benchPct: number;
  ddPct: number;
}

export function EdgeEquityChart({
  run,
  analytics,
  initialCapital,
}: {
  run: BacktestRun;
  analytics: QuantAnalytics;
  initialCapital: number;
}) {
  const eq = run.equity_curve || [];
  const dd = run.drawdown_curve || [];
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [unitMode, setUnitMode] = useState<"pct" | "usd">("pct");
  const [showBenchmark, setShowBenchmark] = useState(true);
  const [showLuckBand, setShowLuckBand] = useState(false);
  const [hover, setHover] = useState<HoverReadout | null>(null);

  // Deduplicate & strictly sort timestamps for TradingView Lightweight Charts
  const prepared = useMemo(() => {
    const rows: Array<{
      time: UTCTimestamp;
      label: string;
      equity: number;
      retPct: number;
      benchmark: number;
      benchPct: number;
      ddPct: number;
      bandHi: number;
      bandLo: number;
    }> = [];
    const cap = Math.max(1, initialCapital);
    let lastTime = -1;

    for (let i = 0; i < eq.length; i++) {
      const p = eq[i];
      let t = parseTimestampToUnix(p.timestamp);
      if (t <= lastTime) t = lastTime + 1;
      lastTime = t;

      const ddVal = dd[Math.min(i, Math.max(0, dd.length - 1))]?.drawdown_pct ?? 0;
      const hiUsd = analytics.luckBandUpper[i] ?? cap;
      const loUsd = analytics.luckBandLower[i] ?? cap;

      rows.push({
        time: t as UTCTimestamp,
        label: p.timestamp.slice(0, 16),
        equity: p.equity,
        retPct: ((p.equity - cap) / cap) * 100,
        benchmark: p.benchmark,
        benchPct: ((p.benchmark - cap) / cap) * 100,
        ddPct: ddVal,
        bandHi: unitMode === "pct" ? ((hiUsd - cap) / cap) * 100 : hiUsd,
        bandLo: unitMode === "pct" ? ((loUsd - cap) / cap) * 100 : loUsd,
      });
    }
    return rows;
  }, [eq, dd, analytics.luckBandUpper, analytics.luckBandLower, initialCapital, unitMode]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container || prepared.length < 2) return;

    const chart = createChart(container, {
      width: container.clientWidth || 760,
      height: 356,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#687385",
        fontFamily: "JetBrains Mono, ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.03)" },
        horzLines: { color: "rgba(255, 255, 255, 0.045)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "rgba(255, 255, 255, 0.24)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#1b2028",
        },
        horzLine: {
          color: "rgba(255, 255, 255, 0.18)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#1b2028",
        },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.06)",
        scaleMargins: { top: 0.1, bottom: 0.08 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.06)",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 3,
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });

    chartRef.current = chart;

    const baseVal = unitMode === "pct" ? 0 : initialCapital;

    // Pane 0: Strategy Equity Baseline Series (Emerald above 0 / Crimson below 0)
    const equitySeries = chart.addSeries(
      BaselineSeries,
      {
        baseValue: { type: "price", price: baseVal },
        topLineColor: "#10b981",
        topFillColor1: "rgba(16, 185, 129, 0.28)",
        topFillColor2: "rgba(16, 185, 129, 0.0)",
        bottomLineColor: "#ef4444",
        bottomFillColor1: "rgba(239, 68, 68, 0.0)",
        bottomFillColor2: "rgba(239, 68, 68, 0.24)",
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          formatter: (p: number) => fmtAxisVal(p, unitMode),
        },
        lastValueVisible: true,
        priceLineVisible: true,
        priceLineStyle: LineStyle.Dotted,
      },
      0
    );

    equitySeries.setData(
      prepared.map((r) => ({
        time: r.time,
        value: unitMode === "pct" ? r.retPct : r.equity,
      }))
    );

    // Optional Benchmark Line on Pane 0
    if (showBenchmark) {
      const benchSeries = chart.addSeries(
        LineSeries,
        {
          color: "rgba(148, 163, 184, 0.55)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        0
      );
      benchSeries.setData(
        prepared.map((r) => ({
          time: r.time,
          value: unitMode === "pct" ? r.benchPct : r.benchmark,
        }))
      );
    }

    // Optional 95% Random-Luck Band on Pane 0
    if (showLuckBand) {
      const hiSeries = chart.addSeries(
        LineSeries,
        {
          color: "rgba(129, 140, 248, 0.48)",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        0
      );
      hiSeries.setData(prepared.map((r) => ({ time: r.time, value: r.bandHi })));

      const loSeries = chart.addSeries(
        LineSeries,
        {
          color: "rgba(129, 140, 248, 0.35)",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        0
      );
      loSeries.setData(prepared.map((r) => ({ time: r.time, value: r.bandLo })));
    }

    // Pane 1: Synced Underwater Drawdown Area
    const ddSeries = chart.addSeries(
      AreaSeries,
      {
        lineColor: "#f43f5e",
        topColor: "rgba(244, 63, 94, 0.04)",
        bottomColor: "rgba(244, 63, 94, 0.32)",
        invertFilledArea: true,
        lineWidth: 1,
        priceFormat: {
          type: "custom",
          formatter: (p: number) => `${p.toFixed(1)}%`,
        },
        priceLineVisible: false,
        lastValueVisible: true,
      },
      1
    );
    ddSeries.setData(prepared.map((r) => ({ time: r.time, value: r.ddPct })));

    // Proportion panes cleanly: 74% Equity / 26% Drawdown
    const panes = chart.panes();
    if (panes.length >= 2) {
      panes[0].setStretchFactor(3);
      panes[1].setStretchFactor(1);
    }

    chart.timeScale().fitContent();

    // Map unix time -> row for instant crosshair HUD readout
    const rowByTime = new Map<number, (typeof prepared)[number]>();
    for (const r of prepared) rowByTime.set(Number(r.time), r);

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHover(null);
        return;
      }
      const row = rowByTime.get(Number(param.time));
      if (row) {
        setHover({
          timeLabel: row.label,
          equityUsd: row.equity,
          retPct: row.retPct,
          benchUsd: row.benchmark,
          benchPct: row.benchPct,
          ddPct: row.ddPct,
        });
      }
    });

    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect?.width || 0);
      if (w > 120) chart.applyOptions({ width: w });
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [prepared, unitMode, showBenchmark, showLuckBand, initialCapital]);

  if (eq.length < 2) {
    return <div className="chart-empty">暂无净值曲线数据</div>;
  }

  const lastRow = prepared[prepared.length - 1];
  const display = hover ?? {
    timeLabel: lastRow.label,
    equityUsd: lastRow.equity,
    retPct: lastRow.retPct,
    benchUsd: lastRow.benchmark,
    benchPct: lastRow.benchPct,
    ddPct: lastRow.ddPct,
  };
  const isPos = display.retPct >= 0;

  return (
    <div className="tv-chart-shell">
      {/* Modern Live HUD + Interactive Controls */}
      <div className="tv-chart-bar">
        <div className="tv-legend mono">
          <span className="text-muted">{display.timeLabel}</span>
          <span className="tv-leg-item">
            <i className="tv-dot" style={{ background: isPos ? "#10b981" : "#ef4444" }} />
            策略{" "}
            <strong className={isPos ? "text-emerald" : "text-crimson"}>
              {fmtUsdFull(display.equityUsd)} ({fmtAxisVal(display.retPct, "pct")})
            </strong>
          </span>
          {showBenchmark && (
            <span className="tv-leg-item text-muted">
              <i className="tv-dash" />
              基准 {fmtAxisVal(display.benchPct, "pct")}
            </span>
          )}
          <span className="tv-leg-item text-muted">
            <i className="tv-dot" style={{ background: "#f43f5e" }} />
            回撤 <strong className="text-crimson">{display.ddPct.toFixed(2)}%</strong>
          </span>
        </div>

        <div className="tv-controls">
          <button
            type="button"
            className={`tv-toggle ${showBenchmark ? "active" : ""}`}
            onClick={() => setShowBenchmark((v) => !v)}
          >
            基准
          </button>
          <button
            type="button"
            className={`tv-toggle ${showLuckBand ? "active" : ""}`}
            onClick={() => setShowLuckBand((v) => !v)}
          >
            95% 运气带
          </button>
          <div className="tv-unit-seg mono">
            <button
              type="button"
              className={unitMode === "pct" ? "active" : ""}
              onClick={() => setUnitMode("pct")}
            >
              %
            </button>
            <button
              type="button"
              className={unitMode === "usd" ? "active" : ""}
              onClick={() => setUnitMode("usd")}
            >
              $
            </button>
          </div>
          <button
            type="button"
            className="tv-toggle"
            onClick={() => chartRef.current?.timeScale().fitContent()}
            title="重置缩放至全览"
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            <RotateCcw size={11} /> 全览
          </button>
        </div>
      </div>

      {/* TradingView Lightweight Charts HTML5 Canvas Host */}
      <div
        ref={hostRef}
        className="tv-canvas-wrap"
        onDoubleClick={() => chartRef.current?.timeScale().fitContent()}
        title="滚轮缩放 · 拖拽平移 · 双击重置全览"
      />
    </div>
  );
}
