import type { BacktestRun } from "@/lib/api";

export interface QuantAnalytics {
  tradeCount: number;
  meanPnl: number;
  stdPnl: number;
  tStat: number;
  tradesNeeded: number;
  progressPct: number;
  isStatSignificant: boolean;
  verdictLevel: "proven" | "promising" | "negative" | "insufficient";
  verdictTitle: string;
  verdictSummary: string;
  nextAction: string;

  payoffRatio: number;
  breakevenWinRatePct: number;
  timeUnderWaterPct: number;
  maxLossStreak: number;
  edgeConcentrationPct: number;
  recoveryFactor: number;

  // Sparkline series for the 5-column statistical matrix
  equitySpark: number[];
  drawdownSpark: number[];
  rollingWinSpark: number[];
  rollingPfSpark: number[];
  rollingExpSpark: number[];
  tradePnlBars: number[];

  // Annotated worst drawdown point on equity curve
  worstDdIndex: number;
  worstDdPct: number;
  luckBandUpper: number[];
  luckBandLower: number[];
}

function downsample(arr: number[], maxPoints = 48): number[] {
  if (arr.length <= maxPoints) return arr;
  const step = arr.length / maxPoints;
  const out: number[] = [];
  for (let i = 0; i < maxPoints; i++) {
    out.push(arr[Math.min(arr.length - 1, Math.floor(i * step))]);
  }
  return out;
}

