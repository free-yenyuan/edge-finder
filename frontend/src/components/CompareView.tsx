"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Play, Search } from "lucide-react";
import { api, type CompareItem, type PropSimResponse } from "@/lib/api";

type PresetId = "topstep50k" | "topstep150k" | "apex50k" | "custom";

const PROP_PRESETS: Array<{
  id: Exclude<PresetId, "custom">;
  label: string;
  account: number;
  target: number;
  maxDd: number;
  dailyLimit: number;
  defaultRiskUsd: number;
  ddType: "trailing" | "static";
  maxDays: number;
}> = [
  {
    id: "topstep50k",
    label: "Topstep 50K",
    account: 50000,
    target: 3000,
    maxDd: 2000,
    dailyLimit: 1000,
    defaultRiskUsd: 250,
    ddType: "trailing",
    maxDays: 30,
  },
  {
    id: "topstep150k",
    label: "Topstep 150K",
    account: 150000,
    target: 9000,
    maxDd: 4500,
    dailyLimit: 3000,
    defaultRiskUsd: 500,
    ddType: "trailing",
    maxDays: 30,
  },
  {
    id: "apex50k",
    label: "Apex 50K",
    account: 50000,
    target: 3000,
    maxDd: 2500,
    dailyLimit: 1200,
    defaultRiskUsd: 300,
    ddType: "trailing",
    maxDays: 30,
  },
];

const INSTRUMENT_SPECS: Record<
  string,
  { microSym: string; pvMicro: number; pvMini: number; estStopPts: number }
> = {
  NQ: { microSym: "MNQ", pvMicro: 2, pvMini: 20, estStopPts: 15 },
  ES: { microSym: "MES", pvMicro: 5, pvMini: 50, estStopPts: 6 },
  GC: { microSym: "MGC", pvMicro: 10, pvMini: 100, estStopPts: 5 },
};

function getPayoffRatio(m?: Partial<{ avg_win: number; avg_loss: number }>): number {
  if (!m || !m.avg_loss || Math.abs(m.avg_loss) < 1e-6) return 0;
  return Math.abs((m.avg_win ?? 0) / m.avg_loss);
}

function formatRecommendedContracts(
  symbol: string,
  marketType: string,
  weightPct: number,
  riskUsd: number,
  activeCount: number,
  contractTier: "micro" | "mini"
): string {
  const sym = symbol.toUpperCase();
  const riskBudget = Math.max(25, riskUsd * (weightPct / 100) * Math.max(1, activeCount * 0.65));
  if (marketType === "crypto" || sym.startsWith("BTC") || sym.startsWith("ETH")) {
    const base = sym.replace(/USDT$/i, "");
    const stopPts = base === "BTC" ? 400 : 25;
    const qty = Math.max(0.05, Math.round((riskBudget / stopPts) * 20) / 20);
    return `${qty.toFixed(2)} ${base}`;
  }
  const spec = INSTRUMENT_SPECS[sym] ?? { microSym: `M${sym}`, pvMicro: 2, pvMini: 20, estStopPts: 12 };
  const pv = contractTier === "micro" ? spec.pvMicro : spec.pvMini;
  const label = contractTier === "micro" ? spec.microSym : sym;
  const contracts = Math.max(1, Math.floor(riskBudget / (spec.estStopPts * pv)));
  return `${contracts} ${label}`;
}

type FanPathsData = {
  days: number[];
  p10: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  p90: number[];
};

