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
import { api, type CompareItem, type PropSimResponse } from "@/lib/api";

const SERIES_COLORS = [
  "#FF6B2C", // signal orange (rank 1)
  "#2DD4BF", // openmarket teal (rank 2)
  "#60A5FA", // sky blue (rank 3)
  "#8A94A6", // muted graphite 1
  "#737D8E", // muted graphite 2
  "#606A7A", // muted graphite 3
  "#9BA4B4", // muted silver
  "#565F6E", // muted slate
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

  // First-Hitting-Time Prop Firm Dual-Barrier Monte Carlo Simulator state
  const [propAccount, setPropAccount] = useState(50000);
  const [propTarget, setPropTarget] = useState(3000);
  const [propMaxDd, setPropMaxDd] = useState(2000);
  const [propDdType, setPropDdType] = useState<"trailing" | "static">("trailing");
  const [propMaxDays, setPropMaxDays] = useState(20);
  const [propScale, setPropScale] = useState(1.0);
  const [propRunning, setPropRunning] = useState(false);
  const [propError, setPropError] = useState<string | null>(null);
  const [propResult, setPropResult] = useState<PropSimResponse | null>(null);

  const handleRunPropSim = async () => {
    const ids = activeItems.map((it) => it.strategy.id);
    if (ids.length === 0) {
      setPropError("请先在上方勾选至少 1 个已完成回测的策略");
      return;
    }
    setPropRunning(true);
    setPropError(null);
    try {
      const scales: Record<string, number> = {};
      for (const id of ids) scales[id] = propScale;
      const res = await api.simulatePropChallenge({
        strategy_ids: ids,
        scales,
        account_size: propAccount,
        profit_target: propTarget,
        max_drawdown: propMaxDd,
        drawdown_type: propDdType,
        lock_trailing_at_initial: true,
        max_days: propMaxDays,
        n_sims: 10000,
      });
      setPropResult(res);
    } catch (err) {
      setPropError(err instanceof Error ? err.message : "蒙特卡洛仿真失败");
    } finally {
      setPropRunning(false);
    }
  };

  // Initialize selectedIds to top 3 strategies with a successful run when items load
  const autoSimDoneRef = useRef(false);
  useEffect(() => {
    const valid = items
      .filter((it) => it.latest_success_run)
      .sort(
        (a, b) =>
          (b.latest_success_run?.metrics?.sharpe_ratio ?? -999) -
          (a.latest_success_run?.metrics?.sharpe_ratio ?? -999)
      );
    if (valid.length === 0) return;

    setSelectedIds((prev) => {
      if (prev.size > 0) return prev;
      return new Set(valid.slice(0, 3).map((it) => it.strategy.id));
    });

    if (!autoSimDoneRef.current) {
      autoSimDoneRef.current = true;
      const topIds = valid.slice(0, 3).map((it) => it.strategy.id);
      const scales: Record<string, number> = {};
      for (const id of topIds) scales[id] = propScale;
      setPropRunning(true);
      api
        .simulatePropChallenge({
          strategy_ids: topIds,
          scales,
          account_size: propAccount,
          profit_target: propTarget,
          max_drawdown: propMaxDd,
          drawdown_type: propDdType,
          lock_trailing_at_initial: true,
          max_days: propMaxDays,
          n_sims: 2500,
        })
        .then((res) => setPropResult(res))
        .catch(() => {})
        .finally(() => setPropRunning(false));
    }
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
        background: { type: ColorType.Solid, color: "#0D0F12" },
        textColor: "#87909B",
        fontFamily: "JetBrains Mono, ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: "rgba(255, 255, 255, 0.04)", style: LineStyle.Dashed },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "rgba(255, 255, 255, 0.22)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#202327",
        },
        horzLine: {
          color: "rgba(255, 255, 255, 0.16)",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#202327",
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

    activeItems.forEach((it, idx) => {
      const color = colorMap.get(it.strategy.id) || "#2DD4BF";
      const run = it.latest_success_run!;
      const cap = Math.max(1, it.strategy.initial_capital);

      const line = chart.addSeries(LineSeries, {
        color,
        lineWidth: idx < 3 ? 2 : 1,
        priceFormat: {
          type: "custom",
          formatter: (p: number) => `${p > 0 ? "+" : ""}${p.toFixed(Math.abs(p) < 10 ? 1 : 0)}%`,
        },
        lastValueVisible: idx === 0,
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
    });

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
    <div className="prop-lab-page">
      {/* Sticky Selection & Market Filter Bar (stays visible while scrolling!) */}
      <div className="prop-sticky-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="desk-seg">
            <button type="button" className={`desk-seg-btn ${marketFilter === "all" ? "active" : ""}`} onClick={() => setMarketFilter("all")}>
              全部 <span className="mono text-muted">{items.length}</span>
            </button>
            <button type="button" className={`desk-seg-btn ${marketFilter === "futures" ? "active" : ""}`} onClick={() => setMarketFilter("futures")}>
              CME 期货
            </button>
            <button type="button" className={`desk-seg-btn ${marketFilter === "crypto" ? "active" : ""}`} onClick={() => setMarketFilter("crypto")}>
              加密货币
            </button>
          </div>
          <span className="mono text-muted" style={{ fontSize: 11.5 }}>
            已选 <strong className="text-emerald">{activeItems.length}</strong> / {filteredItems.length}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="btn-ghost"
            style={{ padding: "4px 8px", fontSize: 11.5 }}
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
            className="btn-ghost"
            style={{ padding: "4px 8px", fontSize: 11.5 }}
            onClick={() =>
              setSelectedIds(
                new Set(
                  filteredItems
                    .filter((i) => (i.latest_success_run?.metrics?.total_return_pct ?? -Infinity) > 0)
                    .map((i) => i.strategy.id)
                )
              )
            }
          >
            仅正收益
          </button>
          <button
            type="button"
            className="btn-ghost"
            style={{ padding: "4px 8px", fontSize: 11.5 }}
            onClick={() => setSelectedIds(new Set())}
          >
            清空
          </button>
        </div>
      </div>

      {/* Above-the-Fold 2-Column Split: Left = Overlay Equity Chart, Right = Prop Dual-Barrier Monte Carlo */}
      <div className="prop-split-hero">
        {/* Left: Interactive TradingView Overlay Chart */}
        <section className="prop-surface">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
            <div className="cmp-legend-chips">
              {filteredItems.map((it) => {
                const id = it.strategy.id;
                const checked = selectedIds.has(id);
                const hasRun = !!it.latest_success_run;
                const color = colorMap.get(id) || "#2DD4BF";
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
                        ? { borderColor: `${color}80`, background: `${color}14` }
                        : undefined
                    }
                  >
                    <span className="cmp-dot" style={{ background: checked && hasRun ? color : "#475569" }} />
                    <span>{it.strategy.name.replace(/^Matteo\s+/i, "")}</span>
                    {ret !== undefined && (
                      <span className={`mono ${ret >= 0 ? "text-emerald" : "text-crimson"}`} style={{ fontSize: 11.5, fontWeight: 500 }}>
                        {ret >= 0 ? "+" : ""}{ret.toFixed(1)}%
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="tv-controls" style={{ flexShrink: 0 }}>
              <div className="tv-unit-seg">
                <button type="button" className={chartMode === "return" ? "active" : ""} onClick={() => setChartMode("return")}>
                  累计收益 %
                </button>
                <button type="button" className={chartMode === "drawdown" ? "active" : ""} onClick={() => setChartMode("drawdown")}>
                  水下回撤 %
                </button>
              </div>
              <button
                type="button"
                className="tv-toggle"
                title="双击图表或点击重置全览"
                onClick={() => chartRef.current?.timeScale().fitContent()}
                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <RotateCcw size={11} /> 全览
              </button>
            </div>
          </div>

          {hoverInfo && (
            <div className="cmp-hud mono">
              <span className="text-muted">{hoverInfo.timeLabel}</span>
              {hoverInfo.values.map((v) => (
                <span key={v.id} className="cmp-hud-item">
                  <i className="cmp-dot" style={{ background: v.color }} />
                  <span>{v.name.replace(/^Matteo\s+/i, "")}</span>
                  <strong style={{ color: v.color }}>
                    {v.val > 0 ? "+" : ""}{v.val.toFixed(2)}%
                  </strong>
                </span>
              ))}
            </div>
          )}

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

        {/* Right: First-Hitting-Time Prop Firm Dual-Barrier Monte Carlo (Always Above the Fold!) */}
        <section className="prop-surface">
          <div>
            <div className="mono text-muted" style={{ fontSize: 11, letterSpacing: "0.05em" }}>
              FIRST-HITTING-TIME · DUAL-BARRIER MONTE CARLO
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 2 }}>
              <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 600 }}>
                Prop 考核双屏障仿真（{activeItems.length} 策略联合）
              </h3>
            </div>
          </div>

          <div className="prop-mc-inputs mono">
            <label className="prop-mc-field">
              <span>账户规模 ($)</span>
              <input type="number" className="ef-input" style={{ padding: "5px 7px", fontSize: 12 }} value={propAccount} onChange={(e) => setPropAccount(Number(e.target.value) || 50000)} />
            </label>
            <label className="prop-mc-field">
              <span>盈利目标 ($)</span>
              <input type="number" className="ef-input" style={{ padding: "5px 7px", fontSize: 12 }} value={propTarget} onChange={(e) => setPropTarget(Number(e.target.value) || 3000)} />
            </label>
            <label className="prop-mc-field">
              <span>最大回撤 ($)</span>
              <input type="number" className="ef-input" style={{ padding: "5px 7px", fontSize: 12 }} value={propMaxDd} onChange={(e) => setPropMaxDd(Number(e.target.value) || 2000)} />
            </label>
            <label className="prop-mc-field">
              <span>回撤规则</span>
              <select className="ef-input" style={{ padding: "5px 7px", fontSize: 12 }} value={propDdType} onChange={(e) => setPropDdType(e.target.value as "trailing" | "static")}>
                <option value="trailing">追踪 (Trailing)</option>
                <option value="static">静态 (Static)</option>
              </select>
            </label>
            <label className="prop-mc-field">
              <span>考核天数</span>
              <input type="number" className="ef-input" style={{ padding: "5px 7px", fontSize: 12 }} value={propMaxDays} onChange={(e) => setPropMaxDays(Number(e.target.value) || 20)} />
            </label>
            <label className="prop-mc-field">
              <span>统一仓位倍</span>
              <input type="number" step="0.1" className="ef-input" style={{ padding: "5px 7px", fontSize: 12 }} value={propScale} onChange={(e) => setPropScale(Number(e.target.value) || 1)} />
            </label>
          </div>

          <button
            type="button"
            className="btn-primary"
            style={{ width: "100%", justifyContent: "center", padding: "8px 12px", fontSize: 12.5 }}
            disabled={propRunning || activeItems.length === 0}
            onClick={() => void handleRunPropSim()}
          >
            {propRunning ? "正在运行 10,000 次蒙特卡洛路径..." : `运行 10,000 次双屏障仿真 (${activeItems.length} 策略)`}
          </button>

          {propError && <div className="error-banner mono">{propError}</div>}

          {propResult ? (
            <div className="mono" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="prop-mc-grid">
                <div className="prop-mc-tile">
                  <div className="text-muted" style={{ fontSize: 11 }}>单次通关率</div>
                  <strong style={{ fontSize: 20, color: propResult.single_pass_rate_pct >= 45 ? "var(--emerald)" : "var(--amber)" }}>
                    {propResult.single_pass_rate_pct.toFixed(1)}%
                  </strong>
                  <div className="text-muted" style={{ fontSize: 11 }}>
                    2次 {propResult.pass_within_2_pct.toFixed(0)}% · 4次 {propResult.pass_within_4_pct.toFixed(1)}%
                  </div>
                </div>
                <div className="prop-mc-tile">
                  <div className="text-muted" style={{ fontSize: 11 }}>爆仓率 / 通关天数</div>
                  <strong style={{ fontSize: 18, color: "var(--crimson)" }}>
                    {propResult.bust_rate_pct.toFixed(1)}%
                  </strong>
                  <div className="text-muted" style={{ fontSize: 11 }}>
                    均 {propResult.avg_days_to_pass} 天过关 · 超时 {propResult.timeout_rate_pct.toFixed(1)}%
                  </div>
                </div>
                <div className="prop-mc-tile">
                  <div className="text-muted" style={{ fontSize: 11 }}>MC 停机红线 (P75 / P95)</div>
                  <strong style={{ fontSize: 14, color: "var(--amber)" }}>
                    ${propResult.mc_drawdown_p75.toLocaleString()}
                  </strong>
                  <div className="text-muted" style={{ fontSize: 11 }}>
                    P95: ${propResult.mc_drawdown_p95.toLocaleString()}
                  </div>
                </div>
                <div className="prop-mc-tile">
                  <div className="text-muted" style={{ fontSize: 11 }}>联合最差单日</div>
                  <strong style={{ fontSize: 14, color: "var(--crimson)" }}>
                    ${propResult.worst_joint_day.pnl.toLocaleString()}
                  </strong>
                  <div className="text-muted" style={{ fontSize: 11 }}>
                    {propResult.worst_joint_day.date} · 均日 ${propResult.portfolio_daily_mean}
                  </div>
                </div>
              </div>

              {propResult.strategies.length > 1 && (
                <div className="text-muted" style={{ fontSize: 11, lineHeight: 1.5, background: "var(--bg-elevated)", padding: "8px 10px", borderRadius: 7 }}>
                  <div>跨策略日收益相关性矩阵（{propResult.hist_days} 交易日）：</div>
                  {propResult.correlation_matrix.map((row, i) => (
                    <div key={i}>
                      [{i + 1}] {propResult.strategies[i].slice(0, 18)}: ({row.map((v) => v.toFixed(2)).join(", ")})
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="text-muted mono" style={{ fontSize: 11.5, padding: "14px 10px", background: "var(--bg-elevated)", borderRadius: 8, lineHeight: 1.6 }}>
              勾选左侧任意 1~N 个策略（推荐 <strong style={{ color: "var(--text-primary)" }}>#01F + #03 + #04B</strong>），点击上方按钮即可在真实同步日收益上运行 10,000 次追踪回撤双屏障仿真。
            </div>
          )}
        </section>
      </div>

      {/* Sortable Institutional Leaderboard Matrix */}
      <section className="desk-table-wrap">
        <div className="data-table-wrap">
          <table className="desk-table">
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
                      <button
                        type="button"
                        className={`patch-sw ${checked ? "on" : ""}`}
                        style={checked ? { borderColor: `${color}99` } : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (latest_success_run) toggleStrategy(strategy.id);
                        }}
                        aria-label={`选择 ${strategy.name}`}
                      >
                        <span
                          className="patch-knob"
                          style={
                            checked
                              ? { background: color, boxShadow: `0 0 8px ${color}aa` }
                              : undefined
                          }
                        />
                      </button>
                    </td>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontWeight: 500, color: "var(--text-primary)" }}>
                          {strategy.name}
                        </span>
                        {latest_success_run && (
                          <span className="desk-pill mono">
                            v{latest_success_run.version} · {splitMode.toUpperCase()}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="mono text-muted">
                      <span style={{ color: "var(--text-secondary)" }}>{strategy.symbol}</span>{" "}
                      <span>{strategy.timeframe}</span>
                    </td>
                    <td
                      className={`mono ${
                        ret === undefined ? "text-muted" : ret >= 0 ? "text-emerald" : "text-crimson"
                      }`}
                      style={{ fontWeight: isBestRet ? 600 : 500 }}
                    >
                      {ret === undefined ? "—" : `${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%`}
                    </td>
                    <td className="mono">
                      {m?.cagr_pct === undefined ? "—" : `${m.cagr_pct >= 0 ? "+" : ""}${m.cagr_pct.toFixed(1)}%`}
                    </td>
                    <td className="mono" style={{ fontWeight: isBestSharpe ? 600 : 400 }}>
                      {m?.sharpe_ratio === undefined ? "—" : m.sharpe_ratio.toFixed(2)}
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
