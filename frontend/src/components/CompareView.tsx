"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  RotateCcw,
  Trophy,
} from "lucide-react";
import type { CompareItem } from "@/lib/api";

const SERIES_COLORS = [
  "#10b981", // emerald
  "#38bdf8", // sky
  "#f59e0b", // amber
  "#c084fc", // purple
  "#f43f5e", // rose
  "#a3e635", // lime
  "#fb923c", // orange
  "#2dd4bf", // teal
];

function parseTsToUnix(ts: string): number {
  const iso = ts.includes("T") ? ts : ts.replace(" ", "T");
  const ms = Date.parse(iso.endsWith("Z") ? iso : `${iso}Z`);
  if (!Number.isNaN(ms)) return Math.floor(ms / 1000);
  const fb = Date.parse(iso);
  return Number.isNaN(fb) ? 0 : Math.floor(fb / 1000);
}

type SortKey =
  | "total_return_pct"
  | "cagr_pct"
  | "sharpe_ratio"
  | "max_drawdown_pct"
  | "win_rate_pct"
  | "profit_factor"
  | "total_trades";

export function CompareView({
  items,
  onSelectStrategy,
}: {
  items: CompareItem[];
  onSelectStrategy: (id: string) => void;
}) {
  const [marketFilter, setMarketFilter] = useState<"all" | "futures" | "crypto">("all");
  const [chartMode, setChartMode] = useState<"return" | "drawdown">("return");
  const [sortKey, setSortKey] = useState<SortKey>("sharpe_ratio");
  const [sortDesc, setSortDesc] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [hoverInfo, setHoverInfo] = useState<{
    timeLabel: string;
    values: Array<{ id: string; name: string; color: string; val: number }>;
  } | null>(null);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  // Initialize selectedIds to all strategies with a successful run when items load
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size > 0) return prev;
      return new Set(
        items.filter((it) => it.latest_success_run).map((it) => it.strategy.id)
      );
    });
  }, [items]);

  // Assign stable color per strategy
  const colorMap = useMemo(() => {
    const map = new Map<string, string>();
    items.forEach((it, idx) => {
      map.set(it.strategy.id, SERIES_COLORS[idx % SERIES_COLORS.length]);
    });
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    return items
      .filter((it) => {
        if (marketFilter === "futures") return it.strategy.market_type === "futures";
        if (marketFilter === "crypto") return it.strategy.market_type === "crypto";
        return true;
      })
      .sort((a, b) => {
        const av = a.latest_success_run?.metrics?.[sortKey];
        const bv = b.latest_success_run?.metrics?.[sortKey];
        const an = av === undefined ? -Infinity : Number(av);
        const bn = bv === undefined ? -Infinity : Number(bv);
        // For drawdown (negative), "higher" (closer to 0) is better
        return sortDesc ? bn - an : an - bn;
      });
  }, [items, marketFilter, sortKey, sortDesc]);

  const activeItems = useMemo(
    () =>
      filteredItems.filter(
        (it) =>
          selectedIds.has(it.strategy.id) &&
          it.latest_success_run &&
          it.latest_success_run.equity_curve.length > 1
      ),
    [filteredItems, selectedIds]
  );

  // Leader summary across currently filtered items
  const leaders = useMemo(() => {
    const valid = filteredItems.filter((it) => it.latest_success_run);
    let bestRet: CompareItem | null = null;
    let bestSharpe: CompareItem | null = null;
    let bestDd: CompareItem | null = null;

    for (const it of valid) {
      const m = it.latest_success_run!.metrics;
      if (
        m.total_return_pct !== undefined &&
        (!bestRet || m.total_return_pct > (bestRet.latest_success_run!.metrics.total_return_pct ?? -Infinity))
      ) {
        bestRet = it;
      }
      if (
        m.sharpe_ratio !== undefined &&
        (!bestSharpe || m.sharpe_ratio > (bestSharpe.latest_success_run!.metrics.sharpe_ratio ?? -Infinity))
      ) {
        bestSharpe = it;
      }
      if (
        m.max_drawdown_pct !== undefined &&
        (!bestDd || m.max_drawdown_pct > (bestDd.latest_success_run!.metrics.max_drawdown_pct ?? -Infinity))
      ) {
        bestDd = it;
      }
    }
    return { bestRet, bestSharpe, bestDd };
  }, [filteredItems]);

  // Render TradingView Lightweight Charts v5 multi-series overlay
  useEffect(() => {
    const container = hostRef.current;
    if (!container || activeItems.length === 0) return;

    const chart = createChart(container, {
      width: container.clientWidth || 900,
      height: 330,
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
          color: "rgba(255, 255, 255, 0.16)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#1b2028",
        },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.06)",
        scaleMargins: { top: 0.1, bottom: 0.1 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.06)",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    chartRef.current = chart;

    const seriesMeta: Array<{
      id: string;
      name: string;
      color: string;
      api: ReturnType<IChartApi["addSeries"]>;
      labelByTime: Map<number, string>;
    }> = [];

    for (const it of activeItems) {
      const color = colorMap.get(it.strategy.id) || "#10b981";
      const run = it.latest_success_run!;
      const cap = Math.max(1, it.strategy.initial_capital);

      const line = chart.addSeries(LineSeries, {
        color,
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          formatter: (p: number) => `${p > 0 ? "+" : ""}${p.toFixed(Math.abs(p) < 10 ? 1 : 0)}%`,
        },
        lastValueVisible: true,
        priceLineVisible: false,
      });

      const labelByTime = new Map<number, string>();
      const data: Array<{ time: UTCTimestamp; value: number }> = [];
      let lastT = -1;

      if (chartMode === "return") {
        for (const pt of run.equity_curve) {
          let t = parseTsToUnix(pt.timestamp);
          if (t <= lastT) t = lastT + 1;
          lastT = t;
          const pct = ((pt.equity - cap) / cap) * 100;
          data.push({ time: t as UTCTimestamp, value: pct });
          labelByTime.set(t, pt.timestamp.slice(0, 16));
        }
      } else {
        for (const pt of run.drawdown_curve) {
          let t = parseTsToUnix(pt.timestamp);
          if (t <= lastT) t = lastT + 1;
          lastT = t;
          data.push({ time: t as UTCTimestamp, value: pt.drawdown_pct });
          labelByTime.set(t, pt.timestamp.slice(0, 16));
        }
      }

      line.setData(data);
      seriesMeta.push({
        id: it.strategy.id,
        name: it.strategy.name,
        color,
        api: line,
        labelByTime,
      });
    }

    // Add subtle 0% baseline line on first series
    if (seriesMeta.length > 0) {
      seriesMeta[0].api.createPriceLine({
        price: 0,
        color: "rgba(255, 255, 255, 0.16)",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: "",
      });
    }

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoverInfo(null);
        return;
      }
      const tNum = Number(param.time);
      let timeLabel = "";
      const values: Array<{ id: string; name: string; color: string; val: number }> = [];
      for (const sm of seriesMeta) {
        const sd = param.seriesData.get(sm.api) as { value?: number } | undefined;
        if (sd && typeof sd.value === "number") {
          if (!timeLabel) timeLabel = sm.labelByTime.get(tNum) || "";
          values.push({ id: sm.id, name: sm.name, color: sm.color, val: sd.value });
        }
      }
      if (values.length > 0) {
        setHoverInfo({
          timeLabel: timeLabel || new Date(tNum * 1000).toISOString().slice(0, 16).replace("T", " "),
          values,
        });
      } else {
        setHoverInfo(null);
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
  }, [activeItems, chartMode, colorMap]);

  const toggleStrategy = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDesc((v) => !v);
    else {
      setSortKey(key);
      setSortDesc(true);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown size={11} className="text-muted" />;
    return sortDesc ? (
      <ArrowDown size={11} className="text-emerald" />
    ) : (
      <ArrowUp size={11} className="text-emerald" />
    );
  };

  return (
    <div className="cmp-page">
      {/* Editorial Hero Header + Leader Summary Strip */}
      <section className="hub-hero">
        <div>
          <h1 className="editorial-title">多策略横向对比</h1>
          <p className="hub-subtitle">
            勾选任意策略在 TradingView 画布上叠加对比收益率与水下回撤，点击列头实时排行
          </p>
        </div>

        <div className="hub-summary mono">
          <div className="hub-sum-item">
            <span className="hub-sum-label">已勾选对比</span>
            <span className="hub-sum-value">
              {activeItems.length} / {filteredItems.length}
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">最高总收益</span>
            <span className="hub-sum-value text-emerald">
              {leaders.bestRet
                ? `${(leaders.bestRet.latest_success_run!.metrics.total_return_pct ?? 0) >= 0 ? "+" : ""}${(
                    leaders.bestRet.latest_success_run!.metrics.total_return_pct ?? 0
                  ).toFixed(1)}%`
                : "—"}
              {leaders.bestRet && (
                <span className="hub-sum-sub"> {leaders.bestRet.strategy.symbol}</span>
              )}
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">最高夏普</span>
            <span className="hub-sum-value">
              {leaders.bestSharpe
                ? (leaders.bestSharpe.latest_success_run!.metrics.sharpe_ratio ?? 0).toFixed(2)
                : "—"}
              {leaders.bestSharpe && (
                <span className="hub-sum-sub"> {leaders.bestSharpe.strategy.symbol}</span>
              )}
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">最小回撤</span>
            <span className="hub-sum-value text-crimson">
              {leaders.bestDd
                ? `${(leaders.bestDd.latest_success_run!.metrics.max_drawdown_pct ?? 0).toFixed(1)}%`
                : "—"}
              {leaders.bestDd && (
                <span className="hub-sum-sub"> {leaders.bestDd.strategy.symbol}</span>
              )}
            </span>
          </div>
        </div>
      </section>

      {/* Filter & Quick Selection Bar */}
      <section className="cmp-toolbar">
        <div className="hub-filter-pills">
          <button
            type="button"
            className={`hub-pill ${marketFilter === "all" ? "active" : ""}`}
            onClick={() => setMarketFilter("all")}
          >
            全部策略 ({items.length})
          </button>
          <button
            type="button"
            className={`hub-pill ${marketFilter === "futures" ? "active" : ""}`}
            onClick={() => setMarketFilter("futures")}
          >
            CME 期货 ({items.filter((i) => i.strategy.market_type === "futures").length})
          </button>
          <button
            type="button"
            className={`hub-pill ${marketFilter === "crypto" ? "active" : ""}`}
            onClick={() => setMarketFilter("crypto")}
          >
            加密货币 ({items.filter((i) => i.strategy.market_type === "crypto").length})
          </button>
        </div>

        <div className="cmp-quick-select">
          <button
            type="button"
            className="tv-toggle"
            onClick={() =>
              setSelectedIds(
                new Set(filteredItems.filter((i) => i.latest_success_run).map((i) => i.strategy.id))
              )
            }
          >
            全选
          </button>
          <button
            type="button"
            className="tv-toggle"
            onClick={() =>
              setSelectedIds(
                new Set(
                  filteredItems
                    .filter(
                      (i) => (i.latest_success_run?.metrics?.total_return_pct ?? -Infinity) > 0
                    )
                    .map((i) => i.strategy.id)
                )
              )
            }
          >
            仅选正收益
          </button>
          <button
            type="button"
            className="tv-toggle"
            onClick={() => setSelectedIds(new Set())}
          >
            清空
          </button>
        </div>
      </section>

      {/* Interactive TradingView Overlay Chart Card */}
      <section className="cmp-chart-card">
        <div className="cmp-chart-head">
          <div className="cmp-legend-chips">
            {filteredItems.map((it) => {
              const id = it.strategy.id;
              const checked = selectedIds.has(id);
              const hasRun = !!it.latest_success_run;
              const color = colorMap.get(id) || "#10b981";
              const ret = it.latest_success_run?.metrics?.total_return_pct;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={!hasRun}
                  className={`cmp-series-chip ${checked && hasRun ? "active" : ""}`}
                  onClick={() => toggleStrategy(id)}
                  style={
                    checked && hasRun
                      ? { borderColor: color, background: `${color}18` }
                      : undefined
                  }
                >
                  <span
                    className="cmp-dot"
                    style={{ background: checked && hasRun ? color : "#475569" }}
                  />
                  <span>{it.strategy.name}</span>
                  {ret !== undefined && (
                    <span
                      className={`mono ${ret >= 0 ? "text-emerald" : "text-crimson"}`}
                      style={{ fontSize: 11, fontWeight: 600 }}
                    >
                      {ret >= 0 ? "+" : ""}
                      {ret.toFixed(1)}%
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="tv-controls">
            <div className="tv-unit-seg">
              <button
                type="button"
                className={chartMode === "return" ? "active" : ""}
                onClick={() => setChartMode("return")}
              >
                累计收益 %
              </button>
              <button
                type="button"
                className={chartMode === "drawdown" ? "active" : ""}
                onClick={() => setChartMode("drawdown")}
              >
                水下回撤 %
              </button>
            </div>
            <button
              type="button"
              className="tv-toggle"
              onClick={() => chartRef.current?.timeScale().fitContent()}
              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              <RotateCcw size={11} /> 全览
            </button>
          </div>
        </div>

        {/* Live Crosshair Readout Strip */}
        <div className="cmp-hud mono">
          {hoverInfo ? (
            <>
              <span className="text-muted">{hoverInfo.timeLabel}</span>
              {hoverInfo.values.map((v) => (
                <span key={v.id} className="cmp-hud-item">
                  <i className="cmp-dot" style={{ background: v.color }} />
                  <span>{v.name}</span>
                  <strong style={{ color: v.color }}>
                    {v.val > 0 ? "+" : ""}
                    {v.val.toFixed(2)}%
                  </strong>
                </span>
              ))}
            </>
          ) : (
            <span className="text-muted">
              悬停图表查看各策略同期精确数值 · 滚轮缩放 · 拖拽平移 · 双击重置全览
            </span>
          )}
        </div>

        {activeItems.length === 0 ? (
          <div className="chart-empty" style={{ margin: "12px 0" }}>
            请勾选至少一个已完成回测的策略以展示叠加对比曲线
          </div>
        ) : (
          <div
            ref={hostRef}
            className="tv-canvas-wrap"
            onDoubleClick={() => chartRef.current?.timeScale().fitContent()}
          />
        )}
      </section>

      {/* Sortable Institutional Leaderboard Matrix */}
      <section className="cmp-table-card">
        <div className="data-table-wrap">
          <table className="data-table cmp-table">
            <thead>
              <tr>
                <th style={{ width: 42 }}>对比</th>
                <th>策略名称</th>
                <th>标的 / 周期</th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("total_return_pct")}>
                    总收益率 {renderSortIcon("total_return_pct")}
                  </button>
                </th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("cagr_pct")}>
                    年化 CAGR {renderSortIcon("cagr_pct")}
                  </button>
                </th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("sharpe_ratio")}>
                    Sharpe {renderSortIcon("sharpe_ratio")}
                  </button>
                </th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("max_drawdown_pct")}>
                    最大回撤 {renderSortIcon("max_drawdown_pct")}
                  </button>
                </th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("win_rate_pct")}>
                    胜率 {renderSortIcon("win_rate_pct")}
                  </button>
                </th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("profit_factor")}>
                    PF {renderSortIcon("profit_factor")}
                  </button>
                </th>
                <th>
                  <button type="button" className="cmp-th-btn" onClick={() => handleSort("total_trades")}>
                    成交 {renderSortIcon("total_trades")}
                  </button>
                </th>
                <th style={{ width: 92 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map(({ strategy, latest_success_run }) => {
                const m = latest_success_run?.metrics;
                const ret = m?.total_return_pct;
                const checked = selectedIds.has(strategy.id);
                const color = colorMap.get(strategy.id) || "#10b981";
                const splitMode = m?.split_mode || "is";
                const isBestRet = leaders.bestRet?.strategy.id === strategy.id;
                const isBestSharpe = leaders.bestSharpe?.strategy.id === strategy.id;

                return (
                  <tr
                    key={strategy.id}
                    className={checked ? "cmp-row-selected" : ""}
                    onClick={() => latest_success_run && toggleStrategy(strategy.id)}
                    style={{ cursor: latest_success_run ? "pointer" : "default" }}
                  >
                    <td>
                      <span
                        className={`cmp-checkbox ${checked ? "checked" : ""}`}
                        style={checked ? { background: color, borderColor: color } : undefined}
                      >
                        {checked && <Check size={11} color="#04150e" strokeWidth={3} />}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="cmp-dot" style={{ background: color }} />
                        <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                          {strategy.name}
                        </span>
                        {latest_success_run && (
                          <span className={`oos-mode-pill ${splitMode} mono`}>
                            v{latest_success_run.version} · {splitMode.toUpperCase()}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          strategy.market_type === "futures" ? "badge-futures" : "badge-crypto"
                        } mono`}
                      >
                        {strategy.symbol}
                      </span>{" "}
                      <span className="mono text-muted">{strategy.timeframe}</span>
                    </td>
                    <td
                      className={`mono ${
                        ret === undefined ? "text-muted" : ret >= 0 ? "text-emerald" : "text-crimson"
                      }`}
                      style={{ fontWeight: 700 }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        {ret === undefined ? "—" : `${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%`}
                        {isBestRet && <Trophy size={11} className="text-amber" />}
                      </span>
                    </td>
                    <td className="mono">
                      {m?.cagr_pct === undefined ? "—" : `${m.cagr_pct >= 0 ? "+" : ""}${m.cagr_pct.toFixed(1)}%`}
                    </td>
                    <td className="mono" style={{ fontWeight: isBestSharpe ? 700 : 500 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        {m?.sharpe_ratio === undefined ? "—" : m.sharpe_ratio.toFixed(2)}
                        {isBestSharpe && <Trophy size={11} className="text-amber" />}
                      </span>
                    </td>
                    <td className="mono text-crimson">
                      {m?.max_drawdown_pct === undefined ? "—" : `${m.max_drawdown_pct.toFixed(2)}%`}
                    </td>
                    <td className="mono">
                      {m?.win_rate_pct === undefined ? "—" : `${m.win_rate_pct.toFixed(1)}%`}
                    </td>
                    <td className="mono">
                      {m?.profit_factor === undefined ? "—" : m.profit_factor.toFixed(2)}
                    </td>
                    <td className="mono text-muted">{m?.total_trades ?? "—"}</td>
                    <td>
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ padding: "4px 9px", fontSize: 11.5 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectStrategy(strategy.id);
                        }}
                      >
                        打开 <ArrowUpRight size={12} />
                      </button>
                    </td>
                  </tr>
                );
              })}

              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={11} style={{ textAlign: "center", padding: 36, color: "var(--text-muted)" }}>
                    当前筛选下暂无策略
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
