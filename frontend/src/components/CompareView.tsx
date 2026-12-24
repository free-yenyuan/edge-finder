"use client";

import React from "react";
import { ArrowUpRight } from "lucide-react";
import type { CompareItem } from "@/lib/api";
import { CompareEquityChart } from "./Charts";

export function CompareView({
  items,
  onSelectStrategy,
}: {
  items: CompareItem[];
  onSelectStrategy: (id: string) => void;
}) {
  const series = items
    .filter((i) => i.latest_success_run && i.latest_success_run.equity_curve.length > 1)
    .map((i) => ({
      id: i.strategy.id,
      name: i.strategy.name,
      symbol: i.strategy.symbol,
      initialCapital: i.strategy.initial_capital,
      curve: i.latest_success_run!.equity_curve,
    }));

  return (
    <div className="workbench-pane">
      <div className="pane-header">
        <div className="pane-header-title">
          <h2>多策略回测表现横向对比</h2>
          <span className="badge badge-neutral mono">{items.length} 个策略</span>
        </div>
      </div>

      <div className="workbench-body">
        <CompareEquityChart series={series} />

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>策略名称</th>
                <th>标的 / 周期</th>
                <th>总收益率</th>
                <th>年化 (CAGR)</th>
                <th>Sharpe</th>
                <th>最大回撤</th>
                <th>胜率</th>
                <th>Profit Factor</th>
                <th>交易次数</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map(({ strategy, latest_success_run }) => {
                const m = latest_success_run?.metrics;
                const ret = m?.total_return_pct;
                return (
                  <tr key={strategy.id}>
                    <td style={{ fontWeight: 500 }}>{strategy.name}</td>
                    <td>
                      <span
                        className={`badge ${
                          strategy.market_type === "futures" ? "badge-futures" : "badge-crypto"
                        } mono`}
                      >
                        {strategy.symbol}
                      </span>{" "}
                      <span className="mono text-muted">{strategy.timeframe}</span>
                    </td>
                    <td
                      className={`mono ${
                        ret === undefined ? "text-muted" : ret >= 0 ? "text-emerald" : "text-crimson"
                      }`}
                    >
                      {ret === undefined ? "—" : `${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%`}
                    </td>
                    <td className="mono">
                      {m?.cagr_pct === undefined ? "—" : `${m.cagr_pct.toFixed(1)}%`}
                    </td>
                    <td className="mono">
                      {m?.sharpe_ratio === undefined ? "—" : m.sharpe_ratio.toFixed(2)}
                    </td>
                    <td className="mono text-crimson">
                      {m?.max_drawdown_pct === undefined ? "—" : `${m.max_drawdown_pct.toFixed(2)}%`}
                    </td>
                    <td className="mono">
                      {m?.win_rate_pct === undefined ? "—" : `${m.win_rate_pct.toFixed(1)}%`}
                    </td>
                    <td className="mono">
                      {m?.profit_factor === undefined ? "—" : m.profit_factor.toFixed(2)}
                    </td>
                    <td className="mono">{m?.total_trades ?? "—"}</td>
                    <td>
                      <button
                        className="btn-ghost"
                        onClick={() => onSelectStrategy(strategy.id)}
                      >
                        打开 <ArrowUpRight size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 && (
                <tr>
                  <td colSpan={10} style={{ textAlign: "center", padding: 32, color: "var(--text-muted)" }}>
                    暂无策略，请先点击左侧「新建策略」
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
