"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  api,
  type EpisodeDetail,
  type EpisodeListResponse,
  type EpisodeSummaryItem,
  type EpisodeTaskStatus,
  type LLMSettings,
} from "@/lib/api";
import { TradeOverlayPrimitive, type ResolvedOverlay } from "@/components/TradeChartOverlays";

const SYMBOLS = ["NQ", "ES", "GC", "BTCUSDT", "ETHUSDT"] as const;
const TIMEFRAMES = ["1m", "5m", "15m", "1h"] as const;

export function EpisodeReplayView({ llmSettings }: { llmSettings: LLMSettings | null }) {
  const [listData, setListData] = useState<EpisodeListResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [episode, setEpisode] = useState<EpisodeDetail | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  // Batch runner controls
  const [symbol, setSymbol] = useState<string>("NQ");
  const [timeframe, setTimeframe] = useState<string>("5m");
  const [count, setCount] = useState<number>(3);
  const [mode, setMode] = useState<"rule" | "llm">(llmSettings?.has_api_key ? "llm" : "rule");
  const [useCards, setUseCards] = useState<boolean>(true);
  const [task, setTask] = useState<EpisodeTaskStatus | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const htfHostRef = useRef<HTMLDivElement | null>(null);
  const ltfHostRef = useRef<HTMLDivElement | null>(null);
  const htfChartRef = useRef<IChartApi | null>(null);
  const ltfChartRef = useRef<IChartApi | null>(null);
  const htfCandleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const htfEmaRef = useRef<ISeriesApi<"Line"> | null>(null);
  const ltfCandleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const ltfEmaRef = useRef<ISeriesApi<"Line"> | null>(null);
  const overlayPrimRef = useRef<TradeOverlayPrimitive | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const fittedEpIdRef = useRef<string | null>(null);

  const loadList = useCallback(async (selectFirstIfEmpty = true) => {
    try {
      const res = await api.listEpisodes(undefined, 100);
      setListData(res);
      if (selectFirstIfEmpty && res.episodes.length > 0) {
        setSelectedId((prev) => prev || res.episodes[0].id);
      }
    } catch (err) {
      console.error("Failed to list episodes:", err);
    }
  }, []);

  useEffect(() => {
    void loadList(true);
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setEpisode(null);
      return;
    }
    let active = true;
    setPlaying(false);
    api
      .getEpisode(selectedId)
      .then((ep) => {
        if (active) {
          setEpisode(ep);
          setStepIdx(Math.max(0, ep.steps.length - 1));
        }
      })
      .catch((err) => console.error("Failed to load episode:", err));
    return () => {
      active = false;
    };
  }, [selectedId]);

  // Auto-playback timer
  useEffect(() => {
    if (!playing || !episode) return;
    const timer = window.setInterval(() => {
      setStepIdx((prev) => {
        if (prev >= episode.steps.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 900);
    return () => window.clearInterval(timer);
  }, [playing, episode]);

  // Poll running episode batch task
  useEffect(() => {
    if (!task || task.status !== "running") return;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.getEpisodeTask(task.task_id);
        setTask(next);
        if (next.status !== "running") {
          window.clearInterval(timer);
          await loadList(false);
          if (next.completed.length > 0) {
            setSelectedId(next.completed[next.completed.length - 1].id);
          }
        }
      } catch {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [task, loadList]);

  const handleStartBatch = async () => {
    setRunError(null);
    try {
      const started = await api.runEpisodes({
        symbol,
        timeframe,
        count,
        mode,
        use_cards: useCards,
      });
      setTask(started);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : "启动 AI 逐棒回测失败");
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteEpisode(id);
    if (selectedId === id) setSelectedId(null);
    await loadList(true);
  };

  const curStep = episode?.steps[stepIdx] || null;

  // Derive active zone & active trade levels up to stepIdx (strictly causal replay view!)
  const replayState = useMemo(() => {
    if (!episode) return null;
    let upper = episode.upper;
    let lower = episode.lower;
    let entry: number | null = null;
    let sl: number | null = null;
    let tp1: number | null = null;
    let tp2: number | null = null;
    let side = "";
    let fillTime: number | null = null;
    const stepCutoffBar = curStep ? curStep.bar_index : episode.start_index;
    const stepCutoffTime = curStep ? curStep.time : 0;

    const visibleSteps = episode.steps.slice(0, stepIdx + 1);
    for (const s of visibleSteps) {
      if ((s.step_type === "plan" || s.step_type === "rezone") && s.upper && s.lower) {
        upper = s.upper;
        lower = s.lower;
      }
      if (s.step_type === "decide" && s.applied && (s.action === "place_stop" || s.action === "place_limit")) {
        entry = s.entry ?? null;
        sl = s.sl ?? null;
        tp1 = s.tp1 ?? null;
        tp2 = s.tp2 ?? null;
        side = s.side || "";
      }
      if (s.step_type === "filled") {
        entry = s.entry ?? entry;
        sl = s.sl ?? sl;
        tp1 = s.tp1 ?? tp1;
        tp2 = s.tp2 ?? tp2;
        side = s.side || side;
        fillTime = s.time;
      }
      if (s.step_type === "tp1_half" && s.new_sl !== undefined) {
        sl = s.new_sl;
      }
    }
    return { upper, lower, entry, sl, tp1, tp2, side, fillTime, stepCutoffBar, stepCutoffTime, visibleSteps };
  }, [episode, curStep, stepIdx]);

  // Effect 1: Initialize HTF + LTF TradingView charts ONCE per episode (never destroy on step change!)
  useEffect(() => {
    if (!episode) return;
    const ltfHost = ltfHostRef.current;
    const htfHost = htfHostRef.current;
    if (!ltfHost || !htfHost) return;

    const commonOpts = {
      layout: {
        background: { type: ColorType.Solid, color: "#0D0F12" },
        textColor: "#87909B",
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: "rgba(255,255,255,0.04)", style: 2 },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.06)" },
      timeScale: { borderColor: "rgba(255,255,255,0.06)", timeVisible: true },
    };

    const hc = createChart(htfHost, { ...commonOpts, width: htfHost.clientWidth || 720, height: 180 });
    const hs = hc.addSeries(CandlestickSeries, {
      upColor: "#2DD4BF", downColor: "#F45B69", borderVisible: false, wickUpColor: "#2DD4BF", wickDownColor: "#F45B69",
    });
    const he = hc.addSeries(LineSeries, { color: "#FF6B2C", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });

    const lc = createChart(ltfHost, { ...commonOpts, width: ltfHost.clientWidth || 720, height: 340 });
    const ls = lc.addSeries(CandlestickSeries, {
      upColor: "#2DD4BF", downColor: "#F45B69", borderVisible: false, wickUpColor: "#2DD4BF", wickDownColor: "#F45B69",
    });
    const le = lc.addSeries(LineSeries, { color: "#FF6B2C", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });

    const prim = new TradeOverlayPrimitive([]);
    ls.attachPrimitive(prim);
    const markersApi = createSeriesMarkers(ls, []);

    htfChartRef.current = hc;
    ltfChartRef.current = lc;
    htfCandleRef.current = hs;
    htfEmaRef.current = he;
    ltfCandleRef.current = ls;
    ltfEmaRef.current = le;
    overlayPrimRef.current = prim;
    markersApiRef.current = markersApi;
    priceLinesRef.current = [];
    fittedEpIdRef.current = null;

    const ro = new ResizeObserver(() => {
      if (htfHost && htfChartRef.current) htfChartRef.current.applyOptions({ width: htfHost.clientWidth });
      if (ltfHost && ltfChartRef.current) ltfChartRef.current.applyOptions({ width: ltfHost.clientWidth });
    });
    ro.observe(ltfHost);

    return () => {
      ro.disconnect();
      priceLinesRef.current = [];
      htfCandleRef.current = null;
      htfEmaRef.current = null;
      ltfCandleRef.current = null;
      ltfEmaRef.current = null;
      overlayPrimRef.current = null;
      markersApiRef.current = null;
      hc.remove();
      lc.remove();
      htfChartRef.current = null;
      ltfChartRef.current = null;
    };
  }, [episode?.id]);

  // Effect 2: Incremental in-place data & overlay updates on step change (preserves zoom/scroll, zero reset!)
  useEffect(() => {
    if (!episode || !replayState) return;
    const hc = htfChartRef.current;
    const lc = ltfChartRef.current;
    const hs = htfCandleRef.current;
    const he = htfEmaRef.current;
    const ls = ltfCandleRef.current;
    const le = ltfEmaRef.current;
    const prim = overlayPrimRef.current;
    const markersApi = markersApiRef.current;
    if (!hc || !lc || !hs || !he || !ls || !le || !prim || !markersApi) return;

    const isFirstRender = fittedEpIdRef.current !== episode.id;
    const prevLtfRange = !isFirstRender ? lc.timeScale().getVisibleLogicalRange() : null;
    const prevHtfRange = !isFirstRender ? hc.timeScale().getVisibleLogicalRange() : null;

    // 1) Update HTF series in place
    const htfVisible = episode.chart.htf.filter((b) => b.time <= replayState.stepCutoffTime);
    hs.setData(htfVisible.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
    he.setData(htfVisible.map((b) => ({ time: b.time as UTCTimestamp, value: b.ema20 })));

    // 2) Update LTF series in place
    const ltfVisible = episode.chart.ltf.filter((b) => b.bar_index <= replayState.stepCutoffBar);
    ls.setData(ltfVisible.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
    le.setData(ltfVisible.map((b) => ({ time: b.time as UTCTimestamp, value: b.ema20 })));

    // 3) Update Resistance & Support Shaded Bands in place
    if (ltfVisible.length > 0) {
      const bandHalf = (episode.chart.zone_atr_mult || 0.75) * (episode.atr || 1);
      const firstTime = ltfVisible[Math.max(0, ltfVisible.length - 60)].time as UTCTimestamp;
      const overlays: ResolvedOverlay[] = [
        {
          raw: {
            type: "zone",
            price_low: replayState.upper - bandHalf,
            price_high: replayState.upper + bandHalf,
            mid_price: replayState.upper,
            label: `阻力带 ${replayState.upper.toFixed(2)}`,
            color: "#ef4444",
          },
          startTime: firstTime,
        },
        {
          raw: {
            type: "zone",
            price_low: replayState.lower - bandHalf,
            price_high: replayState.lower + bandHalf,
            mid_price: replayState.lower,
            label: `支撑带 ${replayState.lower.toFixed(2)}`,
            color: "#22c55e",
          },
          startTime: firstTime,
        },
      ];
      prim.setItems(overlays);
    } else {
      prim.setItems([]);
    }

    // 4) Replace only active Entry/SL/TP1/TP2 price lines
    for (const pl of priceLinesRef.current) {
      try {
        ls.removePriceLine(pl);
      } catch {
        // ignore
      }
    }
    const nextLines: IPriceLine[] = [];
    if (replayState.entry) {
      nextLines.push(ls.createPriceLine({ price: replayState.entry, color: "#38bdf8", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "ENTRY" }));
    }
    if (replayState.sl) {
      nextLines.push(ls.createPriceLine({ price: replayState.sl, color: "#ef4444", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "SL" }));
    }
    if (replayState.tp1) {
      nextLines.push(ls.createPriceLine({ price: replayState.tp1, color: "#10b981", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "TP1 (50%)" }));
    }
    if (replayState.tp2 && replayState.tp2 !== replayState.tp1) {
      nextLines.push(ls.createPriceLine({ price: replayState.tp2, color: "#34d399", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: "TP2" }));
    }
    priceLinesRef.current = nextLines;

    // 5) Update Event Markers in place
    const markers: SeriesMarker<Time>[] = [];
    for (const s of replayState.visibleSteps) {
      if (s.step_type === "filled") {
        const isBuy = s.side === "buy";
        markers.push({
          time: s.time as UTCTimestamp,
          position: isBuy ? "belowBar" : "aboveBar",
          color: "#38bdf8",
          shape: isBuy ? "arrowUp" : "arrowDown",
          text: `FILL @${s.entry?.toFixed(2)}`,
        });
      } else if (s.step_type === "tp1_half") {
        markers.push({
          time: s.time as UTCTimestamp,
          position: "aboveBar",
          color: "#10b981",
          shape: "circle",
          text: `TP1 50% + BE`,
        });
      } else if (s.step_type === "exit") {
        const win = (s.net_r ?? 0) >= 0;
        markers.push({
          time: s.time as UTCTimestamp,
          position: win ? "aboveBar" : "belowBar",
          color: win ? "#34d399" : "#f43f5e",
          shape: "circle",
          text: `${s.outcome} ${(s.net_r ?? 0) >= 0 ? "+" : ""}${(s.net_r ?? 0).toFixed(2)}R`,
        });
      }
    }
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    markersApi.setMarkers(markers);

    // 6) Fit content ONLY on initial episode load; on step prev/next, preserve zoom & keep latest bar visible!
    if (isFirstRender) {
      hc.timeScale().fitContent();
      lc.timeScale().fitContent();
      fittedEpIdRef.current = episode.id;
    } else {
      if (prevLtfRange && ltfVisible.length > 0) {
        const span = prevLtfRange.to - prevLtfRange.from;
        const lastIdx = ltfVisible.length - 1;
        if (lastIdx > prevLtfRange.to - 2) {
          // Gently follow newly revealed bars without resetting zoom span
          lc.timeScale().setVisibleLogicalRange({ from: Math.max(-2, lastIdx - span + 4), to: lastIdx + 4 });
        } else {
          lc.timeScale().setVisibleLogicalRange(prevLtfRange);
        }
      }
      if (prevHtfRange && htfVisible.length > 0) {
        hc.timeScale().setVisibleLogicalRange(prevHtfRange);
      }
    }
  }, [episode, replayState]);

  const summary = listData?.summary;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", padding: "14px 18px", gap: 12, overflow: "hidden" }}>
      {/* Top Runner & Telemetry Bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          padding: "10px 14px",
          borderRadius: 10,
          background: "var(--surface-1)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <strong style={{ fontSize: 13.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Sparkles size={15} className="text-emerald" /> AI 逐棒自进化回测
          </strong>
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className="mono" style={{ background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "4px 8px", color: "var(--text-primary)", fontSize: 12 }}>
            {SYMBOLS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select value={timeframe} onChange={(e) => setTimeframe(e.target.value)} className="mono" style={{ background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "4px 8px", color: "var(--text-primary)", fontSize: 12 }}>
            {TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{tf}</option>)}
          </select>
          <select value={mode} onChange={(e) => setMode(e.target.value as "rule" | "llm")} style={{ background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "4px 8px", color: "var(--text-primary)", fontSize: 12 }}>
            <option value="rule">规则基准 (免 Key)</option>
            <option value="llm">LLM AI ({llmSettings?.has_api_key ? llmSettings.model : "未配Key将回退规则"})</option>
          </select>
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="mono" style={{ background: "#161d28", border: "1px solid var(--border-subtle)", borderRadius: 6, padding: "4px 8px", color: "var(--text-primary)", fontSize: 12 }}>
            {[1, 3, 5, 10].map((n) => <option key={n} value={n}>连跑 {n} 局</option>)}
          </select>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--text-secondary)", cursor: "pointer" }}>
            <input type="checkbox" checked={useCards} onChange={(e) => setUseCards(e.target.checked)} />
            经验卡自进化
          </label>
          <button
            type="button"
            className="btn-primary"
            disabled={task?.status === "running"}
            onClick={() => void handleStartBatch()}
            style={{ padding: "5px 12px", fontSize: 12 }}
          >
            {task?.status === "running" ? `运行中 ${task.progress}%` : "启动回测局"}
          </button>
          <button type="button" className="btn-ghost" onClick={() => void loadList(false)} title="刷新列表">
            <RefreshCw size={14} />
          </button>
        </div>

        {/* Summary KPI Strip */}
        {summary && (
          <div className="mono" style={{ display: "flex", gap: 14, fontSize: 12 }}>
            <span><span className="text-muted">总局数 </span><strong>{summary.total_episodes}</strong></span>
            <span><span className="text-muted">成交 </span><strong>{summary.filled_episodes}</strong></span>
            <span><span className="text-muted">胜率 </span><strong>{summary.win_rate_pct.toFixed(1)}%</strong></span>
            <span>
              <span className="text-muted">累计净 R </span>
              <strong className={summary.total_net_r >= 0 ? "text-emerald" : "text-crimson"}>
                {summary.total_net_r >= 0 ? "+" : ""}{summary.total_net_r.toFixed(2)}R
              </strong>
            </span>
            <span>
              <span className="text-muted">均 MFE/MAE </span>
              <span className="text-emerald">+{summary.avg_mfe_r.toFixed(2)}R</span> / <span className="text-crimson">{summary.avg_mae_r.toFixed(2)}R</span>
            </span>
          </div>
        )}
      </div>

      {task && task.status === "running" && (
        <div className="mono" style={{ fontSize: 12, padding: "6px 12px", borderRadius: 8, background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.25)" }}>
          {task.stage} ({task.progress}%)
        </div>
      )}
      {(runError || task?.error) && (
        <div className="error-banner mono">{runError || task?.error}</div>
      )}

      {/* Main Split Workspace: Left Episode List + Center Dual Charts + Right AI Audit Panel */}
      <div style={{ display: "grid", gridTemplateColumns: "230px 1fr 340px", gap: 12, flex: 1, minHeight: 0 }}>
        {/* Left: Vernier Hairline Episode History List */}
        <div style={{ background: "var(--surface-1)", border: "1px solid var(--border-subtle)", borderRadius: 6, overflowY: "auto", display: "flex", flexDirection: "column" }}>
          <div className="mono text-muted" style={{ fontSize: 11.5, padding: "10px 12px", borderBottom: "1px solid var(--border-subtle)" }}>
            历史回测局 ({summary?.total_episodes ?? listData?.episodes.length ?? 0})
          </div>
          {(listData?.episodes || []).map((ep: EpisodeSummaryItem) => {
            const active = ep.id === selectedId;
            return (
              <div
                key={ep.id}
                onClick={() => setSelectedId(ep.id)}
                style={{
                  padding: "9px 12px",
                  cursor: "pointer",
                  background: active ? "var(--bg-elevated)" : "transparent",
                  borderBottom: "1px solid var(--border-subtle)",
                  boxShadow: active ? "inset 2px 0 0 var(--orange)" : "none",
                  fontSize: 12,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="mono" style={{ fontWeight: 500, color: "var(--text-primary)" }}>{ep.symbol} · {ep.timeframe}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {ep.net_r !== null && (
                      <span className={`mono ${ep.net_r >= 0 ? "text-emerald" : "text-crimson"}`} style={{ fontWeight: 500 }}>
                        {ep.net_r >= 0 ? "+" : ""}{ep.net_r.toFixed(2)}R
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); void handleDelete(ep.id); }}
                      style={{ background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", padding: 0 }}
                      title="删除该局"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="mono text-muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                  {ep.cycle} · {ep.outcome}
                </div>
                <div className="mono text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {ep.start_time.slice(0, 16)}
                </div>
              </div>
            );
          })}
          {listData && listData.episodes.length === 0 && (
            <div className="text-muted" style={{ fontSize: 12, padding: 14, textAlign: "center" }}>
              暂无回测局，点击上方「启动回测局」开始体验。
            </div>
          )}
        </div>

        {/* Center: Dual HTF + LTF OpenMarket Carbon Charts + Step Playback Controls */}
        <div style={{ background: "#0D0F12", border: "1px solid var(--border-subtle)", borderRadius: 6, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <div className="mono text-muted" style={{ padding: "5px 12px", fontSize: 11, borderBottom: "1px solid var(--border-subtle)", display: "flex", justifyContent: "space-between" }}>
            <span>大周期 HTF ({episode?.htf_timeframe || "—"}) · 仅显示已收盘 K 线 (零未来函数)</span>
            <span>EMA20 (金线)</span>
          </div>
          <div ref={htfHostRef} style={{ width: "100%", height: 180, borderBottom: "1px solid var(--border-subtle)" }} />

          <div className="mono text-muted" style={{ padding: "5px 12px", fontSize: 11, borderBottom: "1px solid var(--border-subtle)", display: "flex", justifyContent: "space-between" }}>
            <span>主周期 LTF ({episode?.timeframe || "—"}) · 绿=支撑带 / 红=阻力带 (±0.75 ATR)</span>
            {episode && <span>{episode.cycle} · {episode.outcome}</span>}
          </div>
          <div ref={ltfHostRef} style={{ width: "100%", flex: 1, minHeight: 320 }} />

          {/* Step-by-step Playback Controls */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderTop: "1px solid var(--border-subtle)", background: "var(--surface-1)" }}>
            <button type="button" className="btn-secondary" disabled={!episode || stepIdx <= 0} onClick={() => setStepIdx((i) => Math.max(0, i - 1))} style={{ padding: "4px 8px", fontSize: 11.5 }}>
              <ChevronLeft size={14} /> 上一步
            </button>
            <button type="button" className="btn-secondary" disabled={!episode} onClick={() => setPlaying((p) => !p)} style={{ padding: "4px 10px", fontSize: 11.5, display: "inline-flex", alignItems: "center", gap: 4 }}>
              {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "暂停" : "播放"}
            </button>
            <button type="button" className="btn-secondary" disabled={!episode || stepIdx >= episode.steps.length - 1} onClick={() => setStepIdx((i) => Math.min((episode?.steps.length || 1) - 1, i + 1))} style={{ padding: "4px 8px", fontSize: 11.5 }}>
              下一步 <ChevronRight size={14} />
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0, (episode?.steps.length || 1) - 1)}
              value={stepIdx}
              onChange={(e) => setStepIdx(Number(e.target.value))}
              style={{ flex: 1, accentColor: "#FF6B2C" }}
            />
            <span className="mono text-muted" style={{ fontSize: 11.5 }}>
              {episode ? `${stepIdx + 1} / ${episode.steps.length}` : "0 / 0"}
            </span>
          </div>
        </div>

        {/* Right: AI Reasoning, Objective Facts, Prompt Trace & Triple-Barrier Labels */}
        <div style={{ background: "var(--surface-1)", border: "1px solid var(--border-subtle)", borderRadius: 10, padding: 12, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, fontSize: 12 }}>
          {episode && curStep ? (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="badge mono badge-futures">{curStep.step_type.toUpperCase()}</span>
                <span className="mono text-muted" style={{ fontSize: 11 }}>
                  {new Date(curStep.time * 1000).toISOString().slice(0, 19).replace("T", " ")}
                </span>
              </div>

              {curStep.action && (
                <div className="mono" style={{ padding: "6px 8px", borderRadius: 6, background: "rgba(56,189,248,0.08)", border: "1px solid rgba(56,189,248,0.22)" }}>
                  动作: <strong>{curStep.action}</strong> {curStep.side ? `(${curStep.side.toUpperCase()})` : ""}
                  {curStep.applied === false && (
                    <div className="text-crimson" style={{ marginTop: 3 }}>风控拦截: {curStep.reject_reason}</div>
                  )}
                </div>
              )}

              <div>
                <div className="text-muted" style={{ fontSize: 11, marginBottom: 4 }}>决策理由</div>
                <div style={{ padding: 8, borderRadius: 6, background: "#0e131b", border: "1px solid var(--border-subtle)", whiteSpace: "pre-wrap", lineHeight: 1.5 }}>
                  {curStep.reason || "—"}
                </div>
              </div>

              {curStep.facts && (
                <div>
                  <div className="text-muted" style={{ fontSize: 11, marginBottom: 4 }}>客观市场结构事实（零未来函数）</div>
                  <div className="mono" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 11, padding: 8, borderRadius: 6, background: "#0e131b", border: "1px solid var(--border-subtle)" }}>
                    <span>HTF: <strong>{String(curStep.facts.htf_dir ?? "—")}</strong></span>
                    <span>铁丝网: <strong className={curStep.facts.is_barbwire ? "text-crimson" : "text-emerald"}>{curStep.facts.is_barbwire ? "是" : "否"}</strong></span>
                    <span>重叠度5: <strong>{String(curStep.facts.overlap_5 ?? "—")}</strong></span>
                    <span>EMA穿越: <strong>{String(curStep.facts.ema_cross_20 ?? "—")}</strong></span>
                    <span>DeltaZ: <strong>{String(curStep.facts.flow_delta_z ?? "0")}</strong></span>
                    <span>CVD5: <strong>{String(curStep.facts.flow_cvd_dir ?? "—")}</strong></span>
                  </div>
                </div>
              )}

              {curStep.facts && Boolean(curStep.facts.mbo_available) && (
                <div>
                  <div className="text-muted" style={{ fontSize: 11, marginBottom: 4 }}>Level-3 MBO 逐笔挂单 / 盘口微结构</div>
                  <div className="mono" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 11, padding: 8, borderRadius: 6, background: "rgba(16,185,129,0.06)", border: "1px solid rgba(16,185,129,0.22)" }}>
                    <span>挂单失衡: <strong>{String(curStep.facts.mbo_add_imb ?? "0")}</strong></span>
                    <span>补墙方向: <strong>{String(curStep.facts.mbo_wall_refill ?? "0")}</strong></span>
                    <span>被动吸收: <strong>{String(curStep.facts.mbo_absorption ?? "0")}</strong></span>
                    <span>OFI Z: <strong>{String(curStep.facts.mbo_ofi_z ?? "0")}</strong></span>
                    <span>撤单率: <strong>{String(curStep.facts.mbo_cancel_ratio ?? "0")}</strong></span>
                    <span>幌骗压力: <strong>{String(curStep.facts.mbo_spoof_pressure ?? "0")}</strong></span>
                    {curStep.facts.mbo_net_bid_add !== undefined && (
                      <>
                        <span>净买挂单: <strong className="text-emerald">{String(curStep.facts.mbo_net_bid_add)}</strong></span>
                        <span>净卖挂单: <strong className="text-crimson">{String(curStep.facts.mbo_net_ask_add)}</strong></span>
                      </>
                    )}
                    {Boolean(curStep.facts.mbo_summary) && (
                      <div style={{ gridColumn: "1 / -1", marginTop: 3, color: "#a7f3d0", fontSize: 10.5 }}>
                        {String(curStep.facts.mbo_summary)}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {episode.reflection && (
                <div>
                  <div className="text-muted" style={{ fontSize: 11, marginBottom: 4, color: "#c084fc" }}>Reflexion 局后自我反思教训</div>
                  <div style={{ fontSize: 12, lineHeight: 1.5, padding: "8px 10px", borderRadius: 6, background: "rgba(168,85,247,0.08)", border: "1px solid rgba(168,85,247,0.3)", color: "#e9d5ff" }}>
                    {episode.reflection}
                  </div>
                </div>
              )}

              {episode.labels && Object.keys(episode.labels).length > 0 && (
                <div>
                  <div className="text-muted" style={{ fontSize: 11, marginBottom: 4 }}>三重障碍客观体检标签</div>
                  <div className="mono" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 11, padding: 8, borderRadius: 6, background: "#0e131b", border: "1px solid var(--border-subtle)" }}>
                    <span>先触障碍: <strong>{String(episode.labels.tb_label)}</strong></span>
                    <span>触及棒数: <strong>{String(episode.labels.tb_bar)}</strong></span>
                    <span>MFE: <strong className="text-emerald">+{String(episode.labels.mfe_R)}R</strong></span>
                    <span>MAE: <strong className="text-crimson">{String(episode.labels.mae_R)}R</strong></span>
                    <span>最大浮盈棒: <strong>#{String(episode.labels.mfe_bar)}</strong></span>
                    <span>拿到局末: <strong>{String(episode.labels.hold_to_time_R)}R</strong></span>
                  </div>
                </div>
              )}

              {curStep.cards_used && curStep.cards_used.length > 0 && (
                <div className="mono text-muted" style={{ fontSize: 11 }}>
                  本步召回相似经验卡: {curStep.cards_used.join(", ")}
                </div>
              )}

              {curStep.trace && Boolean(curStep.trace.reasoning) && (
                <details style={{ border: "1px solid var(--border-subtle)", borderRadius: 6, padding: 6 }}>
                  <summary className="mono" style={{ cursor: "pointer", fontSize: 11, color: "#a855f7" }}>查看 AI 推理过程 (Reasoning)</summary>
                  <pre className="mono" style={{ fontSize: 10.5, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto", marginTop: 6 }}>
                    {String(curStep.trace.reasoning)}
                  </pre>
                </details>
              )}

              {curStep.trace && Boolean(curStep.trace.prompt) && (
                <details style={{ border: "1px solid var(--border-subtle)", borderRadius: 6, padding: 6 }}>
                  <summary className="mono" style={{ cursor: "pointer", fontSize: 11, color: "#38bdf8" }}>查看发送给 AI 的完整 Prompt</summary>
                  <pre className="mono" style={{ fontSize: 10.5, whiteSpace: "pre-wrap", maxHeight: 240, overflow: "auto", marginTop: 6 }}>
                    {String(curStep.trace.prompt)}
                  </pre>
                </details>
              )}
            </>
          ) : (
            <div className="text-muted" style={{ padding: 16, textAlign: "center" }}>
              选择左侧任意一局回测，可逐棒查看 AI 当时的视觉画面、决策理由与三重障碍体检结果。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
