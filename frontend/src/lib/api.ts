export const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "";

export interface RegimeBreakdownRow {
  regime: string;
  label: string;
  trades: number;
  win_rate_pct: number;
  net_pnl: number;
  expectancy_r: number;
  profit_factor: number;
}

export interface CounterfactualDiagnostics {
  net_r_total: number;
  expectancy_r: number;
  avg_win_r: number;
  avg_loss_r: number;
  avg_mae_r: number;
  avg_mfe_r: number;
  capture_ratio_pct: number;
  stop_hunt_rate_pct: number;
  breakout_trap_rate_pct: number;
  premature_exit_r: number;
  counterfactual_horizon: number;
  regime_breakdown: RegimeBreakdownRow[];
  weakness_summary: string[];
}

export interface ExperienceCard {
  id: string;
  strategy_id?: string | null;
  symbol: string;
  timeframe: string;
  outcome: "edge_proven" | "overfit_trap" | "slippage_killed" | "regime_dependent";
  regime_tags: string[];
  title: string;
  summary: string;
  lesson: string;
  metrics: Record<string, unknown>;
  similarity?: number;
  created_at: string;
}

export interface InstitutionalValidation {
  dsr?: {
    dsr_pct: number;
    psr_pct: number;
    sr_per_period: number;
    sr_benchmark_per_period: number;
    sr_annualized: number;
    sr_benchmark_annualized: number;
    skewness: number;
    kurtosis: number;
    sample_length: number;
    n_trials: number;
  };
  cpcv?: {
    available: boolean;
    n_groups: number;
    k_test: number;
    n_paths: number;
    oos_sharpe_mean: number;
    oos_sharpe_median: number;
    oos_sharpe_min: number;
    oos_sharpe_max: number;
    positive_oos_ratio_pct: number;
    pbo_pct: number;
    paths: Array<{ split_id: number; test_groups: number[]; is_sharpe: number; oos_sharpe: number; oos_return_pct: number }>;
  };
  queue_fill?: {
    tick_size: number;
    tp_total: number;
    tp_penetrated: number;
    tp_exact_touch: number;
    exact_touch_pct: number;
    conservative_50pct_pnl_drag: number;
    conservative_50pct_net_pnl: number;
  } | null;
}

export interface PropSimResponse {
  strategies: string[];
  hist_days: number;
  n_sims: number;
  config: {
    account_size: number;
    profit_target: number;
    max_drawdown: number;
    drawdown_type: "trailing" | "static";
    lock_trailing_at_initial: boolean;
    daily_loss_limit: number | null;
    max_days: number;
  };
  single_pass_rate_pct: number;
  bust_rate_pct: number;
  timeout_rate_pct: number;
  pass_within_2_pct: number;
  pass_within_3_pct: number;
  pass_within_4_pct: number;
  avg_days_to_pass: number;
  median_days_to_pass: number;
  avg_days_to_bust: number;
  mc_drawdown_p50: number;
  mc_drawdown_p75: number;
  mc_drawdown_p95: number;
  portfolio_daily_mean: number;
  portfolio_daily_std: number;
  worst_joint_day: { date: string; pnl: number };
  best_joint_day: { date: string; pnl: number };
  correlation_matrix: number[][];
  fan_paths?: {
    days: number[];
    p10: number[];
    p25: number[];
    p50: number[];
    p75: number[];
    p90: number[];
  };
}

export interface BacktestMetrics {
  initial_capital: number;
  final_equity: number;
  net_pnl: number;
  total_return_pct: number;
  benchmark_return_pct: number;
  cagr_pct: number;
  sharpe_ratio: number;
  sortino_ratio: number;
  calmar_ratio: number;
  max_drawdown_pct: number;
  max_drawdown_abs: number;
  total_trades: number;
  win_rate_pct: number;
  profit_factor: number;
  avg_win: number;
  avg_loss: number;
  expectancy: number;
  long_trades: number;
  short_trades: number;
  avg_bars_held: number;
  bars_count: number;
  start_date: string;
  end_date: string;
  engine?: string;
  data_level?: string;
  split_mode?: "is" | "oos" | "full";
  is_ratio?: number;
  split_date?: string;
  is_start_date?: string;
  is_end_date?: string;
  oos_start_date?: string;
  oos_end_date?: string;
  is_bars?: number;
  oos_bars?: number;
  diagnostics?: CounterfactualDiagnostics;
  validation?: InstitutionalValidation;
  daily_pnl?: Record<string, number>;
}

