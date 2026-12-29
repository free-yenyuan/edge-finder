"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, BarChart3, Plus, Search, Sparkles } from "lucide-react";
import { api, type DatasetInfo, type PropSimResponse, type Strategy } from "@/lib/api";

const HIGH_FREQ_TFS = new Set(["1s", "5s", "15s", "30s", "1m", "3m", "5m"]);

const CHANNEL_COLORS = ["#FF6B2C", "#2DD4BF", "#60A5FA", "#A78BFA", "#F59E0B"];

const PROP_PRESETS = {
  topstep50k: {
    label: "Topstep 50K",
    account_size: 50000,
    profit_target: 3000,
    max_drawdown: 2000,
    drawdown_type: "trailing" as const,
    max_days: 60,
  },
  topstep150k: {
    label: "Topstep 150K",
    account_size: 150000,
    profit_target: 9000,
    max_drawdown: 4500,
    drawdown_type: "trailing" as const,
    max_days: 60,
  },
  apex50k: {
    label: "Apex 50K",
    account_size: 50000,
    profit_target: 3000,
    max_drawdown: 2500,
    drawdown_type: "trailing" as const,
    max_days: 60,
  },
};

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

function OpenMarketCarbonChart({
  patched,
  targetPct,
  ddPct,
}: {
  patched: Strategy[];
  targetPct: number;
  ddPct: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const seriesList = useMemo(() => {
    const targetLen = 48;
    return patched.slice(0, 4).map((s, idx) => {
      const raw = s.latest_run?.sparkline;
      const retPct = s.latest_run?.metrics?.total_return_pct ?? 0;
      let pctSeries: number[];
      if (raw && raw.length >= 2) {
        const base = raw[0] || 1;
        const norm = raw.map((v) => ((v - base) / Math.abs(base)) * 100);
        // Resample to fixed length for crisp synchronized crosshair
        pctSeries = Array.from({ length: targetLen }, (_, i) => {
          const pos = (i / (targetLen - 1)) * (norm.length - 1);
          const lo = Math.floor(pos);
          const hi = Math.min(norm.length - 1, lo + 1);
          const frac = pos - lo;
          return norm[lo] * (1 - frac) + norm[hi] * frac;
        });
      } else {
        pctSeries = Array.from({ length: targetLen }, (_, i) => (retPct * i) / (targetLen - 1));
      }
      return {
        id: s.id,
        name: s.name,
        color: CHANNEL_COLORS[idx % CHANNEL_COLORS.length],
        values: pctSeries,
        finalPct: retPct,
      };
    });
  }, [patched]);

  const W = 520;
  const H = 356;
  const padL = 8;
  const padR = 58;
  const padT = 16;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { minY, maxY } = useMemo(() => {
    const all: number[] = [0, targetPct, -ddPct];
    for (const ser of seriesList) {
      for (const v of ser.values) all.push(v);
    }
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const span = Math.max(8, hi - lo);
    return { minY: lo - span * 0.08, maxY: hi + span * 0.1 };
  }, [seriesList, targetPct, ddPct]);

  const yOf = (val: number) => padT + ((maxY - val) / (maxY - minY || 1)) * plotH;
  const xOf = (idx: number, len: number) => padL + (idx / Math.max(1, len - 1)) * plotW;

  const ticks = useMemo(() => {
    const step = (maxY - minY) / 3;
    return [maxY, maxY - step, maxY - step * 2, minY];
  }, [minY, maxY]);

  if (seriesList.length === 0) {
    return (
      <div
        className="om-chart-well"
        style={{ alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 12.5 }}
      >
        在左侧拨动开关接入至少 1 条策略，右侧即刻呈现 OpenMarket 净值曲线与双屏障模拟
      </div>
    );
  }

  return (
    <div className="om-chart-well">
      {/* Legend & Live Hover Readout Header */}
      <div className="om-chart-header mono">
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          {seriesList.map((ser) => {
            const val = hoverIdx !== null ? ser.values[hoverIdx] : ser.finalPct;
            return (
              <span key={ser.id} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: ser.color,
                    boxShadow: `0 0 6px ${ser.color}`,
                  }}
                />
                <span style={{ color: "var(--text-primary)", maxWidth: 168, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {ser.name.replace(/^Matteo\s+/i, "")}
                </span>
                <span style={{ color: val >= 0 ? ser.color : "var(--crimson)", fontWeight: 500 }}>
                  {val >= 0 ? "+" : ""}
                  {val.toFixed(1)}%
                </span>
              </span>
            );
          })}
        </div>
      </div>

      {/* Smooth OpenMarket Carbon SVG Canvas */}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "100%", minHeight: 224, display: "block", cursor: "crosshair" }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * W;
          const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
          setHoverIdx(Math.round(frac * (seriesList[0].values.length - 1)));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          {seriesList.map((ser) => (
            <linearGradient key={`grad-${ser.id}`} id={`om-grad-${ser.id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ser.color} stopOpacity="0.22" />
              <stop offset="85%" stopColor={ser.color} stopOpacity="0.01" />
              <stop offset="100%" stopColor={ser.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>

        {/* Whisper-faint horizontal gridlines only (OpenMarket Carbon aesthetic) */}
        {ticks.map((t, i) => {
          const y = yOf(t);
          return (
            <g key={i}>
              <line
                x1={padL}
                y1={y}
                x2={padL + plotW}
                y2={y}
                stroke="rgba(255,255,255,0.045)"
                strokeDasharray="3 4"
                strokeWidth="1"
              />
              <text
                x={padL + plotW + 8}
                y={y + 3.5}
                fill="#717A86"
                fontSize="10.5"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {t >= 0 ? "+" : ""}
                {t.toFixed(0)}%
              </text>
            </g>
          );
        })}

        {/* Zero baseline */}
        <line
          x1={padL}
          y1={yOf(0)}
          x2={padL + plotW}
          y2={yOf(0)}
          stroke="rgba(255,255,255,0.10)"
          strokeWidth="1"
        />

        {/* Prop Target & Drawdown subtle barrier hairlines with unoccluded right-side pills */}
        {targetPct <= maxY && targetPct >= minY && (
          <g>
            <line
              x1={padL}
              y1={yOf(targetPct)}
              x2={padL + plotW}
              y2={yOf(targetPct)}
              stroke="#2DD4BF"
              strokeOpacity="0.45"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <rect
              x={padL + plotW - 76}
              y={yOf(targetPct) - 16}
              width="74"
              height="15"
              rx="3"
              fill="#12181A"
              stroke="rgba(45,212,191,0.35)"
              strokeWidth="0.8"
            />
            <text x={padL + plotW - 71} y={yOf(targetPct) - 5.5} fill="#2DD4BF" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
              TARGET +{targetPct.toFixed(0)}%
            </text>
          </g>
        )}
        {-ddPct <= maxY && -ddPct >= minY && (
          <g>
            <line
              x1={padL}
              y1={yOf(-ddPct)}
              x2={padL + plotW}
              y2={yOf(-ddPct)}
              stroke="#FB7185"
              strokeOpacity="0.45"
              strokeDasharray="4 4"
              strokeWidth="1"
            />
            <rect
              x={padL + plotW - 58}
              y={yOf(-ddPct) + 3}
              width="56"
              height="15"
              rx="3"
              fill="#1A1215"
              stroke="rgba(251,113,133,0.35)"
              strokeWidth="0.8"
            />
            <text x={padL + plotW - 52} y={yOf(-ddPct) + 13.5} fill="#FB7185" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
              DD -{ddPct.toFixed(0)}%
            </text>
          </g>
        )}

        {/* Smooth Curves + Translucent Vertical Gradient Fills */}
        {seriesList.map((ser, sIdx) => {
          const pts = ser.values.map((v, i) => ({ x: xOf(i, ser.values.length), y: yOf(v) }));
          const lineD = smoothPath(pts);
          const last = pts[pts.length - 1];
          const first = pts[0];
          const areaD = `${lineD} L${last.x.toFixed(1)},${(padT + plotH).toFixed(1)} L${first.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

          return (
            <g key={ser.id}>
              {sIdx === 0 && <path d={areaD} fill={`url(#om-grad-${ser.id})`} />}
              <path
                d={lineD}
                fill="none"
                stroke={ser.color}
                strokeWidth={sIdx === 0 ? 2.1 : 1.55}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={sIdx === 0 ? 1 : 0.85}
              />
              {/* Luminous terminal dot */}
              <circle cx={last.x} cy={last.y} r="7" fill={ser.color} opacity="0.18" />
              <circle cx={last.x} cy={last.y} r="3.2" fill={ser.color} />
            </g>
          );
        })}

        {/* Interactive Crosshair */}
        {hoverIdx !== null && (
          <g>
            <line
              x1={xOf(hoverIdx, seriesList[0].values.length)}
              y1={padT}
              x2={xOf(hoverIdx, seriesList[0].values.length)}
              y2={padT + plotH}
              stroke="rgba(255,255,255,0.22)"
              strokeDasharray="2 3"
              strokeWidth="1"
            />
            {seriesList.map((ser) => {
              const cx = xOf(hoverIdx, ser.values.length);
              const cy = yOf(ser.values[hoverIdx]);
              return (
                <circle
                  key={`hv-${ser.id}`}
                  cx={cx}
                  cy={cy}
                  r="4"
                  fill="#0D0F12"
                  stroke={ser.color}
                  strokeWidth="2"
                />
              );
            })}
          </g>
        )}
      </svg>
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
  const [filter, setFilter] = useState<"all" | "futures" | "crypto" | "hf">("all");
  const [sortBy, setSortBy] = useState<"sharpe" | "pf" | "return" | "updated">("sharpe");
  const [query, setQuery] = useState("");
  const [presetKey, setPresetKey] = useState<"topstep50k" | "topstep150k" | "apex50k">("topstep50k");
  const [patchedIds, setPatchedIds] = useState<string[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [propSim, setPropSim] = useState<PropSimResponse | null>(null);
  const [propLoading, setPropLoading] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return strategies
      .filter((s) => {
        if (filter === "futures" && s.market_type !== "futures") return false;
        if (filter === "crypto" && s.market_type !== "crypto") return false;
        if (filter === "hf" && !HIGH_FREQ_TFS.has(s.timeframe)) return false;
        if (
          q &&
          !s.name.toLowerCase().includes(q) &&
          !s.symbol.toLowerCase().includes(q) &&
          !s.description.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "sharpe") {
          return (b.latest_run?.metrics?.sharpe_ratio ?? -999) - (a.latest_run?.metrics?.sharpe_ratio ?? -999);
        }
        if (sortBy === "pf") {
          return (b.latest_run?.metrics?.profit_factor ?? -999) - (a.latest_run?.metrics?.profit_factor ?? -999);
        }
        if (sortBy === "return") {
          return (b.latest_run?.metrics?.total_return_pct ?? -999) - (a.latest_run?.metrics?.total_return_pct ?? -999);
        }
        return b.updated_at.localeCompare(a.updated_at);
      });
  }, [strategies, filter, sortBy, query]);

  // Auto-patch top 2 strategies with runs on first load
  useEffect(() => {
    if (patchedIds.length === 0 && filtered.length > 0) {
      const defaults = filtered
        .filter((s) => Boolean(s.latest_run))
        .slice(0, 2)
        .map((s) => s.id);
      if (defaults.length > 0) {
        setPatchedIds(defaults);
        setFocusedId(defaults[0]);
      }
    }
  }, [filtered, patchedIds.length]);

  const patchedStrategies = useMemo(
    () => filtered.filter((s) => patchedIds.includes(s.id)),
    [filtered, patchedIds]
  );

  const patchedColorMap = useMemo(() => {
    const map = new Map<string, string>();
    patchedStrategies.slice(0, 4).forEach((s, idx) => {
      map.set(s.id, CHANNEL_COLORS[idx % CHANNEL_COLORS.length]);
    });
    return map;
  }, [patchedStrategies]);

  const focusedStrategy = useMemo(
    () =>
      strategies.find((s) => s.id === focusedId) ||
      patchedStrategies[0] ||
      filtered[0] ||
      null,
    [strategies, focusedId, patchedStrategies, filtered]
  );

  const preset = PROP_PRESETS[presetKey];

  // Live Prop Dual-Barrier Monte Carlo whenever patched strategies or preset changes
  useEffect(() => {
    if (patchedIds.length === 0) {
      setPropSim(null);
      return;
    }
    let cancelled = false;
    setPropLoading(true);
    api
      .simulatePropChallenge({
        strategy_ids: patchedIds,
        account_size: preset.account_size,
        profit_target: preset.profit_target,
        max_drawdown: preset.max_drawdown,
        drawdown_type: preset.drawdown_type,
        lock_trailing_at_initial: true,
        max_days: preset.max_days,
        n_sims: 2500,
      })
      .then((res) => {
        if (!cancelled) setPropSim(res);
      })
      .catch(() => {
        if (!cancelled) setPropSim(null);
      })
      .finally(() => {
        if (!cancelled) setPropLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [patchedIds, preset.account_size, preset.profit_target, preset.max_drawdown, preset.drawdown_type, preset.max_days]);

  const togglePatch = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFocusedId(id);
    setPatchedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const futuresCount = strategies.filter((s) => s.market_type === "futures").length;
  const hfCount = strategies.filter((s) => HIGH_FREQ_TFS.has(s.timeframe)).length;
  const targetPct = (preset.profit_target / preset.account_size) * 100;
  const ddPct = (preset.max_drawdown / preset.account_size) * 100;

  return (
    <div className="vernier-hub">
      {/* Left 60%: Vernier Strategy Patch Matrix */}
      <section className="vernier-panel">
        <div className="vernier-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="vernier-kicker mono">CH 01–{String(filtered.length).padStart(2, "0")} · 策略跳线矩阵</span>
            <div className="desk-seg">
              <button type="button" className={`desk-seg-btn ${filter === "all" ? "active" : ""}`} onClick={() => setFilter("all")}>
                全部 {strategies.length}
              </button>
              <button type="button" className={`desk-seg-btn ${filter === "futures" ? "active" : ""}`} onClick={() => setFilter("futures")}>
                期货 {futuresCount}
              </button>
              <button type="button" className={`desk-seg-btn ${filter === "hf" ? "active" : ""}`} onClick={() => setFilter("hf")}>
                ≤5m {hfCount}
              </button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
              <Search size={13} className="text-muted" style={{ position: "absolute", left: 8, pointerEvents: "none" }} />
              <input
                type="text"
                className="ef-input"
                placeholder="筛选策略..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ paddingLeft: 26, width: 136, height: 29, fontSize: 12 }}
              />
            </div>
            <select
              className="ef-input"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "sharpe" | "pf" | "return" | "updated")}
              style={{ height: 29, width: 118, fontSize: 12, padding: "0 7px" }}
            >
              <option value="sharpe">按夏普</option>
              <option value="pf">按盈利因子</option>
              <option value="return">按收益率</option>
              <option value="updated">按更新</option>
            </select>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="empty-state" style={{ padding: "56px 20px", flex: 1 }}>
            <Sparkles size={24} style={{ color: "var(--orange)" }} />
            <div style={{ fontSize: 14, fontWeight: 500 }}>
              {strategies.length === 0 ? "还没有量化策略" : "当前筛选条件下暂无策略"}
            </div>
            <button type="button" className="btn-primary" onClick={onNewStrategy}>
              <Plus size={14} /> 新建策略
            </button>
          </div>
        ) : (
          <div className="desk-table-wrap" style={{ flex: 1 }}>
            <table className="desk-table">
              <thead>
                <tr>
                  <th style={{ width: 46 }}>接入</th>
                  <th>策略通道</th>
                  <th className="num">总收益</th>
                  <th className="num">Sharpe</th>
                  <th className="num">盈利因子(PF)</th>
                  <th className="num">盈亏比</th>
                  <th className="num">胜率</th>
                  <th className="num">MaxDD</th>
                  <th className="num">验真</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const m = s.latest_run?.metrics;
                  const ret = m?.total_return_pct;
                  const pos = (ret ?? 0) >= 0;
                  const payoff =
                    m && m.avg_win !== undefined && m.avg_loss !== undefined && m.avg_loss < 0
                      ? Math.abs(m.avg_win / m.avg_loss)
                      : undefined;
                  const dsrPct = m?.validation?.dsr?.dsr_pct;
                  const isPatched = patchedIds.includes(s.id);

                  return (
                    <tr
                      key={s.id}
                      className={isPatched ? "patched" : ""}
                      onClick={() => onSelectStrategy(s.id)}
                      onMouseEnter={() => setFocusedId(s.id)}
                    >
                      <td>
                        <button
                          type="button"
                          className={`patch-sw ${isPatched ? "on" : ""}`}
                          style={
                            isPatched && patchedColorMap.get(s.id)
                              ? { borderColor: `${patchedColorMap.get(s.id)}99` }
                              : undefined
                          }
                          onClick={(e) => togglePatch(s.id, e)}
                          title={isPatched ? "从右侧示波槽断开" : "接入右侧示波槽"}
                          aria-label={`接入或断开 ${s.name}`}
                        >
                          <span
                            className="patch-knob"
                            style={
                              isPatched && patchedColorMap.get(s.id)
                                ? {
                                    background: patchedColorMap.get(s.id),
                                    boxShadow: `0 0 8px ${patchedColorMap.get(s.id)}aa`,
                                  }
                                : undefined
                            }
                          />
                        </button>
                      </td>
                      <td style={{ minWidth: 196 }}>
                        <div className="desk-strat-name">{s.name}</div>
                        <div className="desk-strat-sub mono">
                          <span>{s.symbol}</span>
                          <span>·</span>
                          <span>{s.timeframe}</span>
                          <span>·</span>
                          <span>{m?.total_trades ?? 0} 笔</span>
                        </div>
                      </td>
                      <td className={`num mono ${ret === undefined ? "text-muted" : pos ? "text-emerald" : "text-crimson"}`} style={{ fontWeight: 500 }}>
                        {ret === undefined ? "—" : `${ret >= 0 ? "+" : ""}${ret.toFixed(1)}%`}
                      </td>
                      <td className="num mono">
                        {m?.sharpe_ratio === undefined ? "—" : m.sharpe_ratio.toFixed(2)}
                      </td>
                      <td className="num mono">
                        {m?.profit_factor === undefined ? "—" : m.profit_factor.toFixed(2)}
                      </td>
                      <td className="num mono">
                        {payoff === undefined ? "—" : `${payoff.toFixed(2)}x`}
                      </td>
                      <td className="num mono">
                        {m?.win_rate_pct === undefined ? "—" : `${m.win_rate_pct.toFixed(1)}%`}
                      </td>
                      <td className="num mono text-crimson">
                        {m?.max_drawdown_pct === undefined ? "—" : `${m.max_drawdown_pct.toFixed(2)}%`}
                      </td>
                      <td className="num mono">
                        {dsrPct !== undefined ? (
                          <span className={`desk-pill ${dsrPct >= 75 ? "emerald" : "amber"}`}>
                            DSR {dsrPct.toFixed(0)}%
                          </span>
                        ) : (
                          <span className="desk-pill">{m?.data_level || "PIT"}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="vernier-footer-strip mono">
          <span>
            聚焦通道：
            <strong style={{ color: "var(--text-primary)" }}>
              {focusedStrategy ? focusedStrategy.name : "—"}
            </strong>
            {focusedStrategy?.latest_run?.metrics?.profit_factor !== undefined
              ? ` · PF ${focusedStrategy.latest_run.metrics.profit_factor.toFixed(2)} · 资金对账 $0.00`
              : ` · ${datasets.length} 个本地行情集`}
          </span>
          {focusedStrategy && (
            <button
              type="button"
              onClick={() => onSelectStrategy(focusedStrategy.id)}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--orange)",
                cursor: "pointer",
                fontSize: 12,
                fontFamily: "inherit",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              进入工作台 <ArrowRight size={13} />
            </button>
          )}
        </div>
      </section>

      {/* Right 40%: OpenMarket Carbon Equity & Dual-Barrier Prop Scope */}
      <section className="vernier-panel">
        <div className="vernier-head">
          <span className="vernier-kicker mono">OPENMARKET CARBON · 实时双屏障模拟</span>
          <div className="desk-seg mono">
            <button
              type="button"
              className={`desk-seg-btn ${presetKey === "topstep50k" ? "active" : ""}`}
              onClick={() => setPresetKey("topstep50k")}
            >
              TS 50K
            </button>
            <button
              type="button"
              className={`desk-seg-btn ${presetKey === "topstep150k" ? "active" : ""}`}
              onClick={() => setPresetKey("topstep150k")}
            >
              TS 150K
            </button>
            <button
              type="button"
              className={`desk-seg-btn ${presetKey === "apex50k" ? "active" : ""}`}
              onClick={() => setPresetKey("apex50k")}
            >
              Apex 50K
            </button>
          </div>
        </div>

        <div className="vernier-scope-body">
          <OpenMarketCarbonChart patched={patchedStrategies} targetPct={targetPct} ddPct={ddPct} />

          <div className="vernier-readout-grid">
            <div className="vernier-readout">
              <div className="vernier-r-label">单次考核通过率</div>
              <div className="vernier-r-val mono text-emerald">
                {propLoading
                  ? "..."
                  : propSim
                    ? `${propSim.single_pass_rate_pct.toFixed(1)}%`
                    : "—"}
              </div>
              <div className="vernier-r-sub mono">
                {propSim
                  ? `爆仓 ${propSim.bust_rate_pct.toFixed(1)}% · 3次内通过 ${propSim.pass_within_3_pct.toFixed(0)}%`
                  : `目标 +$${preset.profit_target.toLocaleString()} / 回撤 -$${preset.max_drawdown.toLocaleString()}`}
              </div>
            </div>

            <div className="vernier-readout">
              <div className="vernier-r-label">中位通关 · 日均收益</div>
              <div className="vernier-r-val mono" style={{ color: "var(--orange)" }}>
                {propLoading
                  ? "..."
                  : propSim
                    ? `${Math.round(propSim.median_days_to_pass)} 天`
                    : "—"}
              </div>
              <div className="vernier-r-sub mono">
                {propSim
                  ? `日均 ${propSim.portfolio_daily_mean >= 0 ? "+" : ""}$${Math.round(propSim.portfolio_daily_mean)} · P95 DD $${Math.round(Math.abs(propSim.mc_drawdown_p95)).toLocaleString()}`
                  : `已接入 ${patchedStrategies.length} 条策略`}
              </div>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: 10 }}>
            <button type="button" className="btn-primary" style={{ height: 38 }} onClick={onOpenCompare}>
              <BarChart3 size={14} /> 打开完整 Prop 实验室
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={{ height: 38 }}
              disabled={!focusedStrategy}
              onClick={() => focusedStrategy && onSelectStrategy(focusedStrategy.id)}
            >
              策略工作台 &amp; K线
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