function DualBarrierFanChart({
  propTarget,
  propMaxDd,
  propMaxDays,
  propDdType,
  propResult,
  propRunning,
}: {
  propTarget: number;
  propMaxDd: number;
  propMaxDays: number;
  propDdType: "trailing" | "static";
  propResult: (PropSimResponse & { fan_paths?: FanPathsData }) | null;
  propRunning: boolean;
}) {
  const W = 680;
  const H = 250;
  const padL = 62;
  const padR = 16;
  const padT = 26;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const yMax = Math.max(propTarget * 1.12, 500);
  const yMin = -Math.max(propMaxDd * 1.12, 500);
  const ySpan = yMax - yMin || 1;
  const clampY = (v: number) => Math.max(-propMaxDd, Math.min(propTarget, v));
  const yOf = (v: number) => padT + ((yMax - v) / ySpan) * plotH;
  const yZero = yOf(0);

  const fp = propResult?.fan_paths;
  const hasRealFan = Boolean(fp && fp.days && fp.days.length >= 2);

  const series = useMemo(() => {
    if (hasRealFan && fp) {
      const n = fp.days.length;
      return fp.days.map((d, i) => ({
        frac: i / Math.max(1, n - 1),
        day: d,
        p10: clampY(fp.p10[i] ?? 0),
        p25: clampY(fp.p25[i] ?? 0),
        p50: clampY(fp.p50[i] ?? 0),
        p75: clampY(fp.p75[i] ?? 0),
        p90: clampY(fp.p90[i] ?? 0),
      }));
    }

    // Graceful fallback when backend fan_paths is not yet present
    const days = Math.max(5, propMaxDays);
    const nSteps = 20;
    const mean = propResult?.portfolio_daily_mean ?? 0;
    const std = propResult ? Math.max(1, propResult.portfolio_daily_std) : Math.max(50, propMaxDd * 0.14);
    return Array.from({ length: nSteps + 1 }, (_, i) => {
      const frac = i / nSteps;
      const t = frac * days;
      const s = Math.sqrt(t);
      return {
        frac,
        day: Math.round(t),
        p10: clampY(mean * t - 1.282 * std * s),
        p25: clampY(mean * t - 0.674 * std * s),
        p50: clampY(mean * t),
        p75: clampY(mean * t + 0.674 * std * s),
        p90: clampY(mean * t + 1.282 * std * s),
      };
    });
  }, [hasRealFan, fp, propMaxDays, propResult, propTarget, propMaxDd]);

  const xOf = (frac: number) => padL + frac * plotW;

  const pts90 = series.map((p) => ({ x: xOf(p.frac), y: yOf(p.p90) }));
  const pts75 = series.map((p) => ({ x: xOf(p.frac), y: yOf(p.p75) }));
  const pts50 = series.map((p) => ({ x: xOf(p.frac), y: yOf(p.p50) }));
  const pts25 = series.map((p) => ({ x: xOf(p.frac), y: yOf(p.p25) }));
  const pts10 = series.map((p) => ({ x: xOf(p.frac), y: yOf(p.p10) }));

  const poly10_90 = [...pts90, ...[...pts10].reverse()]
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const poly25_75 = [...pts75, ...[...pts25].reverse()]
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const downsidePoly = [
    { x: xOf(0), y: yZero },
    ...pts10.map((p) => ({ x: p.x, y: Math.max(yZero, p.y) })),
    { x: xOf(1), y: yZero },
  ]
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  const line50 = pts50.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const line90 = pts90.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const line10 = pts10.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

  const yTicks = [propTarget, propTarget * 0.5, 0, -propMaxDd * 0.5, -propMaxDd];

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{
        width: "100%",
        height: H,
        display: "block",
        opacity: propRunning ? 0.72 : 1,
        transition: "opacity 160ms ease",
      }}
      role="img"
      aria-label="首次触碰时间双屏障蒙特卡洛扇形图"
    >
      {/* Y Grid & Ticks */}
      {yTicks.map((tv, idx) => {
        const y = yOf(tv);
        const isZero = Math.abs(tv) < 1e-6;
        return (
          <g key={idx}>
            <line
              x1={padL}
              x2={padL + plotW}
              y1={y}
              y2={y}
              stroke={isZero ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.05)"}
              strokeDasharray={isZero ? undefined : "3 4"}
            />
            <text
              x={padL - 8}
              y={y + 3.5}
              textAnchor="end"
              fill="#5C6370"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {tv > 0
                ? `+$${Math.round(tv).toLocaleString()}`
                : tv < 0
                ? `-$${Math.abs(Math.round(tv)).toLocaleString()}`
                : "$0"}
            </text>
          </g>
        );
      })}

      {/* Shaded Percentile Envelopes */}
      <polygon points={poly10_90} fill="#34D399" fillOpacity="0.09" />
      <polygon points={downsidePoly} fill="#E15B64" fillOpacity="0.10" />
      <polygon points={poly25_75} fill="#34D399" fillOpacity="0.18" />
      <polyline fill="none" stroke="#34D399" strokeOpacity="0.32" strokeWidth="1" points={line90} />
      <polyline fill="none" stroke="#E15B64" strokeOpacity="0.36" strokeWidth="1" points={line10} />

      {/* Profit Target Barrier */}
      <line
        x1={padL}
        x2={padL + plotW}
        y1={yOf(propTarget)}
        y2={yOf(propTarget)}
        stroke="#34D399"
        strokeDasharray="4 4"
        strokeWidth="1.2"
      />
      <text
        x={padL + plotW - 4}
        y={yOf(propTarget) - 7}
        textAnchor="end"
        fill="#34D399"
        fontSize="11.5"
        fontFamily="JetBrains Mono, monospace"
      >
        目标利润 +${propTarget.toLocaleString()}
      </text>

      {/* Trailing / Static Breach Barrier */}
      <line
        x1={padL}
        x2={padL + plotW}
        y1={yOf(-propMaxDd)}
        y2={yOf(-propMaxDd)}
        stroke="#E15B64"
        strokeDasharray="4 4"
        strokeWidth="1.2"
      />
      <text
        x={padL + plotW - 4}
        y={yOf(-propMaxDd) - 7}
        textAnchor="end"
        fill="#E15B64"
        fontSize="11.5"
        fontFamily="JetBrains Mono, monospace"
      >
        {propDdType === "trailing" ? "追踪回撤熔断" : "静态回撤熔断"} -${propMaxDd.toLocaleString()}
      </text>

      {/* P50 Median Curve */}
      <polyline
        fill="none"
        stroke="#F7F7F8"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={line50}
      />
    </svg>
  );
}

