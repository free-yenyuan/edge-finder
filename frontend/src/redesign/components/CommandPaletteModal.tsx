"use client";

import React, { useState } from "react";
import { Search } from "lucide-react";
import { NAV_ITEMS, STRATEGY_LEDGER, type RedesignView } from "../data/mockData";

export interface CommandPaletteModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSelectView: (view: RedesignView) => void;
  readonly onSelectStrategy: (id: string) => void;
}

export function CommandPaletteModal({
  open,
  onClose,
  onSelectView,
  onSelectStrategy,
}: CommandPaletteModalProps) {
  const [query, setQuery] = useState("");

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const matchingViews = NAV_ITEMS.filter(
    (v) =>
      !q ||
      v.label.toLowerCase().includes(q) ||
      v.category.toLowerCase().includes(q)
  );
  const matchingStrats = STRATEGY_LEDGER.filter(
    (s) =>
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.instrument.toLowerCase().includes(q) ||
      s.timeframe.toLowerCase().includes(q)
  );

  return (
    <div
      className="op-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={onClose}
    >
      <div className="op-modal" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "12px 14px",
            borderBottom: "1px solid var(--op-border)",
          }}
        >
          <Search size={14} className="op-text-muted" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to workspace or strategy..."
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              color: "var(--op-ink-primary)",
              fontSize: 13,
            }}
          />
          <span className="op-kbd op-mono">ESC</span>
        </div>

        <div style={{ padding: 10, maxHeight: 340, overflowY: "auto" }}>
          <div className="op-dock-section-head op-mono">Workspaces</div>
          {matchingViews.map((v) => (
            <button
              key={v.id}
              type="button"
              className="op-nav-item"
              onClick={() => {
                onSelectView(v.id);
                onClose();
              }}
            >
              <span className="op-nav-idx op-mono">{v.category.slice(0, 4)}</span>
              <span>{v.label}</span>
            </button>
          ))}

          <div className="op-dock-section-head op-mono" style={{ marginTop: 10 }}>
            Strategies
          </div>
          {matchingStrats.map((s) => (
            <button
              key={s.id}
              type="button"
              className="op-pinned-item"
              onClick={() => {
                onSelectStrategy(s.id);
                onClose();
              }}
            >
              <span>
                {s.instrument} {s.timeframe} · {s.name}
              </span>
              <span className="op-mono op-text-emerald">PF {s.profitFactor.toFixed(2)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
