"use client";

import React, { useCallback, useEffect, useState } from "react";
import "@/redesign/obsidian-precision.css";
import {
  Activity,
  BarChart3,
  Bot,
  Code2,
  Database,
  LayoutGrid,
  Menu,
  PlayCircle,
  Plus,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import {
  api,
  type BacktestProgress,
  type BacktestRun,
  type ChatMessage,
  type CompareItem,
  type DatasetInfo,
  type LLMSettings,
  type McpInfo,
  type Strategy,
} from "@/lib/api";
import { StrategyHub } from "@/components/StrategyHub";
import { DataCenterView } from "@/components/DataCenterView";
import { AgentChat } from "@/components/AgentChat";
import { BacktestPanel } from "@/components/BacktestPanel";
import { CompareView } from "@/components/CompareView";
import { EpisodeReplayView } from "@/components/EpisodeReplayView";
import { NewStrategyModal } from "@/components/NewStrategyModal";
import { SettingsModal } from "@/components/SettingsModal";
import { McpModal } from "@/components/McpModal";

export default function HomePage() {
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"hub" | "detail" | "compare" | "data" | "episodes">("hub");
  const [copilotOpen, setCopilotOpen] = useState(true);
  const [copilotWidth, setCopilotWidth] = useState<number>(360);
  const [resizingCopilot, setResizingCopilot] = useState(false);

  const [activeStrategy, setActiveStrategy] = useState<Strategy | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runs, setRuns] = useState<BacktestRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const [compareItems, setCompareItems] = useState<CompareItem[]>([]);
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [knownInstruments, setKnownInstruments] = useState<
    Array<{ symbol: string; name: string; market_type: "futures" | "crypto" }>
  >([]);
  const [llmSettings, setLlmSettings] = useState<LLMSettings | null>(null);
  const [mcpInfo, setMcpInfo] = useState<McpInfo | null>(null);

  const [sendingChat, setSendingChat] = useState(false);
  const [runningManual, setRunningManual] = useState(false);
  const [backtestProgress, setBacktestProgress] = useState<BacktestProgress | null>(null);
  const [isRatio, setIsRatio] = useState<number>(0.7);
  const [memoryRefreshKey, setMemoryRefreshKey] = useState(0);
  const [showNewModal, setShowNewModal] = useState(false);
  const [showMcpModal, setShowMcpModal] = useState(false);
  const [mobileDockOpen, setMobileDockOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"llm" | "data" | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const loadMeta = useCallback(async () => {
    try {
      // Decouple fast endpoints from dataset scanning so the homepage renders strategies immediately!
      const stratsPromise = api.listStrategies().then((strats) => {
        setStrategies(strats);
        setBootError(null);
        return strats;
      });
      const instPromise = api.getInstruments().then((inst) => {
        setDatasets(inst.datasets);
        setKnownInstruments(inst.known);
        return inst;
      });
      const llmPromise = api.getLLMSettings().then((llm) => {
        setLlmSettings(llm);
        return llm;
      });
      const mcpPromise = api
        .getMcpInfo()
        .then((mcp) => {
          if (mcp) setMcpInfo(mcp);
          return mcp;
        })
        .catch(() => null);

      const [strats] = await Promise.all([stratsPromise, instPromise, llmPromise, mcpPromise]);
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
    loadMeta();
    try {
      const saved = Number(localStorage.getItem("edgefinder_copilot_width"));
      if (saved >= 300 && saved <= 760) setCopilotWidth(saved);
    } catch {
      // ignore
    }
  }, [loadMeta]);

  const startResizeCopilot = (e: React.MouseEvent) => {
    e.preventDefault();
    setResizingCopilot(true);
    const startX = e.clientX;
    const startWidth = copilotWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      const maxW = Math.min(760, Math.floor(window.innerWidth * 0.55));
      const nextW = Math.max(300, Math.min(maxW, startWidth + delta));
      setCopilotWidth(nextW);
    };

    const onUp = () => {
      setResizingCopilot(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      try {
        setCopilotWidth((cur) => {
          localStorage.setItem("edgefinder_copilot_width", String(cur));
          return cur;
        });
      } catch {
        // ignore
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleOpenHub = () => {
    setViewMode("hub");
    loadMeta();
  };

  const handleSelectStrategy = (id: string) => {
    setSelectedId(id);
    setViewMode("detail");
    setCopilotOpen(true);
    loadStrategyDetail(id);
  };

  const handleOpenCompare = () => {
    setViewMode("compare");
    loadCompare();
  };

  const handleSendChat = async (text: string, autoBacktest = true) => {
    if (!activeStrategy) return;
    setSendingChat(true);
    try {
      // Step 1: Agent always iterates strictly on In-Sample (IS) data
      const res = await api.chatWithAgent(activeStrategy.id, text, autoBacktest, "is", isRatio);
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

  const handleRunManual = async (
    code: string,
    splitMode: "is" | "oos" | "full" = "is",
    overrideRatio?: number
  ) => {
    if (!activeStrategy) return;
    const ratioToUse = overrideRatio ?? isRatio;
    setRunningManual(true);
    setBacktestProgress({ percent: 5, stage: "正在启动回测引擎...", elapsed_sec: 0 });
    try {
      const notes =
        splitMode === "oos"
          ? `Step 2 · OOS 样本外盲测 (后 ${Math.round((1 - ratioToUse) * 100)}%)`
          : splitMode === "full"
          ? "Step 3 · FULL 全样本回测 (100%)"
          : `Step 1 · IS 样本内回测 (前 ${Math.round(ratioToUse * 100)}%)`;
      const run = await api.runBacktestWithProgress(
        activeStrategy.id,
        code,
        notes,
        splitMode,
        ratioToUse,
        (p) => setBacktestProgress(p)
      );
      if (splitMode === "oos") {
        // Reload full detail so the AI diagnostic IS-vs-OOS chat message appears immediately
        await loadStrategyDetail(activeStrategy.id);
        setSelectedRunId(run.id);
      } else {
        setRuns((prev) => [run, ...prev]);
        setSelectedRunId(run.id);
        setActiveStrategy((prev) => (prev ? { ...prev, current_code: code } : prev));
      }
      await loadMeta();
    } catch (err) {
      alert(err instanceof Error ? err.message : "回测失败");
    } finally {
      setRunningManual(false);
      setBacktestProgress(null);
    }
  };

  const handleDeleteStrategy = async () => {
    if (!activeStrategy) return;
    if (!confirm(`确定删除策略「${activeStrategy.name}」及其所有回测记录吗？`)) return;
    await api.deleteStrategy(activeStrategy.id);
    await loadMeta();
    setSelectedId(null);
    setActiveStrategy(null);
    setMessages([]);
    setRuns([]);
    setViewMode("hub");
  };

  const selectedRun = runs.find((r) => r.id === selectedRunId) || runs[0] || null;
  const pinnedStrategies = strategies.slice(0, 3);

  const handleOpenStudio = () => {
    setMobileDockOpen(false);
    setCopilotOpen(true);
    if (activeStrategy) {
      setViewMode("detail");
      return;
    }
    if (strategies.length > 0) {
      handleSelectStrategy(strategies[0].id);
    } else {
      setViewMode("hub");
    }
  };

  return (
    <div className="op-root">
      {mobileDockOpen && (
        <div
          className="op-mobile-backdrop"
          aria-hidden="true"
          onClick={() => setMobileDockOpen(false)}
        />
      )}

      {/* 220px Floating Vertical Spatial Dock (Obsidian Precision Stitch Final) */}
      <aside className={`op-dock ${mobileDockOpen ? "mobile-open" : ""}`} aria-label="工作区导航">
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <button
              type="button"
              className="op-brand-row"
              style={{ flex: 1, background: "transparent", border: "none", cursor: "pointer" }}
              onClick={() => {
                setMobileDockOpen(false);
                handleOpenHub();
              }}
              title="EdgeFinder — 量化研究与订单流工作台"
            >
              <span className="op-brand-left">
                <span className="op-brand-mark" aria-hidden="true">
                  <Activity size={11} strokeWidth={2} />
                </span>
                <span>EdgeFinder</span>
              </span>
              <span className="op-live-dot" aria-label="PIT 就绪" />
            </button>
            <button
              type="button"
              className="op-icon-btn op-mobile-toggle"
              onClick={() => setMobileDockOpen(false)}
              aria-label="关闭导航"
              style={{ marginBottom: 8 }}
            >
              <X size={14} />
            </button>
          </div>

          <nav className="op-nav-groups" aria-label="主工作区">
            <div className="op-nav-group">
              <div className="op-dock-section-head op-mono">
                <span>策略研发</span>
              </div>
              <div className="op-nav-list">
                <button
                  type="button"
                  className={`op-nav-item ${viewMode === "hub" ? "active" : ""}`}
                  onClick={() => {
                    setMobileDockOpen(false);
                    handleOpenHub();
                  }}
                >
                  <LayoutGrid size={14} strokeWidth={1.5} />
                  <span>策略总览</span>
                </button>
                <button
                  type="button"
                  className={`op-nav-item ${viewMode === "detail" ? "active" : ""}`}
                  onClick={handleOpenStudio}
                >
                  <Code2 size={14} strokeWidth={1.5} />
                  <span>策略工作台</span>
                </button>
              </div>
            </div>

            <div className="op-nav-group">
              <div className="op-dock-section-head op-mono">
                <span>组合与演练</span>
              </div>
              <div className="op-nav-list">
                <button
                  type="button"
                  className={`op-nav-item ${viewMode === "compare" ? "active" : ""}`}
                  onClick={() => {
                    setMobileDockOpen(false);
                    handleOpenCompare();
                  }}
                >
                  <BarChart3 size={14} strokeWidth={1.5} />
                  <span>Prop 组合实验室</span>
                </button>
                <button
                  type="button"
                  className={`op-nav-item ${viewMode === "episodes" ? "active" : ""}`}
                  onClick={() => {
                    setMobileDockOpen(false);
                    setViewMode("episodes");
                  }}
                >
                  <PlayCircle size={14} strokeWidth={1.5} />
                  <span>AI 逐棒回放</span>
                </button>
              </div>
            </div>

            <div className="op-nav-group">
              <div className="op-dock-section-head op-mono">
                <span>数据基建</span>
              </div>
              <div className="op-nav-list">
                <button
                  type="button"
                  className={`op-nav-item ${viewMode === "data" ? "active" : ""}`}
                  onClick={() => {
                    setMobileDockOpen(false);
                    setViewMode("data");
                    loadMeta();
                  }}
                >
                  <Database size={14} strokeWidth={1.5} />
                  <span>数据中心</span>
                </button>
              </div>
            </div>
          </nav>

          {pinnedStrategies.length > 0 && (
            <div>
              <div className="op-dock-section-head op-mono">
                <span>常用策略</span>
                <span>{pinnedStrategies.length}</span>
              </div>
              <div className="op-pinned-list">
                {pinnedStrategies.map((strat) => {
                  const isSelected = viewMode === "detail" && activeStrategy?.id === strat.id;
                  const stage = (strat.latest_run?.metrics?.split_mode || "is").toLowerCase();
                  return (
                    <button
                      key={strat.id}
                      type="button"
                      className={`op-pinned-item ${isSelected ? "active" : ""}`}
                      onClick={() => {
                        setMobileDockOpen(false);
                        handleSelectStrategy(strat.id);
                      }}
                      title={strat.name}
                    >
                      <span
                        className="op-mono"
                        style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      >
                        {strat.symbol} {strat.timeframe} · {strat.name}
                      </span>
                      <span className={`op-pinned-dot ${stage}`} title={`验证阶段: ${stage.toUpperCase()}`} />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="op-dock-footer">
          <div className="op-status-pill op-mono">
            <span className="op-live-dot" />
            <span>{datasets.length > 0 ? `${datasets.length} 数据集 · PIT` : "PIT 就绪"}</span>
          </div>

          <div className="op-dock-utility-row">
            <button
              type="button"
              className="op-utility-btn"
              onClick={() => setSettingsTab("llm")}
              title={`AI 模型配置: ${llmSettings?.has_api_key ? llmSettings.model : "演示模式"}`}
              style={{ cursor: "pointer" }}
            >
              <SlidersHorizontal size={13} strokeWidth={1.5} />
              <span>模型设置</span>
            </button>
            <button
              type="button"
              className="op-utility-btn"
              onClick={() => setShowMcpModal(true)}
              title={`MCP Server (${mcpInfo?.available ? `${mcpInfo.tool_count} 工具` : "未启用"})`}
              style={{ cursor: "pointer" }}
            >
              <Terminal size={13} strokeWidth={1.5} />
              <span>MCP</span>
            </button>
          </div>

          <button
            id="new-strategy-btn"
            type="button"
            className="op-btn-primary"
            onClick={() => setShowNewModal(true)}
          >
            <Plus size={14} strokeWidth={2} />
            <span>新建策略</span>
          </button>
        </div>
      </aside>

      {/* Right Floating Main Viewport Frame (#0E0F11) */}
      <main className="op-viewport">
        {bootError ? (
          <div className="empty-state" style={{ height: "100%" }}>
            <div className="error-banner" style={{ maxWidth: 480 }}>
              无法连接后端服务：{bootError}
            </div>
            <button type="button" className="op-btn-secondary" onClick={() => loadMeta()}>
              重试连接
            </button>
          </div>
        ) : viewMode === "hub" ? (
          <StrategyHub
            strategies={strategies}
            datasets={datasets}
            onSelectStrategy={handleSelectStrategy}
            onNewStrategy={() => setShowNewModal(true)}
            onOpenCompare={handleOpenCompare}
          />
        ) : viewMode === "data" ? (
          <div className="op-scroll">
            <DataCenterView
              datasets={datasets}
              knownInstruments={knownInstruments}
              onDataChanged={async () => {
                await loadMeta();
              }}
            />
          </div>
        ) : viewMode === "compare" ? (
          <div className="op-scroll">
            <CompareView
              items={compareItems}
              onSelectStrategy={handleSelectStrategy}
            />
          </div>
        ) : viewMode === "episodes" ? (
          <div className="op-scroll">
            <EpisodeReplayView llmSettings={llmSettings} />
          </div>
        ) : activeStrategy ? (
          <BacktestPanel
            strategy={activeStrategy}
            strategies={strategies}
            runs={runs}
            selectedRun={selectedRun}
            runningManual={runningManual}
            backtestProgress={backtestProgress}
            isRatio={isRatio}
            copilotOpen={copilotOpen}
            copilotWidth={copilotWidth}
            onBackToHub={handleOpenHub}
            onSelectStrategy={handleSelectStrategy}
            onDeleteStrategy={handleDeleteStrategy}
            onToggleCopilot={() => setCopilotOpen((v) => !v)}
            onChangeIsRatio={setIsRatio}
            onSelectRun={(id) => setSelectedRunId(id)}
            onRunManualCode={(code, mode, ratio) => handleRunManual(code, mode, ratio)}
            onSendDiagnosticsToAI={(prompt) => {
              setCopilotOpen(true);
              handleSendChat(prompt, true);
            }}
            onExtractExperienceCard={async () => {
              if (!activeStrategy) return;
              try {
                const card = await api.extractExperienceCard(activeStrategy.id);
                setMemoryRefreshKey((k) => k + 1);
                alert(`已沉淀经验卡：${card.title}\n\n教训/结论：${card.lesson}`);
              } catch (err) {
                alert(err instanceof Error ? err.message : "沉淀经验卡失败");
              }
            }}
            copilotSlot={
              copilotOpen ? (
                <aside className="op-studio-rail">
                  <div
                    className={`copilot-resizer ${resizingCopilot ? "active" : ""}`}
                    onMouseDown={startResizeCopilot}
                    onDoubleClick={() => {
                      setCopilotWidth(360);
                      try {
                        localStorage.setItem("edgefinder_copilot_width", "360");
                      } catch {
                        // ignore
                      }
                    }}
                    title="左右拖拽调整 AI 副驾驶宽度（双击恢复默认）"
                  />
                  <AgentChat
                    strategy={activeStrategy}
                    messages={messages}
                    runs={runs}
                    selectedRunId={selectedRun?.id || null}
                    sending={sendingChat}
                    isRatio={isRatio}
                    memoryRefreshKey={memoryRefreshKey}
                    onSend={handleSendChat}
                    onSelectRun={(id) => setSelectedRunId(id)}
                    onCloseCopilot={() => setCopilotOpen(false)}
                  />
                </aside>
              ) : null
            }
          />
        ) : (
          <div className="empty-state" style={{ height: "100%" }}>
            <Bot size={32} className="text-muted" />
            <div style={{ fontSize: 15, fontWeight: 600 }}>正在加载策略工作台...</div>
          </div>
        )}
      </main>

      {/* Mobile Dock Floating Toggle (visible only below 768px via CSS) */}
      <button
        type="button"
        className="op-icon-btn op-mobile-toggle"
        onClick={() => setMobileDockOpen(true)}
        aria-label="打开导航"
        style={{ position: "fixed", top: 14, left: 14, zIndex: 35, background: "var(--op-surface)" }}
      >
        <Menu size={15} />
      </button>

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

      {settingsTab && (
        <SettingsModal
          initialTab={settingsTab}
          onClose={() => setSettingsTab(null)}
          onSettingsUpdated={() => {
            loadMeta();
          }}
        />
      )}

      {showMcpModal && (
        <McpModal info={mcpInfo} onClose={() => setShowMcpModal(false)} />
      )}
    </div>
  );
}