export interface EquityPoint {
  timestamp: string;
  equity: number;
  benchmark: number;
  price: number;
}

export interface DrawdownPoint {
  timestamp: string;
  drawdown_pct: number;
}

export interface TradeOverlay {
  id?: string;
  type: "level" | "zone" | "text";
  label?: string;
  color?: string;
  source?: "strategy" | "user";
  price?: number;
  style?: "solid" | "dashed" | "dotted";
  start_time?: string;
  price_low?: number;
  price_high?: number;
  mid_price?: number;
  end_time?: string;
  time?: string;
  text?: string;
  position?: "aboveBar" | "belowBar";
}

export interface TradeRecord {
  entry_time: string;
  exit_time: string;
  side: "LONG" | "SHORT";
  qty: number;
  entry_price: number;
  exit_price: number;
  gross_pnl: number;
  commission: number;
  net_pnl: number;
  bars_held: number;
  r_multiple?: number;
  mae_r?: number;
  mfe_r?: number;
  entry_regime?: string;
  note?: string;
  user_note?: string;
  overlays?: TradeOverlay[];
}

export interface EpisodeSummaryItem {
  id: string;
  symbol: string;
  timeframe: string;
  htf_timeframe: string;
  mode: string;
  model_name: string;
  start_time: string;
  cycle: string;
  upper: number;
  lower: number;
  atr: number;
  outcome: string;
  gross_r: number | null;
  cost_r: number | null;
  net_r: number | null;
  summary: string;
  reflection?: string;
  labels: Record<string, number | string>;
  created_at: string;
}

export interface EpisodeStep {
  step_type: "plan" | "rezone" | "decide" | "filled" | "tp1_half" | "exit";
  bar_index: number;
  time: number;
  cycle?: string;
  upper?: number;
  lower?: number;
  skip?: number;
  touched?: string[];
  action?: string;
  side?: string;
  entry?: number;
  sl?: number;
  tp1?: number;
  tp2?: number;
  price?: number;
  new_sl?: number;
  exit_price?: number;
  outcome?: string;
  net_r?: number;
  applied?: boolean;
  reject_reason?: string;
  reason?: string;
  facts?: Record<string, unknown>;
  cards_used?: string[];
  trace?: Record<string, unknown>;
}

export interface EpisodeDetail extends EpisodeSummaryItem {
  start_index: number;
  fingerprint: Record<string, unknown>;
  steps: EpisodeStep[];
  chart: {
    ltf: Array<{
      bar_index: number;
      time: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      ema20: number;
    }>;
    htf: Array<{
      time: number;
      open: number;
      high: number;
      low: number;
      close: number;
      ema20: number;
    }>;
    zone_atr_mult: number;
  };
}

export interface EpisodeListResponse {
  episodes: EpisodeSummaryItem[];
  summary: {
    total_episodes: number;
    filled_episodes: number;
    win_rate_pct: number;
    total_net_r: number;
    avg_mfe_r: number;
    avg_mae_r: number;
  };
}

export interface EpisodeTaskStatus {
  task_id: string;
  status: "running" | "done" | "error";
  progress: number;
  stage: string;
  completed: Array<{
    id: string;
    symbol: string;
    timeframe: string;
    cycle: string;
    outcome: string;
    net_r: number | null;
    start_time: string;
  }>;
  error: string | null;
}

export interface MonthlyReturn {
  month: string;
  return_pct: number;
}

export interface BacktestRun {
  id: string;
  strategy_id: string;
  version: number;
  status: "success" | "error";
  error_message?: string | null;
  notes: string;
  code: string;
  metrics: Partial<BacktestMetrics>;
  equity_curve: EquityPoint[];
  drawdown_curve: DrawdownPoint[];
  trades: TradeRecord[];
  monthly_returns: MonthlyReturn[];
  created_at: string;
}

