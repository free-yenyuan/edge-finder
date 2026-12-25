"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { api, type DatasetInfo } from "@/lib/api";

const MATRIX_TIMEFRAMES = ["1s", "1m", "5m", "15m", "1h", "4h", "1d"] as const;
const ALL_UPLOAD_TFS = ["1s", "5s", "15s", "30s", "1m", "5m", "15m", "30m", "1h", "4h", "1d"];
const BINANCE_TFS = ["1s", "1m", "5m", "15m", "30m", "1h", "4h", "1d"];
const TF_SECONDS: Record<string, number> = {
  "1s": 1,
  "5s": 5,
  "15s": 15,
  "30s": 30,
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
};

function findAggregatableSource(items: DatasetInfo[], targetTf: string): DatasetInfo | null {
  const targetSec = TF_SECONDS[targetTf] ?? 3600;
  let best: DatasetInfo | null = null;
  let bestSec = -1;
  for (const item of items) {
    const sec = TF_SECONDS[item.timeframe];
    if (sec !== undefined && sec < targetSec && sec > bestSec) {
      best = item;
      bestSec = sec;
    }
  }
  return best;
}

function formatBars(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatSize(kb: number): string {
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb.toFixed(0)} KB`;
}

function formatSpanLabel(start: string, end: string): string {
  if (!start || !end) return "";
  const s = new Date(start.replace(" ", "T")).getTime();
  const e = new Date(end.replace(" ", "T")).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return "";
  const diffHours = (e - s) / 3_600_000;
  if (diffHours < 48) return `${Math.max(1, Math.round(diffHours))} 小时`;
  const days = diffHours / 24;
  if (days < 60) return `${Math.round(days)} 天`;
  return `${(days / 30).toFixed(1)} 个月`;
}

function formatShortRange(start: string, end: string): string {
  if (!start || !end) return "";
  const sYear = start.slice(0, 4);
  const eYear = end.slice(0, 4);
  if (sYear === eYear) {
    return `${start.slice(5, 10)}~${end.slice(5, 10)}`;
  }
  return `${start.slice(2, 7)}~${end.slice(2, 7)}`;
}

function CoverageTimelineBar({ dataset }: { dataset: DatasetInfo }) {
  const s = new Date(dataset.start.replace(" ", "T")).getTime();
  const e = new Date(dataset.end.replace(" ", "T")).getTime();
  const total = e - s;
  const gaps = dataset.top_gaps || [];

  return (
    <div className="dc-timeline-bar" title={`时间覆盖：${dataset.start} → ${dataset.end}`}>
      <div className="dc-timeline-fill" />
      {total > 0 &&
        gaps.map((g, idx) => {
          const gs = new Date(g.start.replace(" ", "T")).getTime();
          const ge = new Date(g.end.replace(" ", "T")).getTime();
          if (Number.isNaN(gs) || Number.isNaN(ge) || ge <= gs) return null;
          const left = Math.max(0, Math.min(100, ((gs - s) / total) * 100));
          const width = Math.max(1.2, Math.min(100 - left, ((ge - gs) / total) * 100));
          return (
            <div
              key={idx}
              className="dc-timeline-gap"
              style={{ left: `${left}%`, width: `${width}%` }}
              title={`空缺 ${g.duration}：${g.start} → ${g.end}`}
            />
          );
        })}
    </div>
  );
}

function inferFromFilename(name: string): { symbol?: string; tf?: string } {
  const lower = name.toLowerCase();
  let symbol: string | undefined;
  if (lower.includes("btcusdt") || lower.startsWith("btc")) symbol = "BTCUSDT";
  else if (lower.includes("ethusdt") || lower.startsWith("eth")) symbol = "ETHUSDT";
  else if (lower.startsWith("nq")) symbol = "NQ";
  else if (lower.startsWith("es")) symbol = "ES";
  else if (lower.startsWith("gc")) symbol = "GC";
  else if (lower.includes("vix") || lower.startsWith("vx")) symbol = "VIX";

  const tfMatch = lower.match(/(?:^|[_\-.])(1s|5s|15s|30s|1m|5m|15m|30m|1h|4h|1d)(?:[_\-.]|$)/);
  return { symbol, tf: tfMatch?.[1] };
}

export function DataCenterView({
  datasets,
  knownInstruments,
  onDataChanged,
}: {
  datasets: DatasetInfo[];
  knownInstruments: Array<{ symbol: string; name: string; market_type: "futures" | "crypto" }>;
  onDataChanged: () => Promise<void> | void;
}) {
  const [filter, setFilter] = useState<"all" | "futures" | "crypto" | "gaps">("all");
  const [expandedGaps, setExpandedGaps] = useState<Record<string, boolean>>({});
  const [actionTab, setActionTab] = useState<"upload" | "binance">("upload");

  // Upload state
  const [uploadSymbol, setUploadSymbol] = useState("ES");
  const [uploadTf, setUploadTf] = useState("1h");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Binance sync state
  const [syncSymbol, setSyncSymbol] = useState("BTCUSDT");
  const [syncTf, setSyncTf] = useState("15m");
  const [syncLimit, setSyncLimit] = useState("1000");
  const [syncing, setSyncing] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Group datasets by symbol (including all known instruments)
  const groups = useMemo(() => {
    const map = new Map<
      string,
      { symbol: string; name: string; market_type: string; items: DatasetInfo[] }
    >();
    for (const k of knownInstruments) {
      map.set(k.symbol, {
        symbol: k.symbol,
        name: k.name,
        market_type: k.market_type,
        items: [],
      });
    }
    for (const d of datasets) {
      if (!map.has(d.symbol)) {
        map.set(d.symbol, {
          symbol: d.symbol,
          name: d.name,
          market_type: d.market_type,
          items: [],
        });
      }
      map.get(d.symbol)!.items.push(d);
    }
    return Array.from(map.values());
  }, [knownInstruments, datasets]);

  const filteredGroups = useMemo(() => {
    return groups.filter((g) => {
      if (filter === "futures") return g.market_type === "futures";
      if (filter === "crypto") return g.market_type === "crypto";
      if (filter === "gaps") {
        return g.items.length === 0 || g.items.some((i) => (i.gap_count ?? 0) > 0);
      }
      return true;
    });
  }, [groups, filter]);

  const summary = useMemo(() => {
    const totalBars = datasets.reduce((acc, d) => acc + d.bars, 0);
    const totalKb = datasets.reduce((acc, d) => acc + d.size_kb, 0);
    const totalGaps = datasets.reduce((acc, d) => acc + (d.gap_count ?? 0), 0);
    const coveredSymbols = new Set(datasets.map((d) => d.symbol)).size;
    return { totalBars, totalKb, totalGaps, coveredSymbols };
  }, [datasets]);

  const pickTarget = (symbol: string, marketType: string, tf: string) => {
    setNotice(null);
    setError(null);
    if (marketType === "crypto" && BINANCE_TFS.includes(tf)) {
      setSyncSymbol(symbol);
      setSyncTf(tf);
    }
    setUploadSymbol(symbol);
    setUploadTf(tf);
  };

  const handleFileChosen = (file: File | null) => {
    setUploadFile(file);
    if (file) {
      const hint = inferFromFilename(file.name);
      if (hint.symbol) setUploadSymbol(hint.symbol);
      if (hint.tf) setUploadTf(hint.tf);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setError("请先拖入或选择一个 .csv / .parquet 行情文件");
      return;
    }
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.uploadDataset(uploadSymbol.trim().toUpperCase(), uploadTf, uploadFile);
      setNotice(
        `已成功导入 ${res.dataset.symbol} (${res.dataset.timeframe})，共 ${res.dataset.bars.toLocaleString()} 根 K 线`
      );
      setUploadFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
    }
  };

  const handleSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.syncBinance(
        syncSymbol.trim().toUpperCase(),
        syncTf,
        Number(syncLimit) || 1000
      );
      setNotice(
        `已从 Binance 同步 ${res.dataset.symbol} (${res.dataset.timeframe})，共 ${res.dataset.bars.toLocaleString()} 根 K 线`
      );
      await onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "同步 Binance 数据失败");
    } finally {
      setSyncing(false);
    }
  };

  const handleDelete = async (d: DatasetInfo) => {
    if (!confirm(`确定删除本地行情文件「${d.filename}」吗？`)) return;
    setError(null);
    setNotice(null);
    try {
      await api.deleteDataset(d.filename);
      setNotice(`已删除 ${d.filename}`);
      await onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    }
  };

  return (
    <div className="dc-page">
      {/* Editorial Hero Header */}
      <section className="hub-hero">
        <div>
          <h1 className="editorial-title">本地行情数据中心</h1>
          <p className="hub-subtitle">
            盘点各期货与加密品种的周期覆盖与断档空缺；点击任意空缺周期槽，右侧自动带入导入目标
          </p>
        </div>

        <div className="hub-summary mono">
          <div className="hub-sum-item">
            <span className="hub-sum-label">已入库数据集</span>
            <span className="hub-sum-value">{datasets.length}</span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">覆盖品种</span>
            <span className="hub-sum-value">
              {summary.coveredSymbols} / {groups.length}
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">总 K 线 / 体积</span>
            <span className="hub-sum-value">
              {formatBars(summary.totalBars)}{" "}
              <span className="hub-sum-sub">{formatSize(summary.totalKb)}</span>
            </span>
          </div>
          <div className="hub-sum-divider" />
          <div className="hub-sum-item">
            <span className="hub-sum-label">数据健康度</span>
            <span
              className="hub-sum-value"
              style={{ color: summary.totalGaps === 0 ? "var(--emerald)" : "var(--amber)" }}
            >
              {summary.totalGaps === 0 ? "100% 完整" : `${summary.totalGaps} 处缺口`}
            </span>
          </div>
        </div>
      </section>

      {/* Main 2-Column Editorial Workspace */}
      <div className="dc-layout">
        {/* Left: Coverage Matrix & Gap Diagnostics */}
        <section className="dc-main-col">
          <div className="dc-filter-bar">
            <div className="hub-filter-pills">
              <button
                type="button"
                className={`hub-pill ${filter === "all" ? "active" : ""}`}
                onClick={() => setFilter("all")}
              >
                全部品种 ({groups.length})
              </button>
              <button
                type="button"
                className={`hub-pill ${filter === "futures" ? "active" : ""}`}
                onClick={() => setFilter("futures")}
              >
                CME 期货 ({groups.filter((g) => g.market_type === "futures").length})
              </button>
              <button
                type="button"
                className={`hub-pill ${filter === "crypto" ? "active" : ""}`}
                onClick={() => setFilter("crypto")}
              >
                加密货币 ({groups.filter((g) => g.market_type === "crypto").length})
              </button>
              <button
                type="button"
                className={`hub-pill ${filter === "gaps" ? "active" : ""}`}
                onClick={() => setFilter("gaps")}
              >
                仅看空缺 / 缺口
              </button>
            </div>

            <div className="dc-legend">
              <span>
                <i className="dc-leg-dot native" /> 原生数据
              </span>
              <span>
                <i className="dc-leg-dot derived" /> 可由细周期自动聚合
              </span>
              <span>
                <i className="dc-leg-dot missing" /> 缺失
              </span>
            </div>
          </div>

          <div className="dc-group-list">
            {filteredGroups.map((group) => {
              const byTf = new Map(group.items.map((i) => [i.timeframe, i]));
              const groupGaps = group.items.reduce((a, b) => a + (b.gap_count ?? 0), 0);

              return (
                <article key={group.symbol} className="dc-symbol-card">
                  <div className="dc-symbol-head">
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span
                        className={`badge mono ${
                          group.market_type === "futures" ? "badge-futures" : "badge-crypto"
                        }`}
                        style={{ fontSize: 12, padding: "3px 9px" }}
                      >
                        {group.symbol}
                      </span>
                      <span style={{ fontWeight: 600, fontSize: 14.5 }}>{group.name}</span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {group.items.length === 0 ? (
                        <span className="dc-status-pill missing">暂无本地数据</span>
                      ) : groupGaps > 0 ? (
                        <span className="dc-status-pill warn">
                          <AlertTriangle size={12} /> {groupGaps} 处时间缺口
                        </span>
                      ) : (
                        <span className="dc-status-pill ok">
                          <CheckCircle2 size={12} /> {group.items.length} 组数据完整
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Timeframe Coverage Matrix */}
                  <div className="dc-tf-matrix mono">
                    {MATRIX_TIMEFRAMES.map((tf) => {
                      const ds = byTf.get(tf);
                      const hasGaps = (ds?.gap_count ?? 0) > 0;
                      const isTargeted = uploadSymbol === group.symbol && uploadTf === tf;

                      if (ds) {
                        return (
                          <button
                            key={tf}
                            type="button"
                            className={`dc-tf-slot ${hasGaps ? "warn" : "covered"} ${
                              isTargeted ? "targeted" : ""
                            }`}
                            onClick={() => pickTarget(group.symbol, group.market_type, tf)}
                            title={`${ds.filename} · ${ds.bars.toLocaleString()} Bars · ${ds.start} → ${ds.end}`}
                          >
                            <span className="dc-tf-name">{tf}</span>
                            <span className="dc-tf-bars">
                              {formatBars(ds.bars)} {hasGaps ? "⚠" : "✓"}
                            </span>
                            <span className="dc-tf-span">
                              {formatShortRange(ds.start, ds.end)}
                            </span>
                          </button>
                        );
                      }

                      const aggSource = findAggregatableSource(group.items, tf);
                      if (aggSource) {
                        return (
                          <button
                            key={tf}
                            type="button"
                            className={`dc-tf-slot derived ${isTargeted ? "targeted" : ""}`}
                            onClick={() => pickTarget(group.symbol, group.market_type, tf)}
                            title={`回测时将自动由本地 ${aggSource.timeframe} 数据聚合成 ${tf}（${aggSource.start} → ${aggSource.end}）；点击也可单独导入原生 ${tf} 数据`}
                          >
                            <span className="dc-tf-name">{tf}</span>
                            <span className="dc-tf-bars">↗ 由 {aggSource.timeframe} 聚合</span>
                            <span className="dc-tf-span">
                              {formatShortRange(aggSource.start, aggSource.end)}
                            </span>
                          </button>
                        );
                      }

                      return (
                        <button
                          key={tf}
                          type="button"
                          className={`dc-tf-slot empty ${isTargeted ? "targeted" : ""}`}
                          onClick={() => pickTarget(group.symbol, group.market_type, tf)}
                          title={`空缺：点击为 ${group.symbol} 导入 ${tf} 行情`}
                        >
                          <span className="dc-tf-name">{tf}</span>
                          <span className="dc-tf-bars">
                            <Plus size={10} /> 缺失
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Detailed Dataset Rows */}
                  {group.items.length > 0 && (
                    <div className="dc-rows">
                      {group.items.map((d) => {
                        const gapCount = d.gap_count ?? 0;
                        const isExpanded = !!expandedGaps[d.filename];
                        const spanLabel = formatSpanLabel(d.start, d.end);
                        return (
                          <div key={d.filename} className="dc-row-wrap">
                            <div className="dc-row mono">
                              <span className="dc-row-tf">
                                {d.timeframe}
                                {d.data_level === "L2" && (
                                  <span
                                    className="oos-mode-pill oos"
                                    style={{ marginLeft: 5, fontSize: 9.5, padding: "1px 5px" }}
                                    title={`Level 2 盘口深度数据（${d.l2_depth || 1} 档，${d.l2_columns || 0} 个盘口列）`}
                                  >
                                    L2{d.l2_depth ? `·${d.l2_depth}档` : ""}
                                  </span>
                                )}
                              </span>
                              <div className="dc-row-range-highlight">
                                <CalendarRange
                                  size={13}
                                  className="text-emerald"
                                  style={{ flexShrink: 0 }}
                                />
                                <span className="dc-range-dates">
                                  {d.start.slice(0, 16)}{" "}
                                  <span className="text-muted">→</span>{" "}
                                  {d.end.slice(0, 16)}
                                </span>
                                {spanLabel && (
                                  <span className="dc-span-badge">{spanLabel}</span>
                                )}
                              </div>
                              <span className="dc-row-bars text-muted">
                                {d.bars.toLocaleString()} bars · {formatSize(d.size_kb)}
                              </span>
                              <div className="dc-row-actions">
                                {gapCount === 0 ? (
                                  <span className="dc-gap-tag ok">完整 100%</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="dc-gap-tag warn"
                                    onClick={() =>
                                      setExpandedGaps((prev) => ({
                                        ...prev,
                                        [d.filename]: !prev[d.filename],
                                      }))
                                    }
                                  >
                                    缺口 {gapCount} 处 (最大 {d.largest_gap}) ·{" "}
                                    {d.completeness_pct}%{" "}
                                    {isExpanded ? (
                                      <ChevronUp size={12} />
                                    ) : (
                                      <ChevronDown size={12} />
                                    )}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn-ghost"
                                  onClick={() => handleDelete(d)}
                                  title={`删除 ${d.filename}`}
                                  style={{ padding: 4 }}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>

                            <CoverageTimelineBar dataset={d} />

                            {isExpanded && d.top_gaps && d.top_gaps.length > 0 && (
                              <div className="dc-gap-detail mono">
                                <div className="text-muted" style={{ marginBottom: 4 }}>
                                  前 {d.top_gaps.length} 处最大空缺（估算共缺失{" "}
                                  {(d.missing_bars ?? 0).toLocaleString()} 根 K 线）：
                                </div>
                                {d.top_gaps.map((g, i) => (
                                  <div key={i} className="dc-gap-line">
                                    • {g.start} → {g.end}（空缺 {g.duration}）
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        {/* Right: Sticky Upload & Sync Workbench */}
        <aside className="dc-side-col">
          <div className="dc-action-card">
            <div className="dc-action-tabs">
              <button
                type="button"
                className={`dc-atab ${actionTab === "upload" ? "active" : ""}`}
                onClick={() => {
                  setActionTab("upload");
                  setError(null);
                  setNotice(null);
                }}
              >
                <Upload size={14} /> 本地导入
              </button>
              <button
                type="button"
                className={`dc-atab ${actionTab === "binance" ? "active" : ""}`}
                onClick={() => {
                  setActionTab("binance");
                  setError(null);
                  setNotice(null);
                }}
              >
                <CloudDownload size={14} /> Binance 同步
              </button>
            </div>

            {error && <div className="error-banner">{error}</div>}
            {notice && (
              <div
                style={{
                  background: "var(--emerald-dim)",
                  border: "1px solid rgba(16,185,129,0.35)",
                  color: "var(--emerald)",
                  borderRadius: "var(--radius-sm)",
                  padding: "9px 12px",
                  fontSize: 12.5,
                }}
              >
                {notice}
              </div>
            )}

            {actionTab === "upload" ? (
              <form onSubmit={handleUpload} className="dc-form">
                <div
                  className={`dc-dropzone ${dragging ? "dragging" : ""} ${
                    uploadFile ? "has-file" : ""
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    const file = e.dataTransfer.files?.[0] || null;
                    handleFileChosen(file);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.parquet"
                    style={{ display: "none" }}
                    onChange={(e) => handleFileChosen(e.target.files?.[0] || null)}
                  />
                  <FileSpreadsheet size={24} className={uploadFile ? "text-emerald" : "text-muted"} />
                  {uploadFile ? (
                    <>
                      <div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {uploadFile.name}
                      </div>
                      <div className="mono text-muted" style={{ fontSize: 11.5 }}>
                        {(uploadFile.size / (1024 * 1024)).toFixed(2)} MB · 点击可更换文件
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>
                        拖入或点击选择 CSV / Parquet 文件
                      </div>
                      <div className="text-muted" style={{ fontSize: 11.5 }}>
                        支持最大 1GB 秒级文件，自动识别标的与周期
                      </div>
                    </>
                  )}
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>标的代码</label>
                    <input
                      value={uploadSymbol}
                      onChange={(e) => setUploadSymbol(e.target.value.toUpperCase())}
                      placeholder="ES / NQ / GC"
                    />
                  </div>
                  <div className="field">
                    <label>K 线周期</label>
                    <select value={uploadTf} onChange={(e) => setUploadTf(e.target.value)}>
                      {ALL_UPLOAD_TFS.map((tf) => (
                        <option key={tf} value={tf}>
                          {tf}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <button type="submit" className="btn-primary" disabled={uploading || !uploadFile}>
                  <Upload size={14} />{" "}
                  {uploading
                    ? "正在解析入库..."
                    : uploadFile
                    ? `导入 ${uploadSymbol} (${uploadTf})`
                    : `请先选择文件以导入 ${uploadSymbol} (${uploadTf})`}
                </button>

                <div className="dc-form-hint">
                  所需列：<code>timestamp</code>（或 <code>date/time</code>）、
                  <code>open</code>、<code>high</code>、<code>low</code>、<code>close</code>、
                  <code>volume</code>；Parquet 按原格式高速保存。
                </div>
              </form>
            ) : (
              <form onSubmit={handleSync} className="dc-form">
                <div className="field">
                  <label>Binance 交易对</label>
                  <input
                    value={syncSymbol}
                    onChange={(e) => setSyncSymbol(e.target.value.toUpperCase())}
                    placeholder="BTCUSDT / ETHUSDT / SOLUSDT"
                  />
                </div>

                <div className="form-grid">
                  <div className="field">
                    <label>K 线周期</label>
                    <select value={syncTf} onChange={(e) => setSyncTf(e.target.value)}>
                      {BINANCE_TFS.map((tf) => (
                        <option key={tf} value={tf}>
                          {tf}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>拉取根数</label>
                    <input
                      type="number"
                      min="100"
                      max="1000"
                      step="100"
                      value={syncLimit}
                      onChange={(e) => setSyncLimit(e.target.value)}
                    />
                  </div>
                </div>

                <button type="submit" className="btn-primary" disabled={syncing}>
                  <RefreshCw size={14} className={syncing ? "spin" : ""} />{" "}
                  {syncing ? "正在拉取..." : `同步 ${syncSymbol} (${syncTf})`}
                </button>

                <div className="dc-form-hint">
                  通过 Binance 公开 REST API 直接拉取最新 K 线并存入 <code>backend/data/</code>，无需 API Key。
                </div>
              </form>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
