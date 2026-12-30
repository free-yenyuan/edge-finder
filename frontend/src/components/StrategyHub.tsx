"use client";

import React, { useEffect, useMemo, useState } from "react";
import { BarChart3, Plus } from "lucide-react";
import { api, type DatasetInfo, type PropSimResponse, type Strategy } from "@/lib/api";

const SERIES_COLORS = ["#34D399", "#60A5FA", "#E5A95C", "#A78BFA"];

const PROP_PRESETS = [
  {
    id: "topstep50k",
    label: "Topstep 50K",
    account_size: 50000,
    profit_target: 3000,
    max_drawdown: 2000,
    drawdown_type: "trailing" as const,
    max_days: 60,
    defaultRiskUsd: 250,
  },
  {
    id: "topstep150k",
    label: "Topstep 150K",
    account_size: 150000,
    profit_target: 9000,
    max_drawdown: 4500,
    drawdown_type: "trailing" as const,
    max_days: 60,
    defaultRiskUsd: 500,
  },
  {
    id: "apex50k",
    label: "Apex 50K",
    account_size: 50000,
    profit_target: 3000,
    max_drawdown: 2500,
    drawdown_type: "trailing" as const,
    max_days: 60,
    defaultRiskUsd: 300,
  },
];

function smoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

function MicroSparkline({ points, active }: { points?: number[]; active: boolean }) {
  const pts = points && points.length >= 2 ? points : [0, 0.2, 0.1, 0.4, 0.6];
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = Math.max(1e-6, max - min);
  const d = pts
    .map((p, i) => {
      const x = (i / Math.max(1, pts.length - 1)) * 56;
      const y = 18 - ((p - min) / span) * 14;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg width="56" height="20" viewBox="0 0 56 20" aria-hidden="true">
      <polyline
        fill="none"
        stroke={active ? "var(--op-emerald)" : "var(--op-ink-muted)"}
        strokeWidth="1.4"
        points={d}
      />
    </svg>
  );
}

function LiveEquityOverlayChart({
  selected,
  rangeWindow,
  onChangeRange,
}: {
  selected: Strategy[];
  rangeWindow: "3M" | "6M" | "1Y" | "ALL";
  onChangeRange: (r: "3M" | "6M" | "1Y" | "ALL") => void;
}) {
  const targetLen = 48;

  const { individualSeries, compositeCurve, drawdownCurve, finalCompositePct } = useMemo(() => {
    const sliceRatio = rangeWindow === "3M" ? 0.25 : rangeWindow === "6M" ? 0.5 : rangeWindow === "1Y" ? 0.75 : 1;
    const indiv = selected.slice(0, 4).map((s, idx) => {
      const raw = s.latest_run?.sparkline;
      const retPct = s.latest_run?.metrics?.total_return_pct ?? 0;
      let norm: number[];
      if (raw && raw.length >= 2) {
        const startIdx = Math.max(0, Math.floor(raw.length * (1 - sliceRatio)));
        const sub = raw.slice(startIdx);
        const base = sub[0] || 1;
        norm = sub.map((v) => ((v - base) / Math.abs(base)) * 100);
      } else {
        norm = [0, retPct * sliceRatio];
      }
      const resampled = Array.from({ length: targetLen }, (_, i) => {
        const pos = (i / (targetLen - 1)) * (norm.length - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(norm.length - 1, lo + 1);
        const frac = pos - lo;
        return norm[lo] * (1 - frac) + norm[hi] * frac;
      });
      return {
        id: s.id,
        label: `${s.symbol} ${s.timeframe}`,
        color: SERIES_COLORS[idx % SERIES_COLORS.length],
        values: resampled,
      };
    });

    const comp = Array.from({ length: targetLen }, (_, i) => {
      if (indiv.length === 0) return 0;
      return indiv.reduce((acc, ser) => acc + ser.values[i], 0) / indiv.length;
    });

    let peak = comp[0] ?? 0;
    const dd = comp.map((v) => {
      if (v > peak) peak = v;
      return v - peak;
    });

    return {
      individualSeries: indiv,
      compositeCurve: comp,
      drawdownCurve: dd,
      finalCompositePct: comp[comp.length - 1] ?? 0,
    };
  }, [selected, rangeWindow]);

  const W = 640;
  const H = 228;
  const padL = 8;
  const padR = 54;
  const padT = 16;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = [0, ...compositeCurve, ...drawdownCurve, ...individualSeries.flatMap((s) => s.values)];
  const minY = Math.min(...allVals);
  const maxY = Math.max(...allVals);
  const span = Math.max(8, maxY - minY);
  const yMin = minY - span * 0.08;
  const yMax = maxY + span * 0.1;

  const xOf = (i: number) => padL + (i / Math.max(1, targetLen - 1)) * plotW;
  const yOf = (v: number) => padT + ((yMax - v) / (yMax - yMin || 1)) * plotH;
  const yZero = yOf(0);

  const compPts = compositeCurve.map((v, i) => ({ x: xOf(i), y: yOf(v) }));
  const compPath = smoothPath(compPts);
  const areaPath =
    compPts.length >= 2
      ? `${compPath} L${compPts[compPts.length - 1].x.toFixed(1)},${yZero.toFixed(1)} L${compPts[0].x.toFixed(1)},${yZero.toFixed(1)} Z`
      : "";

  const ddPts = drawdownCurve.map((v, i) => ({ x: xOf(i), y: yOf(v) }));
  const ddArea =
    ddPts.length >= 2
      ? `M${ddPts[0].x.toFixed(1)},${yZero.toFixed(1)} ${ddPts.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} L${ddPts[ddPts.length - 1].x.toFixed(1)},${yZero.toFixed(1)} Z`
      : "";

  const ticks = [yMin + (yMax - yMin) * 0.15, 0, yMax * 0.5, yMax * 0.9];

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span className="op-mono" style={{ fontSize: 12, color: "var(--op-ink-secondary)" }}>
            组合累计净值与水下回撤
          </span>
          <span className="op-mono" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--op-ink-primary)" }}>
            <span style={{ width: 10, height: 2, background: "#34D399", display: "inline-block" }} /> 组合净值
          </span>
          {individualSeries.slice(0, 3).map((s) => (
            <span key={s.id} className="op-mono" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--op-ink-muted)" }}>
              <span style={{ width: 8, height: 1.5, background: s.color, opacity: 0.7, display: "inline-block" }} /> {s.label}
            </span>
          ))}
        </div>

        <div className="op-pill-group">
          {(["3M", "6M", "1Y", "ALL"] as const).map((rw) => (
            <button
              key={rw}
              type="button"
              className={`op-pill op-mono ${rangeWindow === rw ? "active" : ""}`}
              onClick={() => onChangeRange(rw)}
            >
              {rw === "3M" ? "3月" : rw === "6M" ? "6月" : rw === "1Y" ? "1年" : "全部"}
            </button>
          ))}
        </div>
      </div>

      {selected.length === 0 ? (
        <div style={{ height: H, display: "grid", placeItems: "center", color: "var(--op-ink-muted)", fontSize: 12 }}>
          请在下方策略注册库勾选至少 1 个策略以叠加净值曲线
        </div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: H, display: "block" }}>
          <defs>
            <linearGradient id="opCompFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34D399" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#34D399" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {ticks.map((tv, idx) => {
            const y = yOf(tv);
            return (
              <g key={idx}>
                <line
                  x1={padL}
                  x2={padL + plotW}
                  y1={y}
                  y2={y}
                  stroke={tv === 0 ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.05)"}
                  strokeDasharray={tv === 0 ? undefined : "3 4"}
                />
                <text
                  x={padL + plotW + 6}
                  y={y + 3.5}
                  fill="#5C6370"
                  fontSize="11"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {tv >= 0 ? `+${tv.toFixed(0)}%` : `${tv.toFixed(0)}%`}
                </text>
              </g>
            );
          })}

          {ddArea && <path d={ddArea} fill="rgba(225, 91, 100, 0.14)" />}
          {areaPath && <path d={areaPath} fill="url(#opCompFill)" />}

          {individualSeries.map((ser) => (
            <path
              key={ser.id}
              d={smoothPath(ser.values.map((v, i) => ({ x: xOf(i), y: yOf(v) })))}
              fill="none"
              stroke={ser.color}
              strokeOpacity="0.45"
              strokeWidth="1.2"
            />
          ))}

          {compPath && (
            <path d={compPath} fill="none" stroke="#34D399" strokeWidth="2" strokeLinecap="round" />
          )}

          {compPts.length > 0 && (
            <g>
              <circle
                cx={compPts[compPts.length - 1].x}
                cy={compPts[compPts.length - 1].y}
                r="3.2"
                fill="#34D399"
              />
              <rect
                x={Math.max(padL, compPts[compPts.length - 1].x - 58)}
                y={Math.max(2, compPts[compPts.length - 1].y - 24)}
                width="56"
                height="18"
                rx="3"
                fill="rgba(52, 211, 153, 0.14)"
                stroke="rgba(52, 211, 153, 0.45)"
                strokeWidth="0.8"
              />
              <text
                x={Math.max(padL, compPts[compPts.length - 1].x - 58) + 28}
                y={Math.max(2, compPts[compPts.length - 1].y - 24) + 12.5}
                textAnchor="middle"
                fill="#34D399"
                fontSize="10.5"
                fontFamily="JetBrains Mono, monospace"
                fontWeight="600"
              >
                {finalCompositePct >= 0 ? `+${finalCompositePct.toFixed(1)}%` : `${finalCompositePct.toFixed(1)}%`}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

export function StrategyHub({
  strategies,
  datasets,
  onSelectStrategy,
  onNewStrategy,
  onOpenCompare,
}: {
  strategies: Strategy[];
  datasets: DatasetInfo[];
  onSelectStrategy: (id: string) => void;
  onNewStrategy: () => void;
  onOpenCompare: () => void;
}) {
  const [instrumentFilter, setInstrumentFilter] = useState<string>("ALL");
  const [stageFilter, setStageFilter] = useState<"ALL" | "FULL" | "OOS" | "IS">("ALL");
  const [rangeWindow, setRangeWindow] = useState<"3M" | "6M" | "1Y" | "ALL">("1Y");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [propPresetId, setPropPresetId] = useState<string>("topstep50k");
  const [riskUsd, setRiskUsd] = useState<number>(250);
  const [propSim, setPropSim] = useState<PropSimResponse | null>(null);
  const [simLoading, setSimLoading] = useState(false);

  const instruments = useMemo(() => {
    const syms = Array.from(new Set(strategies.map((s) => s.symbol.toUpperCase()))).slice(0, 5);
    return ["ALL", ...syms];
  }, [strategies]);

  const filtered = useMemo(() => {
    return strategies
      .filter((s) => {
        if (instrumentFilter !== "ALL" && s.symbol.toUpperCase() !== instrumentFilter) return false;
        const st = (s.latest_run?.metrics?.split_mode || "is").toUpperCase();
        if (stageFilter !== "ALL" && st !== stageFilter) return false;
        return true;
      })
      .sort(
        (a, b) =>
          (b.latest_run?.metrics?.sharpe_ratio ?? -99) -
          (a.latest_run?.metrics?.sharpe_ratio ?? -99)
      );
  }, [strategies, instrumentFilter, stageFilter]);

  useEffect(() => {
    if (strategies.length === 0) return;
    setSelectedIds((prev) => {
      const valid = prev.filter((id) => strategies.some((s) => s.id === id));
      if (valid.length > 0) return valid;
      const ranked = [...strategies].sort(
        (a, b) =>
          (b.latest_run?.metrics?.sharpe_ratio ?? -99) -
          (a.latest_run?.metrics?.sharpe_ratio ?? -99)
      );
      return ranked.slice(0, Math.min(3, ranked.length)).map((s) => s.id);
    });
  }, [strategies]);

  const selectedStrategies = useMemo(
    () => strategies.filter((s) => selectedIds.includes(s.id)),
    [strategies, selectedIds]
  );

  const telemetry = useMemo(() => {
    const runs = selectedStrategies
      .map((s) => s.latest_run?.metrics)
      .filter((m): m is NonNullable<typeof m> => Boolean(m));
    if (runs.length === 0) {
      return { count: 0, pf: 0, payoff: 0, winRate: 0, sharpe: 0, maxDd: 0 };
    }
    const avg = (fn: (m: (typeof runs)[number]) => number) =>
      runs.reduce((acc, m) => acc + fn(m), 0) / runs.length;
    return {
      count: runs.length,
      pf: avg((m) => m.profit_factor ?? 0),
      payoff: avg((m) => (Math.abs(m.avg_loss ?? 0) > 1e-6 ? Math.abs((m.avg_win ?? 0) / (m.avg_loss ?? 1)) : 0)),
      winRate: avg((m) => m.win_rate_pct ?? 0),
      sharpe: avg((m) => m.sharpe_ratio ?? 0),
      maxDd: Math.min(...runs.map((m) => m.max_drawdown_pct ?? 0)),
    };
  }, [selectedStrategies]);

  const preset = PROP_PRESETS.find((p) => p.id === propPresetId) || PROP_PRESETS[0];

  useEffect(() => {
    if (selectedIds.length === 0) {
      setPropSim(null);
      return;
    }
    let cancelled = false;
    setSimLoading(true);
    const scaleFactor = Number(Math.max(0.2, riskUsd / preset.defaultRiskUsd).toFixed(2));
    const scales: Record<string, number> = {};
    for (const id of selectedIds) scales[id] = scaleFactor;
    const timer = setTimeout(() => {
      api
        .simulatePropChallenge({
          strategy_ids: selectedIds,
          scales,
          account_size: preset.account_size,
          profit_target: preset.profit_target,
          max_drawdown: preset.max_drawdown,
          drawdown_type: preset.drawdown_type,
          max_days: preset.max_days,
          n_sims: 2000,
        })
        .then((res) => {
          if (!cancelled) setPropSim(res);
        })
        .catch(() => {
          if (!cancelled) setPropSim(null);
        })
        .finally(() => {
          if (!cancelled) setSimLoading(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedIds, riskUsd, preset.defaultRiskUsd, preset.account_size, preset.profit_target, preset.max_drawdown, preset.drawdown_type, preset.max_days]);

  const toggleStrategy = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* Top Contextual Strip (44px) */}
      <header className="op-strip">
        <div className="op-strip-title">
          <span>策略总览</span>
          <span className="op-strip-sub">/ 策略注册库</span>
          <span className="op-badge-emerald op-mono">{filtered.length} 个策略</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="op-pill-group" role="group" aria-label="品种筛选">
            {instruments.map((inst) => (
              <button
                key={inst}
                type="button"
                className={`op-pill op-mono ${instrumentFilter === inst ? "active" : ""}`}
                onClick={() => setInstrumentFilter(inst)}
              >
                {inst === "ALL" ? "全部" : inst}
              </button>
            ))}
          </div>

          <div className="op-pill-group" role="group" aria-label="阶段筛选">
            {(["ALL", "FULL", "OOS", "IS"] as const).map((st) => (
              <button
                key={st}
                type="button"
                className={`op-pill op-mono ${stageFilter === st ? "active" : ""}`}
                onClick={() => setStageFilter(st)}
              >
                {st === "ALL" ? "全部" : st}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="op-scroll">
        {/* Upper 32/68 Band: Composite Telemetry + Live Equity Overlay */}
        <div className="op-grid-32-68">
          <div className="op-pane op-pane-border-r">
            <div className="op-section-kicker op-mono">
              <span>组合核心指标</span>
              <span className="op-text-emerald">已选 {telemetry.count} 个</span>
            </div>

            <div className="op-kv-row">
              <span className="op-kv-label">已选策略</span>
              <span className="op-kv-value op-mono">已选 {telemetry.count} 个</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合盈利因子 (PF)</span>
              <span className="op-kv-value op-mono">{telemetry.pf.toFixed(2)}</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合盈亏比</span>
              <span className="op-kv-value op-mono">{telemetry.payoff.toFixed(2)}</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合胜率</span>
              <span className="op-kv-value op-mono">{telemetry.winRate.toFixed(1)}%</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合夏普</span>
              <span className="op-kv-value op-mono op-text-emerald">{telemetry.sharpe.toFixed(2)}</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">最大回撤</span>
              <span className="op-kv-value op-mono op-text-crimson">
                {telemetry.maxDd.toFixed(2)}%
              </span>
            </div>
          </div>

          <div className="op-pane">
            <LiveEquityOverlayChart
              selected={selectedStrategies}
              rangeWindow={rangeWindow}
              onChangeRange={setRangeWindow}
            />
          </div>
        </div>

        {/* Lower 68/32 Band: Strategy Registry Ledger + Prop Quick Check */}
        <div className="op-grid-68-32">
          <div className="op-pane op-pane-border-r" style={{ padding: "8px 14px 16px" }}>
            {filtered.length === 0 ? (
              <div
                style={{
                  padding: "56px 20px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 12,
                  color: "var(--op-ink-secondary)",
                }}
              >
                <BarChart3 size={22} className="op-text-muted" />
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                  {strategies.length === 0 ? "还没有量化策略" : "当前筛选条件下暂无策略"}
                </div>
                <button type="button" className="op-btn-primary" onClick={onNewStrategy}>
                  <Plus size={14} /> 新建策略
                </button>
              </div>
            ) : (
              <table className="op-table">
                <thead>
                  <tr>
                    <th style={{ width: 32 }} aria-label="选择叠加" />
                    <th>策略</th>
                    <th>阶段</th>
                    <th className="num">盈利因子</th>
                    <th className="num">盈亏比</th>
                    <th className="num">胜率</th>
                    <th className="num">夏普</th>
                    <th className="num">最大回撤</th>
                    <th className="num">走势</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((s) => {
                    const checked = selectedIds.includes(s.id);
                    const m = s.latest_run?.metrics;
                    const stage = (m?.split_mode || "is").toUpperCase();
                    const sr = m?.sharpe_ratio ?? 0;
                    const pf = m?.profit_factor ?? 0;
                    const payoff = Math.abs(m?.avg_loss ?? 0) > 1e-6 ? Math.abs((m?.avg_win ?? 0) / (m?.avg_loss ?? 1)) : 0;
                    const wr = m?.win_rate_pct ?? 0;
                    const dd = m?.max_drawdown_pct ?? 0;
                    return (
                      <tr key={s.id} onClick={() => onSelectStrategy(s.id)}>
                        <td onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStrategy(s.id)}
                            aria-label={`叠加 ${s.name}`}
                            style={{ accentColor: "var(--op-emerald)", cursor: "pointer" }}
                          />
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontWeight: 500, color: "var(--op-ink-primary)" }}>{s.name}</span>
                            <span className="op-badge-neutral op-mono">
                              {s.symbol} {s.timeframe}
                            </span>
                          </div>
                        </td>
                        <td>
                          <span className={stage === "FULL" ? "op-badge-emerald op-mono" : "op-badge-neutral op-mono"}>
                            {stage}
                          </span>
                        </td>
                        <td className="num op-mono">{m ? pf.toFixed(2) : "—"}</td>
                        <td className="num op-mono op-text-secondary">{m ? payoff.toFixed(2) : "—"}</td>
                        <td className="num op-mono">{m ? `${wr.toFixed(1)}%` : "—"}</td>
                        <td className={`num op-mono ${sr >= 1.2 ? "op-text-emerald" : ""}`}>
                          {m ? sr.toFixed(2) : "—"}
                        </td>
                        <td className="num op-mono op-text-crimson">
                          {m ? `${dd.toFixed(2)}%` : "—"}
                        </td>
                        <td className="num">
                          <MicroSparkline points={s.latest_run?.sparkline} active={checked} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <aside
            className="op-pane"
            style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 16 }}
          >
            <div>
              <div className="op-section-kicker op-mono">
                <span>PROP 考核快检</span>
                <span>FHT 双屏障</span>
              </div>

              <div
                className="op-pill-group"
                style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(3, 1fr)", marginBottom: 14 }}
              >
                {PROP_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`op-pill op-mono ${propPresetId === p.id ? "active" : ""}`}
                    style={{ whiteSpace: "nowrap" }}
                    onClick={() => {
                      setPropPresetId(p.id);
                      setRiskUsd(p.defaultRiskUsd);
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="op-subcard" style={{ marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                  <label htmlFor="hub-risk-slider" className="op-field-label" style={{ marginBottom: 0 }}>
                    单笔 1R 风险
                  </label>
                  <span className="op-mono" style={{ fontSize: 12.5 }}>
                    ${riskUsd} / {((riskUsd / preset.account_size) * 100).toFixed(2)}%
                  </span>
                </div>
                <input
                  id="hub-risk-slider"
                  type="range"
                  className="op-range"
                  min={100}
                  max={Math.round(preset.max_drawdown * 0.5)}
                  step={50}
                  value={riskUsd}
                  onChange={(e) => setRiskUsd(Number(e.target.value))}
                />
              </div>

              <div className="op-kv-row">
                <span className="op-kv-label">通关概率</span>
                <span className="op-kv-value op-mono op-text-emerald">
                  {simLoading
                    ? "模拟中..."
                    : propSim
                      ? `${propSim.single_pass_rate_pct.toFixed(1)}%`
                      : "—"}
                </span>
              </div>
              <div className="op-kv-row">
                <span className="op-kv-label">爆仓风险</span>
                <span className="op-kv-value op-mono op-text-crimson">
                  {simLoading
                    ? "—"
                    : propSim
                      ? `${propSim.bust_rate_pct.toFixed(1)}%`
                      : "—"}
                </span>
              </div>
              <div className="op-kv-row">
                <span className="op-kv-label">预计达标天数</span>
                <span className="op-kv-value op-mono">
                  {propSim && propSim.median_days_to_pass > 0
                    ? `${propSim.median_days_to_pass.toFixed(1)}d`
                    : `${datasets.length} 数据集就绪`}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="op-btn-secondary"
              style={{ width: "100%", padding: "9px 12px" }}
              onClick={onOpenCompare}
            >
              进入 Prop 组合实验室
            </button>
          </aside>
        </div>
      </div>
    </div>
  );
}
