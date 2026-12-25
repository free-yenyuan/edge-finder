"use client";

import React, { useMemo, useState } from "react";
import { ArrowRight, Plus, Search, Sparkles } from "lucide-react";
import type { DatasetInfo, Strategy } from "@/lib/api";

function MiniSparkline({ values, positive }: { values?: number[]; positive: boolean }) {
  const color = positive ? "#10b981" : "#ef4444";
  const fill = positive ? "rgba(16, 185, 129, 0.12)" : "rgba(239, 68, 68, 0.12)";

  if (!values || values.length < 2) {
    return (
      <svg viewBox="0 0 320 52" width="100%" height="52" style={{ display: "block" }}>
        <line
          x1="2"
          y1="28"
          x2="318"
          y2="28"
          stroke="rgba(255,255,255,0.12)"
          strokeDasharray="4 4"
          strokeWidth="1.5"
        />
      </svg>
    );
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const w = 320;
  const h = 52;
  const padY = 5;

  const points = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * (w - 4) + 2;
    const y = h - padY - ((v - min) / range) * (h - padY * 2);
    return { x, y };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${h} L${points[0].x.toFixed(1)},${h} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} style={{ display: "block" }}>
      <path d={areaPath} fill={fill} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

const HIGH_FREQ_TFS = new Set(["1s", "5s", "15s", "30s", "1m", "3m", "5m"]);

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
  const [sortBy, setSortBy] = useState<"sharpe" | "return" | "updated">("sharpe");
  const [query, setQuery] = useState("");

  const stats = useMemo(() => {
    const total = strategies.length;
    const winners = strategies.filter(
      (s) => (s.latest_run?.metrics?.total_return_pct ?? -Infinity) > 0
    ).length;
    let bestStrat: Strategy | null = null;
    let bestSharpe = -Infinity;
    for (const s of strategies) {
      const sr = s.latest_run?.metrics?.sharpe_ratio;
      if (sr !== undefined && sr > bestSharpe) {
        bestSharpe = sr;
        bestStrat = s;
      }
    }
    const gapsTotal = datasets.reduce((acc, d) => acc + (d.gap_count ?? 0), 0);
    return { total, winners, bestStrat, bestSharpe, gapsTotal };
  }, [strategies, datasets]);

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
          return (
            (b.latest_run?.metrics?.sharpe_ratio ?? -999) -
            (a.latest_run?.metrics?.sharpe_ratio ?? -999)
          );
        }
        if (sortBy === "return") {
          return (
            (b.latest_run?.metrics?.total_return_pct ?? -999) -
            (a.latest_run?.metrics?.total_return_pct ?? -999)
          );
        }
        return b.updated_at.localeCompare(a.updated_at);
      });
  }, [strategies, filter, sortBy, query]);

  const futuresCount = strategies.filter((s) => s.market_type === "futures").length;
  const cryptoCount = strategies.filter((s) => s.market_type === "crypto").length;
  const hfCount = strategies.filter((s) => HIGH_FREQ_TFS.has(s.timeframe)).length;

  return (
    <div className="hub-page">
      {/* Editorial Hero Bar */}
      <section className="hub-hero">
        <div>
          <h1 className="editorial-title">量化策略研发库</h1>
          <p className="hub-subtitle">
            点击任意策略卡片进入 AI 对话迭代与 Backtrader 完整投研报告工作台
          </p>
        </div>

        <div className="hub-summary mono">
          <div className="hub-sum-item">
            <span className="hub-sum-label">策略总数</span>
            <span className="hub-sum-value">{stats.total}</span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">正收益策略</span>
            <span className="hub-sum-value text-emerald">
              {stats.winners} / {stats.total}
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">最高夏普</span>
            <span className="hub-sum-value">
              {stats.bestStrat ? (
                <>
                  {stats.bestSharpe.toFixed(2)}{" "}
                  <span className="hub-sum-sub">
                    {stats.bestStrat.symbol}·{stats.bestStrat.timeframe}
                  </span>
                </>
              ) : (
                "—"
              )}
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">本地行情库</span>
            <span className="hub-sum-value">
              {datasets.length} 组{" "}
              <span
                className="hub-sum-sub"
                style={{ color: stats.gapsTotal === 0 ? "var(--emerald)" : "var(--amber)" }}
              >
                {stats.gapsTotal === 0 ? "完整" : `${stats.gapsTotal} 缺口`}
              </span>
            </span>
          </div>
        </div>
      </section>

      {/* Filter & Sort Toolbar */}
      <section className="hub-toolbar">
        <div className="hub-filter-pills">
          <button
            type="button"
            className={`hub-pill ${filter === "all" ? "active" : ""}`}
            onClick={() => setFilter("all")}
          >
            全部策略 ({strategies.length})
          </button>
          <button
            type="button"
            className={`hub-pill ${filter === "futures" ? "active" : ""}`}
            onClick={() => setFilter("futures")}
          >
            CME 期货 ({futuresCount})
          </button>
          <button
            type="button"
            className={`hub-pill ${filter === "crypto" ? "active" : ""}`}
            onClick={() => setFilter("crypto")}
          >
            加密货币 ({cryptoCount})
          </button>
          {hfCount > 0 && (
            <button
              type="button"
              className={`hub-pill ${filter === "hf" ? "active" : ""}`}
              onClick={() => setFilter("hf")}
            >
              高频秒级 / 分钟级 ({hfCount})
            </button>
          )}
        </div>

        <div className="hub-toolbar-right">
          <div className="hub-search">
            <Search size={13} className="text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索策略名或标的..."
            />
          </div>
          <select
            className="hub-sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "sharpe" | "return" | "updated")}
            aria-label="排序方式"
          >
            <option value="sharpe">按夏普比率排序</option>
            <option value="return">按总收益率排序</option>
            <option value="updated">按最近更新排序</option>
          </select>
          {strategies.length >= 2 && (
            <button type="button" className="btn-secondary" onClick={onOpenCompare}>
              横向对比
            </button>
          )}
        </div>
      </section>

      {/* Strategy Cards Grid */}
      {filtered.length === 0 ? (
        <div className="hub-empty">
          <Sparkles size={28} className="text-emerald" />
          <div style={{ fontSize: 16, fontWeight: 600 }}>
            {strategies.length === 0 ? "还没有量化策略" : "没有符合筛选条件的策略"}
          </div>
          <p className="text-muted" style={{ fontSize: 13 }}>
            {strategies.length === 0
              ? "创建一个新策略，使用 AI Agent 自动编写 Backtrader 代码并回测。"
              : "尝试切换筛选分类或清空搜索关键词。"}
          </p>
          {strategies.length === 0 && (
            <button type="button" className="btn-primary" onClick={onNewStrategy}>
              <Plus size={15} /> 新建第一个策略
            </button>
          )}
        </div>
      ) : (
        <section className="hub-grid">
          {filtered.map((s) => {
            const m = s.latest_run?.metrics;
            const ret = m?.total_return_pct;
            const sharpe = m?.sharpe_ratio;
            const dd = m?.max_drawdown_pct;
            const winRate = m?.win_rate_pct;
            const pf = m?.profit_factor;
            const trades = m?.total_trades;
            const isPositive = (ret ?? 0) >= 0;
            const isTop = stats.bestStrat?.id === s.id && (ret ?? 0) > 0;

            return (
              <article
                key={s.id}
                className={`hub-card ${isTop ? "featured" : ""}`}
                onClick={() => onSelectStrategy(s.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectStrategy(s.id);
                  }
                }}
              >
                <div>
                  <div className="hub-card-top">
                    <div className="hub-card-tags mono">
                      <span
                        className={`badge ${
                          s.market_type === "futures" ? "badge-futures" : "badge-crypto"
                        }`}
                      >
                        {s.symbol}
                      </span>
                      <span className="badge badge-neutral">{s.timeframe}</span>
                    </div>
                    <span className="hub-card-ver mono">
                      {s.latest_run
                        ? `v${s.latest_run.version}${trades !== undefined ? ` · ${trades} 笔` : ""}`
                        : "未回测"}
                    </span>
                  </div>

                  <h2 className="hub-card-name">{s.name}</h2>
                  <p className="hub-card-desc">
                    {s.description || `${s.symbol} (${s.timeframe}) Backtrader 量化交易策略`}
                  </p>
                </div>

                <div className="hub-card-spark">
                  <MiniSparkline values={s.latest_run?.sparkline} positive={isPositive} />
                </div>

                <div>
                  <div className="hub-card-metrics mono">
                    <div className="hub-m-col">
                      <span className="hub-m-label">总收益率</span>
                      <span
                        className={`hub-m-val ${
                          ret === undefined
                            ? "text-muted"
                            : ret >= 0
                            ? "text-emerald"
                            : "text-crimson"
                        }`}
                      >
                        {ret === undefined ? "—" : `${ret >= 0 ? "+" : ""}${ret.toFixed(2)}%`}
                      </span>
                    </div>
                    <div className="hub-m-col">
                      <span className="hub-m-label">Sharpe</span>
                      <span className="hub-m-val">
                        {sharpe === undefined ? "—" : sharpe.toFixed(2)}
                      </span>
                    </div>
                    <div className="hub-m-col">
                      <span className="hub-m-label">最大回撤</span>
                      <span className="hub-m-val text-crimson">
                        {dd === undefined ? "—" : `${dd.toFixed(1)}%`}
                      </span>
                    </div>
                  </div>

                  <div className="hub-card-foot">
                    <span className="mono text-muted">
                      {winRate !== undefined && pf !== undefined
                        ? `胜率 ${winRate.toFixed(1)}% · PF ${pf.toFixed(2)}`
                        : `初始资金 $${s.initial_capital.toLocaleString()}`}
                    </span>
                    <span className={`hub-enter-link ${!isPositive && ret !== undefined ? "neg" : ""}`}>
                      {!isPositive && ret !== undefined ? "去优化" : "进入工作台"}{" "}
                      <ArrowRight size={13} />
                    </span>
                  </div>
                </div>
              </article>
            );
          })}

          {/* New Strategy Ghost Card */}
          <button type="button" className="hub-card-add" onClick={onNewStrategy}>
            <div className="hub-add-icon">
              <Plus size={20} />
            </div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>新建量化策略</div>
            <div className="text-muted" style={{ fontSize: 12 }}>
              选择 CME 期货或加密货币标的与周期，由 AI 协助研发
            </div>
          </button>
        </section>
      )}
    </div>
  );
}
