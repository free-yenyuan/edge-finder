"use client";

import React, { useRef, useState } from "react";
import { X } from "lucide-react";
import { api, type DatasetInfo, type Strategy } from "@/lib/api";

const INSTRUMENT_DEFAULTS: Record<
  string,
  {
    market_type: "futures" | "crypto";
    point_value: number;
    commission: number;
    slippage: number;
    position_size: number;
    capital: number;
    label: string;
  }
> = {
  ES: {
    market_type: "futures",
    point_value: 50,
    commission: 2.5,
    slippage: 0.25,
    position_size: 1,
    capital: 100000,
    label: "ES — CME E-mini S&P 500 ($50/pt)",
  },
  NQ: {
    market_type: "futures",
    point_value: 20,
    commission: 2.5,
    slippage: 0.5,
    position_size: 1,
    capital: 100000,
    label: "NQ — CME E-mini Nasdaq-100 ($20/pt)",
  },
  GC: {
    market_type: "futures",
    point_value: 100,
    commission: 2.5,
    slippage: 0.1,
    position_size: 1,
    capital: 100000,
    label: "GC — COMEX Gold Futures ($100/pt)",
  },
  BTCUSDT: {
    market_type: "crypto",
    point_value: 1,
    commission: 0.0004,
    slippage: 0.0002,
    position_size: 0.9,
    capital: 50000,
    label: "BTCUSDT — Bitcoin / USDT",
  },
  ETHUSDT: {
    market_type: "crypto",
    point_value: 1,
    commission: 0.0004,
    slippage: 0.0002,
    position_size: 0.9,
    capital: 50000,
    label: "ETHUSDT — Ethereum / USDT",
  },
};

export function NewStrategyModal({
  datasets,
  onClose,
  onCreated,
}: {
  datasets: DatasetInfo[];
  onClose: () => void;
  onCreated: (s: Strategy) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [symbol, setSymbol] = useState("ES");
  const [marketType, setMarketType] = useState<"futures" | "crypto">("futures");
  const [timeframe, setTimeframe] = useState("1h");
  const [initialCapital, setInitialCapital] = useState("100000");
  const [pointValue, setPointValue] = useState("50");
  const [commission, setCommission] = useState("2.5");
  const [slippage, setSlippage] = useState("0.25");
  const [positionSize, setPositionSize] = useState("1");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const backdropMouseDown = useRef(false);

  const customSymbols = Array.from(
    new Set(datasets.map((d) => d.symbol).filter((s) => !(s in INSTRUMENT_DEFAULTS)))
  );

  const handleSymbolChange = (sym: string) => {
    setSymbol(sym);
    const preset = INSTRUMENT_DEFAULTS[sym];
    if (preset) {
      setMarketType(preset.market_type);
      setPointValue(String(preset.point_value));
      setCommission(String(preset.commission));
      setSlippage(String(preset.slippage));
      setPositionSize(String(preset.position_size));
      setInitialCapital(String(preset.capital));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("请输入策略名称");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const created = await api.createStrategy({
        name: name.trim(),
        description: description.trim(),
        symbol,
        market_type: marketType,
        timeframe,
        initial_capital: Number(initialCapital) || 100000,
        point_value: Number(pointValue) || 1,
        commission: Number(commission) || 0,
        slippage: Number(slippage) || 0,
        position_size: Number(positionSize) || 1,
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建失败");
    } finally {
      setSubmitting(false);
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
      <div className="modal-card">
        <div className="modal-header">
          <h3>新建量化策略</h3>
          <button className="btn-ghost" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && <div className="error-banner">{error}</div>}

            <div className="field">
              <label htmlFor="strat-name">策略名称</label>
              <input
                id="strat-name"
                placeholder="例如：NQ 伦敦开盘突破 + ATR 止损"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>

            <div className="field">
              <label htmlFor="strat-desc">策略简述（可选）</label>
              <input
                id="strat-desc"
                placeholder="记录你的核心交易假设或适用行情环境"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="strat-symbol">交易标的</label>
                <select
                  id="strat-symbol"
                  value={symbol}
                  onChange={(e) => handleSymbolChange(e.target.value)}
                >
                  {Object.entries(INSTRUMENT_DEFAULTS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                  {customSymbols.map((sym) => (
                    <option key={sym} value={sym}>
                      {sym} — 本地自定义数据
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="strat-tf">K 线周期</label>
                <select
                  id="strat-tf"
                  value={timeframe}
                  onChange={(e) => setTimeframe(e.target.value)}
                >
                  <option value="1s">1 秒 (1s)</option>
                  <option value="5s">5 秒 (5s)</option>
                  <option value="15s">15 秒 (15s)</option>
                  <option value="30s">30 秒 (30s)</option>
                  <option value="1m">1 分钟 (1m)</option>
                  <option value="5m">5 分钟 (5m)</option>
                  <option value="15m">15 分钟 (15m)</option>
                  <option value="30m">30 分钟 (30m)</option>
                  <option value="1h">1 小时 (1h)</option>
                  <option value="4h">4 小时 (4h)</option>
                  <option value="1d">日线 (1d)</option>
                </select>
              </div>
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="strat-cap">初始资金 (USD)</label>
                <input
                  id="strat-cap"
                  type="number"
                  step="1000"
                  value={initialCapital}
                  onChange={(e) => setInitialCapital(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="strat-size">
                  {marketType === "futures" ? "默认手数 (Contracts)" : "默认仓位比例 (0-1)"}
                </label>
                <input
                  id="strat-size"
                  type="number"
                  step={marketType === "futures" ? "1" : "0.05"}
                  value={positionSize}
                  onChange={(e) => setPositionSize(e.target.value)}
                />
              </div>
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="strat-comm">
                  {marketType === "futures" ? "单边手续费 ($/手)" : "手续费率 (如 0.0004)"}
                </label>
                <input
                  id="strat-comm"
                  type="number"
                  step="0.0001"
                  value={commission}
                  onChange={(e) => setCommission(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="strat-slip">
                  {marketType === "futures" ? "单边滑点 (点数)" : "滑点比例 (如 0.0002)"}
                </label>
                <input
                  id="strat-slip"
                  type="number"
                  step="0.0001"
                  value={slippage}
                  onChange={(e) => setSlippage(e.target.value)}
                />
              </div>
            </div>

            {marketType === "futures" && (
              <div className="field">
                <label htmlFor="strat-mult">合约乘数 / 点值 ($ per point)</label>
                <input
                  id="strat-mult"
                  type="number"
                  step="1"
                  value={pointValue}
                  onChange={(e) => setPointValue(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn-secondary" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? "创建中..." : "创建并进入 AI 工作台"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
