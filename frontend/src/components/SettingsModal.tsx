"use client";

import React, { useEffect, useState } from "react";
import { Database, KeyRound, RefreshCw, Upload, X } from "lucide-react";
import { api, type DatasetInfo, type LLMSettings } from "@/lib/api";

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
  onClose,
  onSettingsUpdated,
}: {
  onClose: () => void;
  onSettingsUpdated: () => void;
}) {
  const [tab, setTab] = useState<"llm" | "data">("llm");
  const [llm, setLlm] = useState<LLMSettings | null>(null);
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [temperature, setTemperature] = useState("0.2");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [uploadSymbol, setUploadSymbol] = useState("ES");
  const [uploadTf, setUploadTf] = useState("1h");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [syncSymbol, setSyncSymbol] = useState("BTCUSDT");
  const [syncTf, setSyncTf] = useState("1h");
  const [syncing, setSyncing] = useState(false);

  const loadAll = async () => {
    try {
      const [cfg, inst] = await Promise.all([api.getLLMSettings(), api.getInstruments()]);
      setLlm(cfg);
      setBaseUrl(cfg.base_url);
      setModel(cfg.model);
      setTemperature(String(cfg.temperature));
      setDatasets(inst.datasets);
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
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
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
                  placeholder="https://api.openai.com/v1"
                />
              </div>

              <div className="form-grid">
                <div className="field">
                  <label htmlFor="llm-model">Model 名称</label>
                  <input
                    id="llm-model"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="gpt-4o-mini / deepseek-chat"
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

              <div className="field">
                <label htmlFor="llm-api-key">
                  API Key{" "}
                  {llm?.has_api_key ? (
                    <span className="text-emerald mono" style={{ marginLeft: 6 }}>
                      已配置 ({llm.api_key_masked}) — 留空则保持不变
                    </span>
                  ) : (
                    <span className="text-amber" style={{ marginLeft: 6 }}>
                      未配置（当前使用内置演示模式）
                    </span>
                  )}
                </label>
                <input
                  id="llm-api-key"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-..."
                />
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
                      <option value="15m">15m</option>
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
                      <option value="15m">15m</option>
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
                  当前本地数据目录 (backend/data/) — 共 {datasets.length} 个数据集
                </div>
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>标的</th>
                        <th>周期</th>
                        <th>K 线数</th>
                        <th>时间范围</th>
                      </tr>
                    </thead>
                    <tbody>
                      {datasets.map((d) => (
                        <tr key={d.filename}>
                          <td className="mono">{d.symbol}</td>
                          <td className="mono">{d.timeframe}</td>
                          <td className="mono">{d.bars.toLocaleString()}</td>
                          <td className="mono text-muted">
                            {d.start.slice(0, 10)} → {d.end.slice(0, 10)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
