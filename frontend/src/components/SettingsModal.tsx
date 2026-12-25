"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Database, KeyRound, RefreshCw, Upload, X } from "lucide-react";
import { api, type DatasetInfo, type LLMSettings } from "@/lib/api";
import { ModelPicker } from "@/components/ModelPicker";

const LLM_PRESETS = [
  { label: "OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  {
    label: "Gemini (OpenAI兼容)",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
  },
  { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", model: "anthropic/claude-3.5-sonnet" },
];

export function SettingsModal({
  initialTab = "llm",
  onClose,
  onSettingsUpdated,
}: {
  initialTab?: "llm" | "data";
  onClose: () => void;
  onSettingsUpdated: () => void;
}) {
  const [tab, setTab] = useState<"llm" | "data">(initialTab);
  const [llm, setLlm] = useState<LLMSettings | null>(null);
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [temperature, setTemperature] = useState("0.2");
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [knownInstruments, setKnownInstruments] = useState<
    Array<{ symbol: string; name: string; market_type: "futures" | "crypto" }>
  >([]);
  const [expandedGaps, setExpandedGaps] = useState<Record<string, boolean>>({});
  const [uploadSymbol, setUploadSymbol] = useState("ES");
  const [uploadTf, setUploadTf] = useState("1h");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [syncSymbol, setSyncSymbol] = useState("BTCUSDT");
  const [syncTf, setSyncTf] = useState("1h");
  const [syncing, setSyncing] = useState(false);
  const backdropMouseDown = useRef(false);

  const fetchModels = useCallback(
    async (overrideBaseUrl?: string, overrideApiKey?: string) => {
      setLoadingModels(true);
      setModelsError(null);
      try {
        const res = await api.fetchLLMModels({
          base_url: (overrideBaseUrl ?? baseUrl).trim() || undefined,
          api_key: (overrideApiKey ?? apiKey).trim() || null,
        });
        setAvailableModels(res.models);
        if (res.models.length > 0 && !res.models.includes(model)) {
          // Keep current model selected; user can pick any fetched model from dropdown
        }
      } catch (err) {
        setModelsError(err instanceof Error ? err.message : "自动获取模型列表失败");
      } finally {
        setLoadingModels(false);
      }
    },
    [baseUrl, apiKey, model]
  );

  const loadAll = async () => {
    try {
      const [cfg, inst] = await Promise.all([api.getLLMSettings(), api.getInstruments()]);
      setLlm(cfg);
      setBaseUrl(cfg.base_url);
      setModel(cfg.model);
      setTemperature(String(cfg.temperature));
      setDatasets(inst.datasets);
      setKnownInstruments(inst.known);
      if (cfg.has_api_key) {
        setLoadingModels(true);
        api
          .fetchLLMModels({ base_url: cfg.base_url })
          .then((res) => {
            setAvailableModels(res.models);
            setModelsError(null);
          })
          .catch((err) => {
            setModelsError(err instanceof Error ? err.message : "自动获取模型列表失败");
          })
          .finally(() => setLoadingModels(false));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载配置失败");
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveLLM = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateLLMSettings({
        api_key: apiKey.trim() ? apiKey.trim() : null,
        base_url: baseUrl.trim(),
        model: model.trim(),
        temperature: Number(temperature) || 0.2,
      });
      setLlm(updated);
      setApiKey("");
      setNotice("AI 模型配置已保存");
      onSettingsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setError("请先选择 .csv 或 .parquet 行情文件");
      return;
    }
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.uploadDataset(uploadSymbol, uploadTf, uploadFile);
      setNotice(`已导入 ${res.dataset.filename}（${res.dataset.bars} 根 K 线）`);
      setUploadFile(null);
      await loadAll();
      onSettingsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
    }
  };

  const handleSyncBinance = async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.syncBinance(syncSymbol, syncTf, 1000);
      setNotice(`已从 Binance 同步 ${res.dataset.filename}（${res.dataset.bars} 根 K 线）`);
      await loadAll();
      onSettingsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "同步失败");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        backdropMouseDown.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropMouseDown.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropMouseDown.current = false;
      }}
    >
      <div className="modal-card" style={{ maxWidth: 640 }}>
        <div className="modal-header">
          <div className="tab-bar">
            <button
              className={`tab-btn ${tab === "llm" ? "active" : ""}`}
              onClick={() => {
                setTab("llm");
                setError(null);
                setNotice(null);
              }}
            >
              <KeyRound size={14} /> AI 模型设置
            </button>
            <button
              className={`tab-btn ${tab === "data" ? "active" : ""}`}
              onClick={() => {
                setTab("data");
                setError(null);
                setNotice(null);
              }}
            >
              <Database size={14} /> 本地期货 & 加密数据
            </button>
          </div>
          <button className="btn-ghost" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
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

          {tab === "llm" ? (
            <form onSubmit={handleSaveLLM} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="field">
                <label>快速填充常见 OpenAI 兼容服务商</label>
                <div className="preset-row">
                  {LLM_PRESETS.map((p) => (
                    <button
                      type="button"
                      key={p.label}
                      className="prompt-chip"
                      onClick={() => {
                        setBaseUrl(p.base_url);
                        setModel(p.model);
                        if (apiKey.trim() || llm?.has_api_key) {
                          fetchModels(p.base_url, apiKey);
                        }
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <label htmlFor="llm-base-url">Base URL</label>
                <input
                  id="llm-base-url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  onBlur={() => {
                    if (baseUrl.trim() && (apiKey.trim() || llm?.has_api_key)) {
                      fetchModels(baseUrl, apiKey);
                    }
                  }}
                  placeholder="https://api.openai.com/v1"
                />
              </div>

              <div className="field">
                <label htmlFor="llm-api-key">
                  API Key{" "}
                  {llm?.has_api_key ? (
                    <span className="text-emerald mono" style={{ marginLeft: 6 }}>
                      已配置 ({llm.api_key_masked}) — 留空则保持不变
                    </span>
                  ) : (
                    <span className="text-amber" style={{ marginLeft: 6 }}>
                      未配置（填入后自动拉取可用模型）
                    </span>
                  )}
                </label>
                <input
                  id="llm-api-key"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  onBlur={() => {
                    if (apiKey.trim()) {
                      fetchModels(baseUrl, apiKey);
                    }
                  }}
                  placeholder="sk-..."
                />
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Model 选择（自动从 API 拉取）</label>
                  <ModelPicker
                    value={model}
                    models={availableModels}
                    loading={loadingModels}
                    error={modelsError}
                    onChange={(m) => setModel(m)}
                    onRefresh={() => fetchModels(baseUrl, apiKey)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="llm-temp">Temperature</label>
                  <input
                    id="llm-temp"
                    type="number"
                    step="0.05"
                    min="0"
                    max="1.5"
                    value={temperature}
                    onChange={(e) => setTemperature(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button type="button" className="btn-secondary" onClick={onClose}>
                  关闭
                </button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  {saving ? "保存中..." : "保存配置"}
                </button>
              </div>
            </form>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <form
                onSubmit={handleUpload}
                style={{
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-md)",
                  padding: 14,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  上传本地 CME 期货 / 自定义行情文件 (CSV / Parquet)
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>标的代码（如 ES / NQ / GC）</label>
                    <input
                      value={uploadSymbol}
                      onChange={(e) => setUploadSymbol(e.target.value.toUpperCase())}
                      placeholder="ES"
                    />
                  </div>
                  <div className="field">
                    <label>K 线周期</label>
                    <select value={uploadTf} onChange={(e) => setUploadTf(e.target.value)}>
                      <option value="1s">1s</option>
                      <option value="5s">5s</option>
                      <option value="15s">15s</option>
                      <option value="30s">30s</option>
                      <option value="1m">1m</option>
                      <option value="5m">5m</option>
                      <option value="15m">15m</option>
                      <option value="30m">30m</option>
                      <option value="1h">1h</option>
                      <option value="4h">4h</option>
                      <option value="1d">1d</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>选择文件（需含 timestamp/date, open, high, low, close, volume）</label>
                  <input
                    type="file"
                    accept=".csv,.parquet"
                    onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  />
                </div>
                <div>
                  <button type="submit" className="btn-primary" disabled={uploading}>
                    <Upload size={14} /> {uploading ? "导入中..." : "上传并覆盖本地数据"}
                  </button>
                </div>
              </form>

              <div
                style={{
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "var(--radius-md)",
                  padding: 14,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>从 Binance 同步加密货币 K 线</div>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                  <div className="field" style={{ flex: 1 }}>
                    <label>交易对</label>
                    <input
                      value={syncSymbol}
                      onChange={(e) => setSyncSymbol(e.target.value.toUpperCase())}
                      placeholder="BTCUSDT"
                    />
                  </div>
                  <div className="field" style={{ width: 100 }}>
                    <label>周期</label>
                    <select value={syncTf} onChange={(e) => setSyncTf(e.target.value)}>
                      <option value="1s">1s</option>
                      <option value="1m">1m</option>
                      <option value="5m">5m</option>
                      <option value="15m">15m</option>
                      <option value="30m">30m</option>
                      <option value="1h">1h</option>
                      <option value="4h">4h</option>
                      <option value="1d">1d</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleSyncBinance}
                    disabled={syncing}
                  >
                    <RefreshCw size={14} /> {syncing ? "同步中..." : "拉取最新 1000 根"}
                  </button>
                </div>
              </div>

              <div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
                  各品种本地数据覆盖与空缺情况 (backend/data/) — 共 {datasets.length} 个数据集
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {(() => {
                    const symbolMap = new Map<
                      string,
                      { symbol: string; name: string; market_type: string; items: DatasetInfo[] }
                    >();
                    for (const k of knownInstruments) {
                      symbolMap.set(k.symbol, {
                        symbol: k.symbol,
                        name: k.name,
                        market_type: k.market_type,
                        items: [],
                      });
                    }
                    for (const d of datasets) {
                      if (!symbolMap.has(d.symbol)) {
                        symbolMap.set(d.symbol, {
                          symbol: d.symbol,
                          name: d.name,
                          market_type: d.market_type,
                          items: [],
                        });
                      }
                      symbolMap.get(d.symbol)!.items.push(d);
                    }
                    return Array.from(symbolMap.values()).map((group) => (
                      <div
                        key={group.symbol}
                        style={{
                          background: "var(--bg-elevated)",
                          border: "1px solid var(--border-subtle)",
                          borderRadius: "var(--radius-md)",
                          padding: 12,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            marginBottom: group.items.length > 0 ? 8 : 0,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span className="mono" style={{ fontWeight: 700, fontSize: 13 }}>
                              {group.symbol}
                            </span>
                            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                              {group.name}
                            </span>
                            <span
                              style={{
                                fontSize: 11,
                                padding: "1px 6px",
                                borderRadius: 4,
                                background: "rgba(255,255,255,0.06)",
                                color: "var(--text-muted)",
                              }}
                            >
                              {group.market_type === "crypto" ? "加密" : "期货"}
                            </span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            {group.items.length === 0 ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  padding: "2px 8px",
                                  borderRadius: 4,
                                  background: "rgba(239,68,68,0.15)",
                                  color: "#f87171",
                                }}
                              >
                                暂无本地数据
                              </span>
                            ) : (
                              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                                已有 {group.items.map((i) => i.timeframe).join(" / ")}
                              </span>
                            )}
                            <button
                              type="button"
                              className="btn-secondary"
                              style={{ padding: "2px 8px", fontSize: 11 }}
                              onClick={() => {
                                setUploadSymbol(group.symbol);
                                if (group.market_type === "crypto") {
                                  setSyncSymbol(group.symbol);
                                }
                              }}
                            >
                              填充导入
                            </button>
                          </div>
                        </div>

                        {group.items.length > 0 && (
                          <div className="data-table-wrap">
                            <table className="data-table">
                              <thead>
                                <tr>
                                  <th>周期</th>
                                  <th>K 线数</th>
                                  <th>时间范围</th>
                                  <th>空缺情况</th>
                                </tr>
                              </thead>
                              <tbody>
                                {group.items.map((d) => {
                                  const gapCount = d.gap_count ?? 0;
                                  const isExpanded = !!expandedGaps[d.filename];
                                  return (
                                    <React.Fragment key={d.filename}>
                                      <tr>
                                        <td className="mono">{d.timeframe}</td>
                                        <td className="mono">
                                          {d.bars.toLocaleString()}
                                          <span
                                            className="text-muted"
                                            style={{ fontSize: 11, marginLeft: 4 }}
                                          >
                                            ({d.size_kb >= 1024 ? `${(d.size_kb / 1024).toFixed(1)}MB` : `${d.size_kb}KB`})
                                          </span>
                                        </td>
                                        <td className="mono text-muted" style={{ fontSize: 11 }}>
                                          {d.start.slice(0, 16)} → {d.end.slice(0, 16)}
                                        </td>
                                        <td>
                                          {gapCount === 0 ? (
                                            <span
                                              style={{
                                                fontSize: 11,
                                                padding: "2px 6px",
                                                borderRadius: 4,
                                                background: "rgba(16,185,129,0.15)",
                                                color: "#34d399",
                                              }}
                                            >
                                              完整 (100%)
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setExpandedGaps((prev) => ({
                                                  ...prev,
                                                  [d.filename]: !prev[d.filename],
                                                }))
                                              }
                                              style={{
                                                fontSize: 11,
                                                padding: "2px 6px",
                                                borderRadius: 4,
                                                background: "rgba(245,158,11,0.15)",
                                                color: "#fbbf24",
                                                border: "none",
                                                cursor: "pointer",
                                              }}
                                            >
                                              缺口 {gapCount} 处 (最大 {d.largest_gap}) ·{" "}
                                              {d.completeness_pct}% {isExpanded ? "▲" : "▼"}
                                            </button>
                                          )}
                                        </td>
                                      </tr>
                                      {isExpanded && d.top_gaps && d.top_gaps.length > 0 && (
                                        <tr>
                                          <td
                                            colSpan={4}
                                            style={{
                                              background: "rgba(0,0,0,0.2)",
                                              padding: "8px 12px",
                                              fontSize: 11,
                                            }}
                                          >
                                            <div
                                              style={{
                                                color: "var(--text-muted)",
                                                marginBottom: 4,
                                              }}
                                            >
                                              最大空缺区间（最多显示前 5 处，共估算缺失{" "}
                                              {(d.missing_bars ?? 0).toLocaleString()} 根 K 线）：
                                            </div>
                                            {d.top_gaps.map((g, idx) => (
                                              <div
                                                key={idx}
                                                className="mono"
                                                style={{ color: "#fbbf24", lineHeight: 1.6 }}
                                              >
                                                • {g.start} → {g.end}（空缺 {g.duration}）
                                              </div>
                                            ))}
                                          </td>
                                        </tr>
                                      )}
                                    </React.Fragment>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ));
                  })()}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