export interface Strategy {
  id: string;
  name: string;
  description: string;
  symbol: string;
  market_type: "futures" | "crypto";
  timeframe: string;
  initial_capital: number;
  commission: number;
  slippage: number;
  point_value: number;
  position_size: number;
  current_code: string;
  created_at: string;
  updated_at: string;
  latest_run?: {
    id: string;
    version: number;
    status: string;
    metrics: Partial<BacktestMetrics>;
    sparkline?: number[];
    created_at: string;
  } | null;
}

export interface ChatMessage {
  id: string;
  strategy_id: string;
  role: "user" | "assistant";
  content: string;
  code_snapshot?: string | null;
  backtest_run_id?: string | null;
  created_at: string;
}

export interface StrategyDetailResponse {
  strategy: Strategy;
  messages: ChatMessage[];
  runs: BacktestRun[];
}

export interface GapInfo {
  start: string;
  end: string;
  duration: string;
}

export interface DatasetInfo {
  filename: string;
  symbol: string;
  name: string;
  market_type: string;
  timeframe: string;
  bars: number;
  start: string;
  end: string;
  size_kb: number;
  data_level?: "L1" | "L2" | "MBO" | "OPT";
  l2_depth?: number;
  l2_columns?: number;
  gap_count?: number;
  missing_bars?: number;
  largest_gap?: string;
  completeness_pct?: number;
  top_gaps?: GapInfo[];
}

export interface LLMSettings {
  base_url: string;
  model: string;
  temperature: number;
  has_api_key: boolean;
  api_key_masked?: string;
}

export interface McpInfo {
  available: boolean;
  server_name: string;
  tool_count: number;
  tools: Array<{ name: string; description: string }>;
  stdio_config: Record<string, unknown>;
  http_command: string;
  sse_command: string;
}

export interface FootprintCell {
  p: number;  // price bucket
  b: number;  // aggressive buy volume
  s: number;  // aggressive sell volume
  ab: number; // L3 add bid resting volume
  aa: number; // L3 add ask resting volume
}

export interface VolumeProfileBin {
  price: number;
  buy: number;
  sell: number;
  total: number;
  add_bid: number;
  add_ask: number;
}

export interface CandleBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buy_vol?: number;
  sell_vol?: number;
  delta?: number;
  cvd?: number;
  ofi?: number;
  add_bid?: number;
  add_ask?: number;
  fp?: FootprintCell[];
}

export interface TradeCandlesResponse {
  symbol: string;
  timeframe: string;
  entry_unix: number;
  exit_unix: number;
  has_mbo?: boolean;
  cluster_step?: number;
  candles: CandleBar[];
  volume_profile?: {
    poc: number | null;
    vah: number | null;
    val: number | null;
    bins: VolumeProfileBin[];
  };
}

export interface BacktestProgress {
  percent: number;
  stage: string;
  elapsed_sec: number;
}

export interface UploadProgress {
  phase: "uploading" | "compiling";
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  chunkIndex: number;
  totalChunks: number;
  speedMbps?: number;
  rowsProcessed?: number;
  totalRows?: number;
  rowsPerSec?: number;
  barsCompiled?: number;
  fileIndex?: number;
  totalFiles?: number;
  currentFile?: string;
}

export interface IngestJobStatus {
  job_id: string;
  status: "running" | "done" | "error";
  phase: string;
  file_index: number;
  total_files: number;
  current_file: string;
  rows_processed: number;
  total_rows: number;
  percent: number;
  bars_compiled: number;
  rows_per_sec: number;
  elapsed_sec: number;
  dataset: DatasetInfo | null;
  error: string | null;
}

function getDirectBackendBase(): string {
  if (API_BASE) return API_BASE;
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return `${window.location.protocol}//${host}:8000`;
    }
  }
  return "";
}

async function requestDirect<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getDirectBackendBase();
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const parsed = JSON.parse(text);
      msg = parsed.detail || text;
    } catch {
      // keep raw
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.json();
}

