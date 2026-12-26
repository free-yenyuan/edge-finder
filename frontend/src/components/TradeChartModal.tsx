"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { api, type Strategy, type TradeCandlesResponse, type TradeRecord } from "@/lib/api";

const CHART_TIMEFRAMES = ["1s", "5s", "15s", "1m", "5m", "15m", "1h", "4h", "1d"] as const;

export function TradeChartModal({
  strategy,
  trades,
  tradeIndex,
  onChangeIndex,
  onClose,
}: {
  strategy: Strategy;
  trades: TradeRecord[];
  tradeIndex: number;
  onChangeIndex: (idx: number) => void;
  onClose: () => void;
}) {
  const trade = trades[tradeIndex];
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [chartTf, setChartTf] = useState<string>(strategy.timeframe || "1m");
  const [data, setData] = useState<TradeCandlesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setChartTf(strategy.timeframe || "1m");
  }, [strategy.id, strategy.timeframe]);

  // Keyboard navigation (Esc / Left / Right)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && tradeIndex > 0) onChangeIndex(tradeIndex - 1);
      else if (e.key === "ArrowRight" && tradeIndex < trades.length - 1) onChangeIndex(tradeIndex + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tradeIndex, trades.length, onChangeIndex, onClose]);

  useEffect(() => {
    if (!trade) return;
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getTradeCandles(strategy.id, trade.entry_time, trade.exit_time, 65, 65, chartTf)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "加载 K 线失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [strategy.id, trade, chartTf]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !data || !trade || data.candles.length === 0) return;

    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
    }

    const chart = createChart(host, {
      width: host.clientWidth || 860,
      height: 440,
      layout: {
        background: { type: ColorType.Solid, color: "#0c0f14" },
        textColor: "#9ca3af",
        fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.04)" },
        horzLines: { color: "rgba(255, 255, 255, 0.05)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "rgba(148, 163, 184, 0.35)", style: LineStyle.Dashed },
        horzLine: { color: "rgba(148, 163, 184, 0.35)", style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.08)",
        scaleMargins: { top: 0.1, bottom: 0.22 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.08)",
        timeVisible: true,
        secondsVisible: chartTf.endsWith("s"),
      },
    });
    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#10b981",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#10b981",
      wickDownColor: "#ef4444",
    });

    candleSeries.setData(
      data.candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volSeries.setData(
      data.candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? "rgba(16, 185, 129, 0.28)" : "rgba(239, 68, 68, 0.28)",
      }))
    );

    // Entry & Exit Horizontal Price Lines
    const isLong = trade.side === "LONG";
    const isWin = trade.net_pnl >= 0;
    candleSeries.createPriceLine({
      price: trade.entry_price,
      color: isLong ? "#10b981" : "#f59e0b",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: `${trade.side} IN`,
    });
    candleSeries.createPriceLine({
      price: trade.exit_price,
      color: isWin ? "#34d399" : "#f43f5e",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: "EXIT",
    });

    // Snap entry/exit unix timestamps to the nearest rendered candle time
    const snapTime = (target: number): UTCTimestamp => {
      let best = data.candles[0].time;
      let bestDist = Math.abs(best - target);
      for (const c of data.candles) {
        const d = Math.abs(c.time - target);
        if (d < bestDist) {
          best = c.time;
          bestDist = d;
        }
      }
      return best as UTCTimestamp;
    };

    const pnlStr = `${trade.net_pnl >= 0 ? "+" : "-"}$${Math.abs(trade.net_pnl).toFixed(0)}`;
    const rStr =
      trade.r_multiple !== undefined
        ? ` (${trade.r_multiple >= 0 ? "+" : ""}${trade.r_multiple.toFixed(2)}R)`
        : "";

    const entryTimeSnapped = snapTime(data.entry_unix);
    const exitTimeSnapped = snapTime(data.exit_unix);

    const markers: SeriesMarker<Time>[] = [
      {
        time: entryTimeSnapped,
        position: isLong ? "belowBar" : "aboveBar",
        color: isLong ? "#10b981" : "#f59e0b",
        shape: isLong ? "arrowUp" : "arrowDown",
        text: `${trade.side} @ ${trade.entry_price.toFixed(2)}`,
      },
      {
        time: exitTimeSnapped,
        position: isLong ? "aboveBar" : "belowBar",
        color: isWin ? "#34d399" : "#f43f5e",
        shape: isLong ? "arrowDown" : "arrowUp",
        text: `EXIT ${pnlStr}${rStr}`,
      },
    ];
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    createSeriesMarkers(candleSeries, markers);

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (host && chartRef.current) {
        chartRef.current.applyOptions({ width: host.clientWidth });
      }
    });
    ro.observe(host);

    return () => {
      ro.disconnect();
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
    };
  }, [data, trade, chartTf]);

  if (!trade) return null;

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.72)",
        backdropFilter: "blur(4px)",
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(1040px, 95vw)",
          background: "#11161f",
          border: "1px solid var(--border-subtle)",
          borderRadius: 12,
          overflow: "hidden",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.65)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="mono text-muted" style={{ fontSize: 12 }}>
              #{tradeIndex + 1} / {trades.length}
            </span>
            <span
              className={`badge mono ${trade.side === "LONG" ? "badge-futures" : "badge-crypto"}`}
            >
              {trade.side}
            </span>
            <strong className="mono" style={{ fontSize: 13.5 }}>
              {strategy.symbol} · {chartTf}
            </strong>
            <span className="mono text-muted" style={{ fontSize: 12 }}>
              {trade.entry_time.slice(0, 19)} → {trade.exit_time.slice(0, 19)} ({trade.bars_held} bars)
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="btn-secondary"
              disabled={tradeIndex <= 0}
              onClick={() => onChangeIndex(tradeIndex - 1)}
              style={{ padding: "4px 8px", fontSize: 12 }}
              title="上一笔交易 (←)"
            >
              <ChevronLeft size={14} /> 上一笔
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={tradeIndex >= trades.length - 1}
              onClick={() => onChangeIndex(tradeIndex + 1)}
              style={{ padding: "4px 8px", fontSize: 12 }}
              title="下一笔交易 (→)"
            >
              下一笔 <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={onClose}
              style={{ padding: 5, marginLeft: 4 }}
              title="关闭 (Esc)"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Trade Telemetry & Timeframe Switcher Strip */}
        <div
          className="mono"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            padding: "8px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "rgba(255,255,255,0.02)",
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
            <span>
              <span className="text-muted">开仓价 </span>
              <strong>{trade.entry_price.toFixed(2)}</strong>
            </span>
            <span>
              <span className="text-muted">平仓价 </span>
              <strong>{trade.exit_price.toFixed(2)}</strong>
            </span>
            <span>
              <span className="text-muted">净盈亏 </span>
              <strong className={trade.net_pnl >= 0 ? "text-emerald" : "text-crimson"}>
                {trade.net_pnl >= 0 ? "+" : "-"}${Math.abs(trade.net_pnl).toFixed(2)}
              </strong>
            </span>
            {trade.r_multiple !== undefined && (
              <span>
                <span className="text-muted">净 R </span>
                <strong className={trade.r_multiple >= 0 ? "text-emerald" : "text-crimson"}>
                  {trade.r_multiple >= 0 ? "+" : ""}
                  {trade.r_multiple.toFixed(2)}R
                </strong>
              </span>
            )}
            {trade.mae_r !== undefined && trade.mfe_r !== undefined && (
              <span>
                <span className="text-muted">MAE / MFE </span>
                <span className="text-crimson">{trade.mae_r.toFixed(2)}R</span>
                <span className="text-muted"> / </span>
                <span className="text-emerald">+{trade.mfe_r.toFixed(2)}R</span>
              </span>
            )}
            {trade.entry_regime && (
              <span>
                <span className="text-muted">入场体制 </span>
                <strong>{trade.entry_regime}</strong>
              </span>
            )}
          </div>

          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              background: "rgba(255,255,255,0.04)",
              padding: 3,
              borderRadius: 6,
              border: "1px solid var(--border-subtle)",
            }}
            role="group"
            aria-label="切换 K 线周期"
          >
            {CHART_TIMEFRAMES.map((tf) => {
              const active = chartTf === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setChartTf(tf)}
                  style={{
                    padding: "2px 7px",
                    fontSize: 11,
                    borderRadius: 4,
                    border: "none",
                    cursor: "pointer",
                    fontFamily: "inherit",
                    fontWeight: active ? 700 : 500,
                    background: active ? "var(--emerald)" : "transparent",
                    color: active ? "#07130d" : "var(--text-secondary)",
                    transition: "all 120ms ease",
                  }}
                >
                  {tf}
                </button>
              );
            })}
          </div>
        </div>

        {/* TradingView Chart Canvas */}
        <div style={{ position: "relative", minHeight: 440, background: "#0c0f14" }}>
          {loading && (
            <div
              className="mono text-muted"
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 12.5,
                zIndex: 2,
                background: "rgba(12, 15, 20, 0.7)",
              }}
            >
              正在加载 TradingView K 线切片...
            </div>
          )}
          {error && (
            <div className="error-banner mono" style={{ margin: 16 }}>
              {error}
            </div>
          )}
          <div ref={hostRef} style={{ width: "100%", height: 440 }} />
        </div>
      </div>
    </div>
  );
}
