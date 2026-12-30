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
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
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

  // Derive active zone & active trade levels up to stepIdx (strictly causal replay view)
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
        background: { type: ColorType.Solid, color: "#0E0F11" },
        textColor: "#9CA3AD",
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: "rgba(255,255,255,0.05)", style: 2 },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.08)" },
      timeScale: { borderColor: "rgba(255,255,255,0.08)", timeVisible: true },
    };

    const hc = createChart(htfHost, { ...commonOpts, width: htfHost.clientWidth || 720, height: 185 });
    const hs = hc.addSeries(CandlestickSeries, {
      upColor: "#34D399",
      downColor: "#E15B64",
      borderVisible: false,
      wickUpColor: "#34D399",
      wickDownColor: "#E15B64",
    });
    const he = hc.addSeries(LineSeries, {
      color: "#9CA3AD",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    const lc = createChart(ltfHost, { ...commonOpts, width: ltfHost.clientWidth || 720, height: 320 });
    const ls = lc.addSeries(CandlestickSeries, {
      upColor: "#34D399",
      downColor: "#E15B64",
      borderVisible: false,
      wickUpColor: "#34D399",
      wickDownColor: "#E15B64",
    });
    const le = lc.addSeries(LineSeries, {
      color: "#9CA3AD",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });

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
      if (ltfHost && ltfChartRef.current) {
        ltfChartRef.current.applyOptions({
          width: ltfHost.clientWidth,
          height: Math.max(260, ltfHost.clientHeight || 320),
        });
      }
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

  // Effect 2: Incremental in-place data & overlay updates on step change (preserves zoom/scroll)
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
    hs.setData(
      htfVisible.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    );
    he.setData(htfVisible.map((b) => ({ time: b.time as UTCTimestamp, value: b.ema20 })));

    // 2) Update LTF series in place
    const ltfVisible = episode.chart.ltf.filter((b) => b.bar_index <= replayState.stepCutoffBar);
    ls.setData(
      ltfVisible.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    );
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
            color: "#E15B64",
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
            color: "#34D399",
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
      nextLines.push(
        ls.createPriceLine({
          price: replayState.entry,
          color: "#60A5FA",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "ENTRY",
        })
      );
    }
    if (replayState.sl) {
      nextLines.push(
        ls.createPriceLine({
          price: replayState.sl,
          color: "#E15B64",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "SL",
        })
      );
    }
    if (replayState.tp1) {
      nextLines.push(
        ls.createPriceLine({
          price: replayState.tp1,
          color: "#34D399",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "TP1 (50%)",
        })
      );
    }
    if (replayState.tp2 && replayState.tp2 !== replayState.tp1) {
      nextLines.push(
        ls.createPriceLine({
          price: replayState.tp2,
          color: "#34D399",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: "TP2",
        })
      );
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
          color: "#34D399",
          shape: isBuy ? "arrowUp" : "arrowDown",
          text: `${isBuy ? "LONG" : "SHORT"} @${s.entry?.toFixed(2)}`,
        });
      } else if (s.step_type === "tp1_half") {
        markers.push({
          time: s.time as UTCTimestamp,
          position: "aboveBar",
          color: "#34D399",
          shape: "circle",
          text: "TP1 50% + BE",
        });
      } else if (s.step_type === "exit") {
        const win = (s.net_r ?? 0) >= 0;
        markers.push({
          time: s.time as UTCTimestamp,
          position: win ? "aboveBar" : "belowBar",
          color: win ? "#34D399" : "#E15B64",
          shape: "circle",
          text: `${s.outcome} ${(s.net_r ?? 0) >= 0 ? "+" : ""}${(s.net_r ?? 0).toFixed(2)}R`,
        });
      }
    }
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    markersApi.setMarkers(markers);

    // 6) Fit content ONLY on initial episode load; preserve zoom on step prev/next
    if (isFirstRender) {
      hc.timeScale().fitContent();
      lc.timeScale().fitContent();
      fittedEpIdRef.current = episode.id;
    } else {
      if (prevLtfRange && ltfVisible.length > 0) {
        const span = prevLtfRange.to - prevLtfRange.from;
        const lastIdx = ltfVisible.length - 1;
        if (lastIdx > prevLtfRange.to - 2) {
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

  // Realized Profit Factor across loaded episodes
  const realizedPf = useMemo(() => {
    const eps = listData?.episodes || [];
    let grossWin = 0;
    let grossLoss = 0;
    for (const ep of eps) {
      if (ep.net_r === null || ep.net_r === undefined) continue;
      if (ep.net_r > 0) grossWin += ep.net_r;
      else if (ep.net_r < 0) grossLoss += Math.abs(ep.net_r);
    }
    if (grossLoss < 1e-6) return grossWin > 0 ? 9.99 : 0;
    return grossWin / grossLoss;
  }, [listData]);

  const curTimeStr = curStep
    ? new Date(curStep.time * 1000).toISOString().slice(0, 16).replace("T", " ")
    : "—";

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, overflow: "hidden" }}>
      {/* Top 44px Contextual Strip */}
      <header className="op-strip" style={{ flexWrap: "wrap", padding: "6px 16px" }}>
        <div className="op-strip-title">
          <span>AI 逐棒回放</span>
          <span className="op-strip-sub">/ Reflexion 自进化推演</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            aria-label="品种"
            className="op-input op-mono"
            style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
          >
            {SYMBOLS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={timeframe}
            onChange={(e) => setTimeframe(e.target.value)}
            aria-label="周期"
            className="op-input op-mono"
            style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
          >
            {TIMEFRAMES.map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as "rule" | "llm")}
            aria-label="推演模式"
            className="op-input"
            style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
          >
            <option value="llm">LLM AI ({llmSettings?.has_api_key ? llmSettings.model : "无Key回退"})</option>
            <option value="rule">规则基准</option>
          </select>

          <select
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            aria-label="连跑局数"
            className="op-input op-mono"
            style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
          >
            {[1, 3, 5, 10].map((n) => (
              <option key={n} value={n}>
                连跑 {n} 局
              </option>
            ))}
          </select>

          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12.5, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={useCards}
              onChange={(e) => setUseCards(e.target.checked)}
              style={{ accentColor: "var(--op-emerald)" }}
            />
            <span className="op-text-secondary">经验卡自进化</span>
          </label>

          <button
            type="button"
            className="op-btn-primary"
            disabled={task?.status === "running"}
            onClick={() => void handleStartBatch()}
            style={{ padding: "5px 12px", fontSize: 12.5 }}
          >
            <Play size={12} />
            <span>{task?.status === "running" ? `运行中 ${task.progress}%` : "运行新局"}</span>
          </button>

          <button
            type="button"
            className="op-icon-btn"
            onClick={() => void loadList(false)}
            title="刷新回合列表"
            aria-label="刷新回合列表"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </header>

      {/* Single-Line Telemetry Ribbon */}
      <div className="op-telemetry-ribbon op-mono" style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
          <span>
            <span className="op-text-muted">总回合数 </span>
            <strong style={{ color: "var(--op-ink-primary)" }}>{summary?.total_episodes ?? 0}</strong>
          </span>
          <span>
            <span className="op-text-muted">综合胜率 </span>
            <strong style={{ color: "var(--op-ink-primary)" }}>
              {summary ? `${summary.win_rate_pct.toFixed(1)}%` : "—"}
            </strong>
          </span>
          <span>
            <span className="op-text-muted">累计净R </span>
            <strong className={(summary?.total_net_r ?? 0) >= 0 ? "op-text-emerald" : "op-text-crimson"}>
              {summary
                ? `${summary.total_net_r >= 0 ? "+" : ""}${summary.total_net_r.toFixed(2)}R`
                : "—"}
            </strong>
          </span>
          <span>
            <span className="op-text-muted">盈利因子 </span>
            <strong className={realizedPf >= 1 ? "op-text-emerald" : "op-text-crimson"}>
              {realizedPf > 0 ? realizedPf.toFixed(2) : "—"}
            </strong>
          </span>
          {summary && (
            <span>
              <span className="op-text-muted">均 MFE/MAE </span>
              <span className="op-text-emerald">+{summary.avg_mfe_r.toFixed(2)}R</span>
              <span className="op-text-muted"> / </span>
              <span className="op-text-crimson">{summary.avg_mae_r.toFixed(2)}R</span>
            </span>
          )}
        </div>

        <span className="op-badge-emerald op-mono" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span className="op-live-dot" />
          因果隔离 PIT 零前瞻
        </span>
      </div>

      {/* Live Task Progress / Error Banner */}
      {task && task.status === "running" && (
        <div
          className="op-mono"
          style={{
            padding: "6px 18px",
            fontSize: 12,
            background: "var(--op-emerald-wash)",
            borderBottom: "1px solid var(--op-emerald-ring)",
            color: "var(--op-emerald)",
            flexShrink: 0,
          }}
        >
          {task.stage} ({task.progress}%)
        </div>
      )}
      {(runError || task?.error) && (
        <div
          className="op-mono"
          style={{
            padding: "6px 18px",
            fontSize: 12,
            background: "var(--op-crimson-wash)",
            borderBottom: "1px solid rgba(225, 91, 100, 0.35)",
            color: "var(--op-crimson)",
            flexShrink: 0,
          }}
        >
          {runError || task?.error}
        </div>
      )}

      {/* Asymmetric 70/30 Workspace */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 70fr) minmax(320px, 30fr)",
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        {/* Left 70%: Playback Scrubber + HTF & LTF Synchronized Charts */}
        <div
          className="op-pane-border-r"
          style={{
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
            background: "var(--op-canvas)",
            overflow: "hidden",
          }}
        >
          {/* Playback Scrubber Bar */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "8px 16px",
              borderBottom: "1px solid var(--op-border)",
              flexWrap: "wrap",
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="op-mono" style={{ fontWeight: 600, fontSize: 13 }}>
                {episode ? `#${episode.id.slice(0, 6)} · ${episode.symbol} ${episode.timeframe}` : "未选择回合"}
              </span>
              {episode && episode.net_r !== null && (
                <span className={episode.net_r >= 0 ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"}>
                  {episode.net_r >= 0 ? `+${episode.net_r.toFixed(2)}R` : `${episode.net_r.toFixed(2)}R`}
                </span>
              )}

              <div className="op-pill-group" style={{ marginLeft: 4 }}>
                <button
                  type="button"
                  className="op-icon-btn"
                  disabled={!episode || stepIdx <= 0}
                  onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                  title="上一步"
                  aria-label="上一步"
                >
                  <SkipBack size={13} />
                </button>
                <button
                  type="button"
                  className="op-icon-btn"
                  disabled={!episode}
                  onClick={() => {
                    if (!playing && episode && stepIdx >= episode.steps.length - 1) setStepIdx(0);
                    setPlaying((p) => !p);
                  }}
                  title={playing ? "暂停" : "播放"}
                  aria-label={playing ? "暂停" : "播放"}
                >
                  {playing ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <button
                  type="button"
                  className="op-icon-btn"
                  disabled={!episode || stepIdx >= episode.steps.length - 1}
                  onClick={() => setStepIdx((i) => Math.min((episode?.steps.length || 1) - 1, i + 1))}
                  title="下一步"
                  aria-label="下一步"
                >
                  <SkipForward size={13} />
                </button>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 160, maxWidth: 320 }}>
              <input
                type="range"
                className="op-range"
                min={0}
                max={Math.max(0, (episode?.steps.length || 1) - 1)}
                value={stepIdx}
                onChange={(e) => setStepIdx(Number(e.target.value))}
                aria-label="回放进度条"
              />
            </div>

            <div className="op-mono" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
              <span className="op-text-secondary">
                第 {episode ? stepIdx + 1 : 0} / {episode?.steps.length ?? 0} 步 · {curTimeStr}
              </span>
              {curStep && (
                <span
                  className={
                    curStep.step_type === "filled" || curStep.action === "place_stop" || curStep.action === "place_limit"
                      ? "op-badge-emerald op-mono"
                      : "op-badge-neutral op-mono"
                  }
                >
                  {curStep.side ? `${curStep.side.toUpperCase()} ` : ""}
                  {curStep.step_type.toUpperCase()}
                  {curStep.entry ? ` @ ${curStep.entry.toFixed(2)}` : ""}
                </span>
              )}
            </div>
          </div>

          {/* HTF Structural Context Chart */}
          <div style={{ borderBottom: "1px solid var(--op-border)", flexShrink: 0 }}>
            <div
              className="op-mono"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "6px 16px",
                fontSize: 12,
                color: "var(--op-ink-secondary)",
              }}
            >
              <span>
                HTF {episode?.htf_timeframe || "15m"} 结构背景 · <span className="op-text-muted">EMA20</span>
              </span>
              <span className="op-text-muted">截断至 {curTimeStr} · 未来数据不可见</span>
            </div>
            <div ref={htfHostRef} style={{ width: "100%", height: 185 }} />
          </div>

          {/* LTF Execution Chart */}
          <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
            <div
              className="op-mono"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "6px 16px",
                fontSize: 12,
                color: "var(--op-ink-secondary)",
                flexShrink: 0,
              }}
            >
              <span>
                LTF {episode?.timeframe || "5m"} 执行周期
                {replayState?.tp1 ? (
                  <span className="op-text-emerald" style={{ marginLeft: 10 }}>
                    止盈 {replayState.tp1.toFixed(2)}
                  </span>
                ) : null}
                {replayState?.sl ? (
                  <span className="op-text-crimson" style={{ marginLeft: 10 }}>
                    止损 {replayState.sl.toFixed(2)}
                  </span>
                ) : null}
              </span>
              <span className="op-text-muted">
                {episode ? `${episode.symbol} · ${episode.cycle} · ${episode.outcome}` : "—"}
              </span>
            </div>
            <div ref={ltfHostRef} style={{ width: "100%", flex: 1, minHeight: 260 }} />
          </div>
        </div>

        {/* Right 30%: Episode List + Current Bar AI Reasoning + Causal Reflexion Cards */}
        <aside
          className="op-pane"
          style={{
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 16,
            minHeight: 0,
          }}
        >
          {/* 1. Episode History List */}
          <div>
            <div className="op-section-kicker">
              <span style={{ color: "var(--op-ink-primary)", fontWeight: 600, fontSize: 13.5 }}>
                历史推演回合
              </span>
              <span className="op-mono op-text-muted">
                共 {summary?.total_episodes ?? listData?.episodes.length ?? 0} 局
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 200, overflowY: "auto" }}>
              {(listData?.episodes || []).map((ep: EpisodeSummaryItem) => {
                const active = ep.id === selectedId;
                const isWin = (ep.net_r ?? 0) >= 0;
                return (
                  <div
                    key={ep.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedId(ep.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") setSelectedId(ep.id);
                    }}
                    className={`op-pinned-item ${active ? "active" : ""}`}
                    style={{ padding: "8px 10px" }}
                  >
                    <span className="op-mono" style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span
                        className="op-pinned-dot"
                        style={{
                          background:
                            ep.net_r === null
                              ? "var(--op-ink-muted)"
                              : isWin
                              ? "var(--op-emerald)"
                              : "var(--op-crimson)",
                        }}
                      />
                      <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>
                        {ep.symbol} {ep.timeframe}
                      </span>
                      <span className="op-badge-neutral" style={{ fontSize: 11, padding: "1px 5px" }}>
                        {ep.mode.toUpperCase()}
                      </span>
                    </span>

                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      {ep.net_r !== null ? (
                        <span className={`op-mono ${isWin ? "op-text-emerald" : "op-text-crimson"}`}>
                          {isWin ? "+" : ""}
                          {ep.net_r.toFixed(2)}R
                        </span>
                      ) : (
                        <span className="op-mono op-text-muted">{ep.outcome}</span>
                      )}
                      <button
                        type="button"
                        className="op-icon-btn"
                        style={{ width: 22, height: 22 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(ep.id);
                        }}
                        title="删除该局"
                        aria-label="删除该局"
                      >
                        <Trash2 size={12} />
                      </button>
                    </span>
                  </div>
                );
              })}

              {listData && listData.episodes.length === 0 && (
                <div className="op-subcard op-text-muted" style={{ textAlign: "center", fontSize: 12.5 }}>
                  暂无推演回合，点击右上角「运行新局」开始。
                </div>
              )}
            </div>
          </div>

          {/* 2. Current Bar AI Decision Reasoning */}
          <div>
            <div className="op-section-kicker">
              <span style={{ color: "var(--op-ink-primary)", fontWeight: 600, fontSize: 13.5 }}>
                当前棒 AI 决策推演
              </span>
              <span className="op-mono op-text-muted">{curTimeStr}</span>
            </div>

            {episode && curStep ? (
              <div className="op-subcard" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span
                    className={
                      curStep.applied === false
                        ? "op-badge-crimson op-mono"
                        : curStep.side
                        ? "op-badge-emerald op-mono"
                        : "op-badge-neutral op-mono"
                    }
                  >
                    {curStep.action
                      ? `${curStep.action.toUpperCase()}${curStep.side ? ` · ${curStep.side.toUpperCase()}` : ""}`
                      : curStep.step_type.toUpperCase()}
                  </span>
                  <span className="op-mono op-text-muted" style={{ fontSize: 11.5 }}>
                    {episode.cycle}
                  </span>
                </div>

                {curStep.applied === false && curStep.reject_reason && (
                  <div className="op-mono op-text-crimson" style={{ fontSize: 12 }}>
                    风控拦截：{curStep.reject_reason}
                  </div>
                )}

                <p className="op-text-secondary" style={{ fontSize: 13, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
                  {curStep.reason || "等待结构触发或持仓跟踪中。"}
                </p>

                {/* Objective Structure Facts */}
                {curStep.facts && (
                  <div
                    className="op-mono"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: 6,
                      paddingTop: 8,
                      borderTop: "1px solid var(--op-border)",
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <span className="op-text-muted">HTF </span>
                      <strong>{String(curStep.facts.htf_dir ?? "—")}</strong>
                    </span>
                    <span>
                      <span className="op-text-muted">铁丝网 </span>
                      <strong className={curStep.facts.is_barbwire ? "op-text-crimson" : "op-text-emerald"}>
                        {curStep.facts.is_barbwire ? "是" : "否"}
                      </strong>
                    </span>
                    <span>
                      <span className="op-text-muted">DeltaZ </span>
                      <strong>{String(curStep.facts.flow_delta_z ?? "0")}</strong>
                    </span>
                    <span>
                      <span className="op-text-muted">CVD5 </span>
                      <strong>{String(curStep.facts.flow_cvd_dir ?? "—")}</strong>
                    </span>
                  </div>
                )}

                {/* L3 MBO Microstructure Facts if available */}
                {curStep.facts && Boolean(curStep.facts.mbo_available) && (
                  <div
                    className="op-mono"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: 5,
                      padding: "8px 10px",
                      borderRadius: 6,
                      background: "var(--op-emerald-wash)",
                      border: "1px solid var(--op-emerald-ring)",
                      fontSize: 11.5,
                    }}
                  >
                    <span>
                      <span className="op-text-muted">挂单失衡 </span>
                      <strong>{String(curStep.facts.mbo_add_imb ?? "0")}</strong>
                    </span>
                    <span>
                      <span className="op-text-muted">补墙方向 </span>
                      <strong>{String(curStep.facts.mbo_wall_refill ?? "0")}</strong>
                    </span>
                    <span>
                      <span className="op-text-muted">被动吸收 </span>
                      <strong>{String(curStep.facts.mbo_absorption ?? "0")}</strong>
                    </span>
                    <span>
                      <span className="op-text-muted">OFI Z </span>
                      <strong>{String(curStep.facts.mbo_ofi_z ?? "0")}</strong>
                    </span>
                    {Boolean(curStep.facts.mbo_summary) && (
                      <div className="op-text-emerald" style={{ gridColumn: "1 / -1", fontSize: 11.5 }}>
                        {String(curStep.facts.mbo_summary)}
                      </div>
                    )}
                  </div>
                )}

                {/* Triple-Barrier Labels */}
                {episode.labels && Object.keys(episode.labels).length > 0 && (
                  <div
                    className="op-mono"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingTop: 8,
                      borderTop: "1px solid var(--op-border)",
                      fontSize: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <span>
                      <span className="op-text-muted">MFE </span>
                      <span className="op-text-emerald">+{String(episode.labels.mfe_R ?? 0)}R</span>
                    </span>
                    <span>
                      <span className="op-text-muted">MAE </span>
                      <span className="op-text-crimson">{String(episode.labels.mae_R ?? 0)}R</span>
                    </span>
                    <span>
                      <span className="op-text-muted">障碍 </span>
                      <span>{String(episode.labels.tb_label ?? "—")}</span>
                    </span>
                  </div>
                )}

                {/* Collapsible Reasoning & Prompt Trace */}
                {curStep.trace && Boolean(curStep.trace.reasoning) && (
                  <details style={{ borderTop: "1px solid var(--op-border)", paddingTop: 6 }}>
                    <summary className="op-mono op-text-secondary" style={{ cursor: "pointer", fontSize: 11.5 }}>
                      查看 AI 思维链 (Reasoning)
                    </summary>
                    <pre
                      className="op-mono op-text-secondary"
                      style={{ fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 200, overflow: "auto", marginTop: 6 }}
                    >
                      {String(curStep.trace.reasoning)}
                    </pre>
                  </details>
                )}

                {curStep.trace && Boolean(curStep.trace.prompt) && (
                  <details style={{ borderTop: "1px solid var(--op-border)", paddingTop: 6 }}>
                    <summary className="op-mono op-text-secondary" style={{ cursor: "pointer", fontSize: 11.5 }}>
                      查看完整 Prompt
                    </summary>
                    <pre
                      className="op-mono op-text-muted"
                      style={{ fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 200, overflow: "auto", marginTop: 6 }}
                    >
                      {String(curStep.trace.prompt)}
                    </pre>
                  </details>
                )}
              </div>
            ) : (
              <div className="op-subcard op-text-muted" style={{ fontSize: 12.5 }}>
                选择上方任意历史回合，逐棒查看 AI 决策理由与因果隔离经验卡。
              </div>
            )}
          </div>

          {/* 3. Causal Reflexion Experience Cards */}
          <div>
            <div className="op-section-kicker">
              <span style={{ color: "var(--op-ink-primary)", fontWeight: 600, fontSize: 13.5 }}>
                召回的因果隔离经验卡
              </span>
              <span className="op-mono op-text-muted">end_time &lt; 当前棒</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {curStep?.cards_used && curStep.cards_used.length > 0 ? (
                curStep.cards_used.map((cardLabel, idx) => (
                  <div key={idx} className="op-subcard">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <span className="op-badge-emerald op-mono">因果经验卡 #{idx + 1}</span>
                      <span className="op-mono op-text-muted" style={{ fontSize: 11.5 }}>
                        PIT 召回
                      </span>
                    </div>
                    <p className="op-text-secondary" style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                      {cardLabel}
                    </p>
                  </div>
                ))
              ) : null}

              {episode?.reflection ? (
                <div className="op-subcard">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <span
                      className={
                        (episode.net_r ?? 0) >= 0 ? "op-badge-emerald op-mono" : "op-badge-crimson op-mono"
                      }
                    >
                      {(episode.net_r ?? 0) >= 0 ? "优势 EDGE · 局后复盘" : "陷阱 PITFALL · 局后复盘"}
                    </span>
                    <span className="op-mono op-text-muted" style={{ fontSize: 11.5 }}>
                      Reflexion
                    </span>
                  </div>
                  <p className="op-text-secondary" style={{ fontSize: 12.5, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
                    {episode.reflection}
                  </p>
                </div>
              ) : null}

              {(!curStep?.cards_used || curStep.cards_used.length === 0) && !episode?.reflection && (
                <div className="op-subcard op-text-muted" style={{ fontSize: 12.5 }}>
                  当前步骤暂无召回的因果隔离经验卡。勾选「经验卡自进化」并运行多局后将自动沉淀并因果召回。
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