export function CompareView({
  items,
  onSelectStrategy,
}: {
  items: CompareItem[];
  onSelectStrategy: (id: string) => void;
}) {
  const [presetId, setPresetId] = useState<PresetId>("topstep50k");
  const [listMode, setListMode] = useState<"selected" | "all">("all");
  const [contractTier, setContractTier] = useState<"micro" | "mini">("micro");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [weightsMap, setWeightsMap] = useState<Record<string, number>>({});

  // Prop Firm parameters
  const [propAccount, setPropAccount] = useState(50000);
  const [propTarget, setPropTarget] = useState(3000);
  const [propMaxDd, setPropMaxDd] = useState(2000);
  const [propDailyLimit, setPropDailyLimit] = useState(1000);
  const [propRiskUsd, setPropRiskUsd] = useState(250);
  const [propDdType, setPropDdType] = useState<"trailing" | "static">("trailing");
  const [propMaxDays, setPropMaxDays] = useState(30);
  const [propRunning, setPropRunning] = useState(false);
  const [propError, setPropError] = useState<string | null>(null);
  const [propResult, setPropResult] = useState<PropSimResponse | null>(null);

  const currentPreset = PROP_PRESETS.find((p) => p.id === presetId) ?? PROP_PRESETS[0];

  const applyPreset = (id: PresetId) => {
    setPresetId(id);
    if (id === "custom") return;
    const p = PROP_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPropAccount(p.account);
    setPropTarget(p.target);
    setPropMaxDd(p.maxDd);
    setPropDailyLimit(p.dailyLimit);
    setPropRiskUsd(p.defaultRiskUsd);
    setPropDdType(p.ddType);
    setPropMaxDays(p.maxDays);
  };

  // Sort items by Sharpe descending for clean default order
  const sortedItems = useMemo(() => {
    return [...items].sort(
      (a, b) =>
        (b.latest_success_run?.metrics?.sharpe_ratio ?? -999) -
        (a.latest_success_run?.metrics?.sharpe_ratio ?? -999)
    );
  }, [items]);

  // Initialize top 4 strategies with a successful run
  useEffect(() => {
    const valid = sortedItems.filter((it) => it.latest_success_run);
    if (valid.length === 0) return;

    setSelectedIds((prev) => {
      if (prev.size > 0) return prev;
      return new Set(valid.slice(0, Math.min(4, valid.length)).map((it) => it.strategy.id));
    });

    setWeightsMap((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const next: Record<string, number> = {};
      const top = valid.slice(0, Math.min(4, valid.length));
      const baseW = Math.max(10, Math.round(100 / Math.max(1, top.length)));
      for (const it of valid) {
        next[it.strategy.id] = baseW;
      }
      return next;
    });
  }, [sortedItems]);

  const activeItems = useMemo(
    () =>
      sortedItems.filter(
        (it) => selectedIds.has(it.strategy.id) && Boolean(it.latest_success_run)
      ),
    [sortedItems, selectedIds]
  );

  // Inverse-drawdown × Sharpe recommended weights (summing to 100%)
  const recommendedWeights = useMemo(() => {
    if (activeItems.length === 0) return {} as Record<string, number>;
    const scores = activeItems.map((it) => {
      const m = it.latest_success_run?.metrics;
      const sr = Math.max(0.2, m?.sharpe_ratio ?? 0.5);
      const dd = Math.max(1, Math.abs(m?.max_drawdown_pct ?? 5));
      return sr / dd;
    });
    const sum = scores.reduce((a, b) => a + b, 0) || 1;
    const out: Record<string, number> = {};
    let allocated = 0;
    activeItems.forEach((it, idx) => {
      if (idx === activeItems.length - 1) {
        out[it.strategy.id] = Math.max(5, 100 - allocated);
      } else {
        const w = Math.max(5, Math.round((scores[idx] / sum) * 100));
        out[it.strategy.id] = w;
        allocated += w;
      }
    });
    return out;
  }, [activeItems]);

  const applyRecommendedSizing = () => {
    setWeightsMap((prev) => ({ ...prev, ...recommendedWeights }));
  };

  const totalRawWeight = activeItems.reduce(
    (acc, it) => acc + (weightsMap[it.strategy.id] ?? 25),
    0
  );

  const getNormalizedPct = (id: string) => {
    if (totalRawWeight <= 0) return 0;
    return Math.round(((weightsMap[id] ?? 25) / totalRawWeight) * 100);
  };

  // Convert weights + riskUsd into per-strategy backend scales
  const computedScales = useMemo(() => {
    const riskMult = Math.max(0.2, propRiskUsd / Math.max(50, currentPreset.defaultRiskUsd));
    const scales: Record<string, number> = {};
    for (const it of activeItems) {
      const w = weightsMap[it.strategy.id] ?? 25;
      // Scale monotonically with slider weight (25 -> 1.0x baseline) * riskMult
      scales[it.strategy.id] = Number(Math.max(0.1, (w / 25) * riskMult).toFixed(2));
    }
    return scales;
  }, [activeItems, weightsMap, propRiskUsd, currentPreset.defaultRiskUsd]);

  const scalesSignature = useMemo(
    () =>
      activeItems
        .map((it) => `${it.strategy.id}:${(computedScales[it.strategy.id] ?? 1.0).toFixed(2)}`)
        .join("|"),
    [activeItems, computedScales]
  );

  const simReqIdRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);

  const runSimulation = async (nSims: number) => {
    const ids = activeItems.map((it) => it.strategy.id);
    if (ids.length === 0) {
      setPropResult(null);
      setPropError(null);
      return;
    }
    const reqId = ++simReqIdRef.current;
    setPropRunning(true);
    setPropError(null);
    try {
      const res = await api.simulatePropChallenge({
        strategy_ids: ids,
        scales: computedScales,
        account_size: Math.max(1000, propAccount),
        profit_target: Math.max(100, propTarget),
        max_drawdown: Math.max(100, propMaxDd),
        drawdown_type: propDdType,
        lock_trailing_at_initial: true,
        daily_loss_limit: propDailyLimit > 0 ? propDailyLimit : null,
        max_days: Math.max(1, propMaxDays),
        n_sims: nSims,
      });
      if (reqId === simReqIdRef.current) {
        setPropResult(res);
      }
    } catch (err) {
      if (reqId === simReqIdRef.current) {
        setPropError(err instanceof Error ? err.message : "蒙特卡洛仿真失败");
      }
    } finally {
      if (reqId === simReqIdRef.current) {
        setPropRunning(false);
      }
    }
  };

  // Automatic debounced live re-simulation on ANY parameter, preset, selection, or slider change
  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    if (activeItems.length === 0) {
      setPropResult(null);
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      void runSimulation(4000);
    }, 240);
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    scalesSignature,
    propAccount,
    propTarget,
    propMaxDd,
    propDailyLimit,
    propDdType,
    propMaxDays,
  ]);

  const handleRunManual = async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (activeItems.length === 0) {
      setPropError("请先在左侧勾选至少 1 个已完成回测的策略");
      return;
    }
    await runSimulation(10000);
  };

  const toggleStrategy = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const visibleConstituentList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedItems.filter((it) => {
      if (listMode === "selected" && !selectedIds.has(it.strategy.id)) return false;
      if (!q) return true;
      return (
        it.strategy.name.toLowerCase().includes(q) ||
        it.strategy.symbol.toLowerCase().includes(q) ||
        it.strategy.timeframe.toLowerCase().includes(q)
      );
    });
  }, [sortedItems, listMode, searchQuery, selectedIds]);

  const portfolioPf = useMemo(() => {
    if (activeItems.length === 0) return 0;
    let sumW = 0;
    let sumPf = 0;
    for (const it of activeItems) {
      const w = weightsMap[it.strategy.id] ?? 25;
      const pf = it.latest_success_run?.metrics?.profit_factor ?? 0;
      sumW += w;
      sumPf += pf * w;
    }
    return sumW > 0 ? sumPf / sumW : 0;
  }, [activeItems, weightsMap]);

  const maxOffDiagCorr = useMemo(() => {
    const mat = propResult?.correlation_matrix;
    if (!mat || mat.length < 2) return 0;
    let maxVal = 0;
    for (let i = 0; i < mat.length; i++) {
      for (let j = i + 1; j < mat[i].length; j++) {
        maxVal = Math.max(maxVal, Math.abs(mat[i][j] ?? 0));
      }
    }
    return maxVal;
  }, [propResult]);

  const riskPct = propAccount > 0 ? (propRiskUsd / propAccount) * 100 : 0;
  const ledgerItems = activeItems.length > 0 ? activeItems : sortedItems.slice(0, 6);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* Top 44px Contextual Strip */}
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "6px 16px" }}>
        <div className="op-strip-title">
          <span>Prop 组合实验室</span>
          <span className="op-strip-sub">/ 双屏障蒙特卡洛</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div className="op-pill-group" role="group" aria-label="Prop 考核预设">
            {PROP_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`op-pill op-mono ${presetId === p.id ? "active" : ""}`}
                onClick={() => applyPreset(p.id)}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              className={`op-pill ${presetId === "custom" ? "active" : ""}`}
              onClick={() => setPresetId("custom")}
            >
              自定义
            </button>
          </div>

          <button
            type="button"
            className="op-btn-primary"
            style={{ padding: "6px 13px", fontSize: 12.5 }}
            disabled={propRunning || activeItems.length === 0}
            onClick={() => void handleRunManual()}
          >
            <Play size={12} />
            <span>{propRunning ? "运行模拟中..." : "运行 10,000 路径模拟"}</span>
          </button>
        </div>
      </header>

      <div className="op-scroll">
        {/* Upper 36/64 Split */}
        <div className="op-grid-36-64">
          {/* Left 36%: Portfolio Construction & Risk Controls */}
          <div className="op-pane op-pane-border-r">
            <div className="op-section-kicker" style={{ marginBottom: 14 }}>
              <span style={{ color: "var(--op-ink-primary)", fontWeight: 600, fontSize: 15 }}>
                组合构建与风控
              </span>
              <span className="op-mono op-text-muted">{activeItems.length} 策略激活</span>
            </div>

            {/* 2x2 Risk Parameters Grid (1:1 to prop-portfolio-lab-zh.png) */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
              <div>
                <label className="op-field-label" htmlFor="prop-target">
                  目标利润
                </label>
                <div style={{ position: "relative" }}>
                  <span
                    className="op-mono op-text-emerald"
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", fontSize: 13.5 }}
                  >
                    $
                  </span>
                  <input
                    id="prop-target"
                    type="number"
                    step={250}
                    min={100}
                    value={propTarget}
                    onChange={(e) => {
                      setPresetId("custom");
                      setPropTarget(Number(e.target.value) || 0);
                    }}
                    className="op-input op-mono op-text-emerald"
                    style={{ paddingLeft: 22 }}
                  />
                </div>
              </div>

              <div>
                <label className="op-field-label" htmlFor="prop-dd">
                  追踪回撤
                </label>
                <div style={{ position: "relative" }}>
                  <span
                    className="op-mono op-text-crimson"
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", fontSize: 13.5 }}
                  >
                    $
                  </span>
                  <input
                    id="prop-dd"
                    type="number"
                    step={250}
                    min={100}
                    value={propMaxDd}
                    onChange={(e) => {
                      setPresetId("custom");
                      setPropMaxDd(Number(e.target.value) || 0);
                    }}
                    className="op-input op-mono op-text-crimson"
                    style={{ paddingLeft: 22 }}
                  />
                </div>
              </div>

              <div>
                <label className="op-field-label" htmlFor="prop-daily">
                  日内限亏
                </label>
                <div style={{ position: "relative" }}>
                  <span
                    className="op-mono op-text-secondary"
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", fontSize: 13.5 }}
                  >
                    $
                  </span>
                  <input
                    id="prop-daily"
                    type="number"
                    step={100}
                    min={0}
                    value={propDailyLimit}
                    onChange={(e) => {
                      setPresetId("custom");
                      setPropDailyLimit(Math.max(0, Number(e.target.value) || 0));
                    }}
                    className="op-input op-mono"
                    style={{ paddingLeft: 22 }}
                  />
                </div>
              </div>

              <div>
                <label className="op-field-label" htmlFor="prop-risk">
                  单笔 1R 风险
                </label>
                <div style={{ position: "relative" }}>
                  <span
                    className="op-mono op-text-secondary"
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", fontSize: 13.5 }}
                  >
                    $
                  </span>
                  <input
                    id="prop-risk"
                    type="number"
                    step={50}
                    min={50}
                    value={propRiskUsd}
                    onChange={(e) => {
                      setPresetId("custom");
                      setPropRiskUsd(Math.max(50, Number(e.target.value) || 50));
                    }}
                    className="op-input op-mono"
                    style={{ paddingLeft: 22, paddingRight: 64 }}
                  />
                  <span
                    className="op-mono op-text-muted"
                    style={{
                      position: "absolute",
                      right: 10,
                      top: "50%",
                      transform: "translateY(-50%)",
                      fontSize: 12,
                      pointerEvents: "none",
                    }}
                  >
                    / {riskPct.toFixed(2)}%
                  </span>
                </div>
              </div>
            </div>

            {/* Constituents Header: Micro/Mini + 智能推荐 */}
            <div className="op-section-kicker" style={{ marginBottom: 8, gap: 6, flexWrap: "wrap" }}>
              <span className="op-mono" style={{ whiteSpace: "nowrap" }}>
                组合成分 · {activeItems.length}/{sortedItems.length} (100%)
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <div className="op-pill-group" role="group" aria-label="合约规格">
                  <button
                    type="button"
                    className={`op-pill ${contractTier === "micro" ? "active op-text-emerald" : ""}`}
                    onClick={() => setContractTier("micro")}
                  >
                    Micro 微型
                  </button>
                  <button
                    type="button"
                    className={`op-pill ${contractTier === "mini" ? "active" : ""}`}
                    onClick={() => setContractTier("mini")}
                  >
                    Mini 迷你
                  </button>
                </div>
                <button
                  type="button"
                  className="op-badge-emerald"
                  onClick={applyRecommendedSizing}
                  style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                  title="按反回撤与夏普比率自动分配推荐权重"
                >
                  智能推荐
                </button>
              </div>
            </div>

            {/* Search + Selected / All Filter */}
            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              <div style={{ position: "relative", flex: 1 }}>
                <Search
                  size={13}
                  className="op-text-muted"
                  style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)" }}
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索策略..."
                  aria-label="搜索组合策略"
                  className="op-input"
                  style={{ paddingLeft: 28, paddingTop: 5, paddingBottom: 5, fontSize: 12.5 }}
                />
              </div>
              <div className="op-pill-group">
                <button
                  type="button"
                  className={`op-pill op-mono ${listMode === "selected" ? "active" : ""}`}
                  onClick={() => setListMode("selected")}
                >
                  已选 ({activeItems.length})
                </button>
                <button
                  type="button"
                  className={`op-pill op-mono ${listMode === "all" ? "active" : ""}`}
                  onClick={() => setListMode("all")}
                >
                  全部 ({sortedItems.length})
                </button>
              </div>
            </div>

            {/* Strategy Constituent Slider Rows */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                maxHeight: 244,
                overflowY: "auto",
                paddingRight: 2,
              }}
            >
              {visibleConstituentList.map((it) => {
                const id = it.strategy.id;
                const hasRun = Boolean(it.latest_success_run);
                const isSelected = selectedIds.has(id) && hasRun;
                const rankIdx = activeItems.findIndex((x) => x.strategy.id === id);
                const rawW = weightsMap[id] ?? 25;
                const pct = isSelected ? getNormalizedPct(id) : 0;
                const recPct = recommendedWeights[id] ?? 0;
                const contractsStr = formatRecommendedContracts(
                  it.strategy.symbol,
                  it.strategy.market_type,
                  pct || recPct || 25,
                  propRiskUsd,
                  activeItems.length,
                  contractTier
                );

                return (
                  <div
                    key={id}
                    className="op-subcard"
                    style={{
                      padding: "8px 10px",
                      opacity: isSelected ? 1 : 0.58,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: isSelected ? 6 : 0,
                        fontSize: 12.5,
                      }}
                    >
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          cursor: hasRun ? "pointer" : "not-allowed",
                          minWidth: 0,
                        }}
                      >
                        <input
                          type="checkbox"
                          disabled={!hasRun}
                          checked={isSelected}
                          onChange={() => toggleStrategy(id)}
                          style={{ accentColor: "var(--op-emerald)", cursor: hasRun ? "pointer" : "not-allowed" }}
                        />
                        {rankIdx >= 0 && (
                          <span className="op-badge-emerald op-mono" style={{ padding: "0 5px", fontSize: 11 }}>
                            S{rankIdx + 1}
                          </span>
                        )}
                        <span
                          style={{
                            fontWeight: 500,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {it.strategy.name}
                        </span>
                        <span className="op-mono op-text-muted" style={{ fontSize: 11.5, flexShrink: 0 }}>
                          {it.strategy.symbol} {it.strategy.timeframe}
                        </span>
                      </label>

                      <span className="op-mono" style={{ fontSize: 12, whiteSpace: "nowrap", flexShrink: 0 }}>
                        {isSelected ? (
                          <>
                            <span className="op-text-emerald">
                              {pct}% · {contractsStr}
                            </span>
                            <span className="op-text-muted" style={{ marginLeft: 7, fontSize: 11 }}>
                              推荐 {recPct}%
                            </span>
                          </>
                        ) : (
                          <span className="op-text-muted">{hasRun ? "未选" : "无回测"}</span>
                        )}
                      </span>
                    </div>

                    {isSelected && (
                      <input
                        type="range"
                        min={5}
                        max={60}
                        step={5}
                        value={rawW}
                        onChange={(e) =>
                          setWeightsMap((prev) => ({ ...prev, [id]: Number(e.target.value) }))
                        }
                        aria-label={`${it.strategy.name} 权重`}
                        className="op-range"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            {/* Bottom Recommended Contracts Strip */}
            {activeItems.length > 0 && (
              <div
                className="op-subcard op-mono"
                style={{
                  marginTop: 10,
                  padding: "8px 10px",
                  fontSize: 11.5,
                  borderColor: "var(--op-emerald-ring)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span className="op-text-emerald">
                  推荐仓位 ({contractTier === "micro" ? "微型" : "迷你"}):
                </span>
                <span style={{ color: "var(--op-ink-primary)" }}>
                  {activeItems
                    .map((it) =>
                      formatRecommendedContracts(
                        it.strategy.symbol,
                        it.strategy.market_type,
                        getNormalizedPct(it.strategy.id),
                        propRiskUsd,
                        activeItems.length,
                        contractTier
                      )
                    )
                    .join(" · ")}
                </span>
              </div>
            )}

            {propError && (
              <div
                className="op-subcard op-mono op-text-crimson"
                style={{ marginTop: 10, borderColor: "rgba(225, 91, 100, 0.35)", fontSize: 12 }}
              >
                {propError}
              </div>
            )}
          </div>

          {/* Right 64%: FHT Dual-Barrier Monte Carlo Chart + 4-Col KPI Strip */}
          <div
            className="op-pane"
            style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 16 }}
          >
            <div>
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 12,
                  marginBottom: 12,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 15.5, fontWeight: 600, color: "var(--op-ink-primary)" }}>
                      首次触碰时间 (FHT) 双屏障蒙特卡洛
                    </span>
                    {propRunning && (
                      <span
                        className="op-badge-emerald op-mono"
                        style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5 }}
                      >
                        <span className="op-live-dot" />
                        实时重算中...
                      </span>
                    )}
                  </div>
                  <div
                    className="op-mono op-text-muted"
                    style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginTop: 3, flexWrap: "wrap" }}
                  >
                    <span>{(propResult?.n_sims ?? 10000).toLocaleString()} 次自举路径</span>
                    <span>·</span>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <input
                        type="number"
                        min={5}
                        max={120}
                        value={propMaxDays}
                        onChange={(e) => {
                          setPresetId("custom");
                          setPropMaxDays(Math.max(5, Number(e.target.value) || 20));
                        }}
                        aria-label="考核交易日数"
                        className="op-input op-mono"
                        style={{ width: 52, padding: "1px 6px", fontSize: 11.5 }}
                      />
                      <span>个交易日</span>
                    </label>
                    <span>·</span>
                    <button
                      type="button"
                      className="op-badge-neutral op-mono"
                      style={{ cursor: "pointer", fontSize: 11 }}
                      onClick={() => {
                        setPresetId("custom");
                        setPropDdType((prev) => (prev === "trailing" ? "static" : "trailing"));
                      }}
                      title="点击切换追踪/静态回撤"
                    >
                      {propDdType === "trailing" ? "追踪回撤" : "静态回撤"}
                    </button>
                    <span>· P10 / P25 / P50 / P75 / P90</span>
                  </div>
                </div>

                {/* Clean Legend matching prop-portfolio-lab-zh.png */}
                <div
                  className="op-mono"
                  style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 11.5, paddingTop: 2 }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "var(--op-ink-primary)" }}>
                    <span style={{ width: 10, height: 2, background: "#F7F7F8", display: "inline-block" }} />
                    P50 中位
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "var(--op-ink-secondary)" }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 2,
                        background: "rgba(52, 211, 153, 0.28)",
                        border: "1px solid rgba(52, 211, 153, 0.55)",
                        display: "inline-block",
                      }}
                    />
                    P25-P75
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "var(--op-ink-muted)" }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 2,
                        background: "rgba(52, 211, 153, 0.10)",
                        border: "1px solid rgba(255, 255, 255, 0.14)",
                        display: "inline-block",
                      }}
                    />
                    P10-P90
                  </span>
                </div>
              </div>

              <DualBarrierFanChart
                propTarget={propTarget}
                propMaxDd={propMaxDd}
                propMaxDays={propMaxDays}
                propDdType={propDdType}
                propResult={propResult}
                propRunning={propRunning}
              />
            </div>

            {/* 4-Column KPI Strip (1:1 to prop-portfolio-lab-zh.png) */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                gap: 14,
                paddingTop: 16,
                borderTop: "1px solid var(--op-border)",
              }}
            >
              <div>
                <div className="op-field-label">通关概率</div>
                <div className="op-mono op-text-emerald" style={{ fontSize: 22, fontWeight: 600 }}>
                  {propResult ? `${propResult.single_pass_rate_pct.toFixed(1)}%` : "—"}
                </div>
              </div>
              <div>
                <div className="op-field-label">爆仓概率</div>
                <div className="op-mono op-text-crimson" style={{ fontSize: 22, fontWeight: 600 }}>
                  {propResult ? `${propResult.bust_rate_pct.toFixed(1)}%` : "—"}
                </div>
              </div>
              <div>
                <div className="op-field-label">中位达标天数</div>
                <div className="op-mono" style={{ fontSize: 22, fontWeight: 600 }}>
                  {propResult && propResult.median_days_to_pass > 0
                    ? `${propResult.median_days_to_pass.toFixed(1)}天`
                    : propResult && propResult.avg_days_to_pass > 0
                    ? `${propResult.avg_days_to_pass.toFixed(1)}天`
                    : "—"}
                </div>
              </div>
              <div>
                <div className="op-field-label">组合盈利因子</div>
                <div className="op-mono" style={{ fontSize: 22, fontWeight: 600 }}>
                  {portfolioPf > 0 ? portfolioPf.toFixed(2) : "—"}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Lower 42/58 Split: Return Correlation Matrix + Multi-Strategy Comparison Ledger */}
        <div className="op-grid-42-58">
          {/* Left 42%: Return Correlation Matrix */}
          <div className="op-pane op-pane-border-r" style={{ overflowX: "auto" }}>
            <div style={{ marginBottom: 12 }}>
              <div className="op-section-kicker" style={{ marginBottom: 3, gap: 8 }}>
                <span style={{ color: "var(--op-ink-primary)", fontWeight: 600, fontSize: 15 }}>
                  收益率相关性
                </span>
                <span className="op-badge-emerald op-mono">
                  最大 {maxOffDiagCorr.toFixed(2)}
                </span>
              </div>
              <div className="op-mono op-text-muted" style={{ fontSize: 12 }}>
                日度收益 · {propResult?.hist_days ?? 0}天
              </div>
            </div>

            {!propResult || propResult.strategies.length < 2 ? (
              <div className="op-subcard op-text-muted" style={{ fontSize: 12.5 }}>
                勾选至少 2 个已完成回测的策略，即可自动计算跨策略日度收益相关性矩阵。
              </div>
            ) : (
              <table className="op-table">
                <thead>
                  <tr>
                    <th>策略</th>
                    {propResult.strategies.map((name, idx) => (
                      <th key={idx} className="num op-mono" title={name}>
                        S{idx + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {propResult.correlation_matrix.map((row, rIdx) => (
                    <tr key={rIdx}>
                      <td>
                        <span className="op-badge-neutral op-mono" style={{ marginRight: 7, fontSize: 11 }}>
                          S{rIdx + 1}
                        </span>
                        <span style={{ fontWeight: 500 }}>{propResult.strategies[rIdx]}</span>
                      </td>
                      {row.map((val, cIdx) => {
                        const isDiag = rIdx === cIdx;
                        const isNeg = val < 0;
                        return (
                          <td
                            key={cIdx}
                            className={`num op-mono ${
                              isDiag
                                ? "op-text-emerald"
                                : isNeg
                                ? "op-text-crimson"
                                : "op-text-secondary"
                            }`}
                            style={{
                              background: isDiag
                                ? "var(--op-emerald-wash)"
                                : isNeg
                                ? "var(--op-crimson-wash)"
                                : "transparent",
                            }}
                          >
                            {val.toFixed(2)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Right 58%: Multi-Strategy Comparison Ledger */}
          <div className="op-pane" style={{ overflowX: "auto" }}>
            <div className="op-section-kicker" style={{ marginBottom: 12 }}>
              <span style={{ color: "var(--op-ink-primary)", fontWeight: 600, fontSize: 15 }}>
                多策略对比账本
              </span>
              <span className="op-mono op-text-muted">样本外 · 扣费净值</span>
            </div>

            <table className="op-table">
              <thead>
                <tr>
                  <th>策略</th>
                  <th className="num">净盈亏</th>
                  <th className="num">盈利因子</th>
                  <th className="num">盈亏比</th>
                  <th className="num">胜率</th>
                  <th className="num">最大回撤</th>
                  <th className="num">6 体制</th>
                </tr>
              </thead>
              <tbody>
                {ledgerItems.map(({ strategy, latest_success_run }) => {
                  const m = latest_success_run?.metrics;
                  const netPnl = m?.net_pnl;
                  const maxDdAbs = m?.max_drawdown_abs;
                  const payoff = getPayoffRatio(m);
                  const regimes = m?.diagnostics?.regime_breakdown;
                  const posRegimes = regimes ? regimes.filter((r) => r.net_pnl > 0).length : null;

                  return (
                    <tr key={strategy.id} onClick={() => onSelectStrategy(strategy.id)}>
                      <td style={{ fontWeight: 500, color: "var(--op-ink-primary)" }}>
                        {strategy.name}{" "}
                        <span className="op-mono op-text-secondary" style={{ fontWeight: 400 }}>
                          {strategy.symbol} {strategy.timeframe}
                        </span>
                      </td>
                      <td
                        className={`num op-mono ${
                          netPnl === undefined
                            ? "op-text-muted"
                            : netPnl >= 0
                            ? "op-text-emerald"
                            : "op-text-crimson"
                        }`}
                      >
                        {netPnl === undefined
                          ? "—"
                          : `${netPnl >= 0 ? "+" : "-"}$${Math.abs(Math.round(netPnl)).toLocaleString()}`}
                      </td>
                      <td className="num op-mono">
                        {m?.profit_factor === undefined ? "—" : m.profit_factor.toFixed(2)}
                      </td>
                      <td className="num op-mono op-text-secondary">
                        {m ? payoff.toFixed(2) : "—"}
                      </td>
                      <td className="num op-mono">
                        {m?.win_rate_pct === undefined ? "—" : `${m.win_rate_pct.toFixed(1)}%`}
                      </td>
                      <td className="num op-mono op-text-crimson">
                        {maxDdAbs !== undefined
                          ? `-$${Math.abs(Math.round(maxDdAbs)).toLocaleString()}`
                          : m?.max_drawdown_pct !== undefined
                          ? `${m.max_drawdown_pct.toFixed(2)}%`
                          : "—"}
                      </td>
                      <td className="num">
                        {posRegimes !== null && regimes ? (
                          <span className="op-badge-emerald op-mono">
                            {posRegimes}/{regimes.length}
                          </span>
                        ) : (
                          <span className="op-badge-neutral op-mono">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}

                {ledgerItems.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ textAlign: "center", padding: 36, color: "var(--op-ink-muted)" }}>
                      暂无已完成回测的策略
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
