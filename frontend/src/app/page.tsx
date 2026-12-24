"use client";

import React, { useCallback, useEffect, useState } from "react";
import { BarChart3, Plus, Settings, TrendingUp } from "lucide-react";
import {
  api,
  type BacktestRun,
  type ChatMessage,
  type CompareItem,
  type DatasetInfo,
  type LLMSettings,
  type Strategy,
} from "@/lib/api";
import { AgentChat } from "@/components/AgentChat";
import { BacktestPanel } from "@/components/BacktestPanel";
import { CompareView } from "@/components/CompareView";
import { NewStrategyModal } from "@/components/NewStrategyModal";
import { SettingsModal } from "@/components/SettingsModal";

export default function HomePage() {
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"workbench" | "compare">("workbench");

  const [activeStrategy, setActiveStrategy] = useState<Strategy | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runs, setRuns] = useState<BacktestRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const [compareItems, setCompareItems] = useState<CompareItem[]>([]);
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [llmSettings, setLlmSettings] = useState<LLMSettings | null>(null);

  const [sendingChat, setSendingChat] = useState(false);
  const [runningManual, setRunningManual] = useState(false);
  const [showNewModal, setShowNewModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  const loadMeta = useCallback(async () => {
    try {
      const [strats, inst, llm] = await Promise.all([
        api.listStrategies(),
        api.getInstruments(),
        api.getLLMSettings(),
      ]);
      setStrategies(strats);
      setDatasets(inst.datasets);
      setLlmSettings(llm);
      setBootError(null);
      return strats;
    } catch (err) {
      setBootError(err instanceof Error ? err.message : "无法连接到回测后端 (localhost:8000)");
      return [];
    }
  }, []);

  const loadStrategyDetail = useCallback(async (id: string) => {
    try {
      const detail = await api.getStrategyDetail(id);
      setActiveStrategy(detail.strategy);
      setMessages(detail.messages);
      setRuns(detail.runs);
      setSelectedRunId(detail.runs[0]?.id || null);
    } catch (err) {
      console.error("Failed to load strategy detail:", err);
    }
  }, []);

  const loadCompare = useCallback(async () => {
    try {
      const items = await api.compareStrategies();
      setCompareItems(items);
    } catch (err) {
      console.error("Failed to load compare data:", err);
    }
  }, []);

  useEffect(() => {
    loadMeta().then((strats) => {
      if (strats.length > 0) {
        setSelectedId(strats[0].id);
        loadStrategyDetail(strats[0].id);
      }
    });
  }, [loadMeta, loadStrategyDetail]);

  const handleSelectStrategy = (id: string) => {
    setViewMode("workbench");
    setSelectedId(id);
    loadStrategyDetail(id);
  };

  const handleOpenCompare = () => {
    setViewMode("compare");
    loadCompare();
  };

  const handleSendChat = async (text: string) => {
    if (!activeStrategy) return;
    setSendingChat(true);
    try {
      const res = await api.chatWithAgent(activeStrategy.id, text, true);
      setMessages((prev) => [...prev, res.user_message, res.assistant_message]);
      if (res.backtest_run) {
        setRuns((prev) => [res.backtest_run!, ...prev]);
        setSelectedRunId(res.backtest_run.id);
        setActiveStrategy((prev) =>
          prev ? { ...prev, current_code: res.backtest_run!.code } : prev
        );
      }
      await loadMeta();
    } catch (err) {
      alert(err instanceof Error ? err.message : "发送失败");
    } finally {
      setSendingChat(false);
    }
  };

  const handleRunManual = async (code: string) => {
    if (!activeStrategy) return;
    setRunningManual(true);
    try {
      const run = await api.runBacktest(activeStrategy.id, code, "手动编辑运行");
      setRuns((prev) => [run, ...prev]);
      setSelectedRunId(run.id);
      setActiveStrategy((prev) => (prev ? { ...prev, current_code: code } : prev));
      await loadMeta();
    } catch (err) {
      alert(err instanceof Error ? err.message : "回测失败");
    } finally {
      setRunningManual(false);
    }
  };

  const handleDeleteStrategy = async () => {
    if (!activeStrategy) return;
    if (!confirm(`确定删除策略「${activeStrategy.name}」及其所有回测记录吗？`)) return;
    await api.deleteStrategy(activeStrategy.id);
    const remaining = await loadMeta();
    if (remaining.length > 0) {
      handleSelectStrategy(remaining[0].id);
    } else {
      setSelectedId(null);
      setActiveStrategy(null);
      setMessages([]);
      setRuns([]);
    }
  };

  const selectedRun = runs.find((r) => r.id === selectedRunId) || runs[0] || null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-bar">
          <div className="brand-title">
            <div className="brand-mark">EF</div>
            <div>
              <h1>EdgeFinder</h1>
              <div className="brand-subtitle">AI Quant · Backtrader</div>
            </div>
          </div>
        </div>

        <div className="sidebar-actions">
          <button
            id="new-strategy-btn"
            className="btn-primary"
            onClick={() => setShowNewModal(true)}
          >
            <Plus size={15} /> 新建策略
          </button>
          <button
            id="compare-strategies-btn"
            className={`btn-secondary ${viewMode === "compare" ? "active" : ""}`}
            onClick={handleOpenCompare}
          >
            <BarChart3 size={14} /> 多策略横向对比
          </button>
        </div>

        <div className="sidebar-section-label">
          <span>我的策略 ({strategies.length})</span>
        </div>

        <div className="strategy-list">
          {strategies.map((s) => {
            const ret = s.latest_run?.metrics?.total_return_pct;
            const sr = s.latest_run?.metrics?.sharpe_ratio;
            return (
              <button
                key={s.id}
                type="button"
                className={`strategy-item ${
                  viewMode === "workbench" && selectedId === s.id ? "selected" : ""
                }`}
                onClick={() => handleSelectStrategy(s.id)}
              >
                <div className="strategy-item-top">
                  <span className="strategy-item-name">{s.name}</span>
                  {ret !== undefined && (
                    <span
                      className={`mono ${ret >= 0 ? "text-emerald" : "text-crimson"}`}
                      style={{ fontSize: 12, fontWeight: 600 }}
                    >
                      {ret >= 0 ? "+" : ""}
                      {ret.toFixed(1)}%
                    </span>
                  )}
                </div>
                <div className="strategy-item-meta">
                  <span>
                    <span
                      className={`badge mono ${
                        s.market_type === "futures" ? "badge-futures" : "badge-crypto"
                      }`}
                    >
                      {s.symbol}
                    </span>{" "}
                    <span className="mono text-muted">{s.timeframe}</span>
                  </span>
                  <span className="mono text-muted">
                    {sr !== undefined ? `SR ${sr.toFixed(2)}` : "未回测"}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="sidebar-footer">
          <div className="llm-status-pill">
            <span>
              <span
                className={`status-dot ${llmSettings?.has_api_key ? "live" : "demo"}`}
              />
              {llmSettings?.has_api_key ? llmSettings.model : "内置演示模式"}
            </span>
            <span className="mono text-muted">{datasets.length} 数据集</span>
          </div>
          <button
            id="open-settings-btn"
            className="btn-secondary"
            onClick={() => setShowSettingsModal(true)}
          >
            <Settings size={14} /> 模型 & 数据源设置
          </button>
        </div>
      </aside>

      <main style={{ minWidth: 0, height: "100vh", overflow: "hidden" }}>
        {bootError ? (
          <div className="empty-state" style={{ height: "100%" }}>
            <div className="error-banner" style={{ maxWidth: 480 }}>
              无法连接后端服务：{bootError}
            </div>
            <button className="btn-secondary" onClick={() => loadMeta()}>
              重试连接
            </button>
          </div>
        ) : viewMode === "compare" ? (
          <CompareView
            items={compareItems}
            onSelectStrategy={handleSelectStrategy}
          />
        ) : activeStrategy ? (
          <div className="workspace-split">
            <AgentChat
              strategy={activeStrategy}
              messages={messages}
              runs={runs}
              selectedRunId={selectedRun?.id || null}
              sending={sendingChat}
              onSend={handleSendChat}
              onSelectRun={setSelectedRunId}
              onDeleteStrategy={handleDeleteStrategy}
            />
            <BacktestPanel
              strategy={activeStrategy}
              runs={runs}
              selectedRun={selectedRun}
              runningManual={runningManual}
              onSelectRun={setSelectedRunId}
              onRunManualCode={handleRunManual}
            />
          </div>
        ) : (
          <div className="empty-state" style={{ height: "100%" }}>
            <TrendingUp size={36} className="text-emerald" />
            <div style={{ fontSize: 16, fontWeight: 600, color: "var(--text-primary)" }}>
              开始你的第一个 AI 量化策略
            </div>
            <p style={{ maxWidth: 420 }}>
              点击「新建策略」选择芝加哥期货（ES/NQ/GC）或加密货币标的，然后用自然语言与 AI Agent 共创 Backtrader 策略。
            </p>
            <button className="btn-primary" onClick={() => setShowNewModal(true)}>
              <Plus size={15} /> 新建策略
            </button>
          </div>
        )}
      </main>

      {showNewModal && (
        <NewStrategyModal
          datasets={datasets}
          onClose={() => setShowNewModal(false)}
          onCreated={async (created) => {
            setShowNewModal(false);
            await loadMeta();
            handleSelectStrategy(created.id);
          }}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          onClose={() => setShowSettingsModal(false)}
          onSettingsUpdated={() => loadMeta()}
        />
      )}
    </div>
  );
}
