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
import { OpenMarketOrderflowCanvas } from "@/components/OpenMarketOrderflowCanvas";
import { TradeOverlayPrimitive, type ResolvedOverlay } from "@/components/TradeChartOverlays";

const CHART_TIMEFRAMES = ["1s", "5s", "15s", "1m", "5m", "15m", "1h", "4h", "1d"] as const;

const PRESET_COLORS = ["#34D399", "#E15B64", "#38BDF8", "#9CA3AD", "#A855F7"] as const;

function isoToUnixSec(iso?: string | number | null): number | null {
  if (iso === undefined || iso === null || iso === "") return null;
  if (typeof iso === "number") {
    if (!Number.isFinite(iso)) return null;
    return iso > 1e12 ? Math.floor(iso / 1000) : Math.floor(iso);
  }
  const s = String(iso).trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const num = Number(s);
    return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
  }
  const norm = s.includes("T") ? s : s.replace(" ", "T");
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
  const [showPanel, setShowPanel] = useState(false);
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
  const [ovColor, setOvColor] = useState<string>("#34D399");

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
        background: { type: ColorType.Solid, color: "#0D0F12" },
        textColor: "#87909B",
        fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: "rgba(255, 255, 255, 0.04)", style: LineStyle.Dashed },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "rgba(255, 255, 255, 0.22)", style: LineStyle.Dashed, labelBackgroundColor: "#202327" },
        horzLine: { color: "rgba(255, 255, 255, 0.16)", style: LineStyle.Dashed, labelBackgroundColor: "#202327" },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.06)",
        scaleMargins: { top: 0.1, bottom: 0.22 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.06)",
        timeVisible: true,
        secondsVisible: chartTf.endsWith("s"),
      },
    });
    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#2DD4BF",
      downColor: "#F45B69",
      borderVisible: false,
      wickUpColor: "#2DD4BF",
      wickDownColor: "#F45B69",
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
        background: "rgba(8, 9, 10, 0.78)",
        backdropFilter: "blur(6px)",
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
          width: "min(1220px, 96vw)",
          maxHeight: "94vh",
          background: "#0E0F11",
          border: "1px solid rgba(255, 255, 255, 0.12)",
          borderRadius: 10,
          overflow: "hidden",
          boxShadow: "0 28px 80px rgba(0, 0, 0, 0.82)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Obsidian Precision Modal Header (matching studio-orderflow-modal-zh.png) */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "0 16px",
            height: 48,
            background: "#0E0F11",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, overflow: "hidden" }}>
            <span className="op-mono" style={{ fontSize: 13.5, fontWeight: 600, color: "#F7F7F8" }}>
              #{String(tradeIndex + 1).padStart(3, "0")} · {strategy.symbol}
            </span>
            <span
              className={trade.side === "LONG" ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"}
              style={{ fontSize: 11.5, fontWeight: 500 }}
            >
              {trade.side}
            </span>

            <span className="op-mono" style={{ fontSize: 12.5, color: "#9CA3AD", whiteSpace: "nowrap" }}>
              {trade.entry_price.toFixed(2)} → {trade.exit_price.toFixed(2)}
            </span>

            <span
              className={`op-mono ${trade.net_pnl >= 0 ? "op-text-emerald" : "op-text-crimson"}`}
              style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: "-0.015em", whiteSpace: "nowrap" }}
            >
              {trade.r_multiple !== undefined
                ? `${trade.r_multiple >= 0 ? "+" : ""}${trade.r_multiple.toFixed(2)}R`
                : ""}
              <span style={{ fontSize: 12, marginLeft: trade.r_multiple !== undefined ? 6 : 0, opacity: 0.9 }}>
                ({trade.net_pnl >= 0 ? "+" : "-"}${Math.abs(trade.net_pnl).toFixed(0)})
              </span>
            </span>

            <span style={{ width: 1, height: 14, background: "rgba(255,255,255,0.08)" }} />

            <div className="op-mono" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: "#5C6370", whiteSpace: "nowrap", overflow: "hidden" }}>
              <span>{trade.qty} 手</span>
              {trade.mae_r !== undefined && trade.mfe_r !== undefined && (
                <span>
                  MAE <span className="op-text-crimson">{trade.mae_r.toFixed(2)}R</span> / MFE <span className="op-text-emerald">+{trade.mfe_r.toFixed(2)}R</span>
                </span>
              )}
              <span>{tradeIndex + 1}/{trades.length}</span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <div className="op-pill-group">
              <button
                type="button"
                className="op-pill"
                disabled={tradeIndex <= 0}
                onClick={() => onChangeIndex(tradeIndex - 1)}
                style={{ padding: "4px 6px", opacity: tradeIndex <= 0 ? 0.35 : 1 }}
                title="上一笔交易 (←)"
                aria-label="上一笔交易"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="op-pill"
                disabled={tradeIndex >= trades.length - 1}
                onClick={() => onChangeIndex(tradeIndex + 1)}
                style={{ padding: "4px 6px", opacity: tradeIndex >= trades.length - 1 ? 0.35 : 1 }}
                title="下一笔交易 (→)"
                aria-label="下一笔交易"
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowOverlays((v) => !v)}
              className="op-mono"
              style={{
                height: 28,
                padding: "0 10px",
                borderRadius: 6,
                border: showOverlays ? "1px solid rgba(52, 211, 153, 0.35)" : "1px solid rgba(255,255,255,0.08)",
                background: showOverlays ? "rgba(52, 211, 153, 0.12)" : "#131417",
                color: showOverlays ? "#34D399" : "#9CA3AD",
                fontSize: 11.5,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
              title="显示或隐藏策略标注"
            >
              {showOverlays ? <Eye size={13} /> : <EyeOff size={13} />}
              策略标注 {overlays.length}
            </button>

            <button
              type="button"
              onClick={() => setShowPanel((v) => !v)}
              style={{
                height: 28,
                padding: "0 10px",
                borderRadius: 6,
                border: showPanel ? "1px solid rgba(52, 211, 153, 0.45)" : "1px solid rgba(255,255,255,0.12)",
                background: showPanel ? "rgba(52, 211, 153, 0.12)" : "#131417",
                color: showPanel ? "#34D399" : "#F7F7F8",
                fontSize: 12,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <MessageSquareText size={13} /> 复盘笔记
            </button>

            <button
              type="button"
              onClick={onClose}
              className="op-icon-btn"
              title="关闭 (Esc)"
              aria-label="关闭弹窗"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* OpenMarket Orderflow Canvas (Unified Timeframe + Orderflow Toolbar + High-DPI Canvas) */}
        <div style={{ position: "relative", minHeight: showPanel ? 450 : 540, background: "#0E0F11" }}>
          {loading && (
            <div
              className="op-mono op-text-muted"
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 12.5,
                zIndex: 2,
                background: "rgba(14, 15, 17, 0.78)",
              }}
            >
              正在加载 L2/L3 订单流切片...
            </div>
          )}
          {error && (
            <div className="error-banner op-mono" style={{ margin: 16 }}>
              {error}
            </div>
          )}
          <OpenMarketOrderflowCanvas
            data={data}
            trade={trade}
            overlays={showOverlays ? overlays : []}
            height={showPanel ? 450 : 540}
            timeframeSlot={
              <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }} role="group" aria-label="切换 K 线周期">
                {CHART_TIMEFRAMES.map((tf) => {
                  const active = chartTf === tf;
                  return (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => setChartTf(tf)}
                      style={{
                        padding: "3px 6px",
                        fontSize: 11.5,
                        borderRadius: 4,
                        border: active ? "1px solid rgba(52, 211, 153, 0.35)" : "1px solid transparent",
                        cursor: "pointer",
                        fontFamily: "inherit",
                        fontWeight: active ? 500 : 400,
                        background: active ? "rgba(52, 211, 153, 0.12)" : "transparent",
                        color: active ? "#34D399" : "#9CA3AD",
                        transition: "color 140ms ease, background 140ms ease",
                      }}
                    >
                      {tf}
                    </button>
                  );
                })}
              </div>
            }
          />
        </div>

        {/* Compact 1-Line Strategy Note Footer (matching studio-orderflow-modal-zh.png bottom bar) */}
        {!showPanel && (
          <div
            className="op-mono"
            style={{
              padding: "9px 16px",
              background: "#0E0F11",
              borderTop: "1px solid rgba(255,255,255,0.08)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              fontSize: 12,
              color: "#9CA3AD",
            }}
          >
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <span style={{ color: "#34D399", marginRight: 8 }}>判定:</span>
              {userNote || trade.note || `${trade.entry_regime || "默认体制"} · 持仓 ${trade.bars_held} 根 K 线`}
            </span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setShowPanel(true)}
                className="op-btn-secondary"
                style={{ padding: "4px 10px", fontSize: 11.5 }}
              >
                追加复盘标注
              </button>
              <button
                type="button"
                onClick={onClose}
                className="op-btn-secondary"
                style={{ padding: "4px 10px", fontSize: 11.5, color: "#9CA3AD" }}
              >
                关闭 (ESC)
              </button>
            </div>
          </div>
        )}

        {/* Post-Trade Review Notes & Interactive Chart Overlay Drawer (Obsidian Precision) */}
        {showPanel && (
          <div
            style={{
              borderTop: "1px solid rgba(255,255,255,0.08)",
              background: "#131417",
              padding: "12px 16px 14px",
              overflowY: "auto",
              maxHeight: 240,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {/* Strategy Auto-Note */}
            {trade.note && (
              <div
                className="op-mono"
                style={{
                  fontSize: 11.5,
                  padding: "6px 10px",
                  borderRadius: 6,
                  background: "rgba(52, 211, 153, 0.08)",
                  border: "1px solid rgba(52, 211, 153, 0.28)",
                  color: "#F7F7F8",
                }}
              >
                <strong style={{ color: "#34D399", marginRight: 6 }}>策略判定记录:</strong>
                {trade.note}
              </div>
            )}

            {/* User Manual Note + Save */}
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="text"
                className="op-input"
                value={userNote}
                onChange={(e) => setUserNote(e.target.value)}
                placeholder="输入该笔交易的复盘备注（如：假突破回踩有效 / 止损过窄被扫 / 符合 p-b 结构）..."
                style={{
                  flex: 1,
                  padding: "6px 10px",
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                className="op-btn-primary"
                disabled={saving || !runId}
                onClick={() => void persistAnnotations(userNote, overlays)}
                style={{ padding: "6px 12px", fontSize: 12 }}
              >
                <Save size={13} /> {saving ? "保存中..." : "保存备注"}
              </button>
              {saveMsg && (
                <span className="op-mono op-text-emerald" style={{ fontSize: 11.5 }}>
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
                background: "#0E0F11",
                border: "1px solid rgba(255,255,255,0.08)",
                fontSize: 11.5,
              }}
            >
              <select
                value={addType}
                onChange={(e) => setAddType(e.target.value as "level" | "zone" | "text")}
                className="op-mono"
                style={{
                  background: "#131417",
                  border: "1px solid rgba(255,255,255,0.12)",
                  borderRadius: 5,
                  padding: "4px 6px",
                  color: "#F7F7F8",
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
                    className="op-mono"
                    style={{ width: 92, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
                  />
                  <input
                    type="text"
                    value={lvlLabel}
                    onChange={(e) => setLvlLabel(e.target.value)}
                    placeholder="标注文字 (如 VAH / IVB High)"
                    style={{ width: 170, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
                  />
                  <select
                    value={lvlStyle}
                    onChange={(e) => setLvlStyle(e.target.value as "solid" | "dashed" | "dotted")}
                    style={{ background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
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
                    className="op-mono"
                    style={{ width: 84, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
                  />
                  <input
                    type="number"
                    step="0.25"
                    value={zoneHigh}
                    onChange={(e) => setZoneHigh(e.target.value)}
                    placeholder="上沿价"
                    className="op-mono"
                    style={{ width: 84, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
                  />
                  <input
                    type="number"
                    step="0.25"
                    value={zoneMid}
                    onChange={(e) => setZoneMid(e.target.value)}
                    placeholder="中轴虚线(可选)"
                    className="op-mono"
                    style={{ width: 96, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
                  />
                  <input
                    type="text"
                    value={zoneLabel}
                    onChange={(e) => setZoneLabel(e.target.value)}
                    placeholder="区域名 (如 Demand / VA)"
                    style={{ width: 145, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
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
                    style={{ width: 190, background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
                  />
                  <select
                    value={txtPos}
                    onChange={(e) => setTxtPos(e.target.value as "aboveBar" | "belowBar")}
                    style={{ background: "#131417", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 5, padding: "4px 6px", color: "#F7F7F8", fontSize: 11.5 }}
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
                className="op-btn-secondary"
                onClick={handleAddOverlay}
                style={{ padding: "4px 10px", fontSize: 11.5 }}
              >
                <Plus size={13} /> 添加到图表
              </button>

              {pickedPrice && (
                <span className="op-mono op-text-muted" style={{ fontSize: 11, marginLeft: "auto" }}>
                  已点选图表: {pickedPrice} {pickedTime ? `@ ${pickedTime.slice(11, 19)}` : ""}
                </span>
              )}
              {!pickedPrice && (
                <span className="op-mono op-text-muted" style={{ fontSize: 11, marginLeft: "auto" }}>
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
                      className="op-mono"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "3px 8px",
                        borderRadius: 999,
                        fontSize: 11,
                        background: "#0E0F11",
                        border: `1px solid ${ov.color || "rgba(255,255,255,0.16)"}`,
                        color: "#F7F7F8",
                      }}
                    >
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: ov.type === "zone" ? 2 : "50%",
                          background: ov.color || "#34D399",
                        }}
                      />
                      <span className="op-text-muted" style={{ fontSize: 10 }}>
                        {ov.source === "user" ? "手动" : "策略"}
                      </span>
                      <span>{tagText}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteOverlay(idx)}
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "#5C6370",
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
