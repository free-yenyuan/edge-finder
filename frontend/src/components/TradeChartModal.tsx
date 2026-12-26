"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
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
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  MessageSquareText,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  type Strategy,
  type TradeCandlesResponse,
  type TradeOverlay,
  type TradeRecord,
} from "@/lib/api";
import { TradeOverlayPrimitive, type ResolvedOverlay } from "@/components/TradeChartOverlays";

const CHART_TIMEFRAMES = ["1s", "5s", "15s", "1m", "5m", "15m", "1h", "4h", "1d"] as const;

const PRESET_COLORS = ["#ef4444", "#22c55e", "#38bdf8", "#f59e0b", "#a855f7"] as const;

function isoToUnixSec(iso?: string): number | null {
  if (!iso) return null;
  const norm = iso.includes("T") ? iso : iso.replace(" ", "T");
  const withZ = /Z$|[+-]\d{2}:?\d{2}$/.test(norm) ? norm : `${norm}Z`;
  const ms = Date.parse(withZ);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

function unixSecToIso(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 19).replace("T", " ");
}

export function TradeChartModal({
  strategy,
  runId,
  trades,
  tradeIndex,
  onChangeIndex,
  onTradeUpdated,
  onClose,
}: {
  strategy: Strategy;
  runId?: string;
  trades: TradeRecord[];
  tradeIndex: number;
  onChangeIndex: (idx: number) => void;
  onTradeUpdated?: (idx: number, updated: TradeRecord) => void;
  onClose: () => void;
}) {
  const trade = trades[tradeIndex];
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [chartTf, setChartTf] = useState<string>(strategy.timeframe || "1m");
  const [data, setData] = useState<TradeCandlesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Per-trade notes & chart overlays state
  const [showOverlays, setShowOverlays] = useState(true);
  const [showPanel, setShowPanel] = useState(true);
  const [userNote, setUserNote] = useState<string>(trade?.user_note || "");
  const [overlays, setOverlays] = useState<TradeOverlay[]>(trade?.overlays || []);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  // Quick-add overlay form state
  const [addType, setAddType] = useState<"level" | "zone" | "text">("level");
  const [pickedPrice, setPickedPrice] = useState<string>("");
  const [pickedTime, setPickedTime] = useState<string>("");
  const [lvlPrice, setLvlPrice] = useState<string>("");
  const [lvlLabel, setLvlLabel] = useState<string>("");
  const [lvlStyle, setLvlStyle] = useState<"solid" | "dashed" | "dotted">("solid");
  const [zoneLow, setZoneLow] = useState<string>("");
  const [zoneHigh, setZoneHigh] = useState<string>("");
  const [zoneMid, setZoneMid] = useState<string>("");
  const [zoneLabel, setZoneLabel] = useState<string>("");
  const [txtLabel, setTxtLabel] = useState<string>("");
  const [txtPos, setTxtPos] = useState<"aboveBar" | "belowBar">("aboveBar");
  const [ovColor, setOvColor] = useState<string>("#ef4444");

  useEffect(() => {
    setChartTf(strategy.timeframe || "1m");
  }, [strategy.id, strategy.timeframe]);

  // Sync local note/overlays when switching trades
  useEffect(() => {
    setUserNote(trade?.user_note || "");
    setOverlays(trade?.overlays ? [...trade.overlays] : []);
    setSaveMsg(null);
    setPickedPrice("");
    setPickedTime("");
    if (trade) {
      setLvlPrice(trade.entry_price.toFixed(2));
      setZoneLow((trade.entry_price - 10).toFixed(2));
      setZoneHigh((trade.entry_price + 10).toFixed(2));
      setZoneMid(trade.entry_price.toFixed(2));
    }
  }, [tradeIndex, trade]);

  // Keyboard navigation (ignore when typing inside inputs/textarea)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") (e.target as HTMLElement).blur();
        return;
      }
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

  const persistAnnotations = async (nextNote: string, nextOverlays: TradeOverlay[]) => {
    if (!runId || !trade) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const res = await api.updateTradeAnnotations(runId, tradeIndex, {
        user_note: nextNote,
        overlays: nextOverlays,
      });
      onTradeUpdated?.(tradeIndex, res.trade);
      setSaveMsg("已保存");
      setTimeout(() => setSaveMsg(null), 2000);
    } catch (err) {
      setSaveMsg(err instanceof Error ? `保存失败: ${err.message}` : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleAddOverlay = () => {
    if (!trade) return;
    const id = `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let next: TradeOverlay | null = null;
    if (addType === "level") {
      const p = parseFloat(lvlPrice);
      if (Number.isNaN(p)) return;
      next = {
        id,
        type: "level",
        price: p,
        label: lvlLabel.trim() || `Level ${p.toFixed(2)}`,
        color: ovColor,
        style: lvlStyle,
        start_time: pickedTime || trade.entry_time,
        source: "user",
      };
      setLvlLabel("");
    } else if (addType === "zone") {
      const lo = parseFloat(zoneLow);
      const hi = parseFloat(zoneHigh);
      if (Number.isNaN(lo) || Number.isNaN(hi)) return;
      const pLow = Math.min(lo, hi);
      const pHigh = Math.max(lo, hi);
      const midVal = parseFloat(zoneMid);
      next = {
        id,
        type: "zone",
        price_low: pLow,
        price_high: pHigh,
        mid_price: !Number.isNaN(midVal) ? midVal : Number(((pLow + pHigh) / 2).toFixed(4)),
        label: zoneLabel.trim() || "Zone",
        color: ovColor,
        start_time: pickedTime || trade.entry_time,
        source: "user",
      };
      setZoneLabel("");
    } else if (addType === "text") {
      const txt = txtLabel.trim();
      if (!txt) return;
      next = {
        id,
        type: "text",
        time: pickedTime || trade.entry_time,
        text: txt,
        color: ovColor,
        position: txtPos,
        source: "user",
      };
      setTxtLabel("");
    }
    if (!next) return;
    const updated = [...overlays, next];
    setOverlays(updated);
    void persistAnnotations(userNote, updated);
  };

  const handleDeleteOverlay = (idx: number) => {
    const updated = overlays.filter((_, i) => i !== idx);
    setOverlays(updated);
    void persistAnnotations(userNote, updated);
  };

  const activeOverlays = useMemo(() => (showOverlays ? overlays : []), [showOverlays, overlays]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !data || !trade || data.candles.length === 0) return;

    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
    }

    const chart = createChart(host, {
      width: host.clientWidth || 860,
      height: 410,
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

    // Click-on-chart price & timestamp picker for fast manual annotation
    chart.subscribeClick((param) => {
      if (!param.point) return;
      const px = candleSeries.coordinateToPrice(param.point.y);
      if (px !== null && Number.isFinite(px)) {
        const pxStr = px.toFixed(2);
        setPickedPrice(pxStr);
        setLvlPrice(pxStr);
      }
      if (typeof param.time === "number") {
        setPickedTime(unixSecToIso(param.time));
      }
    });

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

    // Snap any unix timestamp to nearest rendered candle time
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

    // Build custom overlays (Zones + Anchored Rays + Full-Width Levels + Text Markers)
    const primitiveItems: ResolvedOverlay[] = [];
    const extraMarkers: SeriesMarker<Time>[] = [];

    for (const ov of activeOverlays) {
      if (ov.type === "zone" && ov.price_low !== undefined && ov.price_high !== undefined) {
        const sUnix = isoToUnixSec(ov.start_time);
        const eUnix = isoToUnixSec(ov.end_time);
        primitiveItems.push({
          raw: ov,
          startTime: sUnix !== null ? snapTime(sUnix) : (data.candles[0].time as UTCTimestamp),
          endTime: eUnix !== null ? snapTime(eUnix) : undefined,
        });
      } else if (ov.type === "level" && ov.price !== undefined) {
        const sUnix = isoToUnixSec(ov.start_time);
        const ls =
          ov.style === "dashed"
            ? LineStyle.Dashed
            : ov.style === "dotted"
            ? LineStyle.Dotted
            : LineStyle.Solid;
        if (sUnix !== null) {
          // Anchored horizontal ray drawn via canvas primitive + right-axis price pill via priceLine
          primitiveItems.push({
            raw: ov,
            startTime: snapTime(sUnix),
          });
          candleSeries.createPriceLine({
            price: ov.price,
            color: ov.color || "#ef4444",
            lineWidth: 1,
            lineVisible: false,
            axisLabelVisible: true,
            title: "",
          });
        } else {
          candleSeries.createPriceLine({
            price: ov.price,
            color: ov.color || "#ef4444",
            lineWidth: 1,
            lineStyle: ls,
            axisLabelVisible: true,
            title: ov.label || "",
          });
        }
      } else if (ov.type === "text" && ov.text) {
        const tUnix = isoToUnixSec(ov.time) ?? data.entry_unix;
        extraMarkers.push({
          time: snapTime(tUnix),
          position: ov.position || "aboveBar",
          color: ov.color || "#f59e0b",
          shape: "circle",
          text: ov.text,
        });
      }
    }

    if (primitiveItems.length > 0) {
      candleSeries.attachPrimitive(new TradeOverlayPrimitive(primitiveItems));
    }

    const pnlStr = `${trade.net_pnl >= 0 ? "+" : "-"}$${Math.abs(trade.net_pnl).toFixed(0)}`;
    const rStr =
      trade.r_multiple !== undefined
        ? ` (${trade.r_multiple >= 0 ? "+" : ""}${trade.r_multiple.toFixed(2)}R)`
        : "";

    const markers: SeriesMarker<Time>[] = [
      {
        time: snapTime(data.entry_unix),
        position: isLong ? "belowBar" : "aboveBar",
        color: isLong ? "#10b981" : "#f59e0b",
        shape: isLong ? "arrowUp" : "arrowDown",
        text: `${trade.side} @ ${trade.entry_price.toFixed(2)}`,
      },
      {
        time: snapTime(data.exit_unix),
        position: isLong ? "aboveBar" : "belowBar",
        color: isWin ? "#34d399" : "#f43f5e",
        shape: isLong ? "arrowDown" : "arrowUp",
        text: `EXIT ${pnlStr}${rStr}`,
      },
      ...extraMarkers,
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
  }, [data, trade, chartTf, activeOverlays]);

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
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(1120px, 96vw)",
          maxHeight: "94vh",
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
            padding: "10px 16px",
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
              onClick={() => setShowOverlays((v) => !v)}
              style={{ padding: "4px 8px", fontSize: 11.5, display: "inline-flex", alignItems: "center", gap: 4 }}
              title="显示或隐藏图表 Level / 区域 / 文字标注"
            >
              {showOverlays ? <Eye size={13} /> : <EyeOff size={13} />}
              标注 ({overlays.length})
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setShowPanel((v) => !v)}
              style={{
                padding: "4px 8px",
                fontSize: 11.5,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                borderColor: showPanel ? "var(--emerald)" : undefined,
              }}
            >
              <MessageSquareText size={13} /> 备注面板
            </button>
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
              style={{ padding: 5, marginLeft: 2 }}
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
            gap: 10,
            padding: "7px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "rgba(255,255,255,0.02)",
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
            <span>
              <span className="text-muted">开仓 </span>
              <strong>{trade.entry_price.toFixed(2)}</strong>
            </span>
            <span>
              <span className="text-muted">平仓 </span>
              <strong>{trade.exit_price.toFixed(2)}</strong>
            </span>
            <span>
              <span className="text-muted">手数 </span>
              <strong>{trade.qty}</strong>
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
                <span className="text-muted">体制 </span>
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
        <div style={{ position: "relative", minHeight: 410, background: "#0c0f14" }}>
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
          <div ref={hostRef} style={{ width: "100%", height: 410 }} />
        </div>

        {/* Post-Trade Review Notes & Interactive Chart Overlay Panel */}
        {showPanel && (
          <div
            style={{
              borderTop: "1px solid var(--border-subtle)",
              background: "#0e131b",
              padding: "10px 16px 12px",
              overflowY: "auto",
              maxHeight: 260,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {/* Strategy Auto-Note */}
            {trade.note && (
              <div
                className="mono"
                style={{
                  fontSize: 11.5,
                  padding: "6px 10px",
                  borderRadius: 6,
                  background: "rgba(56, 189, 248, 0.08)",
                  border: "1px solid rgba(56, 189, 248, 0.22)",
                  color: "#bae6fd",
                }}
              >
                <strong style={{ color: "#38bdf8", marginRight: 6 }}>策略判定记录:</strong>
                {trade.note}
              </div>
            )}

            {/* User Manual Note + Save */}
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="text"
                value={userNote}
                onChange={(e) => setUserNote(e.target.value)}
                placeholder="输入该笔交易的复盘备注（如：假突破回踩有效 / 止损过窄被扫 / 符合 p-b 结构）..."
                style={{
                  flex: 1,
                  background: "#161d28",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 6,
                  padding: "6px 10px",
                  color: "var(--text-primary)",
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                className="btn-primary"
                disabled={saving || !runId}
                onClick={() => void persistAnnotations(userNote, overlays)}
                style={{ padding: "6px 12px", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 5 }}
              >
                <Save size={13} /> {saving ? "保存中..." : "保存备注"}
              </button>
              {saveMsg && (
                <span className="mono text-emerald" style={{ fontSize: 11.5 }}>
                  {saveMsg}
                </span>
              )}
            </div>

            {/* Quick-Add Chart Overlay Form (Level Ray / Shaded Zone / Text) */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                padding: "7px 10px",
                borderRadius: 6,
                background: "rgba(255,255,255,0.025)",
                border: "1px solid var(--border-subtle)",
                fontSize: 11.5,
              }}
            >
              <select
                value={addType}
                onChange={(e) => setAddType(e.target.value as "level" | "zone" | "text")}
                className="mono"
                style={{
                  background: "#161d28",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: 5,
                  padding: "4px 6px",
                  color: "var(--text-primary)",
                  fontSize: 11.5,
                }}
              >
                <option value="level">水平射线 (Level)</option>
                <option value="zone">阴影区域 (Zone)</option>
                <option value="text">文字标注 (Text)</option>
              </select>

              {addType === "level" && (
                <>
                  <input
                    type="number"
                    step="0.25"
                    value={lvlPrice}
                    onChange={(e) => setLvlPrice(e.target.value)}
                    placeholder="价格"
                    className="mono"
                    style={{ width: 92, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                  <input
                    type="text"
                    value={lvlLabel}
                    onChange={(e) => setLvlLabel(e.target.value)}
                    placeholder="标注文字 (如 test1 / IVB High)"
                    style={{ width: 170, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                  <select
                    value={lvlStyle}
                    onChange={(e) => setLvlStyle(e.target.value as "solid" | "dashed" | "dotted")}
                    style={{ background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  >
                    <option value="solid">实线</option>
                    <option value="dashed">虚线</option>
                    <option value="dotted">点线</option>
                  </select>
                </>
              )}

              {addType === "zone" && (
                <>
                  <input
                    type="number"
                    step="0.25"
                    value={zoneLow}
                    onChange={(e) => setZoneLow(e.target.value)}
                    placeholder="下沿价"
                    className="mono"
                    style={{ width: 84, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                  <input
                    type="number"
                    step="0.25"
                    value={zoneHigh}
                    onChange={(e) => setZoneHigh(e.target.value)}
                    placeholder="上沿价"
                    className="mono"
                    style={{ width: 84, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                  <input
                    type="number"
                    step="0.25"
                    value={zoneMid}
                    onChange={(e) => setZoneMid(e.target.value)}
                    placeholder="中轴虚线(可选)"
                    className="mono"
                    style={{ width: 96, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                  <input
                    type="text"
                    value={zoneLabel}
                    onChange={(e) => setZoneLabel(e.target.value)}
                    placeholder="区域名 (如 Demand / VA)"
                    style={{ width: 145, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                </>
              )}

              {addType === "text" && (
                <>
                  <input
                    type="text"
                    value={txtLabel}
                    onChange={(e) => setTxtLabel(e.target.value)}
                    placeholder="K 线文字标注内容"
                    style={{ width: 190, background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  />
                  <select
                    value={txtPos}
                    onChange={(e) => setTxtPos(e.target.value as "aboveBar" | "belowBar")}
                    style={{ background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 5, padding: "4px 6px", color: "var(--text-primary)", fontSize: 11.5 }}
                  >
                    <option value="aboveBar">K 线上方</option>
                    <option value="belowBar">K 线下方</option>
                  </select>
                </>
              )}

              {/* Color swatches */}
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4, marginLeft: 2 }}>
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setOvColor(c)}
                    style={{
                      width: 15,
                      height: 15,
                      borderRadius: "50%",
                      background: c,
                      border: ovColor === c ? "2px solid #ffffff" : "1px solid rgba(255,255,255,0.25)",
                      cursor: "pointer",
                      padding: 0,
                    }}
                    title={c}
                  />
                ))}
              </div>

              <button
                type="button"
                className="btn-secondary"
                onClick={handleAddOverlay}
                style={{ padding: "4px 10px", fontSize: 11.5, display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <Plus size={13} /> 添加到图表
              </button>

              {pickedPrice && (
                <span className="mono text-muted" style={{ fontSize: 11, marginLeft: "auto" }}>
                  已点选图表: {pickedPrice} {pickedTime ? `@ ${pickedTime.slice(11, 19)}` : ""}
                </span>
              )}
              {!pickedPrice && (
                <span className="mono text-muted" style={{ fontSize: 11, marginLeft: "auto" }}>
                  提示：点击图表任意 K 线可自动拾取价格与时间起点
                </span>
              )}
            </div>

            {/* Active Overlay Chips */}
            {overlays.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {overlays.map((ov, idx) => {
                  const tagText =
                    ov.type === "level"
                      ? `${ov.label || "Level"} @ ${ov.price?.toFixed(2)}`
                      : ov.type === "zone"
                      ? `${ov.label || "Zone"} [${ov.price_low?.toFixed(2)}–${ov.price_high?.toFixed(2)}]`
                      : `Text: ${ov.text}`;
                  return (
                    <span
                      key={ov.id || `${ov.type}-${idx}`}
                      className="mono"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "3px 8px",
                        borderRadius: 999,
                        fontSize: 11,
                        background: "rgba(255,255,255,0.04)",
                        border: `1px solid ${ov.color || "var(--border-subtle)"}`,
                        color: "var(--text-primary)",
                      }}
                    >
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: ov.type === "zone" ? 2 : "50%",
                          background: ov.color || "#38bdf8",
                        }}
                      />
                      <span className="text-muted" style={{ fontSize: 10 }}>
                        {ov.source === "user" ? "手动" : "策略"}
                      </span>
                      <span>{tagText}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteOverlay(idx)}
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "var(--text-muted)",
                          cursor: "pointer",
                          padding: 0,
                          display: "inline-flex",
                        }}
                        title="删除标注"
                      >
                        <Trash2 size={11} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
