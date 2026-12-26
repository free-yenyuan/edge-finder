import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import type { TradeOverlay } from "@/lib/api";

export interface ResolvedOverlay {
  raw: TradeOverlay;
  startTime?: UTCTimestamp;
  endTime?: UTCTimestamp;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(34, 197, 94, ${alpha})`;
}

class TradeOverlayRenderer implements IPrimitivePaneRenderer {
  private _chart: IChartApi;
  private _series: ISeriesApi<SeriesType>;
  private _items: ResolvedOverlay[];

  constructor(chart: IChartApi, series: ISeriesApi<SeriesType>, items: ResolvedOverlay[]) {
    this._chart = chart;
    this._series = series;
    this._items = items;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]): void {
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hRatio = scope.horizontalPixelRatio;
      const vRatio = scope.verticalPixelRatio;
      const widthPx = scope.bitmapSize.width;
      const ts = this._chart.timeScale();

      for (const item of this._items) {
        const ov = item.raw;
        if (ov.type === "zone" && ov.price_low !== undefined && ov.price_high !== undefined) {
          const yTop = this._series.priceToCoordinate(ov.price_high);
          const yBot = this._series.priceToCoordinate(ov.price_low);
          if (yTop === null || yBot === null) continue;

          const x1Coord = item.startTime !== undefined ? ts.timeToCoordinate(item.startTime) : 0;
          const x2Coord = item.endTime !== undefined ? ts.timeToCoordinate(item.endTime) : null;

          const x1 = Math.max(0, Math.round((x1Coord ?? 0) * hRatio));
          const x2 = x2Coord !== null ? Math.min(widthPx, Math.round(x2Coord * hRatio)) : widthPx;
          if (x2 <= x1 + 2) continue;

          const yt = Math.round(Math.min(yTop, yBot) * vRatio);
          const yb = Math.round(Math.max(yTop, yBot) * vRatio);
          const color = ov.color || "#22c55e";

          ctx.save();
          // Shaded zone rectangle (reference image 1)
          ctx.fillStyle = hexToRgba(color, 0.20);
          ctx.fillRect(x1, yt, x2 - x1, Math.max(2, yb - yt));

          // Crisp vertical left anchor border
          ctx.strokeStyle = hexToRgba(color, 0.85);
          ctx.lineWidth = Math.max(1, Math.round(1.5 * hRatio));
          ctx.beginPath();
          ctx.moveTo(x1, yt);
          ctx.lineTo(x1, yb);
          ctx.stroke();

          // Optional dashed midline (e.g. POC or 50% midpoint)
          if (ov.mid_price !== undefined) {
            const yMid = this._series.priceToCoordinate(ov.mid_price);
            if (yMid !== null) {
              const ym = Math.round(yMid * vRatio);
              ctx.strokeStyle = "rgba(226, 232, 240, 0.72)";
              ctx.lineWidth = Math.max(1, Math.round(1.2 * vRatio));
              ctx.setLineDash([Math.round(5 * hRatio), Math.round(4 * hRatio)]);
              ctx.beginPath();
              ctx.moveTo(x1, ym);
              ctx.lineTo(x2, ym);
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }

          // Top-left zone label badge
          if (ov.label) {
            const fontSize = Math.round(10.5 * vRatio);
            ctx.font = `600 ${fontSize}px 'JetBrains Mono', monospace`;
            const padX = Math.round(5 * hRatio);
            const padY = Math.round(2 * vRatio);
            const textW = ctx.measureText(ov.label).width;
            const bx = x1 + Math.round(4 * hRatio);
            const by = yt + Math.round(4 * vRatio);
            ctx.fillStyle = "rgba(12, 15, 20, 0.78)";
            ctx.fillRect(bx, by, textW + padX * 2, fontSize + padY * 2);
            ctx.fillStyle = color;
            ctx.fillText(ov.label, bx + padX, by + fontSize);
          }
          ctx.restore();
        } else if (ov.type === "level" && ov.price !== undefined && item.startTime !== undefined) {
          // Anchored horizontal ray with dot + right-side label (reference image 2)
          const yCoord = this._series.priceToCoordinate(ov.price);
          if (yCoord === null) continue;
          const xStartCoord = ts.timeToCoordinate(item.startTime);
          const x1 = Math.max(0, Math.round((xStartCoord ?? 0) * hRatio));
          const y = Math.round(yCoord * vRatio);
          const color = ov.color || "#ef4444";

          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1, Math.round(1.5 * vRatio));
          if (ov.style === "dashed") {
            ctx.setLineDash([Math.round(6 * hRatio), Math.round(4 * hRatio)]);
          } else if (ov.style === "dotted") {
            ctx.setLineDash([Math.round(2 * hRatio), Math.round(3 * hRatio)]);
          }
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(widthPx, y);
          ctx.stroke();
          ctx.setLineDash([]);

          // Anchor circle at start_time (matching reference image 2)
          if (xStartCoord !== null && xStartCoord >= 0) {
            const r = Math.round(3.5 * hRatio);
            ctx.beginPath();
            ctx.arc(x1, y, r, 0, Math.PI * 2);
            ctx.fillStyle = "#0c0f14";
            ctx.fill();
            ctx.lineWidth = Math.max(1, Math.round(1.8 * hRatio));
            ctx.strokeStyle = color;
            ctx.stroke();
          }

          // Right-aligned floating text label right above the ray (matching "test1" in image 2)
          if (ov.label) {
            const fontSize = Math.round(11 * vRatio);
            ctx.font = `600 ${fontSize}px 'JetBrains Mono', monospace`;
            const textW = ctx.measureText(ov.label).width;
            const tx = Math.max(x1 + Math.round(8 * hRatio), widthPx - textW - Math.round(10 * hRatio));
            const ty = y - Math.round(5 * vRatio);
            ctx.fillStyle = "rgba(12, 15, 20, 0.72)";
            ctx.fillRect(tx - Math.round(3 * hRatio), ty - fontSize, textW + Math.round(6 * hRatio), fontSize + Math.round(3 * vRatio));
            ctx.fillStyle = color;
            ctx.fillText(ov.label, tx, ty);
          }
          ctx.restore();
        }
      }
    });
  }
}

class TradeOverlayPaneView implements IPrimitivePaneView {
  private _source: TradeOverlayPrimitive;

  constructor(source: TradeOverlayPrimitive) {
    this._source = source;
  }

  zOrder(): "bottom" | "normal" | "top" {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer | null {
    if (!this._source.chart || !this._source.series) return null;
    return new TradeOverlayRenderer(this._source.chart, this._source.series, this._source.items);
  }
}

export class TradeOverlayPrimitive implements ISeriesPrimitive<Time> {
  chart: IChartApi | null = null;
  series: ISeriesApi<SeriesType> | null = null;
  items: ResolvedOverlay[] = [];
  private _requestUpdate?: () => void;
  private _paneView: TradeOverlayPaneView;

  constructor(items: ResolvedOverlay[]) {
    this.items = items;
    this._paneView = new TradeOverlayPaneView(this);
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this._requestUpdate = undefined;
  }

  setItems(items: ResolvedOverlay[]): void {
    this.items = items;
    this._requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this._paneView];
  }
}
