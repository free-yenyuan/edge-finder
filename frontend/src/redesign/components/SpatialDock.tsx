"use client";

import React from "react";
import Link from "next/link";
import {
  Activity,
  BarChart3,
  Code2,
  Database,
  LayoutGrid,
  PlayCircle,
  Plus,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import {
  NAV_CATEGORIES,
  NAV_ITEMS,
  STRATEGY_LEDGER,
  type RedesignView,
} from "../data/mockData";

export interface SpatialDockProps {
  readonly activeView: RedesignView;
  readonly activeStrategyId: string;
  readonly mobileOpen: boolean;
  readonly onSelectView: (view: RedesignView) => void;
  readonly onSelectStrategy: (id: string) => void;
  readonly onOpenCommand: () => void;
  readonly onNewStrategy: () => void;
  readonly onCloseMobile: () => void;
}

const VIEW_ICON: Record<RedesignView, React.ReactNode> = {
  hub: <LayoutGrid size={14} strokeWidth={1.5} />,
  studio: <Code2 size={14} strokeWidth={1.5} />,
  prop: <BarChart3 size={14} strokeWidth={1.5} />,
  episodes: <PlayCircle size={14} strokeWidth={1.5} />,
  data: <Database size={14} strokeWidth={1.5} />,
};

export function SpatialDock({
  activeView,
  activeStrategyId,
  mobileOpen,
  onSelectView,
  onSelectStrategy,
  onOpenCommand,
  onNewStrategy,
  onCloseMobile,
}: SpatialDockProps) {
  const pinned = STRATEGY_LEDGER.slice(0, 3);

  return (
    <aside
      className={`op-dock ${mobileOpen ? "mobile-open" : ""}`}
      aria-label="Workspace Navigation"
    >
      <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Link
            href="/"
            className="op-brand-row"
            style={{ flex: 1 }}
            title="Return to EdgeFinder Production Workspace"
          >
            <span className="op-brand-left">
              <span className="op-brand-mark" aria-hidden="true">
                <Activity size={11} strokeWidth={2} />
              </span>
              <span>EdgeFinder</span>
            </span>
            <span className="op-live-dot" aria-label="Engine Ready" />
          </Link>
          <button
            type="button"
            className="op-icon-btn op-mobile-toggle"
            onClick={onCloseMobile}
            aria-label="Close Navigation Drawer"
            style={{ marginBottom: 8 }}
          >
            <X size={14} />
          </button>
        </div>

        <nav className="op-nav-groups" aria-label="Primary Workspaces">
          {NAV_CATEGORIES.map((category) => {
            const items = NAV_ITEMS.filter((item) => item.category === category);
            return (
              <div key={category} className="op-nav-group">
                <div className="op-dock-section-head op-mono">
                  <span>{category}</span>
                </div>
                <div className="op-nav-list">
                  {items.map((item) => {
                    const isActive = activeView === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`op-nav-item ${isActive ? "active" : ""}`}
                        onClick={() => onSelectView(item.id)}
                        aria-current={isActive ? "page" : undefined}
                      >
                        {VIEW_ICON[item.id]}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div>
          <div className="op-dock-section-head op-mono">
            <span>常用策略</span>
            <span>{pinned.length}</span>
          </div>
          <div className="op-pinned-list">
            {pinned.map((strat) => {
              const isSelected = activeView === "studio" && activeStrategyId === strat.id;
              return (
                <button
                  key={strat.id}
                  type="button"
                  className={`op-pinned-item ${isSelected ? "active" : ""}`}
                  onClick={() => onSelectStrategy(strat.id)}
                >
                  <span className="op-mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {strat.instrument} {strat.timeframe.split(" ")[0]} · {strat.shortName}
                  </span>
                  <span
                    className={`op-pinned-dot ${strat.stage.toLowerCase()}`}
                    title={`Validation: ${strat.stage}`}
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="op-dock-footer">
        <div className="op-status-pill op-mono">
          <span className="op-live-dot" />
          <span>12 数据集 · PIT</span>
        </div>

        <div className="op-dock-utility-row">
          <Link
            href="/"
            className="op-utility-btn"
            title="模型设置"
            aria-label="模型设置"
          >
            <SlidersHorizontal size={13} strokeWidth={1.5} />
            <span>模型设置</span>
          </Link>
          <Link
            href="/"
            className="op-utility-btn"
            title="MCP Server"
            aria-label="MCP Server"
          >
            <Terminal size={13} strokeWidth={1.5} />
            <span>MCP</span>
          </Link>
        </div>

        <button type="button" className="op-btn-primary" onClick={onNewStrategy}>
          <Plus size={14} strokeWidth={2} />
          <span>新建策略</span>
        </button>
      </div>
    </aside>
  );
}
