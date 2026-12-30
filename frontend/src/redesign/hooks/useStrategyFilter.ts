"use client";

import { useCallback, useMemo, useState } from "react";
import {
  PROP_PRESETS,
  STRATEGY_LEDGER,
  type InstrumentCode,
  type PropPresetData,
  type ValidationStage,
} from "../data/mockData";

export function useStrategyFilter() {
  const [instrumentFilter, setInstrumentFilter] = useState<"ALL" | InstrumentCode>("ALL");
  const [stageFilter, setStageFilter] = useState<"ALL" | ValidationStage>("ALL");
  const [rangeWindow, setRangeWindow] = useState<"3M" | "6M" | "1Y" | "ALL">("1Y");
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    STRATEGY_LEDGER.filter((s) => s.defaultSelected).map((s) => s.id)
  );
  const [propPresetId, setPropPresetId] = useState<PropPresetData["id"]>("topstep-50k");
  const [riskUsd, setRiskUsd] = useState<number>(250);

  const toggleStrategy = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  }, []);

  const filteredStrategies = useMemo(() => {
    return STRATEGY_LEDGER.filter((s) => {
      if (instrumentFilter !== "ALL" && s.instrument !== instrumentFilter) return false;
      if (stageFilter !== "ALL" && s.stage !== stageFilter) return false;
      return true;
    });
  }, [instrumentFilter, stageFilter]);

  const selectedStrategies = useMemo(
    () => STRATEGY_LEDGER.filter((s) => selectedIds.includes(s.id)),
    [selectedIds]
  );

  const telemetry = useMemo(() => {
    const count = selectedStrategies.length || 1;
    const avgPf = selectedStrategies.reduce((acc, s) => acc + s.profitFactor, 0) / count;
    const avgPayoff = selectedStrategies.reduce((acc, s) => acc + s.payoffRatio, 0) / count;
    const avgWinRate = selectedStrategies.reduce((acc, s) => acc + s.winRatePct, 0) / count;
    const avgSharpe = selectedStrategies.reduce((acc, s) => acc + s.sharpe, 0) / count;
    const worstDd =
      selectedStrategies.length > 0
        ? Math.min(...selectedStrategies.map((s) => s.maxDrawdownPct))
        : 0;
    return {
      count: selectedStrategies.length,
      profitFactor: Number(avgPf.toFixed(2)),
      payoffRatio: Number(avgPayoff.toFixed(2)),
      winRatePct: Number(avgWinRate.toFixed(1)),
      sharpe: Number(avgSharpe.toFixed(2)),
      maxDrawdownPct: Number(worstDd.toFixed(2)),
    };
  }, [selectedStrategies]);

  const activePreset = useMemo(
    () => PROP_PRESETS.find((p) => p.id === propPresetId) ?? PROP_PRESETS[0],
    [propPresetId]
  );

  const propEstimate = useMemo(() => {
    const riskScale = riskUsd / activePreset.defaultRiskUsd;
    const passProb = Math.max(52, Math.min(94, activePreset.passProbPct - (riskScale - 1) * 5.2));
    const breachRisk = Math.max(2.1, Math.min(28, activePreset.breachRiskPct * Math.pow(riskScale, 1.35)));
    const expectedDays = Math.max(5.5, activePreset.expectedDays / Math.max(0.55, riskScale));
    return {
      passProb: Number(passProb.toFixed(1)),
      breachRisk: Number(breachRisk.toFixed(1)),
      expectedDays: Number(expectedDays.toFixed(1)),
      riskPct: Number(((riskUsd / activePreset.accountSizeUsd) * 100).toFixed(2)),
    };
  }, [activePreset, riskUsd]);

  return {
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
    activePreset,
    riskUsd,
    setRiskUsd,
    propEstimate,
  };
}
