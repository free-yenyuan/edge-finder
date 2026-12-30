"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FolderOpen,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { api, type DatasetInfo, type UploadProgress } from "@/lib/api";

const MATRIX_TIMEFRAMES = ["1s", "1m", "5m", "15m", "1h", "1d"] as const;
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
  if (n >= 10_000) return `${(n / 10_000).toFixed(n >= 1_000_000 ? 0 : 1)}万行`;
  return `${n.toLocaleString()}行`;
}

function formatSize(kb: number): string {
  if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)} GB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb.toFixed(0)} KB`;
}

function formatTierLabel(d: DatasetInfo): string {
  if (d.data_level === "MBO") return "L3 MBO";
  if (d.data_level === "L2") return d.l2_depth ? `L2 ${d.l2_depth}档` : "L2 盘口";
  if (d.data_level === "OPT") return "OPT 雷达";
  return "L1 OHLCV";
}

function InlineGapBar({ dataset }: { dataset: DatasetInfo }) {
  const s = new Date(dataset.start.replace(" ", "T")).getTime();
  const e = new Date(dataset.end.replace(" ", "T")).getTime();
  const total = e - s;
  const gaps = dataset.top_gaps || [];

  return (
    <div
      style={{
        position: "relative",
        height: 5,
        width: 84,
        borderRadius: 3,
        background: "var(--op-surface)",
        overflow: "hidden",
      }}
      title={`时间覆盖：${dataset.start} → ${dataset.end}`}
    >
      <div style={{ position: "absolute", inset: 0, background: "var(--op-emerald)", opacity: 0.85 }} />
      {total > 0 &&
        gaps.map((g, idx) => {
          const gs = new Date(g.start.replace(" ", "T")).getTime();
          const ge = new Date(g.end.replace(" ", "T")).getTime();
          if (Number.isNaN(gs) || Number.isNaN(ge) || ge <= gs) return null;
          const left = Math.max(0, Math.min(100, ((gs - s) / total) * 100));
          const width = Math.max(3, Math.min(100 - left, ((ge - gs) / total) * 100));
          return (
            <div
              key={idx}
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${left}%`,
                width: `${width}%`,
                background: "var(--op-crimson)",
              }}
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
  const [actionTab, setActionTab] = useState<"local" | "upload" | "binance">("local");

  // Upload state (supports multi-file multi-GB MBO queue)
  const [uploadSymbol, setUploadSymbol] = useState("NQ");
  const [uploadTf, setUploadTf] = useState("1s");
  const [mergeMode, setMergeMode] = useState<"merge" | "replace">("merge");
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Local path zero-copy direct import state
  const [localPath, setLocalPath] = useState("");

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

  const handleFilesChosen = (files: FileList | File[] | null) => {
    const arr = files ? Array.from(files) : [];
    setUploadFiles(arr);
    if (arr.length > 0) {
      const hint = inferFromFilename(arr[0].name);
      if (hint.symbol) setUploadSymbol(hint.symbol);
      if (hint.tf) setUploadTf(hint.tf);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadFiles.length === 0) {
      setError("请先拖入或选择一个或多个 .csv / .csv.gz / .parquet 行情文件");
      return;
    }
    setUploading(true);
    setUploadProgress(null);
    setError(null);
    setNotice(null);
    try {
      let lastRes: { status: string; dataset: DatasetInfo } | null = null;
      for (let i = 0; i < uploadFiles.length; i++) {
        const f = uploadFiles[i];
        const mode: "merge" | "replace" = i === 0 ? mergeMode : "merge";
        lastRes = await api.uploadDatasetChunked(
          uploadSymbol.trim().toUpperCase(),
          uploadTf,
          f,
          (p) =>
            setUploadProgress({
              ...p,
              fileIndex: i + 1,
              totalFiles: uploadFiles.length,
              currentFile: f.name,
            }),
          mode
        );
      }
      if (lastRes) {
        const levelTag =
          lastRes.dataset.data_level === "MBO"
            ? " · MBO 逐笔流式编译完成"
            : lastRes.dataset.data_level === "L2"
            ? ` · L2 ${lastRes.dataset.l2_depth || 1}档盘口`
            : "";
        setNotice(
          `已成功导入 ${uploadFiles.length} 个文件至 ${lastRes.dataset.symbol} (${lastRes.dataset.timeframe})${levelTag}，累计 ${lastRes.dataset.bars.toLocaleString()} 根 K 线`
        );
      }
      setUploadFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleLocalImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localPath.trim()) {
      setError("请输入本机文件或文件夹的绝对路径（如 D:\\databento\\GLBX-MDP3-NQ\\）");
      return;
    }
    setUploading(true);
    setUploadProgress(null);
    setError(null);
    setNotice(null);
    try {
      const res = await api.importLocalPath(
        localPath.trim(),
        uploadSymbol.trim().toUpperCase(),
        uploadTf,
        mergeMode,
        (p) => setUploadProgress(p)
      );
      const levelTag =
        res.dataset.data_level === "MBO"
          ? " · MBO 逐笔流式编译完成"
          : res.dataset.data_level === "L2"
          ? ` · L2 ${res.dataset.l2_depth || 1}档盘口`
          : "";
      setNotice(
        `本地直读完成：${res.dataset.symbol} (${res.dataset.timeframe})${levelTag}，累计 ${res.dataset.bars.toLocaleString()} 根 K 线`
      );
      await onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "本地直读导入失败");
    } finally {
      setUploading(false);
      setUploadProgress(null);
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
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* Top 44px Contextual Strip */}
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "6px 16px" }}>
        <div className="op-strip-title">
          <span>数据中心</span>
          <span className="op-strip-sub">/ MBO 与多周期本地行情库</span>
          <span className="op-badge-neutral op-mono">
            {datasets.length} 数据集 · {formatSize(summary.totalKb)}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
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
                className={`op-pill ${filter === id ? "active" : ""}`}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 10,
              fontSize: 12,
              color: "var(--op-ink-secondary)",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, background: "var(--op-emerald)" }} />
              原生数据
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, background: "var(--op-ink-muted)" }} />
              可自动聚合
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, background: "var(--op-crimson)" }} />
              缺失
            </span>
          </div>
        </div>
      </header>

      {/* Main Scrollable 68/32 Workspace */}
      <div className="op-scroll">
        <div className="op-grid-68-32" style={{ minHeight: "100%" }}>
          {/* Left 68%: Instrument Dataset Registry & Timeframe Coverage */}
          <div
            className="op-pane op-pane-border-r"
            style={{ display: "flex", flexDirection: "column", gap: 18 }}
          >
            {filteredGroups.map((group) => {
              const byTf = new Map(group.items.map((i) => [i.timeframe, i]));

              return (
                <div
                  key={group.symbol}
                  style={{ borderBottom: "1px solid var(--op-border)", paddingBottom: 14 }}
                >
                  {/* Group Header + Timeframe Coverage Pills */}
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
                    <div style={{ fontWeight: 600, fontSize: 14 }}>
                      <span className="op-mono">{group.symbol}</span>
                      <span className="op-text-muted" style={{ margin: "0 7px" }}>
                        ·
                      </span>
                      <span>{group.name}</span>
                    </div>

                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {MATRIX_TIMEFRAMES.map((tf) => {
                        const ds = byTf.get(tf);
                        const agg = !ds ? findAggregatableSource(group.items, tf) : null;
                        const isTargeted = uploadSymbol === group.symbol && uploadTf === tf;
                        const badgeClass = ds
                          ? "op-badge-emerald op-mono"
                          : agg
                          ? "op-badge-neutral op-mono"
                          : "op-badge-crimson op-mono";

                        return (
                          <button
                            key={tf}
                            type="button"
                            className={badgeClass}
                            style={{
                              cursor: "pointer",
                              outline: isTargeted ? "1px solid var(--op-ink-primary)" : "none",
                            }}
                            onClick={() => pickTarget(group.symbol, group.market_type, tf)}
                            title={
                              ds
                                ? `原生 ${tf} · ${ds.bars.toLocaleString()} 行`
                                : agg
                                ? `可由 ${agg.timeframe} 自动聚合为 ${tf}`
                                : `缺失 ${tf} · 点击自动填入右侧导入表单`
                            }
                          >
                            {tf}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Dataset Rows Table */}
                  {group.items.length === 0 ? (
                    <div className="op-text-muted" style={{ fontSize: 12.5, padding: "6px 2px" }}>
                      暂无本地行情数据 — 点击上方周期标签可在右侧快速导入
                    </div>
                  ) : (
                    <table className="op-table">
                      <tbody>
                        {group.items.map((d) => {
                          const gapCount = d.gap_count ?? 0;
                          const isExpanded = !!expandedGaps[d.filename];
                          return (
                            <React.Fragment key={d.filename}>
                              <tr>
                                <td className="op-mono" style={{ width: 148 }}>
                                  <span style={{ color: "var(--op-ink-primary)", fontWeight: 500 }}>
                                    {d.timeframe}
                                  </span>
                                  <span className="op-text-muted"> · </span>
                                  <span className="op-text-secondary">{formatTierLabel(d)}</span>
                                </td>
                                <td className="num op-mono">{formatBars(d.bars)}</td>
                                <td className="num op-mono op-text-secondary">{formatSize(d.size_kb)}</td>
                                <td className="op-mono op-text-muted" style={{ fontSize: 12 }}>
                                  {d.start.slice(0, 10)} → {d.end.slice(0, 10)}
                                </td>
                                <td style={{ width: 96 }}>
                                  <InlineGapBar dataset={d} />
                                </td>
                                <td className="num" style={{ width: 112 }}>
                                  {gapCount === 0 ? (
                                    <span className="op-badge-emerald op-mono">0 缺口</span>
                                  ) : (
                                    <button
                                      type="button"
                                      className="op-badge-crimson op-mono"
                                      style={{ cursor: "pointer", gap: 4 }}
                                      onClick={() =>
                                        setExpandedGaps((prev) => ({
                                          ...prev,
                                          [d.filename]: !prev[d.filename],
                                        }))
                                      }
                                    >
                                      {gapCount} 缺口
                                      {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                                    </button>
                                  )}
                                </td>
                                <td className="num" style={{ width: 34 }}>
                                  <button
                                    type="button"
                                    className="op-icon-btn"
                                    onClick={() => void handleDelete(d)}
                                    title={`删除 ${d.filename}`}
                                    aria-label={`删除 ${d.filename}`}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </td>
                              </tr>

                              {isExpanded && d.top_gaps && d.top_gaps.length > 0 && (
                                <tr>
                                  <td colSpan={7} style={{ paddingTop: 4, paddingBottom: 10 }}>
                                    <div className="op-subcard op-mono" style={{ fontSize: 12 }}>
                                      <div className="op-text-muted" style={{ marginBottom: 4 }}>
                                        前 {d.top_gaps.length} 处最大空缺（估算缺失{" "}
                                        {(d.missing_bars ?? 0).toLocaleString()} 根 K 线 · 完整度{" "}
                                        {d.completeness_pct}%）：
                                      </div>
                                      {d.top_gaps.map((g, idx) => (
                                        <div key={idx} className="op-text-secondary">
                                          • {g.start} → {g.end}（空缺 {g.duration}）
                                        </div>
                                      ))}
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
          </div>

          {/* Right 32%: Multi-Source Ingest Panel */}
          <aside
            className="op-pane"
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              gap: 18,
            }}
          >
            <div>
              {/* Frameless Underline Tabs */}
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
                    aria-selected={actionTab === id}
                    className={`op-tab ${actionTab === id ? "active" : ""}`}
                    onClick={() => {
                      setActionTab(id);
                      setError(null);
                      setNotice(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {error && (
                <div
                  className="op-subcard op-text-crimson"
                  style={{
                    marginBottom: 12,
                    borderColor: "rgba(225, 91, 100, 0.35)",
                    background: "var(--op-crimson-wash)",
                    fontSize: 12.5,
                  }}
                >
                  {error}
                </div>
              )}

              {notice && (
                <div
                  className="op-subcard op-text-emerald"
                  style={{
                    marginBottom: 12,
                    borderColor: "var(--op-emerald-ring)",
                    background: "var(--op-emerald-wash)",
                    fontSize: 12.5,
                  }}
                >
                  {notice}
                </div>
              )}

              {actionTab === "local" ? (
                <form
                  onSubmit={handleLocalImport}
                  style={{ display: "flex", flexDirection: "column", gap: 12 }}
                >
                  <p className="op-text-secondary" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                    面向 Databento GLBX.MDP3 本地目录的零拷贝流式编译引擎，跳过浏览器上传直接生成 PIT 因果隔离 Parquet 分区。
                  </p>

                  <div>
                    <label className="op-field-label" htmlFor="dc-local-path">
                      本地目录或文件路径
                    </label>
                    <input
                      id="dc-local-path"
                      type="text"
                      value={localPath}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLocalPath(val);
                        const hint = inferFromFilename(val.split(/[\\/]/).pop() || "");
                        if (hint.symbol) setUploadSymbol(hint.symbol);
                        if (hint.tf) setUploadTf(hint.tf);
                      }}
                      placeholder="D:\databento\GLBX-MDP3-NQ\"
                      className="op-input op-mono"
                    />
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div>
                      <label className="op-field-label" htmlFor="dc-local-sym">
                        目标品种
                      </label>
                      <input
                        id="dc-local-sym"
                        value={uploadSymbol}
                        onChange={(e) => setUploadSymbol(e.target.value.toUpperCase())}
                        placeholder="NQ / ES / GC"
                        className="op-input op-mono"
                      />
                    </div>
                    <div>
                      <label className="op-field-label" htmlFor="dc-local-tf">
                        输出周期
                      </label>
                      <select
                        id="dc-local-tf"
                        value={uploadTf}
                        onChange={(e) => setUploadTf(e.target.value)}
                        className="op-input op-mono"
                      >
                        {ALL_UPLOAD_TFS.map((tf) => (
                          <option key={tf} value={tf}>
                            {tf}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <span className="op-field-label">入库模式</span>
                    <div
                      className="op-pill-group"
                      style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}
                    >
                      <button
                        type="button"
                        className={`op-pill ${mergeMode === "merge" ? "active" : ""}`}
                        onClick={() => setMergeMode("merge")}
                      >
                        追加合并（按日拼接）
                      </button>
                      <button
                        type="button"
                        className={`op-pill ${mergeMode === "replace" ? "active" : ""}`}
                        onClick={() => setMergeMode("replace")}
                      >
                        覆盖替换
                      </button>
                    </div>
                  </div>

                  {uploading && uploadProgress && (
                    <div className="op-subcard op-mono" style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>
                          {uploadProgress.totalFiles && uploadProgress.totalFiles > 1
                            ? `[${uploadProgress.fileIndex}/${uploadProgress.totalFiles}] `
                            : ""}
                          直读编译 {uploadProgress.currentFile || ""}
                        </span>
                        <span className="op-text-emerald">{uploadProgress.percent}%</span>
                      </div>
                      <div style={{ height: 5, borderRadius: 99, background: "var(--op-canvas)", overflow: "hidden" }}>
                        <div
                          style={{
                            height: "100%",
                            width: `${uploadProgress.percent}%`,
                            background: "var(--op-emerald)",
                            transition: "width 180ms ease",
                          }}
                        />
                      </div>
                      <div className="op-text-muted" style={{ fontSize: 11.5 }}>
                        已处理 {((uploadProgress.rowsProcessed ?? 0) / 1e6).toFixed(2)}M
                        {uploadProgress.totalRows ? ` / ${(uploadProgress.totalRows / 1e6).toFixed(2)}M` : ""} 行
                        {uploadProgress.rowsPerSec
                          ? ` · ${(uploadProgress.rowsPerSec / 1e6).toFixed(2)}M 行/秒`
                          : ""}
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    className="op-btn-primary"
                    style={{ width: "100%", marginTop: 4 }}
                    disabled={uploading || !localPath.trim()}
                  >
                    <FolderOpen size={14} />
                    <span>
                      {uploading
                        ? `流式编译中 (${uploadProgress?.percent ?? 0}%)...`
                        : "开始流式编译入库"}
                    </span>
                  </button>
                </form>
              ) : actionTab === "upload" ? (
                <form
                  onSubmit={handleUpload}
                  style={{ display: "flex", flexDirection: "column", gap: 12 }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragging(false);
                      handleFilesChosen(e.dataTransfer.files);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
                    }}
                    className="op-subcard"
                    style={{
                      textAlign: "center",
                      padding: "22px 14px",
                      borderStyle: "dashed",
                      borderColor: dragging
                        ? "var(--op-emerald)"
                        : uploadFiles.length > 0
                        ? "var(--op-emerald-ring)"
                        : "var(--op-border-strong)",
                      cursor: "pointer",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept=".csv,.csv.gz,.gz,.parquet"
                      style={{ display: "none" }}
                      onChange={(e) => handleFilesChosen(e.target.files)}
                    />
                    <FileSpreadsheet
                      size={22}
                      className={uploadFiles.length > 0 ? "op-text-emerald" : "op-text-muted"}
                    />
                    {uploadFiles.length > 0 ? (
                      <>
                        <div className="op-mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                          {uploadFiles.length === 1
                            ? uploadFiles[0].name
                            : `已选 ${uploadFiles.length} 个文件（${uploadFiles[0].name} 等）`}
                        </div>
                        <div className="op-mono op-text-muted" style={{ fontSize: 11.5 }}>
                          {(uploadFiles.reduce((a, f) => a + f.size, 0) / (1024 * 1024)).toFixed(1)} MB ·
                          16MB×4 并发直传 · 点击更换
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>
                          拖入或选择 .parquet / .csv.gz 文件
                        </div>
                        <div className="op-text-muted" style={{ fontSize: 12 }}>
                          支持 16MB×4 并发分片直传与自动品种周期识别
                        </div>
                      </>
                    )}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div>
                      <label className="op-field-label" htmlFor="dc-up-sym">
                        标的代码
                      </label>
                      <input
                        id="dc-up-sym"
                        value={uploadSymbol}
                        onChange={(e) => setUploadSymbol(e.target.value.toUpperCase())}
                        placeholder="ES / NQ / GC"
                        className="op-input op-mono"
                      />
                    </div>
                    <div>
                      <label className="op-field-label" htmlFor="dc-up-tf">
                        K 线周期
                      </label>
                      <select
                        id="dc-up-tf"
                        value={uploadTf}
                        onChange={(e) => setUploadTf(e.target.value)}
                        className="op-input op-mono"
                      >
                        {ALL_UPLOAD_TFS.map((tf) => (
                          <option key={tf} value={tf}>
                            {tf}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <span className="op-field-label">入库模式</span>
                    <div
                      className="op-pill-group"
                      style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}
                    >
                      <button
                        type="button"
                        className={`op-pill ${mergeMode === "merge" ? "active" : ""}`}
                        onClick={() => setMergeMode("merge")}
                      >
                        追加合并
                      </button>
                      <button
                        type="button"
                        className={`op-pill ${mergeMode === "replace" ? "active" : ""}`}
                        onClick={() => setMergeMode("replace")}
                      >
                        覆盖替换
                      </button>
                    </div>
                  </div>

                  {uploading && uploadProgress && (
                    <div className="op-subcard op-mono" style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>
                          {uploadProgress.phase === "uploading"
                            ? `分片直传 ${uploadProgress.chunkIndex}/${uploadProgress.totalChunks}`
                            : "流式编译 MBO/Parquet..."}
                        </span>
                        <span className="op-text-emerald">{uploadProgress.percent}%</span>
                      </div>
                      <div style={{ height: 5, borderRadius: 99, background: "var(--op-canvas)", overflow: "hidden" }}>
                        <div
                          style={{
                            height: "100%",
                            width: `${uploadProgress.percent}%`,
                            background: "var(--op-emerald)",
                            transition: "width 180ms ease",
                          }}
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    className="op-btn-primary"
                    style={{ width: "100%" }}
                    disabled={uploading || uploadFiles.length === 0}
                  >
                    <Upload size={14} />
                    <span>
                      {uploading
                        ? `处理中 (${uploadProgress?.percent ?? 0}%)...`
                        : uploadFiles.length > 0
                        ? `导入 ${uploadFiles.length} 个文件至 ${uploadSymbol} (${uploadTf})`
                        : `导入至 ${uploadSymbol} (${uploadTf})`}
                    </span>
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={handleSync}
                  style={{ display: "flex", flexDirection: "column", gap: 12 }}
                >
                  <p className="op-text-secondary" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                    通过 Binance 公开 REST API 直接拉取最新永续/现货 K 线并存入本地 Parquet 仓库，无需 API Key。
                  </p>

                  <div>
                    <label className="op-field-label" htmlFor="dc-bin-sym">
                      Binance 交易对
                    </label>
                    <input
                      id="dc-bin-sym"
                      value={syncSymbol}
                      onChange={(e) => setSyncSymbol(e.target.value.toUpperCase())}
                      placeholder="BTCUSDT / ETHUSDT / SOLUSDT"
                      className="op-input op-mono"
                    />
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div>
                      <label className="op-field-label" htmlFor="dc-bin-tf">
                        K 线周期
                      </label>
                      <select
                        id="dc-bin-tf"
                        value={syncTf}
                        onChange={(e) => setSyncTf(e.target.value)}
                        className="op-input op-mono"
                      >
                        {BINANCE_TFS.map((tf) => (
                          <option key={tf} value={tf}>
                            {tf}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="op-field-label" htmlFor="dc-bin-limit">
                        拉取根数
                      </label>
                      <input
                        id="dc-bin-limit"
                        type="number"
                        min="100"
                        max="1000"
                        step="100"
                        value={syncLimit}
                        onChange={(e) => setSyncLimit(e.target.value)}
                        className="op-input op-mono"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="op-btn-primary"
                    style={{ width: "100%", marginTop: 4 }}
                    disabled={syncing}
                  >
                    <RefreshCw size={14} className={syncing ? "spin" : ""} />
                    <span>{syncing ? "正在拉取..." : `同步 ${syncSymbol} (${syncTf})`}</span>
                  </button>
                </form>
              )}
            </div>

            {/* Bottom Live Telemetry Summary Card */}
            <div className="op-subcard op-mono" style={{ fontSize: 12 }}>
              <div className="op-section-kicker" style={{ marginBottom: 8 }}>
                <span>本地行情库概览</span>
                <span>GLBX.MDP3</span>
              </div>
              <div className="op-kv-row" style={{ padding: "6px 0" }}>
                <span className="op-text-muted">覆盖品种</span>
                <span>
                  {summary.coveredSymbols} / {groups.length}
                </span>
              </div>
              <div className="op-kv-row" style={{ padding: "6px 0" }}>
                <span className="op-text-muted">累计 K 线</span>
                <span>{formatBars(summary.totalBars)}</span>
              </div>
              <div className="op-kv-row" style={{ padding: "6px 0" }}>
                <span className="op-text-muted">数据健康度</span>
                <span className={summary.totalGaps === 0 ? "op-text-emerald" : "op-text-crimson"}>
                  {summary.totalGaps === 0 ? "100% 完整" : `${summary.totalGaps} 处缺口`}
                </span>
              </div>
              <div
                className="op-text-muted"
                style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}
              >
                <span className="op-live-dot" />
                <span>Parquet 文件脚 O(1) 直读已启用</span>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
