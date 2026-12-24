export const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "";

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
}

export interface LLMSettings {
  base_url: string;
  model: string;
  temperature: number;
  has_api_key: boolean;
  api_key_masked?: string;
}

export interface CompareItem {
  strategy: Strategy;
  latest_success_run: BacktestRun | null;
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
  chatWithAgent: (id: string, message: string, autoBacktest = true) =>
    request<{
      user_message: ChatMessage;
      assistant_message: ChatMessage;
      backtest_run: BacktestRun | null;
      demo_mode: boolean;
    }>(`/api/strategies/${id}/chat`, {
      method: "POST",
      body: JSON.stringify({ message, auto_backtest: autoBacktest }),
    }),
  runBacktest: (id: string, code: string, notes = "手动运行回测") =>
    request<BacktestRun>(`/api/strategies/${id}/backtest`, {
      method: "POST",
      body: JSON.stringify({ code, notes }),
    }),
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
  syncBinance: (symbol: string, timeframe: string, limit = 1000) =>
    request<{ status: string; dataset: DatasetInfo }>("/api/data/sync-binance", {
      method: "POST",
      body: JSON.stringify({ symbol, timeframe, limit }),
    }),
  getLLMSettings: () => request<LLMSettings>("/api/settings/llm"),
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
};
