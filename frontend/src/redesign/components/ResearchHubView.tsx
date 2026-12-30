"use client";

import React from "react";
import { Menu } from "lucide-react";
import {
  PROP_PRESETS,
  type InstrumentCode,
  type ValidationStage,
} from "../data/mockData";
import { useStrategyFilter } from "../hooks/useStrategyFilter";
import { EquityOverlayChart } from "./EquityOverlayChart";

export interface ResearchHubViewProps {
  readonly onOpenStrategy: (id: string) => void;
  readonly onOpenPropLab: () => void;
  readonly onToggleMobileDock: () => void;
}

const INSTRUMENTS: readonly ("ALL" | InstrumentCode)[] = ["ALL", "NQ", "ES", "GC", "BTC"];
const STAGES: readonly ("ALL" | ValidationStage)[] = ["ALL", "FULL", "OOS", "IS"];

function MicroSparkline({ points, active }: { readonly points: readonly number[]; readonly active: boolean }) {
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = Math.max(1, max - min);
  const d = points
    .map((p, i) => {
      const x = (i / Math.max(1, points.length - 1)) * 56;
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

export function ResearchHubView({
  onOpenStrategy,
  onOpenPropLab,
  onToggleMobileDock,
}: ResearchHubViewProps) {
  const {
    instrumentFilter,
    setInstrumentFilter,
    stageFilter,
    setStageFilter,
    rangeWindow,
    setRangeWindow,
    selectedIds,
    toggleStrategy,
    filteredStrategies,
    selectedStrategies,
    telemetry,
    propPresetId,
    setPropPresetId,
    riskUsd,
    setRiskUsd,
    propEstimate,
  } = useStrategyFilter();

  return (
    <section className="op-viewport" aria-label="Research Hub">
      <header className="op-strip">
        <div className="op-strip-title">
          <button
            type="button"
            className="op-icon-btn op-mobile-toggle"
            onClick={onToggleMobileDock}
            aria-label="Toggle Navigation"
          >
            <Menu size={15} />
          </button>
          <span>策略总览</span>
          <span className="op-strip-sub">/ 策略注册库</span>
          <span className="op-badge-emerald op-mono">{filteredStrategies.length} 个策略</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="op-pill-group" role="group" aria-label="Instrument Filter">
            {INSTRUMENTS.map((inst) => (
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

          <div className="op-pill-group" role="group" aria-label="Validation Stage Filter">
            {STAGES.map((st) => (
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
              <span className="op-kv-value op-mono">{telemetry.profitFactor.toFixed(2)}</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合盈亏比</span>
              <span className="op-kv-value op-mono">{telemetry.payoffRatio.toFixed(2)}</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合胜率</span>
              <span className="op-kv-value op-mono">{telemetry.winRatePct.toFixed(1)}%</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">组合夏普</span>
              <span className="op-kv-value op-mono op-text-emerald">{telemetry.sharpe.toFixed(2)}</span>
            </div>
            <div className="op-kv-row">
              <span className="op-kv-label">最大回撤</span>
              <span className="op-kv-value op-mono op-text-crimson">
                {telemetry.maxDrawdownPct.toFixed(2)}%
              </span>
            </div>
          </div>

          <div className="op-pane">
            <EquityOverlayChart
              strategies={selectedStrategies}
              rangeWindow={rangeWindow}
              onChangeRange={setRangeWindow}
            />
          </div>
        </div>

        <div className="op-grid-68-32">
          <div className="op-pane op-pane-border-r" style={{ padding: "8px 14px 16px" }}>
            <table className="op-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }} aria-label="Overlay Toggle" />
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
                {filteredStrategies.map((s) => {
                  const checked = selectedIds.includes(s.id);
                  return (
                    <tr key={s.id} onClick={() => onOpenStrategy(s.id)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleStrategy(s.id)}
                          aria-label={`Overlay ${s.name}`}
                          style={{ accentColor: "var(--op-emerald)", cursor: "pointer" }}
                        />
                      </td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ fontWeight: 500 }}>{s.shortName}</span>
                          <span className="op-badge-neutral op-mono">
                            {s.instrument} {s.timeframe.split(" ")[0]}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span
                          className={
                            s.stage === "FULL"
                              ? "op-badge-emerald op-mono"
                              : "op-badge-neutral op-mono"
                          }
                        >
                          {s.stage}
                        </span>
                      </td>
                      <td className="num op-mono">{s.profitFactor.toFixed(2)}</td>
                      <td className="num op-mono op-text-secondary">{s.payoffRatio.toFixed(2)}</td>
                      <td className="num op-mono">{s.winRatePct.toFixed(1)}%</td>
                      <td className={`num op-mono ${s.sharpe >= 2.4 ? "op-text-emerald" : ""}`}>
                        {s.sharpe.toFixed(2)}
                      </td>
                      <td className="num op-mono op-text-crimson">
                        {s.maxDrawdownPct.toFixed(2)}%
                      </td>
                      <td className="num">
                        <MicroSparkline points={s.sparkline} active={checked} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <aside className="op-pane" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 16 }}>
            <div>
              <div className="op-section-kicker op-mono">
                <span>Prop 考核快检</span>
                <span>FHT 双屏障</span>
              </div>

              <div className="op-pill-group" style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(3, 1fr)", marginBottom: 14 }}>
                {PROP_PRESETS.slice(0, 3).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`op-pill op-mono ${propPresetId === preset.id ? "active" : ""}`}
                    onClick={() => {
                      setPropPresetId(preset.id);
                      setRiskUsd(preset.defaultRiskUsd);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="op-subcard" style={{ marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                  <label htmlFor="hub-risk-slider" className="op-field-label" style={{ marginBottom: 0 }}>
                    单笔 1R 风险
                  </label>
                  <span className="op-mono" style={{ fontSize: 12 }}>
                    ${riskUsd} / {propEstimate.riskPct.toFixed(2)}%
                  </span>
                </div>
                <input
                  id="hub-risk-slider"
                  type="range"
                  min={100}
                  max={600}
                  step={25}
                  value={riskUsd}
                  onChange={(e) => setRiskUsd(Number(e.target.value))}
                  className="op-range"
                />
              </div>

              <div className="op-kv-row">
                <span className="op-kv-label">通关概率</span>
                <span className="op-kv-value op-mono op-text-emerald">
                  {propEstimate.passProb.toFixed(1)}%
                </span>
              </div>
              <div className="op-kv-row">
                <span className="op-kv-label">爆仓风险</span>
                <span className="op-kv-value op-mono op-text-crimson">
                  {propEstimate.breachRisk.toFixed(1)}%
                </span>
              </div>
              <div className="op-kv-row">
                <span className="op-kv-label">预计达标天数</span>
                <span className="op-kv-value op-mono">{propEstimate.expectedDays.toFixed(1)}d</span>
              </div>
            </div>

            <button
              type="button"
              className="op-btn-secondary"
              style={{ width: "100%" }}
              onClick={onOpenPropLab}
            >
              进入 Prop 组合实验室
            </button>
          </aside>
        </div>
      </div>
    </section>
  );
}
