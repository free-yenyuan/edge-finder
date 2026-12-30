"use client";

import React from "react";
import "@/redesign/obsidian-precision.css";
import { useRedesignNavigation } from "@/redesign/hooks/useRedesignNavigation";
import { SpatialDock } from "@/redesign/components/SpatialDock";
import { ResearchHubView } from "@/redesign/components/ResearchHubView";
import { StrategyStudioView } from "@/redesign/components/StrategyStudioView";
import { PropPortfolioView } from "@/redesign/components/PropPortfolioView";
import { EpisodesReplayView } from "@/redesign/components/EpisodesReplayView";
import { DataCenterView } from "@/redesign/components/DataCenterView";
import { CommandPaletteModal } from "@/redesign/components/CommandPaletteModal";

export interface RedesignPageProps {
  readonly initialView?: "hub" | "studio" | "prop";
}

function RedesignWorkspace({ initialView = "hub" }: RedesignPageProps) {
  const {
    activeView,
    activeStrategyId,
    commandOpen,
    mobileDockOpen,
    setCommandOpen,
    setMobileDockOpen,
    selectView,
    openStrategyInStudio,
  } = useRedesignNavigation(initialView);

  return (
    <div className="op-root">
      {mobileDockOpen && (
        <div
          className="op-mobile-backdrop"
          aria-hidden="true"
          onClick={() => setMobileDockOpen(false)}
        />
      )}
      <SpatialDock
        activeView={activeView}
        activeStrategyId={activeStrategyId}
        mobileOpen={mobileDockOpen}
        onSelectView={selectView}
        onSelectStrategy={openStrategyInStudio}
        onOpenCommand={() => setCommandOpen(true)}
        onNewStrategy={() => selectView("studio")}
        onCloseMobile={() => setMobileDockOpen(false)}
      />

      {activeView === "hub" ? (
        <ResearchHubView
          onOpenStrategy={openStrategyInStudio}
          onOpenPropLab={() => selectView("prop")}
          onToggleMobileDock={() => setMobileDockOpen((v) => !v)}
        />
      ) : activeView === "studio" ? (
        <StrategyStudioView
          strategyId={activeStrategyId}
          onBackToHub={() => selectView("hub")}
          onToggleMobileDock={() => setMobileDockOpen((v) => !v)}
        />
      ) : activeView === "prop" ? (
        <PropPortfolioView
          onOpenStrategy={openStrategyInStudio}
          onToggleMobileDock={() => setMobileDockOpen((v) => !v)}
        />
      ) : activeView === "episodes" ? (
        <EpisodesReplayView onToggleMobileDock={() => setMobileDockOpen((v) => !v)} />
      ) : (
        <DataCenterView onToggleMobileDock={() => setMobileDockOpen((v) => !v)} />
      )}

      <CommandPaletteModal
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onSelectView={selectView}
        onSelectStrategy={openStrategyInStudio}
      />
    </div>
  );
}

export default function RedesignPage() {
  return <RedesignWorkspace initialView="hub" />;
}
