"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  Bot,
  Cpu,
  Database,
  LayoutGrid,
  PanelRightClose,
  PanelRightOpen,
  PlayCircle,
  Plus,
  SlidersHorizontal,
  Terminal,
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
import { EdgeFinderLogo } from "@/components/EdgeFinderLogo";
import { NewStrategyModal } from "@/components/NewStrategyModal";
import { SettingsModal } from "@/components/SettingsModal";
import { McpModal } from "@/components/McpModal";

export default function HomePage() {
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"hub" | "detail" | "compare" | "data" | "episodes">("hub");
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotWidth, setCopilotWidth] = useState<number>(380);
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

  const topbarTitle =
    viewMode === "hub"
      ? "量化策略研发库"
      : viewMode === "compare"
        ? "Prop 双屏障评估与多策略组合对比"
        : viewMode === "episodes"
          ? "AI 逐棒 Reflexion 回测"
          : viewMode === "data"
            ? "MBO / 多周期本地数据中心"
            : activeStrategy?.name || "策略工作台";

  return (
    <div className="desk-shell">
      {/* 56px Vernier Studio Slim Instrument Rail */}
      <aside className="desk-rail" aria-label="工作区导航">
        <div className="desk-nav-group">
          <button
            type="button"
            className="desk-brand-icon"
            onClick={handleOpenHub}
            title="EdgeFinder — 量化研究与订单流工作台"
            aria-label="EdgeFinder 首页"
            style={{ background: "transparent", border: "none", padding: 0, boxShadow: "none" }}
          >
            <EdgeFinderLogo size={34} />
          </button>

          <button
            type="button"
            className={`desk-nav-item ${viewMode === "hub" || viewMode === "detail" ? "active" : ""}`}
            onClick={handleOpenHub}
            title={`策略库 (${strategies.length})`}
            aria-label="策略库"
          >
            <LayoutGrid size={17} />
            {strategies.length > 0 && <span className="desk-nav-pip mono">{strategies.length}</span>}
          </button>

          <button
            type="button"
            className={`desk-nav-item ${viewMode === "compare" ? "active" : ""}`}
            onClick={handleOpenCompare}
            title="Prop 双屏障考核 & 多策略对比"
            aria-label="Prop 考核与对比"
          >
            <BarChart3 size={17} />
          </button>

          <button
            type="button"
            className={`desk-nav-item ${viewMode === "episodes" ? "active" : ""}`}
            onClick={() => setViewMode("episodes")}
            title="AI 逐棒自进化回测"
            aria-label="AI 逐棒回测"
          >
            <PlayCircle size={17} />
          </button>

          <button
            type="button"
            className={`desk-nav-item ${viewMode === "data" ? "active" : ""}`}
            onClick={() => {
              setViewMode("data");
              loadMeta();
            }}
            title={`MBO 数据中心 (${datasets.length})`}
            aria-label="数据中心"
          >
            <Database size={17} />
          </button>
        </div>

        {/* Bottom System Icons: LLM Model & MCP */}
        <div className="desk-rail-footer">
          <button
            type="button"
            className="desk-nav-item"
            onClick={() => setSettingsTab("llm")}
            title={`AI 模型配置: ${llmSettings?.has_api_key ? llmSettings.model : "演示模式"}`}
            aria-label="AI 模型配置"
          >
            <SlidersHorizontal size={16} />
          </button>
          <button
            type="button"
            className="desk-nav-item"
            onClick={() => setShowMcpModal(true)}
            title={`MCP Server (${mcpInfo?.available ? `${mcpInfo.tool_count} 工具` : "未启用"})`}
            aria-label="MCP Server"
          >
            <Terminal size={16} />
          </button>
        </div>
      </aside>

      {/* Right Main Area: 48px Vernier Calibration Topbar + Active Workspace */}
      <div className="desk-content">
        <header className="desk-topbar">
          <div className="desk-topbar-left">
            {viewMode === "detail" && (
              <button
                type="button"
                className="btn-ghost"
                style={{ padding: "4px 8px", fontSize: 12 }}
                onClick={handleOpenHub}
              >
                <ArrowLeft size={14} /> 策略库
              </button>
            )}
            <span className="desk-topbar-title" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontWeight: 600, letterSpacing: "-0.02em", color: "#F3F4F6" }}>EdgeFinder</span>
              <span style={{ color: "var(--border-strong)", fontWeight: 300 }}>/</span>
              <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>{topbarTitle}</span>
            </span>
            {viewMode === "detail" && activeStrategy && (
              <span className="desk-topbar-meta mono">
                <span className="desk-pill">{activeStrategy.symbol}</span>
                <span className="desk-pill">{activeStrategy.timeframe}</span>
              </span>
            )}
            {runningManual && backtestProgress && (
              <span className="desk-pill emerald mono">
                回测中 {backtestProgress.percent}% · {backtestProgress.stage}
              </span>
            )}
          </div>

          <div className="desk-topbar-right">
            <span className="vernier-led mono">
              <span className="vernier-led-dot" />
              {datasets.length > 0 ? `${datasets.length} 数据集 · PIT 就绪` : "PIT 就绪"}
            </span>
            {viewMode === "detail" && (
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: "5px 10px", fontSize: 12 }}
                onClick={() => setCopilotOpen((v) => !v)}
              >
                {copilotOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                {copilotOpen ? "收起副驾驶" : "AI 副驾驶"}
              </button>
            )}
            <button
              id="new-strategy-btn"
              type="button"
              className="btn-primary"
              style={{ padding: "6px 13px", fontSize: 12.5 }}
              onClick={() => setShowNewModal(true)}
            >
              <Plus size={14} /> 新建策略
            </button>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="desk-main">
        {bootError ? (
          <div className="empty-state" style={{ height: "100%" }}>
            <div className="error-banner" style={{ maxWidth: 480 }}>
              无法连接后端服务：{bootError}
            </div>
            <button type="button" className="btn-secondary" onClick={() => loadMeta()}>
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
          <DataCenterView
            datasets={datasets}
            knownInstruments={knownInstruments}
            onDataChanged={async () => {
              await loadMeta();
            }}
          />
        ) : viewMode === "compare" ? (
          <CompareView
            items={compareItems}
            onSelectStrategy={handleSelectStrategy}
          />
        ) : viewMode === "episodes" ? (
          <EpisodeReplayView llmSettings={llmSettings} />
        ) : activeStrategy ? (
          <div
            className={`detail-studio ${copilotOpen ? "with-copilot" : ""}`}
            style={
              copilotOpen
                ? { gridTemplateColumns: `1fr ${copilotWidth}px` }
                : undefined
            }
          >
            <div className="detail-studio-main">
              <BacktestPanel
                strategy={activeStrategy}
                strategies={strategies}
                runs={runs}
                selectedRun={selectedRun}
                runningManual={runningManual}
                backtestProgress={backtestProgress}
                isRatio={isRatio}
                copilotOpen={copilotOpen}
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
              />
            </div>

            {copilotOpen && (
              <aside className="detail-copilot-col">
                <div
                  className={`copilot-resizer ${resizingCopilot ? "active" : ""}`}
                  onMouseDown={startResizeCopilot}
                  onDoubleClick={() => {
                    setCopilotWidth(380);
                    try {
                      localStorage.setItem("edgefinder_copilot_width", "380");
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
            )}
          </div>
        ) : (
          <div className="empty-state" style={{ height: "100%" }}>
            <Bot size={32} className="text-muted" />
            <div style={{ fontSize: 15, fontWeight: 600 }}>正在加载策略工作台...</div>
          </div>
        )}
        </main>
      </div>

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
