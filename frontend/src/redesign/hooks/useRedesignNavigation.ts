"use client";

import { useCallback, useEffect, useState } from "react";
import { STRATEGY_LEDGER, type RedesignView } from "../data/mockData";

export function useRedesignNavigation(initialView: RedesignView = "hub") {
  const [activeView, setActiveView] = useState<RedesignView>(initialView);
  const [activeStrategyId, setActiveStrategyId] = useState<string>(STRATEGY_LEDGER[0].id);
  const [commandOpen, setCommandOpen] = useState(false);
  const [mobileDockOpen, setMobileDockOpen] = useState(false);

  const openStrategyInStudio = useCallback((id: string) => {
    setActiveStrategyId(id);
    setActiveView("studio");
    setMobileDockOpen(false);
  }, []);

  const selectView = useCallback((view: RedesignView) => {
    setActiveView(view);
    setMobileDockOpen(false);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setCommandOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return {
    activeView,
    activeStrategyId,
    commandOpen,
    mobileDockOpen,
    setCommandOpen,
    setMobileDockOpen,
    selectView,
    openStrategyInStudio,
  };
}