export function computeQuantAnalytics(
  run: BacktestRun,
  initialCapital: number
): QuantAnalytics {
  const trades = run.trades || [];
  const eq = run.equity_curve || [];
  const dd = run.drawdown_curve || [];
  const m = run.metrics || {};
  const n = trades.length;

  const pnls = trades.map((t) => t.net_pnl);
  const meanPnl = n > 0 ? pnls.reduce((a, b) => a + b, 0) / n : 0;
  const variance =
    n > 1 ? pnls.reduce((acc, v) => acc + (v - meanPnl) ** 2, 0) / (n - 1) : 0;
  const stdPnl = Math.sqrt(variance);
  const tStat = n > 1 && stdPnl > 0 ? meanPnl / (stdPnl / Math.sqrt(n)) : 0;

  // Trades needed for 95% two-sided significance (t >= 1.96)
  let tradesNeeded = 100;
  if (meanPnl > 0 && stdPnl > 0) {
    tradesNeeded = Math.max(20, Math.min(999, Math.ceil(((1.96 * stdPnl) / meanPnl) ** 2)));
  } else if (n > 0) {
    tradesNeeded = Math.max(100, n + 50);
  }
  const isStatSignificant = n >= 15 && tStat >= 1.96;
  const progressPct = Math.min(100, Math.round((n / Math.max(1, tradesNeeded)) * 100));

  let verdictLevel: QuantAnalytics["verdictLevel"] = "insufficient";
  let verdictTitle = "样本量不足，暂无法裁决";
  let verdictSummary = `当前仅有 ${n} 笔成交，至少需要约 20–30 笔以上样本才能进行统计显著性检验。`;
  let nextAction = "延长回测区间或切换更细的 K 线周期以积累更多交易样本。";

  if (n >= 5) {
    if (isStatSignificant) {
      verdictLevel = "proven";
      verdictTitle = "统计优势显著成立 (Edge Proven)";
      verdictSummary = `在 ${n} 笔成交中，单笔期望收益 ${meanPnl >= 0 ? "+" : ""}$${meanPnl.toFixed(0)}，t 统计量达 ${tStat.toFixed(2)}（95% 置信度显著），该策略的正向收益无法仅用随机运气解释。`;
      nextAction = "优势已通过基础显著性检验，建议检查极端行情回撤与参数稳健性后再考虑放大仓位。";
    } else if (meanPnl > 0) {
      verdictLevel = "promising";
      verdictTitle = "呈现正向优势，尚需更多样本";
      verdictSummary = `共 ${n} 笔成交，单笔均值 +$${meanPnl.toFixed(0)}，当前 t 统计量 ${tStat.toFixed(2)}（需 ≥ 1.96 达到 95% 显著），按当前波动率估算约需 ${tradesNeeded} 笔交易确认优势。`;
      nextAction = "继续优化止损/过滤条件以降低单笔方差，或扩展更长历史数据进行样本外验证。";
    } else {
      verdictLevel = "negative";
      verdictTitle = "尚未发现有效统计优势";
      verdictSummary = `在 ${n} 笔成交中，单笔期望收益为 -$${Math.abs(meanPnl).toFixed(0)}（t = ${tStat.toFixed(2)}），当前规则在测试区间内缺乏正期望。`;
      nextAction = "在右侧 AI 副驾驶中分析亏损单特征，尝试加入趋势过滤、时段限制或重设止损结构。";
    }
  }

  // Payoff ratio & breakeven win rate
  const avgWin = Math.abs(m.avg_win ?? 0);
  const avgLoss = Math.abs(m.avg_loss ?? 0);
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? 2.5 : 0;
  const breakevenWinRatePct = payoffRatio > 0 ? (100 / (1 + payoffRatio)) : 50;

  // Time under water (% of bars below prior equity peak)
  let peak = -Infinity;
  let underwaterBars = 0;
  let worstDdIndex = 0;
  let worstDdPct = 0;
  for (let i = 0; i < eq.length; i++) {
    const val = eq[i].equity;
    if (val >= peak) {
      peak = val;
    } else {
      underwaterBars++;
      const ddPct = peak > 0 ? ((val - peak) / peak) * 100 : 0;
      if (ddPct < worstDdPct) {
        worstDdPct = ddPct;
        worstDdIndex = i;
      }
    }
  }
  const timeUnderWaterPct = eq.length > 0 ? (underwaterBars / eq.length) * 100 : 0;

  // Max consecutive loss streak
  let maxLossStreak = 0;
  let curLoss = 0;
  for (const p of pnls) {
    if (p < 0) {
      curLoss++;
      if (curLoss > maxLossStreak) maxLossStreak = curLoss;
    } else {
      curLoss = 0;
    }
  }

  // Edge concentration: share of total positive PnL from top 5 winning trades
  const winners = pnls.filter((p) => p > 0).sort((a, b) => b - a);
  const totalGrossWin = winners.reduce((a, b) => a + b, 0);
  const top5Win = winners.slice(0, 5).reduce((a, b) => a + b, 0);
  const edgeConcentrationPct = totalGrossWin > 0 ? (top5Win / totalGrossWin) * 100 : 0;

  // Recovery factor
  const totalRet = m.total_return_pct ?? 0;
  const maxDd = Math.abs(m.max_drawdown_pct ?? 0);
  const recoveryFactor = maxDd > 0 ? totalRet / maxDd : 0;

  // Rolling sparkline series
  const equitySpark = downsample(eq.map((p) => p.equity), 48);
  const drawdownSpark = downsample(dd.map((p) => p.drawdown_pct), 48);

  const rollingWin: number[] = [];
  const rollingPf: number[] = [];
  const rollingExp: number[] = [];
  let winsSoFar = 0;
  let grossWinSoFar = 0;
  let grossLossSoFar = 0;
  let cumPnl = 0;
  for (let i = 0; i < pnls.length; i++) {
    const p = pnls[i];
    cumPnl += p;
    if (p > 0) {
      winsSoFar++;
      grossWinSoFar += p;
    } else {
      grossLossSoFar += Math.abs(p);
    }
    rollingWin.push((winsSoFar / (i + 1)) * 100);
    rollingPf.push(grossLossSoFar > 0 ? Math.min(8, grossWinSoFar / grossLossSoFar) : 2);
    rollingExp.push(cumPnl / (i + 1));
  }

  // Luck-alone 95% confidence band across the equity curve: initialCapital ± 1.96 * stdPnl * sqrt(n * progress)
  const luckBandUpper: number[] = [];
  const luckBandLower: number[] = [];
  const effStd = stdPnl > 0 ? stdPnl : initialCapital * 0.015;
  const effN = Math.max(1, n);
  for (let i = 0; i < eq.length; i++) {
    const frac = eq.length > 1 ? i / (eq.length - 1) : 1;
    const band = 1.96 * effStd * Math.sqrt(effN * frac);
    luckBandUpper.push(initialCapital + band);
    luckBandLower.push(Math.max(0, initialCapital - band));
  }

  return {
    tradeCount: n,
    meanPnl,
    stdPnl,
    tStat,
    tradesNeeded,
    progressPct,
    isStatSignificant,
    verdictLevel,
    verdictTitle,
    verdictSummary,
    nextAction,
    payoffRatio,
    breakevenWinRatePct,
    timeUnderWaterPct,
    maxLossStreak,
    edgeConcentrationPct,
    recoveryFactor,
    equitySpark,
    drawdownSpark,
    rollingWinSpark: downsample(rollingWin, 36),
    rollingPfSpark: downsample(rollingPf, 36),
    rollingExpSpark: downsample(rollingExp, 36),
    tradePnlBars: pnls.slice(-36),
    worstDdIndex,
    worstDdPct,
    luckBandUpper,
    luckBandLower,
  };
}
