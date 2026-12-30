"use client";

import React, { useMemo, useState } from "react";
import { Menu, Play, Search } from "lucide-react";
import {
  CORRELATION_MATRIX,
  PROP_PRESETS,
  STRATEGY_LEDGER,
  type PropPresetData,
} from "../data/mockData";

export interface PropPortfolioViewProps {
  readonly onOpenStrategy: (id: string) => void;
  readonly onToggleMobileDock: () => void;
}

export function PropPortfolioView({
  onOpenStrategy,
  onToggleMobileDock,
}: PropPortfolioViewProps) {
  const [presetId, setPresetId] = useState<PropPresetData["id"]>("topstep-50k");
  const [simSeed, setSimSeed] = useState<number>(0);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    STRATEGY_LEDGER.slice(0, 4).map((s) => s.id)
  );
  const [weights, setWeights] = useState<Record<string, number>>(() =>
    Object.fromEntries(STRATEGY_LEDGER.map((s) => [s.id, s.weightPct || 15]))
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [listMode, setListMode] = useState<"selected" | "all">("all");
  const [contractTier, setContractTier] = useState<"micro" | "mini">("micro");

  const preset = PROP_PRESETS.find((p) => p.id === presetId) ?? PROP_PRESETS[0];

  const toggleConstituent = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  // Inverse-drawdown + Sharpe weighted recommendation
  const recommendedWeights = useMemo(() => {
    const active = STRATEGY_LEDGER.filter((s) => selectedIds.includes(s.id));
    const scores = active.map((s) => s.sharpe / Math.max(1, Math.abs(s.maxDrawdownPct)));
    const sum = scores.reduce((a, b) => a + b, 0) || 1;
    const result: Record<string, number> = {};
    let allocated = 0;
    active.forEach((s, idx) => {
      if (idx === active.length - 1) {
        result[s.id] = Math.max(5, 100 - allocated);
      } else {
        const w = Math.max(5, Math.round((scores[idx] / sum) * 100));
        result[s.id] = w;
        allocated += w;
      }
    });
    return result;
  }, [selectedIds]);

  const applyRecommendedSizing = () => {
    setWeights((prev) => ({ ...prev, ...recommendedWeights }));
  };

  const formatRecommendedContracts = (
    s: (typeof STRATEGY_LEDGER)[number],
    weightPct: number
  ): string => {
    const riskBudgetUsd = preset.defaultRiskUsd * (weightPct / 100) * Math.max(1, selectedIds.length * 0.65);
    if (s.instrument === "BTC") {
      const qty = Math.max(0.05, Math.round((riskBudgetUsd / s.stopPoints) * 20) / 20);
      return `${qty.toFixed(2)} BTC`;
    }
    const pv = contractTier === "micro" ? s.pointValueMicro : s.pointValueMini;
    const sym = contractTier === "micro" ? s.microSymbol : s.instrument;
    const contracts = Math.max(1, Math.floor(riskBudgetUsd / (s.stopPoints * pv)));
    return `${contracts} ${sym}`;
  };

  const constituents = useMemo(
    () => STRATEGY_LEDGER.filter((s) => selectedIds.includes(s.id)),
    [selectedIds]
  );

  const visibleList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return STRATEGY_LEDGER.filter((s) => {
      if (listMode === "selected" && !selectedIds.includes(s.id)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.shortName.toLowerCase().includes(q) ||
        s.instrument.toLowerCase().includes(q)
      );
    });
  }, [listMode, searchQuery, selectedIds]);

  const totalWeight = constituents.reduce((acc, s) => acc + (weights[s.id] ?? 0), 0);

  const passProb = Number((preset.passProbPct + (simSeed % 3) * 0.3).toFixed(1));
  const breachProb = Number(Math.max(2.0, preset.breachRiskPct - (simSeed % 3) * 0.2).toFixed(1));
  const portfolioPf = Number(
    (
      constituents.reduce(
        (acc, s) => acc + s.profitFactor * ((weights[s.id] ?? 0) / Math.max(1, totalWeight)),
        0
      )
    ).toFixed(2)
  );

  const getPairCorr = (i: number, j: number): number => {
    if (i === j) return 1.0;
    const row = CORRELATION_MATRIX[i % CORRELATION_MATRIX.length];
    return row ? row[j % row.length] : 0.12;
  };

  const maxOffDiagCorr = useMemo(() => {
    let maxVal = 0;
    for (let i = 0; i < constituents.length; i++) {
      for (let j = i + 1; j < constituents.length; j++) {
        maxVal = Math.max(maxVal, Math.abs(getPairCorr(i, j)));
      }
    }
    return Number(maxVal.toFixed(2));
  }, [constituents]);

  return (
    <section className="op-viewport" aria-label="Prop and Portfolio Lab">
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "8px 16px" }}>
        <div className="op-strip-title">
          <button
            type="button"
            className="op-icon-btn op-mobile-toggle"
            onClick={onToggleMobileDock}
            aria-label="Toggle Navigation"
          >
            <Menu size={15} />
          </button>
          <span>Prop 组合实验室</span>
          <span className="op-strip-sub">/ 双屏障蒙特卡洛</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div className="op-pill-group" role="group" aria-label="Prop Firm Preset">
            {PROP_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`op-pill op-mono ${presetId === p.id ? "active" : ""}`}
                onClick={() => setPresetId(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="op-btn-primary"
            onClick={() => setSimSeed((s) => s + 1)}
          >
            <Play size={12} />
            <span>运行 10,000 路径模拟</span>
          </button>
        </div>
      </header>

      <div className="op-scroll">
        <div className="op-grid-36-64">
          {/* Left 36%: Scalable Portfolio Assembly & Risk Parameters */}
          <div className="op-pane op-pane-border-r">
            <div className="op-section-kicker op-mono">
              <span>组合构建与风控</span>
              <span>
                已选 {constituents.length} / {STRATEGY_LEDGER.length} · {totalWeight}%
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
              <div>
                <label className="op-field-label" htmlFor="prop-target">
                  目标利润
                </label>
                <input
                  id="prop-target"
                  readOnly
                  value={`$${preset.profitTargetUsd.toLocaleString()}`}
                  className="op-input op-mono op-text-emerald"
                />
              </div>
              <div>
                <label className="op-field-label" htmlFor="prop-dd">
                  追踪回撤
                </label>
                <input
                  id="prop-dd"
                  readOnly
                  value={`$${preset.trailingDdUsd.toLocaleString()}`}
                  className="op-input op-mono op-text-crimson"
                />
              </div>
              <div>
                <label className="op-field-label" htmlFor="prop-daily">
                  日内限亏
                </label>
                <input
                  id="prop-daily"
                  readOnly
                  value={`$${preset.dailyLossLimitUsd.toLocaleString()}`}
                  className="op-input op-mono"
                />
              </div>
              <div>
                <label className="op-field-label" htmlFor="prop-risk">
                  单笔 1R 风险
                </label>
                <input
                  id="prop-risk"
                  readOnly
                  value={`$${preset.defaultRiskUsd} / ${preset.defaultRiskPct.toFixed(2)}%`}
                  className="op-input op-mono"
                />
              </div>
            </div>

            <div className="op-section-kicker op-mono" style={{ marginBottom: 8, gap: 6 }}>
              <span style={{ whiteSpace: "nowrap" }}>
                组合成分 · {constituents.length}/{STRATEGY_LEDGER.length} ({totalWeight}%)
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <div className="op-pill-group" role="group" aria-label="合约规格">
                  <button
                    type="button"
                    className={`op-pill op-mono ${contractTier === "micro" ? "active op-text-emerald" : ""}`}
                    onClick={() => setContractTier("micro")}
                  >
                    Micro 微型
                  </button>
                  <button
                    type="button"
                    className={`op-pill op-mono ${contractTier === "mini" ? "active" : ""}`}
                    onClick={() => setContractTier("mini")}
                  >
                    Mini 迷你
                  </button>
                </div>
                <button
                  type="button"
                  className="op-badge-emerald op-mono"
                  onClick={applyRecommendedSizing}
                  style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                  title="按反回撤风险平价应用推荐权重与仓位"
                >
                  智能推荐
                </button>
              </div>
            </div>

            {/* Search + Selected/All filter for large strategy libraries */}
            <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
              <div style={{ position: "relative", flex: 1 }}>
                <Search
                  size={12}
                  className="op-text-muted"
                  style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)" }}
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter strategies..."
                  aria-label="Filter portfolio strategies"
                  className="op-input"
                  style={{ paddingLeft: 28, paddingTop: 5, paddingBottom: 5, fontSize: 12 }}
                />
              </div>
              <div className="op-pill-group">
                <button
                  type="button"
                  className={`op-pill op-mono ${listMode === "selected" ? "active" : ""}`}
                  onClick={() => setListMode("selected")}
                >
                  Sel ({constituents.length})
                </button>
                <button
                  type="button"
                  className={`op-pill op-mono ${listMode === "all" ? "active" : ""}`}
                  onClick={() => setListMode("all")}
                >
                  All ({STRATEGY_LEDGER.length})
                </button>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                maxHeight: 224,
                overflowY: "auto",
                paddingRight: 4,
              }}
            >
              {visibleList.map((s) => {
                const isSelected = selectedIds.includes(s.id);
                const selectedRank = constituents.findIndex((c) => c.id === s.id);
                const w = weights[s.id] ?? 0;
                const recW = recommendedWeights[s.id] ?? 0;
                const contractStr = formatRecommendedContracts(s, w || recW);
                return (
                  <div
                    key={s.id}
                    className="op-subcard"
                    style={{
                      padding: "8px 10px",
                      opacity: isSelected ? 1 : 0.65,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: isSelected ? 6 : 0,
                        fontSize: 12,
                      }}
                    >
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleConstituent(s.id)}
                          style={{ accentColor: "var(--op-emerald)", cursor: "pointer" }}
                        />
                        {selectedRank >= 0 && (
                          <span className="op-badge-emerald op-mono" style={{ padding: "0 5px", fontSize: 10 }}>
                            S{selectedRank + 1}
                          </span>
                        )}
                        <span style={{ fontWeight: 500 }}>
                          {s.shortName} {s.instrument}
                        </span>
                      </label>
                      <span className="op-mono" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>
                        {isSelected ? (
                          <>
                            <span className="op-text-emerald">
                              {w}% · {contractStr}
                            </span>
                            <span className="op-text-muted" style={{ marginLeft: 6, fontSize: 10 }}>
                              Rec {recW}%
                            </span>
                          </>
                        ) : (
                          <span className="op-text-muted">Excluded</span>
                        )}
                      </span>
                    </div>
                    {isSelected && (
                      <input
                        type="range"
                        min={5}
                        max={60}
                        step={5}
                        value={w}
                        onChange={(e) =>
                          setWeights((prev) => ({ ...prev, [s.id]: Number(e.target.value) }))
                        }
                        aria-label={`${s.shortName} weight percentage`}
                        className="op-range"
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <div
              className="op-subcard op-mono"
              style={{
                marginTop: 10,
                padding: "8px 10px",
                fontSize: 11,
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
              <span className="op-text-primary">
                {constituents
                  .map((s) => formatRecommendedContracts(s, recommendedWeights[s.id] ?? 25))
                  .join(" · ")}
              </span>
            </div>
          </div>

          {/* Right 64%: Dual-Barrier Monte Carlo Fan Chart */}
          <div className="op-pane" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <div>
              <div className="op-section-kicker">
                <span>First-Hitting-Time Dual-Barrier Monte Carlo</span>
                <span className="op-mono">P10 / P25 / P50 / P75 / P90</span>
              </div>

              <svg
                viewBox="0 0 640 200"
                style={{ width: "100%", height: 210, display: "block" }}
                role="img"
                aria-label="Dual-barrier Monte Carlo fan chart"
              >
                <line
                  x1="0"
                  y1="26"
                  x2="640"
                  y2="26"
                  stroke="var(--op-emerald)"
                  strokeDasharray="4 4"
                  strokeWidth="1"
                />
                <text x="634" y="18" textAnchor="end" fill="var(--op-emerald)" fontSize="10.5" className="op-mono">
                  PROFIT TARGET +${preset.profitTargetUsd.toLocaleString()}
                </text>

                <line x1="0" y1="112" x2="640" y2="112" stroke="var(--op-border-strong)" strokeWidth="1" />

                <line
                  x1="0"
                  y1="178"
                  x2="640"
                  y2="178"
                  stroke="var(--op-crimson)"
                  strokeDasharray="4 4"
                  strokeWidth="1"
                />
                <text x="634" y="170" textAnchor="end" fill="var(--op-crimson)" fontSize="10.5" className="op-mono">
                  TRAILING BREACH -${preset.trailingDdUsd.toLocaleString()}
                </text>

                <polygon
                  points="20,112 200,72 420,42 620,26 620,148 420,136 200,126"
                  fill="var(--op-emerald)"
                  fillOpacity="0.08"
                />
                <polygon
                  points="20,112 200,86 420,62 620,42 620,108 420,104 200,106"
                  fill="var(--op-emerald)"
                  fillOpacity="0.16"
                />
                <polyline
                  fill="none"
                  stroke="var(--op-ink-primary)"
                  strokeWidth="2"
                  points="20,112 160,96 320,76 480,62 620,54"
                />
              </svg>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                gap: 12,
                paddingTop: 14,
                borderTop: "1px solid var(--op-border)",
              }}
            >
              <div>
                <div className="op-field-label">通关概率</div>
                <div className="op-mono op-text-emerald" style={{ fontSize: 18, fontWeight: 600 }}>
                  {passProb}%
                </div>
              </div>
              <div>
                <div className="op-field-label">爆仓概率</div>
                <div className="op-mono op-text-crimson" style={{ fontSize: 18, fontWeight: 600 }}>
                  {breachProb}%
                </div>
              </div>
              <div>
                <div className="op-field-label">中位达标天数</div>
                <div className="op-mono" style={{ fontSize: 18, fontWeight: 600 }}>
                  {preset.expectedDays}天
                </div>
              </div>
              <div>
                <div className="op-field-label">组合盈利因子</div>
                <div className="op-mono" style={{ fontSize: 18, fontWeight: 600 }}>
                  {portfolioPf.toFixed(2)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Asymmetric 42/58 Analytics Section */}
        <div className="op-grid-42-58">
          <div className="op-pane op-pane-border-r" style={{ overflowX: "auto" }}>
            <div style={{ marginBottom: 12 }}>
              <div className="op-section-kicker op-mono" style={{ marginBottom: 3, gap: 8 }}>
                <span style={{ whiteSpace: "nowrap", color: "var(--op-ink-primary)", fontWeight: 600 }}>
                  收益率相关性
                </span>
                <span className="op-badge-emerald op-mono" style={{ whiteSpace: "nowrap" }}>
                  最大 {maxOffDiagCorr.toFixed(2)}
                </span>
              </div>
              <div className="op-mono op-text-muted" style={{ fontSize: 10.5 }}>
                日度收益 · 252天
              </div>
            </div>

            {constituents.length < 2 ? (
              <p className="op-text-muted" style={{ fontSize: 12 }}>
                Select at least 2 strategies to compute pairwise return correlation.
              </p>
            ) : (
              <table className="op-table">
                <thead>
                  <tr>
                    <th>Strategy</th>
                    {constituents.map((s, idx) => (
                      <th key={s.id} className="num op-mono" title={s.name}>
                        S{idx + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {constituents.map((s, rIdx) => (
                    <tr key={s.id} onClick={() => onOpenStrategy(s.id)}>
                      <td>
                        <span className="op-mono op-text-emerald" style={{ marginRight: 7, fontSize: 11 }}>
                          S{rIdx + 1}
                        </span>
                        <span>{s.shortName}</span>
                      </td>
                      {constituents.map((col, cIdx) => {
                        const val = getPairCorr(rIdx, cIdx);
                        return (
                          <td
                            key={col.id}
                            className={`num op-mono ${
                              val === 1
                                ? "op-text-emerald"
                                : val < 0
                                ? "op-text-crimson"
                                : "op-text-secondary"
                            }`}
                            style={{
                              background:
                                val === 1
                                  ? "var(--op-emerald-wash)"
                                  : val < 0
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

          <div className="op-pane">
            <div className="op-section-kicker op-mono">
              <span>多策略对比账本</span>
              <span>样本外 · 扣费净值</span>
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
                {constituents.map((s, idx) => (
                  <tr key={s.id} onClick={() => onOpenStrategy(s.id)}>
                    <td style={{ fontWeight: 500 }}>
                      <span className="op-mono op-text-muted" style={{ marginRight: 6, fontSize: 11 }}>
                        S{idx + 1}
                      </span>
                      {s.shortName} {s.instrument}
                    </td>
                    <td className="num op-mono op-text-emerald">
                      +${s.netPnlUsd.toLocaleString()}
                    </td>
                    <td className="num op-mono">{s.profitFactor.toFixed(2)}</td>
                    <td className="num op-mono op-text-secondary">{s.payoffRatio.toFixed(2)}</td>
                    <td className="num op-mono">{s.winRatePct.toFixed(1)}%</td>
                    <td className="num op-mono op-text-crimson">
                      -${Math.abs(s.maxDdUsd).toLocaleString()}
                    </td>
                    <td className="num">
                      <span className="op-badge-emerald op-mono">{s.regimeScore}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