async function pollIngestJob(
  jobId: string,
  totalBytes: number,
  onProgress?: (p: UploadProgress) => void
): Promise<{ status: string; dataset: DatasetInfo }> {
  while (true) {
    const job = await requestDirect<IngestJobStatus>(`/api/data/jobs/${encodeURIComponent(jobId)}`);
    onProgress?.({
      phase: "compiling",
      percent: job.percent,
      uploadedBytes: totalBytes,
      totalBytes,
      chunkIndex: 1,
      totalChunks: 1,
      rowsProcessed: job.rows_processed,
      totalRows: job.total_rows,
      rowsPerSec: job.rows_per_sec,
      barsCompiled: job.bars_compiled,
      fileIndex: job.file_index,
      totalFiles: job.total_files,
      currentFile: job.current_file,
    });
    if (job.status === "done" && job.dataset) {
      return { status: "ok", dataset: job.dataset };
    }
    if (job.status === "error") {
      throw new Error(job.error || "流式编译失败");
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

export interface CompareItem {
  strategy: Strategy;
  latest_success_run: BacktestRun | null;
}

export interface LintDiagnostic {
  line: number;
  col: number;
  severity: "error" | "warning";
  code: string;
  message: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const parsed = JSON.parse(text);
      msg = parsed.detail || text;
    } catch {
      // keep raw
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.json();
}

export const api = {
  listStrategies: () => request<Strategy[]>("/api/strategies"),
  lintStrategyCode: (code: string) =>
    request<{ diagnostics: LintDiagnostic[] }>("/api/strategies/lint", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  getStrategyDetail: (id: string) => request<StrategyDetailResponse>(`/api/strategies/${id}`),
  createStrategy: (payload: {
    name: string;
    description?: string;
    symbol: string;
    market_type: "futures" | "crypto";
    timeframe: string;
    initial_capital: number;
    position_size: number;
    commission?: number;
    slippage?: number;
    point_value?: number;
  }) =>
    request<Strategy>("/api/strategies", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteStrategy: (id: string) =>
    request<{ status: string }>(`/api/strategies/${id}`, { method: "DELETE" }),
  chatWithAgent: (
    id: string,
    message: string,
    autoBacktest = true,
    splitMode: "is" | "oos" | "full" = "is",
    isRatio = 0.7
  ) =>
    request<{
      user_message: ChatMessage;
      assistant_message: ChatMessage;
      backtest_run: BacktestRun | null;
      demo_mode: boolean;
    }>(`/api/strategies/${id}/chat`, {
      method: "POST",
      body: JSON.stringify({
        message,
        auto_backtest: autoBacktest,
        split_mode: splitMode,
        is_ratio: isRatio,
      }),
    }),
  runBacktest: (
    id: string,
    code: string,
    notes = "Manual run",
    splitMode: "is" | "oos" | "full" = "is",
    isRatio = 0.7
  ) =>
    request<BacktestRun>(`/api/strategies/${id}/backtest`, {
      method: "POST",
      body: JSON.stringify({
        code,
        notes,
        split_mode: splitMode,
        is_ratio: isRatio,
      }),
    }),
  runBacktestWithProgress: async (
    id: string,
    code: string,
    notes = "Manual run",
    splitMode: "is" | "oos" | "full" = "is",
    isRatio = 0.7,
    onProgress?: (p: BacktestProgress) => void
  ): Promise<BacktestRun> => {
    const startMs = performance.now();
    onProgress?.({ percent: 5, stage: "正在提交回测任务...", elapsed_sec: 0 });
    const { job_id } = await request<{ job_id: string }>(`/api/strategies/${id}/backtest/async`, {
      method: "POST",
      body: JSON.stringify({
        code,
        notes,
        split_mode: splitMode,
        is_ratio: isRatio,
      }),
    });
    while (true) {
      await new Promise((r) => setTimeout(r, 140));
      const job = await request<{
        status: "running" | "done" | "error";
        percent: number;
        stage: string;
        elapsed_sec: number;
        run?: BacktestRun | null;
        error?: string | null;
      }>(`/api/backtest/jobs/${job_id}`);
      const elapsed = Number(((performance.now() - startMs) / 1000).toFixed(1));
      onProgress?.({
        percent: job.percent,
        stage: job.stage,
        elapsed_sec: Math.max(elapsed, job.elapsed_sec || 0),
      });
      if (job.status === "done" && job.run) {
        return job.run;
      }
      if (job.status === "error") {
        throw new Error(job.error || "回测执行失败");
      }
    }
  },
  compareStrategies: () => request<CompareItem[]>("/api/strategies/compare"),
  getInstruments: () =>
    request<{
      known: Array<{
        symbol: string;
        name: string;
        market_type: "futures" | "crypto";
        point_value: number;
        tick_size: number;
        default_commission: number;
        default_slippage: number;
      }>;
      datasets: DatasetInfo[];
    }>("/api/instruments"),
  uploadDataset: (symbol: string, timeframe: string, file: File) => {
    const fd = new FormData();
    fd.append("symbol", symbol);
    fd.append("timeframe", timeframe);
    fd.append("file", file);
    return request<{ status: string; dataset: DatasetInfo }>("/api/data/upload", {
      method: "POST",
      body: fd,
    });
  },
  uploadDatasetChunked: async (
    symbol: string,
    timeframe: string,
    file: File,
    onProgress?: (p: UploadProgress) => void,
    mergeMode: "merge" | "replace" = "merge"
  ): Promise<{ status: string; dataset: DatasetInfo }> => {
    const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB per chunk (direct to FastAPI, bypasses Next.js proxy)
    const CONCURRENCY = 4;
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));

    const initRes = await requestDirect<{ upload_id: string }>("/api/data/upload/init", {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        symbol,
        timeframe,
        chunk_size: CHUNK_SIZE,
        total_size: file.size,
        total_chunks: totalChunks,
      }),
    });
    const uploadId = initRes.upload_id;

    let uploadedBytes = 0;
    let completedChunks = 0;
    const t0 = performance.now();

    onProgress?.({
      phase: "uploading",
      percent: 0,
      uploadedBytes: 0,
      totalBytes: file.size,
      chunkIndex: 0,
      totalChunks,
      currentFile: file.name,
    });

    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= totalChunks) return;
        const start = idx * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const blob = file.slice(start, end);

        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const fd = new FormData();
            fd.append("upload_id", uploadId);
            fd.append("chunk_index", String(idx));
            fd.append("offset", String(start));
            fd.append("chunk", blob, `${file.name}.part${idx}`);
            await requestDirect<{ status: string }>("/api/data/upload/chunk", {
              method: "POST",
              body: fd,
            });
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          }
        }
        if (lastErr) {
          throw lastErr instanceof Error
            ? lastErr
            : new Error(`分片 ${idx + 1}/${totalChunks} 上传失败`);
        }

        uploadedBytes += end - start;
        completedChunks += 1;
        const elapsedSec = Math.max(0.05, (performance.now() - t0) / 1000);
        const speedMbps = uploadedBytes / (1024 * 1024) / elapsedSec;
        onProgress?.({
          phase: "uploading",
          percent: file.size > 0 ? Math.min(99, Math.round((uploadedBytes / file.size) * 100)) : 99,
          uploadedBytes,
          totalBytes: file.size,
          chunkIndex: completedChunks,
          totalChunks,
          speedMbps,
          currentFile: file.name,
        });
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, totalChunks) }, () => worker())
    );

    const completeRes = await requestDirect<{ status: string; job_id: string }>(
      "/api/data/upload/complete",
      {
        method: "POST",
        body: JSON.stringify({
          upload_id: uploadId,
          filename: file.name,
          symbol,
          timeframe,
          merge_mode: mergeMode,
        }),
      }
    );

    return pollIngestJob(completeRes.job_id, file.size, onProgress);
  },
  importLocalPath: async (
    path: string,
    symbol: string,
    timeframe: string,
    mergeMode: "merge" | "replace" = "merge",
    onProgress?: (p: UploadProgress) => void
  ): Promise<{ status: string; dataset: DatasetInfo }> => {
    const startRes = await requestDirect<{ status: string; job_id: string; total_files: number }>(
      "/api/data/import-local",
      {
        method: "POST",
        body: JSON.stringify({
          path,
          symbol,
          timeframe,
          merge_mode: mergeMode,
        }),
      }
    );
    return pollIngestJob(startRes.job_id, 0, onProgress);
  },
  syncBinance: (symbol: string, timeframe: string, limit = 1000) =>
    request<{ status: string; dataset: DatasetInfo }>("/api/data/sync-binance", {
      method: "POST",
      body: JSON.stringify({ symbol, timeframe, limit }),
    }),
  deleteDataset: (filename: string) =>
    request<{ status: string; deleted: string }>(`/api/data/${encodeURIComponent(filename)}`, {
      method: "DELETE",
    }),
  getLLMSettings: () => request<LLMSettings>("/api/settings/llm"),
  getMcpInfo: () => request<McpInfo>("/api/mcp/info"),
  fetchLLMModels: (payload?: { base_url?: string; api_key?: string | null }) =>
    request<{ models: string[]; count: number }>("/api/settings/llm/models", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
  updateLLMSettings: (payload: {
    api_key?: string | null;
    base_url: string;
    model: string;
    temperature: number;
  }) =>
    request<LLMSettings>("/api/settings/llm", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  listExperienceCards: (params?: { symbol?: string; outcome?: string; query?: string }) => {
    const qs = new URLSearchParams();
    if (params?.symbol) qs.set("symbol", params.symbol);
    if (params?.outcome) qs.set("outcome", params.outcome);
    if (params?.query) qs.set("query", params.query);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<ExperienceCard[]>(`/api/memory/cards${suffix}`);
  },
  createExperienceCard: (payload: {
    strategy_id?: string | null;
    symbol: string;
    timeframe: string;
    outcome: ExperienceCard["outcome"];
    regime_tags?: string[];
    title: string;
    summary: string;
    lesson: string;
  }) =>
    request<ExperienceCard>("/api/memory/cards", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  extractExperienceCard: (strategyId: string) =>
    request<ExperienceCard>(`/api/strategies/${strategyId}/extract-card`, {
      method: "POST",
    }),
  deleteExperienceCard: (cardId: string) =>
    request<{ status: string; deleted: string }>(`/api/memory/cards/${cardId}`, {
      method: "DELETE",
    }),
  getTradeCandles: (
    strategyId: string,
    entryTime: string,
    exitTime: string,
    barsBefore = 60,
    barsAfter = 60,
    timeframe?: string
  ) => {
    const qs = new URLSearchParams({
      entry_time: entryTime,
      exit_time: exitTime,
      bars_before: String(barsBefore),
      bars_after: String(barsAfter),
    });
    if (timeframe) qs.set("timeframe", timeframe);
    return request<TradeCandlesResponse>(`/api/strategies/${strategyId}/candles?${qs.toString()}`);
  },
  updateTradeAnnotations: (
    runId: string,
    tradeIndex: number,
    payload: { user_note?: string; overlays?: TradeOverlay[] }
  ) =>
    request<{ trade: TradeRecord }>(
      `/api/runs/${runId}/trades/${tradeIndex}/annotations`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    ),
  listEpisodes: (symbol?: string, limit = 500) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (symbol) qs.set("symbol", symbol);
    return request<EpisodeListResponse>(`/api/episodes?${qs.toString()}`);
  },
  getEpisode: (episodeId: string) => request<EpisodeDetail>(`/api/episodes/${episodeId}`),
  deleteEpisode: (episodeId: string) =>
    request<{ status: string; deleted: string }>(`/api/episodes/${episodeId}`, {
      method: "DELETE",
    }),
  runEpisodes: (payload: {
    symbol: string;
    timeframe: string;
    htf_timeframe?: string;
    count: number;
    mode: "rule" | "llm";
    use_cards: boolean;
    start_date?: string;
    max_bars?: number;
  }) =>
    request<EpisodeTaskStatus>("/api/episodes/run", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getEpisodeTask: (taskId: string) =>
    request<EpisodeTaskStatus>(`/api/episodes/tasks/${taskId}`),
  simulatePropChallenge: (payload: {
    strategy_ids: string[];
    scales?: Record<string, number>;
    account_size: number;
    profit_target: number;
    max_drawdown: number;
    drawdown_type: "trailing" | "static";
    lock_trailing_at_initial?: boolean;
    daily_loss_limit?: number | null;
    max_days: number;
    n_sims?: number;
  }) =>
    request<PropSimResponse>("/api/prop/simulate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
