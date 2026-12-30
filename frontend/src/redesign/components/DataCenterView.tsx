"use client";

import React, { useMemo, useState } from "react";
import { Menu } from "lucide-react";
import { DATASET_GROUPS, type InstrumentCode } from "../data/mockData";

export interface DataCenterViewProps {
  readonly onToggleMobileDock: () => void;
}

type MarketFilter = "all" | "futures" | "crypto" | "gaps";
type IngestTab = "local" | "upload" | "binance";

export function DataCenterView({ onToggleMobileDock }: DataCenterViewProps) {
  const [marketFilter, setMarketFilter] = useState<MarketFilter>("all");
  const [ingestTab, setIngestTab] = useState<IngestTab>("local");
  const [localPath, setLocalPath] = useState<string>("D:\\databento\\GLBX-MDP3-NQ\\");
  const [targetSymbol, setTargetSymbol] = useState<InstrumentCode>("NQ");
  const [targetTf, setTargetTf] = useState<string>("1s MBO");
  const [filterSnapshot, setFilterSnapshot] = useState<boolean>(true);
  const [realTradeOnly, setRealTradeOnly] = useState<boolean>(true);

  const visibleGroups = useMemo(() => {
    return DATASET_GROUPS.filter((g) => {
      if (marketFilter === "futures" && g.market !== "futures") return false;
      if (marketFilter === "crypto" && g.market !== "crypto") return false;
      if (marketFilter === "gaps" && !g.datasets.some((d) => d.gaps > 0)) return false;
      return true;
    });
  }, [marketFilter]);

  return (
    <section className="op-viewport" aria-label="MBO 数据中心">
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "8px 16px" }}>
        <div className="op-strip-title">
          <button
            type="button"
            className="op-icon-btn op-mobile-toggle"
            onClick={onToggleMobileDock}
            aria-label="切换导航"
          >
            <Menu size={15} />
          </button>
          <span>数据中心</span>
          <span className="op-strip-sub">/ MBO 与多周期本地行情库</span>
          <span className="op-badge-neutral op-mono">12 数据集 · 1.84 GB</span>
        </div>

        <div className="op-pill-group" role="group" aria-label="市场筛选">
          {(
            [
              ["all", "全部"],
              ["futures", "CME 期货"],
              ["crypto", "加密货币"],
              ["gaps", "仅看缺口"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`op-pill ${marketFilter === id ? "active" : ""}`}
              onClick={() => setMarketFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="op-scroll">
        <div className="op-grid-68-32" style={{ minHeight: "calc(100dvh - 70px)" }}>
          {/* Left 68%: Instrument Dataset Registry & Coverage Matrix */}
          <div className="op-pane op-pane-border-r" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            {visibleGroups.map((group) => (
              <div key={group.symbol} style={{ borderBottom: "1px solid var(--op-border)", paddingBottom: 14 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    marginBottom: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                    <span className="op-mono">{group.symbol}</span>
                    <span className="op-text-muted" style={{ margin: "0 6px" }}>·</span>
                    <span>{group.name}</span>
                  </div>

                  <div style={{ display: "flex", gap: 4 }}>
                    {group.timeframes.map((t) => (
                      <span
                        key={t.tf}
                        className={`op-mono ${
                          t.status === "native"
                            ? "op-badge-emerald"
                            : t.status === "missing"
                            ? "op-badge-crimson"
                            : "op-badge-neutral"
                        }`}
                      >
                        {t.tf}
                      </span>
                    ))}
                  </div>
                </div>

                <table className="op-table">
                  <tbody>
                    {group.datasets.map((d) => (
                      <tr key={d.id}>
                        <td className="op-mono" style={{ width: 130 }}>
                          {d.timeframe} · <span className="op-text-secondary">{d.tier}</span>
                        </td>
                        <td className="num op-mono">{d.barsLabel}</td>
                        <td className="num op-mono op-text-secondary">{d.sizeLabel}</td>
                        <td className="op-mono op-text-muted" style={{ fontSize: 11.5 }}>
                          {d.rangeLabel}
                        </td>
                        <td style={{ width: 92 }}>
                          <div
                            style={{
                              height: 5,
                              borderRadius: 3,
                              background: "var(--op-surface)",
                              overflow: "hidden",
                              display: "flex",
                            }}
                          >
                            <div style={{ flex: 3, background: "var(--op-emerald)" }} />
                            {d.gaps > 0 && <div style={{ flex: 1, background: "var(--op-crimson)" }} />}
                            <div style={{ flex: 2, background: "var(--op-emerald)" }} />
                          </div>
                        </td>
                        <td className="num">
                          <span className={d.gaps === 0 ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"}>
                            {d.gaps} 缺口
                          </span>
                        </td>
                        <td className="num op-mono op-text-muted" style={{ fontSize: 11 }}>
                          {d.scanMs}ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>

          {/* Right 32%: Multi-Source Ingest Console */}
          <aside className="op-pane" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 16 }}>
            <div>
              <div className="op-tabs" style={{ padding: 0, marginBottom: 14 }} role="tablist">
                {(
                  [
                    ["local", "本地 MBO 目录"],
                    ["upload", "分片上传"],
                    ["binance", "Binance 同步"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={ingestTab === id}
                    className={`op-tab ${ingestTab === id ? "active" : ""}`}
                    onClick={() => setIngestTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {ingestTab === "local" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <p className="op-text-secondary" style={{ fontSize: 12, lineHeight: 1.55 }}>
                    面向 Databento GLBX.MDP3 本地目录的零拷贝流式编译引擎，直接生成 PIT 因果隔离 Parquet 分区。
                  </p>

                  <div>
                    <label className="op-field-label" htmlFor="dc-local-path">
                      本地目录路径
                    </label>
                    <input
                      id="dc-local-path"
                      type="text"
                      value={localPath}
                      onChange={(e) => setLocalPath(e.target.value)}
                      className="op-input op-mono"
                    />
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div>
                      <label className="op-field-label" htmlFor="dc-sym">
                        目标品种
                      </label>
                      <select
                        id="dc-sym"
                        value={targetSymbol}
                        onChange={(e) => setTargetSymbol(e.target.value as InstrumentCode)}
                        className="op-input op-mono"
                      >
                        <option value="NQ">NQ</option>
                        <option value="ES">ES</option>
                        <option value="GC">GC</option>
                      </select>
                    </div>
                    <div>
                      <label className="op-field-label" htmlFor="dc-tf">
                        输出周期
                      </label>
                      <select
                        id="dc-tf"
                        value={targetTf}
                        onChange={(e) => setTargetTf(e.target.value)}
                        className="op-input op-mono"
                      >
                        <option value="1s MBO">1s MBO</option>
                        <option value="1m">1m</option>
                        <option value="5m">5m</option>
                      </select>
                    </div>
                  </div>

                  <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={filterSnapshot}
                      onChange={(e) => setFilterSnapshot(e.target.checked)}
                      style={{ accentColor: "var(--op-emerald)" }}
                    />
                    <span className="op-text-secondary">自动过滤跨期价差与 F_SNAPSHOT 快照行</span>
                  </label>

                  <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={realTradeOnly}
                      onChange={(e) => setRealTradeOnly(e.target.checked)}
                      style={{ accentColor: "var(--op-emerald)" }}
                    />
                    <span className="op-text-secondary">仅保留主力单腿成交构建 OHLC</span>
                  </label>

                  <button type="button" className="op-btn-primary" style={{ width: "100%", marginTop: 4 }}>
                    开始流式编译入库
                  </button>
                </div>
              ) : ingestTab === "upload" ? (
                <div className="op-subcard" style={{ textAlign: "center", padding: "28px 16px" }}>
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>拖拽 .parquet / .csv.gz 至此</div>
                  <p className="op-text-muted" style={{ fontSize: 12 }}>
                    支持 16MB×4 并发分片直传与自动品种周期识别
                  </p>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <p className="op-text-secondary" style={{ fontSize: 12 }}>
                    一键拉取 Binance 永续合约多周期 OHLCV 行情到本地 Parquet 仓库。
                  </p>
                  <button type="button" className="op-btn-primary" style={{ width: "100%" }}>
                    同步 BTC / ETH / SOL 行情
                  </button>
                </div>
              )}
            </div>

            <div className="op-subcard op-mono" style={{ fontSize: 11.5 }}>
              <div className="op-section-kicker" style={{ marginBottom: 8 }}>
                <span>上次编译实测</span>
                <span>GLBX.MDP3</span>
              </div>
              <div className="op-kv-row" style={{ padding: "5px 0" }}>
                <span className="op-text-muted">规模</span>
                <span>499 天 · 128 亿行</span>
              </div>
              <div className="op-kv-row" style={{ padding: "5px 0" }}>
                <span className="op-text-muted">耗时</span>
                <span>3.9 分钟</span>
              </div>
              <div className="op-kv-row" style={{ padding: "5px 0" }}>
                <span className="op-text-muted">速率</span>
                <span className="op-text-emerald">吞吐 54.7M 行/秒</span>
              </div>
              <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6, fontSize: 11 }} className="op-text-muted">
                <span className="op-live-dot" />
                <span>Parquet 文件脚 O(1) 直读已启用</span>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
