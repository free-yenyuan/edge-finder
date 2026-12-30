"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import type { CandleBar, TradeCandlesResponse, TradeOverlay, TradeRecord } from "@/lib/api";

function isoToUnixSec(iso: string | number | undefined): number {
  if (iso === undefined || iso === null) return 0;
  if (typeof iso === "number") return Number.isFinite(iso) ? Math.floor(iso) : 0;
  const s = String(iso).trim();
  if (!s) return 0;
  const norm = s.includes("T") ? s : s.replace(" ", "T");
  const ms = Date.parse(norm.endsWith("Z") ? norm : `${norm}Z`);
  return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
}

function fmtShortTime(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mo}-${da} ${hh}:${mm}`;
}

function getInstrumentTickSize(symbol?: string): number {
  const s = (symbol || "").toUpperCase();
  if (s.includes("NQ") || s.includes("ES") || s.includes("RTY") || s.includes("MES") || s.includes("MNQ")) return 0.25;
  if (s.includes("GC") || s.includes("MGC")) return 0.1;
  if (s.includes("YM") || s.includes("MYM")) return 1.0;
  if (s.includes("CL") || s.includes("MCL")) return 0.01;
  if (s.includes("BTC")) return 1.0;
  if (s.includes("ETH")) return 0.1;
  return 0.01;
}

function snapToTick(price: number, tick: number): number {
  return Math.round(price / tick) * tick;
}

function pickCleanTickStep(rawStep: number, tick: number): number {
  const ticksRaw = Math.max(1, rawStep / tick);
  const mag = Math.pow(10, Math.floor(Math.log10(ticksRaw)));
  const norm = ticksRaw / mag;
  let mult = 1;
  if (norm <= 1.2) mult = 1;
  else if (norm <= 2.2) mult = 2;
  else if (norm <= 4.5) mult = 4;
  else if (norm <= 6.5) mult = 5;
  else mult = 10;
  return Math.max(tick, mult * mag * tick);
}

function fmtCompactVol(v: number): string {
  const a = Math.abs(v);
  if (a >= 10000) return `${(v / 1000).toFixed(1)}k`;
  if (a >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}

export interface OpenMarketOrderflowCanvasProps {
  data: TradeCandlesResponse | null;
  trade: TradeRecord;
  overlays: TradeOverlay[];
  height?: number;
  timeframeSlot?: React.ReactNode;
}

export function OpenMarketOrderflowCanvas({
  data,
  trade,
  overlays,
  height = 520,
  timeframeSlot,
}: OpenMarketOrderflowCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [showFootprint, setShowFootprint] = useState(true);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showDomVp, setShowDomVp] = useState(true);
  const [showDeltaPane, setShowDeltaPane] = useState(true);

  const [width, setWidth] = useState(920);
  const [viewStart, setViewStart] = useState(0);
  const [viewCount, setViewCount] = useState(72);
  const [priceZoom, setPriceZoom] = useState(1); // >1 zooms in vertically, <1 zooms out
  const [priceShift, setPriceShift] = useState(0); // vertical pan in price units
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{
    mode: "none" | "pan" | "y_scale";
    startX: number;
    startY: number;
    startView: number;
    startPriceZoom: number;
    startPriceShift: number;
    baseSpan: number;
  }>({
    mode: "none",
    startX: 0,
    startY: 0,
    startView: 0,
    startPriceZoom: 1,
    startPriceShift: 0,
    baseSpan: 1,
  });
  const priceSpanRef = useRef(1);

  const candles = data?.candles ?? [];

  // Auto-center viewport around trade entry/exit when data loads
  useEffect(() => {
    if (!data || candles.length === 0) return;
    const eIdx = candles.findIndex((c) => c.time >= data.entry_unix);
    const xIdx = candles.findIndex((c) => c.time >= data.exit_unix);
    const i0 = eIdx >= 0 ? eIdx : Math.floor(candles.length * 0.4);
    const i1 = xIdx >= 0 ? xIdx : i0;
    const tradeSpan = Math.max(8, i1 - i0 + 1);
    const count = Math.min(candles.length, Math.max(36, Math.min(96, tradeSpan + 34)));
    const center = Math.floor((i0 + i1) / 2);
    const start = Math.max(0, Math.min(candles.length - count, center - Math.floor(count / 2)));
    setViewCount(count);
    setViewStart(start);
    setPriceZoom(1);
    setPriceShift(0);
  }, [data, candles.length]);

  // Responsive container width observer
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.contentRect.width > 100) setWidth(Math.floor(e.contentRect.width));
      }
    });
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth || 920));
    return () => ro.disconnect();
  }, []);

  // Compute hovered candle for floating HUD
  const hoveredBar: CandleBar | null = useMemo(() => {
    if (!hoverPos || candles.length === 0) return null;
    const rightAxisW = 68;
    const domVpW = showDomVp ? 132 : 0;
    const plotW = Math.max(120, width - rightAxisW - domVpW - 12);
    const relX = hoverPos.x - 10;
    if (relX < 0 || relX > plotW) return null;
    const localIdx = Math.floor((relX / plotW) * viewCount);
    const idx = Math.max(0, Math.min(candles.length - 1, Math.floor(viewStart) + localIdx));
    return candles[idx] || null;
  }, [hoverPos, candles, width, showDomVp, viewCount, viewStart]);

  // Main High-DPI OpenMarket Orderflow Canvas Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. OpenMarket Carbon Matte Background
    ctx.fillStyle = "#0B0D10";
    ctx.fillRect(0, 0, width, height);

    if (!data || candles.length === 0) {
      ctx.fillStyle = "#7D8694";
      ctx.font = "12.5px 'JetBrains Mono', Consolas, monospace";
      ctx.textAlign = "center";
      ctx.fillText("暂无 K 线数据", width / 2, height / 2);
      return;
    }

    const padL = 10;
    const padT = 18;
    const timeAxisH = 24;
    const deltaPaneH = showDeltaPane ? 76 : 0;
    const rightAxisW = 68;
    const domVpW = showDomVp ? 132 : 0;

    const plotW = Math.max(120, width - padL - rightAxisW - domVpW);
    const priceH = Math.max(160, height - padT - timeAxisH - deltaPaneH - (showDeltaPane ? 8 : 0));
    const deltaTop = padT + priceH + 8;

    const startI = Math.max(0, Math.min(candles.length - 1, Math.floor(viewStart)));
    const endI = Math.min(candles.length, startI + Math.max(8, Math.ceil(viewCount)));
    const vis = candles.slice(startI, endI);
    if (vis.length === 0) return;

    // Price range across visible bars + trade entry/exit
    let pMin = Infinity;
    let pMax = -Infinity;
    for (const c of vis) {
      if (c.low < pMin) pMin = c.low;
      if (c.high > pMax) pMax = c.high;
    }
    if (Number.isFinite(trade.entry_price)) {
      pMin = Math.min(pMin, trade.entry_price);
      pMax = Math.max(pMax, trade.entry_price);
    }
    if (Number.isFinite(trade.exit_price)) {
      pMin = Math.min(pMin, trade.exit_price);
      pMax = Math.max(pMax, trade.exit_price);
    }
    const tickSize = getInstrumentTickSize(data.symbol);
    const tickDecimals = tickSize >= 1 ? 0 : tickSize === 0.1 ? 1 : 2;

    const pPad = Math.max((pMax - pMin) * 0.1, tickSize * 4);
    const baseMin = pMin - pPad;
    const baseMax = pMax + pPad;
    const baseSpan = Math.max(baseMax - baseMin, tickSize * 4);
    priceSpanRef.current = baseSpan;
    const snappedShift = snapToTick(priceShift, tickSize);
    const pCenter = snapToTick((baseMin + baseMax) / 2 + snappedShift, tickSize);
    const halfSpan = Math.max(tickSize * 4, (baseSpan / 2) / Math.max(0.2, Math.min(80, priceZoom)));
    pMin = pCenter - halfSpan;
    pMax = pCenter + halfSpan;
    const pSpan = Math.max(pMax - pMin, tickSize * 4);

    const barPitch = plotW / vis.length;
    const xOf = (localIdx: number) => padL + (localIdx + 0.5) * barPitch;
    const yOf = (price: number) => padT + ((pMax - price) / pSpan) * priceH;

    // Dynamic Footprint / Heatmap / Profile Aggregation Step — strictly an exact multiple of tickSize (down to 1 tick!)
    const desiredPriceStep = (14 / Math.max(1, priceH)) * pSpan; // target ~14px per footprint row
    const effStep = pickCleanTickStep(desiredPriceStep, tickSize);
    const effStepPx = (effStep / pSpan) * priceH;

    // 2. Tick-Aligned Horizontal Dashed Gridlines & Price Axis Labels
    const axisStep = pickCleanTickStep(pSpan / 7, tickSize);
    const firstTick = Math.ceil(pMin / axisStep) * axisStep;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.04)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.font = "10.5px 'JetBrains Mono', Consolas, monospace";
    ctx.fillStyle = "#77808E";
    ctx.textAlign = "left";
    for (let price = firstTick; price <= pMax + 1e-6; price += axisStep) {
      const snappedP = snapToTick(price, tickSize);
      const y = Math.round(yOf(snappedP)) + 0.5;
      if (y < padT + 4 || y > padT + priceH - 4) continue;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(snappedP.toFixed(tickDecimals), padL + plotW + domVpW + 6, y + 3.5);
    }
    ctx.setLineDash([]);

    // 3. True Bookmap / OpenMarket Thermal L3 Liquidity Heatmap (dynamically re-aggregated to effStep)
    if (showHeatmap && data.cluster_step) {
      const step = effStep;
      const stepPx = Math.max(3, Math.min(14, effStepPx));
      // Build resting liquidity grid with horizontal persistence across bars (like Bookmap / OpenMarket)
      const levelDecay = new Map<number, number>();
      const grid: Array<Map<number, number>> = [];
      const allVals: number[] = [];

      for (let i = 0; i < vis.length; i++) {
        const c = vis[i];
        // Decay previous resting liquidity slightly so real walls streak cleanly across bars
        for (const [bk, prev] of levelDecay.entries()) {
          const dec = prev * 0.72;
          if (dec < 1) levelDecay.delete(bk);
          else levelDecay.set(bk, dec);
        }
        if (c.fp && c.fp.length > 0) {
          for (const cell of c.fp) {
            const bk = Math.round(cell.p / step);
            const liq = cell.ab + cell.aa;
            if (liq > 0) {
              const next = Math.max(levelDecay.get(bk) || 0, liq);
              levelDecay.set(bk, next);
            }
          }
        } else {
          const bkH = Math.round(c.high / step);
          const bkL = Math.round(c.low / step);
          if ((c.add_ask || 0) > 0) {
            levelDecay.set(bkH, Math.max(levelDecay.get(bkH) || 0, c.add_ask || 0));
          }
          if ((c.add_bid || 0) > 0) {
            levelDecay.set(bkL, Math.max(levelDecay.get(bkL) || 0, c.add_bid || 0));
          }
        }
        const snap = new Map(levelDecay);
        grid.push(snap);
        for (const v of snap.values()) allVals.push(v);
      }

      if (allVals.length > 0) {
        allVals.sort((a, b) => a - b);
        const p25 = allVals[Math.floor(allVals.length * 0.25)] || 0;
        const p96 = allVals[Math.floor(allVals.length * 0.96)] || allVals[allVals.length - 1] || 1;
        const denom = Math.max(1e-6, p96 - p25);

        // Perceptual Bookmap thermal colormap: dark navy -> cobalt -> cyan -> amber -> hot yellow
        const heatColor = (t: number): string => {
          if (t < 0.25) {
            const a = 0.12 + (t / 0.25) * 0.22;
            return `rgba(22, 46, 102, ${a.toFixed(3)})`;
          }
          if (t < 0.55) {
            const k = (t - 0.25) / 0.3;
            const r = Math.round(24 + k * 14);
            const g = Math.round(78 + k * 102);
            const b = Math.round(168 + k * 34);
            return `rgba(${r}, ${g}, ${b}, ${(0.34 + k * 0.18).toFixed(3)})`;
          }
          if (t < 0.82) {
            const k = (t - 0.55) / 0.27;
            const r = Math.round(38 + k * 207);
            const g = Math.round(180 - k * 22);
            const b = Math.round(202 - k * 191);
            return `rgba(${r}, ${g}, ${b}, ${(0.52 + k * 0.18).toFixed(3)})`;
          }
          const k = Math.min(1, (t - 0.82) / 0.18);
          const g = Math.round(158 + k * 82);
          const b = Math.round(11 + k * 120);
          return `rgba(250, ${g}, ${b}, ${(0.70 + k * 0.18).toFixed(3)})`;
        };

        for (let i = 0; i < vis.length; i++) {
          const x0 = padL + i * barPitch;
          const snap = grid[i];
          for (const [bk, val] of snap.entries()) {
            const norm = (val - p25) / denom;
            if (norm <= 0.04) continue;
            const price = bk * step;
            const cy = yOf(price);
            if (cy < padT || cy > padT + priceH) continue;
            ctx.fillStyle = heatColor(Math.min(1, norm));
            ctx.fillRect(x0, cy - stepPx / 2, barPitch + 0.6, Math.max(2, stepPx - 0.5));
          }
        }
      }
    }

    // 4. Trade Annotation Overlays (Zones + Levels + Text)
    const timeToX = (ts: number): number => {
      if (ts <= vis[0].time) return padL;
      if (ts >= vis[vis.length - 1].time) return padL + plotW;
      for (let i = 0; i < vis.length; i++) {
        if (vis[i].time >= ts) return xOf(i);
      }
      return padL + plotW;
    };

    for (const ov of overlays) {
      const col = ov.color || "#38bdf8";
      if (ov.type === "zone" && ov.price_high !== undefined && ov.price_low !== undefined) {
        const y1 = yOf(ov.price_high);
        const y2 = yOf(ov.price_low);
        const x1 = ov.start_time ? timeToX(isoToUnixSec(ov.start_time)) : padL;
        const x2 = ov.end_time ? timeToX(isoToUnixSec(ov.end_time)) : padL + plotW;
        ctx.fillStyle = col.startsWith("#") ? `${col}22` : col;
        ctx.fillRect(x1, Math.min(y1, y2), Math.max(6, x2 - x1), Math.max(2, Math.abs(y2 - y1)));
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.strokeRect(x1, Math.min(y1, y2), Math.max(6, x2 - x1), Math.max(2, Math.abs(y2 - y1)));
        if (ov.mid_price !== undefined) {
          const ym = yOf(ov.mid_price);
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(x1, ym);
          ctx.lineTo(x2, ym);
          ctx.stroke();
          ctx.restore();
        }
        if (ov.label) {
          ctx.fillStyle = col;
          ctx.font = "10.5px 'JetBrains Mono', Consolas, monospace";
          ctx.textAlign = "left";
          ctx.fillText(ov.label, x1 + 6, Math.min(y1, y2) + 12);
        }
      } else if (ov.type === "level" && ov.price !== undefined) {
        const y = yOf(ov.price);
        const x1 = ov.start_time ? timeToX(isoToUnixSec(ov.start_time)) : padL;
        const x2 = ov.end_time ? timeToX(isoToUnixSec(ov.end_time)) : padL + plotW;
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.25;
        if (ov.style === "dashed") ctx.setLineDash([5, 4]);
        else if (ov.style === "dotted") ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();
        ctx.restore();
        if (ov.label) {
          ctx.fillStyle = col;
          ctx.font = "10.5px 'JetBrains Mono', Consolas, monospace";
          ctx.textAlign = "right";
          ctx.fillText(ov.label, x2 - 6, y - 4);
        }
      }
    }

    // 5. Session VAH / VWAP / POC / VAL reference hairlines across chart
    const vp = data.volume_profile;
    let sessionVwap: number | null = null;
    if (vp && vp.bins.length > 0) {
      let pvSum = 0;
      let vSum = 0;
      for (const b of vp.bins) {
        pvSum += b.price * b.total;
        vSum += b.total;
      }
      if (vSum > 0) sessionVwap = pvSum / vSum;
    }
    if (showDomVp && vp) {
      const drawVpLine = (price: number | null, label: string, color: string) => {
        if (price === null || price < pMin || price > pMax) return;
        const y = yOf(price);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW + domVpW, y);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "#0E1116";
        ctx.fillRect(padL + 3, y - 7, 34, 13);
        ctx.fillStyle = color;
        ctx.font = "9.5px 'JetBrains Mono', Consolas, monospace";
        ctx.textAlign = "left";
        ctx.fillText(label, padL + 6, y + 2.5);
      };
      drawVpLine(vp.vah, "VAH", "#7DD3FC");
      drawVpLine(sessionVwap, "VWAP", "#FACC15");
      drawVpLine(vp.poc, "POC", "#EC4899");
      drawVpLine(vp.val, "VAL", "#7DD3FC");
    }

    // 6. OpenMarket Carbon Candles + Pixel-Aligned L2 Bid×Ask Footprint Bars
    // Automatically morph into detailed OpenMarket Footprint when zoomed in (barPitch >= 38px)
    const footprintActive = showFootprint && barPitch >= 38;
    const candleW = footprintActive
      ? 4
      : Math.max(2.5, Math.min(14, barPitch * 0.64));

    for (let i = 0; i < vis.length; i++) {
      const c = vis[i];
      const cx = xOf(i);
      const isUp = c.close >= c.open;
      const bodyColor = isUp ? "#34D399" : "#E15B64";

      const yH = yOf(c.high);
      const yL = yOf(c.low);
      const yO = yOf(c.open);
      const yC = yOf(c.close);

      // Left-edge slim OpenMarket candle bar in Footprint mode, centered full candle otherwise
      const wickX = footprintActive ? Math.round(padL + i * barPitch + 4) + 0.5 : cx;
      ctx.strokeStyle = bodyColor;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(wickX, yH);
      ctx.lineTo(wickX, yL);
      ctx.stroke();

      const bTop = Math.min(yO, yC);
      const bH = Math.max(1.5, Math.abs(yC - yO));
      ctx.fillStyle = bodyColor;
      ctx.fillRect(wickX - candleW / 2, bTop, candleW, bH);

      // OpenMarket Bid×Ask Footprint Column — exact [bk*effStep, (bk+1)*effStep) price-grid ladder covering [low, high] with ZERO missing 0×0 rows
      if (footprintActive) {
        const eps = tickSize * 1e-4;
        const loBk = Math.floor((c.low + eps) / effStep);
        const hiBk = Math.max(loBk, Math.floor((c.high - eps) / effStep));
        const bucketMap = new Map<number, { b: number; s: number }>();
        if (c.fp && c.fp.length > 0) {
          for (const cell of c.fp) {
            const bk = Math.max(loBk, Math.min(hiBk, Math.floor((cell.p + eps) / effStep)));
            const cur = bucketMap.get(bk);
            if (cur) {
              cur.b += cell.b;
              cur.s += cell.s;
            } else {
              bucketMap.set(bk, { b: cell.b, s: cell.s });
            }
          }
        }

        let barMax = 1;
        let pocBk = -1;
        for (const [bk, v] of bucketMap.entries()) {
          const tot = v.b + v.s;
          if (tot > barMax) {
            barMax = tot;
            pocBk = bk;
          }
        }

        const cellX = Math.round(padL + i * barPitch + 9);
        const cellW = Math.max(24, Math.floor(barPitch - 12));

        // Draw EVERY tick-grid row from loBk to hiBk inclusive (never skip 0×0 rows!)
        for (let bk = loBk; bk <= hiBk; bk++) {
          const yTop = Math.round(yOf((bk + 1) * effStep));
          const yBot = Math.round(yOf(bk * effStep));
          const uniformRowH = Math.max(2, yBot - yTop - 1);
          if (yBot < padT || yTop > padT + priceH) continue;

          const v = bucketMap.get(bk) || { b: 0, s: 0 };
          const tot = v.b + v.s;
          const buyImb = v.b >= 3 * Math.max(1, v.s) && v.b >= 5;
          const sellImb = v.s >= 3 * Math.max(1, v.b) && v.s >= 5;
          const frac = tot > 0 ? tot / barMax : 0;
          const netPos = v.b >= v.s;

          if (tot > 0) {
            ctx.fillStyle = netPos
              ? `rgba(52, 211, 153, ${(0.10 + frac * 0.28).toFixed(2)})`
              : `rgba(225, 91, 100, ${(0.10 + frac * 0.28).toFixed(2)})`;
          } else {
            ctx.fillStyle = "rgba(255, 255, 255, 0.03)";
          }
          ctx.fillRect(cellX, yTop, cellW, uniformRowH);

          // Crisp POC frame inside the bar
          if (bk === pocBk && tot > 0) {
            ctx.strokeStyle = "#FACC15";
            ctx.lineWidth = 1;
            ctx.strokeRect(cellX + 0.5, yTop + 0.5, cellW - 1, Math.max(1, uniformRowH - 1));
          }

          // Bid (Sell) × Ask (Buy) numbers (including 0 × 0) when cellW & uniformRowH guarantee full legibility
          if (uniformRowH >= 12 && cellW >= 52) {
            const cyText = yTop + uniformRowH / 2 + 3.2;
            const midCellX = cellX + cellW / 2;
            ctx.save();
            ctx.beginPath();
            ctx.rect(cellX + 1, yTop, cellW - 2, uniformRowH);
            ctx.clip();
            ctx.font = cellW >= 68 ? "10px 'JetBrains Mono', Consolas, monospace" : "9px 'JetBrains Mono', Consolas, monospace";

            ctx.textAlign = "right";
            ctx.fillStyle = tot === 0 ? "rgba(255,255,255,0.28)" : sellImb ? "#F4727A" : "#E2E8F0";
            ctx.fillText(fmtCompactVol(v.s), midCellX - 4, cyText);

            ctx.textAlign = "center";
            ctx.fillStyle = "rgba(255,255,255,0.22)";
            ctx.fillText("×", midCellX, cyText);

            ctx.textAlign = "left";
            ctx.fillStyle = tot === 0 ? "rgba(255,255,255,0.28)" : buyImb ? "#6EE7B7" : "#E2E8F0";
            ctx.fillText(fmtCompactVol(v.b), midCellX + 4, cyText);
            ctx.restore();
          }
        }
      }
    }

    // 7. Entry & Exit Execution Lines + Luminous Markers
    const drawExec = (ts: number, price: number, label: string, color: string, isEntry: boolean) => {
      if (!Number.isFinite(price)) return;
      const y = yOf(price);
      const x = timeToX(ts);

      // Subtle dashed execution line
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.restore();

      // Glowing execution node
      ctx.fillStyle = `${color}33`;
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 3.8, 0, Math.PI * 2);
      ctx.fill();

      // Right price pill
      const pillX = padL + plotW + domVpW + 2;
      ctx.fillStyle = color;
      ctx.fillRect(pillX, y - 9, rightAxisW - 4, 18);
      ctx.fillStyle = "#0B0D10";
      ctx.font = "bold 10px 'JetBrains Mono', Consolas, monospace";
      ctx.textAlign = "center";
      ctx.fillText(price.toFixed(2), pillX + (rightAxisW - 4) / 2, y + 3.5);

      // Compact inline tag above/below execution node
      ctx.fillStyle = "#14171D";
      const tw = ctx.measureText(label).width + 12;
      const ty = isEntry ? y - 24 : y + 10;
      ctx.fillRect(x - tw / 2, ty, tw, 16);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(x - tw / 2, ty, tw, 16);
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.fillText(label, x, ty + 11.5);
    };

    const entryColor = trade.side === "LONG" ? "#34D399" : "#E15B64";
    const exitColor = trade.net_pnl >= 0 ? "#34D399" : "#E15B64";
    drawExec(data.entry_unix, trade.entry_price, `${trade.side} IN`, entryColor, true);
    drawExec(
      data.exit_unix,
      trade.exit_price,
      `EXIT ${trade.net_pnl >= 0 ? "+" : "-"}$${Math.abs(Math.round(trade.net_pnl))}`,
      exitColor,
      false
    );

    // 8. Combined Back-to-Back Profile Dock: Delta Profile (LEFT of spine) + Volume Profile (RIGHT of spine)
    if (showDomVp && vp && vp.bins.length > 0) {
      const vpX = padL + plotW + 2;
      const dockW = domVpW - 4;
      const spineX = vpX + Math.floor(dockW * 0.48);
      const leftMaxW = spineX - vpX - 4;
      const rightMaxW = vpX + dockW - spineX - 4;

      ctx.fillStyle = "#0E1014";
      ctx.fillRect(vpX, padT, dockW, priceH);
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.beginPath();
      ctx.moveTo(vpX, padT);
      ctx.lineTo(vpX, padT + priceH);
      ctx.stroke();

      // Central spine line separating Delta Profile (left) and Volume Profile (right)
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.moveTo(spineX, padT + 14);
      ctx.lineTo(spineX, padT + priceH);
      ctx.stroke();

      const rowH = Math.max(3, Math.min(12, effStepPx - 1));
      // Re-aggregate Volume/Delta Profile bins to current effStep so zooming splits profile levels too!
      const aggVpMap = new Map<number, { price: number; buy: number; sell: number; total: number }>();
      for (const b of vp.bins) {
        const bk = Math.round(b.price / effStep);
        const cur = aggVpMap.get(bk);
        if (cur) {
          cur.buy += b.buy;
          cur.sell += b.sell;
          cur.total += b.total;
        } else {
          aggVpMap.set(bk, { price: bk * effStep, buy: b.buy, sell: b.sell, total: b.total });
        }
      }
      const dynBins = Array.from(aggVpMap.values());
      const deltas = dynBins.map((b) => b.buy - b.sell);
      const maxAbsD = Math.max(1, ...deltas.map((d) => Math.abs(d)));
      const maxVol = Math.max(1, ...dynBins.map((b) => b.total));

      for (let bi = 0; bi < dynBins.length; bi++) {
        const bin = dynBins[bi];
        const cy = yOf(bin.price);
        if (cy < padT + 12 || cy > padT + priceH) continue;

        const inVA =
          vp.val !== null && vp.vah !== null && bin.price >= vp.val - effStep * 0.5 && bin.price <= vp.vah + effStep * 0.5;
        const isPoc = vp.poc !== null && Math.abs(bin.price - vp.poc) <= effStep * 0.55;

        // LEFT of spine: Unified Delta Profile (both +Delta and -Delta extend LEFT, colored by sign & strength)
        const d = deltas[bi];
        const dRatio = Math.abs(d) / maxAbsD;
        const dW = Math.max(1.5, dRatio * leftMaxW);
        if (d >= 0) {
          ctx.fillStyle = dRatio > 0.45 ? "rgba(34, 197, 94, 0.90)" : "rgba(134, 239, 172, 0.62)";
        } else {
          ctx.fillStyle = dRatio > 0.45 ? "rgba(147, 51, 234, 0.90)" : "rgba(192, 132, 252, 0.62)";
        }
        ctx.fillRect(spineX - 1 - dW, cy - rowH / 2, dW, rowH);

        // RIGHT of spine: Volume Profile (Value Area = luminous steel-blue, outside VA = muted olive-gray, POC = magenta)
        const vW = Math.max(2, (bin.total / maxVol) * rightMaxW);
        if (isPoc) {
          ctx.fillStyle = "#EC4899";
          ctx.fillRect(spineX + 1, cy - rowH / 2, vW, rowH);
        } else if (inVA) {
          ctx.fillStyle = "rgba(56, 146, 212, 0.78)";
          ctx.fillRect(spineX + 1, cy - rowH / 2, vW, rowH);
          ctx.strokeStyle = "rgba(125, 211, 252, 0.45)";
          ctx.lineWidth = 0.75;
          ctx.strokeRect(spineX + 1, cy - rowH / 2, vW, rowH);
        } else {
          ctx.fillStyle = "rgba(125, 118, 96, 0.42)";
          ctx.fillRect(spineX + 1, cy - rowH / 2, vW, rowH);
        }
      }

      // Highlight VWAP bar tick on right of spine
      if (sessionVwap !== null && sessionVwap >= pMin && sessionVwap <= pMax) {
        const yv = yOf(sessionVwap);
        ctx.fillStyle = "#FACC15";
        ctx.fillRect(spineX + 1, yv - 1.5, Math.min(rightMaxW, 28), 3);
      }

      // Compact header labels for both halves
      ctx.font = "9px 'JetBrains Mono', Consolas, monospace";
      ctx.fillStyle = "#939CA8";
      ctx.textAlign = "right";
      ctx.fillText("DELTA", spineX - 4, padT + 10);
      ctx.textAlign = "left";
      ctx.fillText("VOL(VA)", spineX + 4, padT + 10);
    }

    // 9. Bottom Delta & CVD Orderflow Sub-Pane
    if (showDeltaPane) {
      ctx.fillStyle = "#0F1216";
      ctx.fillRect(padL, deltaTop, plotW, deltaPaneH);
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.beginPath();
      ctx.moveTo(padL, deltaTop);
      ctx.lineTo(padL + plotW, deltaTop);
      ctx.stroke();

      const maxDelta = Math.max(1, ...vis.map((c) => Math.abs(c.delta || 0)));
      const midY = deltaTop + deltaPaneH / 2;
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.beginPath();
      ctx.moveTo(padL, midY);
      ctx.lineTo(padL + plotW, midY);
      ctx.stroke();

      // Delta bars
      const dBarW = Math.max(2, barPitch * 0.56);
      for (let i = 0; i < vis.length; i++) {
        const d = vis[i].delta || 0;
        const h = (Math.abs(d) / maxDelta) * (deltaPaneH * 0.44);
        ctx.fillStyle = d >= 0 ? "rgba(52, 211, 153, 0.65)" : "rgba(225, 91, 100, 0.65)";
        ctx.fillRect(xOf(i) - dBarW / 2, d >= 0 ? midY - h : midY, dBarW, Math.max(1, h));
      }

      // Smooth CVD overlay line in Obsidian Precision sky-blue
      const cvds = vis.map((c) => c.cvd || 0);
      const cMin = Math.min(...cvds);
      const cMax = Math.max(...cvds);
      const cSpan = Math.max(1, cMax - cMin);
      ctx.strokeStyle = "#38BDF8";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < vis.length; i++) {
        const x = xOf(i);
        const y = deltaTop + 8 + ((cMax - cvds[i]) / cSpan) * (deltaPaneH - 16);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      ctx.fillStyle = "#8E95A2";
      ctx.font = "9.5px 'JetBrains Mono', Consolas, monospace";
      ctx.textAlign = "left";
      ctx.fillText("DELTA / CVD", padL + 6, deltaTop + 12);
    }

    // 10. Bottom Time Scale
    const timeY = height - 8;
    ctx.fillStyle = "#77808E";
    ctx.font = "10.5px 'JetBrains Mono', Consolas, monospace";
    ctx.textAlign = "center";
    const stepT = Math.max(1, Math.floor(vis.length / 6));
    for (let i = 0; i < vis.length; i += stepT) {
      ctx.fillText(fmtShortTime(vis[i].time), xOf(i), timeY);
    }

    // 11. Interactive Crosshair
    if (hoverPos && hoverPos.x >= padL && hoverPos.x <= padL + plotW && hoverPos.y >= padT && hoverPos.y <= padT + priceH) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverPos.x, padT);
      ctx.lineTo(hoverPos.x, height - timeAxisH);
      ctx.moveTo(padL, hoverPos.y);
      ctx.lineTo(padL + plotW, hoverPos.y);
      ctx.stroke();
      ctx.restore();

      const hPrice = snapToTick(pMax - ((hoverPos.y - padT) / priceH) * pSpan, tickSize);
      const pillX = padL + plotW + domVpW + 2;
      ctx.fillStyle = "#262A30";
      ctx.fillRect(pillX, hoverPos.y - 9, rightAxisW - 4, 18);
      ctx.fillStyle = "#ECEEF0";
      ctx.font = "10px 'JetBrains Mono', Consolas, monospace";
      ctx.textAlign = "center";
      ctx.fillText(hPrice.toFixed(tickDecimals), pillX + (rightAxisW - 4) / 2, hoverPos.y + 3.5);
    }
  }, [data, candles, width, height, viewStart, viewCount, priceZoom, priceShift, showFootprint, showHeatmap, showDomVp, showDeltaPane, trade, overlays, hoverPos]);

  const rightAxisStartX = width - 68;

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (candles.length < 4) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;

    // Scroll on right price axis -> zoom price scale vertically (up to 80x down to 1-tick resolution)
    if (relX >= rightAxisStartX - 4) {
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      setPriceZoom((z) => Math.max(0.25, Math.min(80, z * factor)));
      return;
    }

    // Scroll on main chart -> zoom time scale horizontally (down to 6 wide footprint bars)
    if (candles.length < 6) return;
    const factor = e.deltaY > 0 ? 1.15 : 0.85;
    const nextCount = Math.max(6, Math.min(candles.length, Math.round(viewCount * factor)));
    const delta = nextCount - viewCount;
    const nextStart = Math.max(0, Math.min(candles.length - nextCount, viewStart - delta / 2));
    setViewCount(nextCount);
    setViewStart(nextStart);
  };

  const overPriceAxis = hoverPos !== null && hoverPos.x >= rightAxisStartX - 4;

  return (
    <div ref={wrapRef} style={{ position: "relative", width: "100%", background: "#0B0D10" }}>
      {/* Unified Single-Row OpenMarket Chart Toolbar: Timeframes | Live OHLC/Orderflow HUD | Layer Toggles */}
      <div
        className="mono"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "0 16px",
          height: 40,
          background: "#101216",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
          fontSize: 11.5,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0, overflow: "hidden" }}>
          {timeframeSlot}
          {timeframeSlot && (
            <span style={{ width: 1, height: 14, background: "rgba(255,255,255,0.08)", flexShrink: 0 }} />
          )}
          {/* Live OHLC + L2/L3 Orderflow Readout */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, color: "#9BA3B0", whiteSpace: "nowrap", overflow: "hidden" }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: data?.has_mbo ? "#34D399" : "#94A3B8",
                flexShrink: 0,
              }}
              title={data?.has_mbo ? "CME GLBX.MDP3 L3 MBO 订单流" : "L1 OHLCV"}
            />
            {hoveredBar ? (
              <>
                <span>O <strong style={{ color: "#ECEEF0", fontWeight: 500 }}>{hoveredBar.open.toFixed(2)}</strong></span>
                <span>H <strong style={{ color: "#ECEEF0", fontWeight: 500 }}>{hoveredBar.high.toFixed(2)}</strong></span>
                <span>L <strong style={{ color: "#ECEEF0", fontWeight: 500 }}>{hoveredBar.low.toFixed(2)}</strong></span>
                <span>C <strong style={{ color: hoveredBar.close >= hoveredBar.open ? "#34D399" : "#E15B64", fontWeight: 500 }}>{hoveredBar.close.toFixed(2)}</strong></span>
                <span>Δ <strong style={{ color: (hoveredBar.delta ?? 0) >= 0 ? "#34D399" : "#E15B64", fontWeight: 500 }}>{(hoveredBar.delta ?? 0) >= 0 ? "+" : ""}{fmtCompactVol(hoveredBar.delta ?? 0)}</strong></span>
                {data?.has_mbo && (
                  <span>OFI <strong style={{ color: (hoveredBar.ofi ?? 0) >= 0 ? "#34D399" : "#E15B64", fontWeight: 500 }}>{(hoveredBar.ofi ?? 0) >= 0 ? "+" : ""}{fmtCompactVol(hoveredBar.ofi ?? 0)}</strong></span>
                )}
              </>
            ) : (
              <span style={{ color: "#7B8391" }}>
                {data?.has_mbo ? "L3 MBO · 滚轮缩放展开足迹数字" : "滚轮缩放 · 拖拽平移"}
              </span>
            )}
          </div>
        </div>

        {/* 4 Clean Orderflow Layer Toggles */}
        <div className="desk-seg mono" style={{ flexShrink: 0 }}>
          <button type="button" className={`desk-seg-btn ${showFootprint ? "active" : ""}`} onClick={() => setShowFootprint((v) => !v)}>
            足迹图
          </button>
          <button type="button" className={`desk-seg-btn ${showHeatmap ? "active" : ""}`} onClick={() => setShowHeatmap((v) => !v)}>
            热图
          </button>
          <button type="button" className={`desk-seg-btn ${showDomVp ? "active" : ""}`} onClick={() => setShowDomVp((v) => !v)}>
            Delta+VP
          </button>
          <button type="button" className={`desk-seg-btn ${showDeltaPane ? "active" : ""}`} onClick={() => setShowDeltaPane((v) => !v)}>
            CVD
          </button>
        </div>
      </div>

      {/* High-DPI Interactive Orderflow Canvas */}
      <canvas
        ref={canvasRef}
        style={{
          width: "100%",
          height,
          display: "block",
          cursor:
            dragRef.current.mode === "y_scale" || overPriceAxis
              ? "ns-resize"
              : dragRef.current.mode === "pan"
                ? "grabbing"
                : "crosshair",
        }}
        onWheel={handleWheel}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          const isAxis = relX >= rightAxisStartX - 4;
          dragRef.current = {
            mode: isAxis ? "y_scale" : "pan",
            startX: e.clientX,
            startY: e.clientY,
            startView: viewStart,
            startPriceZoom: priceZoom,
            startPriceShift: priceShift,
            baseSpan: priceSpanRef.current,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setHoverPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
          const dr = dragRef.current;
          if (dr.mode === "y_scale") {
            const dy = e.clientY - dr.startY;
            const factor = Math.exp(-dy * 0.008);
            setPriceZoom(Math.max(0.25, Math.min(80, dr.startPriceZoom * factor)));
          } else if (dr.mode === "pan" && candles.length > 0) {
            const dx = e.clientX - dr.startX;
            const dy = e.clientY - dr.startY;
            const barsDelta = -(dx / Math.max(200, width - 200)) * viewCount;
            const next = Math.max(0, Math.min(candles.length - viewCount, dr.startView + barsDelta));
            setViewStart(next);
            // Smooth tick-aligned vertical pan
            const effSpan = dr.baseSpan / Math.max(0.25, dr.startPriceZoom);
            const priceDelta = (dy / Math.max(160, height - 110)) * effSpan;
            if (Math.abs(priceZoom - 1) > 0.02 || Math.abs(dr.startPriceShift) > 1e-6 || Math.abs(dy) > 10) {
              setPriceShift(dr.startPriceShift + priceDelta);
            }
          }
        }}
        onPointerUp={() => {
          dragRef.current.mode = "none";
        }}
        onPointerLeave={() => {
          dragRef.current.mode = "none";
          setHoverPos(null);
        }}
        onDoubleClick={() => {
          setPriceZoom(1);
          setPriceShift(0);
          if (candles.length === 0) return;
          const cnt = Math.min(candles.length, 64);
          setViewCount(cnt);
          setViewStart(Math.max(0, Math.floor((candles.length - cnt) / 2)));
        }}
      />
    </div>
  );
}
