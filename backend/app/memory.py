from __future__ import annotations

import math
import re
from collections import Counter
from typing import Any

from . import database

TOKEN_RE = re.compile(r"[a-zA-Z0-9_]+|[\u4e00-\u9fff]+")


def tokenize_text(text: str) -> dict[str, float]:
    """Zero-dependency lightweight tokenizer (ASCII words + Chinese unigrams/bigrams) for cosine similarity."""
    if not text:
        return {}
    counts: Counter[str] = Counter()
    for match in TOKEN_RE.findall(text.lower()):
        if match.isascii():
            if len(match) >= 2:
                counts[match] += 1.0
        else:
            # Chinese bigrams + unigrams capture phrases like 假突破 / 扫损 / 宽幅震荡
            for ch in match:
                counts[ch] += 0.6
            for i in range(len(match) - 1):
                counts[match[i : i + 2]] += 1.4
    if not counts:
        return {}
    norm = math.sqrt(sum(v * v for v in counts.values())) or 1.0
    return {k: round(v / norm, 5) for k, v in counts.items()}


def cosine_similarity(vec_a: dict[str, float], vec_b: dict[str, float]) -> float:
    if not vec_a or not vec_b:
        return 0.0
    if len(vec_a) > len(vec_b):
        vec_a, vec_b = vec_b, vec_a
    dot = 0.0
    for k, v in vec_a.items():
        bv = vec_b.get(k)
        if bv is not None:
            dot += v * bv
    return max(0.0, min(1.0, dot))


def build_card_tokens(
    symbol: str,
    timeframe: str,
    outcome: str,
    regime_tags: list[str],
    title: str,
    summary: str,
    lesson: str,
) -> dict[str, float]:
    blob = " ".join(
        [
            symbol,
            timeframe,
            outcome,
            " ".join(regime_tags),
            title,
            summary,
            lesson,
        ]
    )
    return tokenize_text(blob)


def extract_experience_card_from_strategy(
    strategy: dict[str, Any],
    runs: list[dict[str, Any]],
) -> dict[str, Any]:
    """Automatically distill a structured research experience card from IS/OOS runs and counterfactual diagnostics."""
    success_runs = [r for r in runs if r.get("status") == "success"]
    if not success_runs:
        raise ValueError("当前策略尚无成功回测记录，请先运行至少一次回测后再沉淀经验卡。")

    is_run = next((r for r in success_runs if (r.get("metrics") or {}).get("split_mode", "is") == "is"), None)
    oos_run = next((r for r in success_runs if (r.get("metrics") or {}).get("split_mode") == "oos"), None)
    primary = oos_run or success_runs[0]
    pm = primary.get("metrics") or {}
    im = (is_run.get("metrics") or {}) if is_run else {}
    diag = pm.get("diagnostics") or im.get("diagnostics") or {}

    sharpe = float(pm.get("sharpe_ratio") or 0.0)
    ret_pct = float(pm.get("total_return_pct") or 0.0)
    pf = float(pm.get("profit_factor") or 0.0)
    trades = int(pm.get("total_trades") or 0)
    dd_pct = float(pm.get("max_drawdown_pct") or 0.0)

    is_sharpe = float(im.get("sharpe_ratio") or sharpe)
    is_ret = float(im.get("total_return_pct") or ret_pct)

    # Determine outcome category
    outcome = "regime_dependent"
    if oos_run is not None:
        if sharpe >= 0.8 and ret_pct > 0 and pf >= 1.15 and trades >= 10:
            outcome = "edge_proven"
        elif is_sharpe >= 0.8 and (sharpe < 0.2 or ret_pct <= 0):
            outcome = "overfit_trap"
        elif trades >= 80 and pf < 1.05 and ret_pct <= 0:
            outcome = "slippage_killed"
        else:
            outcome = "regime_dependent"
    else:
        if sharpe >= 1.2 and ret_pct > 0 and pf >= 1.25 and trades >= 15:
            outcome = "edge_proven"
        elif trades >= 100 and ret_pct <= 0:
            outcome = "slippage_killed"
        elif ret_pct <= 0:
            outcome = "overfit_trap"

    # Extract notable regime tags
    regime_tags: list[str] = []
    regimes = diag.get("regime_breakdown") or []
    best_reg = None
    worst_reg = None
    for row in regimes:
        if int(row.get("trades") or 0) >= 3:
            if best_reg is None or float(row.get("net_pnl") or 0) > float(best_reg.get("net_pnl") or 0):
                best_reg = row
            if worst_reg is None or float(row.get("net_pnl") or 0) < float(worst_reg.get("net_pnl") or 0):
                worst_reg = row
    if best_reg and float(best_reg.get("net_pnl") or 0) > 0:
        regime_tags.append(best_reg["regime"])
    if worst_reg and float(worst_reg.get("net_pnl") or 0) < 0:
        regime_tags.append(worst_reg["regime"])
    if not regime_tags:
        regime_tags = ["high_vol_chop"]

    # Detect used microstructure helpers from strategy code
    code = strategy.get("current_code") or primary.get("code") or ""
    used_features: list[str] = []
    for fn_name, label in [
        ("compute_volume_profile_features", "Volume Profile"),
        ("compute_mbo_features", "L3 MBO订单流"),
        ("compute_l2_features", "L2盘口深度"),
        ("compute_options_features", "期权雷达"),
        ("align_symbol", "跨品种对齐"),
    ]:
        if fn_name in code:
            used_features.append(label)
    feat_str = " + ".join(used_features) if used_features else "价格行为/技术指标"

    outcome_cn = {
        "edge_proven": "样本外有效 Edge",
        "overfit_trap": "过拟合踩坑",
        "slippage_killed": "高频磨损/滑点吞噬",
        "regime_dependent": "特定体制依赖",
    }[outcome]

    title = f"[{outcome_cn}] {strategy['name']} ({strategy['symbol']} {strategy['timeframe']})"

    summary_parts = [
        f"因子体系：{feat_str}。",
        f"评估样本({str(pm.get('split_mode', 'is')).upper()})：收益 {ret_pct:+.2f}%，Sharpe {sharpe:.2f}，回撤 {dd_pct:.2f}%，PF {pf:.2f}，共 {trades} 笔。",
    ]
    if oos_run and is_run:
        summary_parts.append(f"样本内(IS)参考：收益 {is_ret:+.2f}%，Sharpe {is_sharpe:.2f}。")
    if diag:
        summary_parts.append(
            f"净R {float(diag.get('net_r_total') or 0):+.2f}R（期望 {float(diag.get('expectancy_r') or 0):+.2f}R），"
            f"扫损率 {float(diag.get('stop_hunt_rate_pct') or 0):.1f}%，追高被套率 {float(diag.get('breakout_trap_rate_pct') or 0):.1f}%。"
        )
    summary = " ".join(summary_parts)

    weaknesses = diag.get("weakness_summary") or []
    if outcome == "edge_proven":
        lesson = (
            f"有效范式：在 {strategy['symbol']} {strategy['timeframe']} 上使用「{feat_str}」具备泛化优势。"
            + (f" 最佳体制：{best_reg['label']}。" if best_reg else "")
        )
    elif outcome == "overfit_trap":
        lesson = (
            f"避坑教训：IS 表现较好（Sharpe {is_sharpe:.2f}）但 OOS 衰减至 {sharpe:.2f}，参数/条件可能过度拟合样本内噪声。"
            + (f" {weaknesses[0]}" if weaknesses else "")
        )
    elif outcome == "slippage_killed":
        lesson = (
            f"避坑教训：交易频率过高（{trades} 笔）导致手续费与滑点吞噬利润，需提高入场阈值或叠加更高周期/微观确认过滤。"
        )
    else:
        lesson = (
            weaknesses[0]
            if weaknesses
            else f"体制依赖：需明确过滤掉亏损体制（如 {worst_reg['label'] if worst_reg else '宽幅震荡'}）。"
        )

    tokens = build_card_tokens(
        symbol=strategy["symbol"],
        timeframe=strategy["timeframe"],
        outcome=outcome,
        regime_tags=regime_tags,
        title=title,
        summary=summary,
        lesson=lesson,
    )

    return database.create_experience_card(
        {
            "strategy_id": strategy["id"],
            "symbol": strategy["symbol"],
            "timeframe": strategy["timeframe"],
            "outcome": outcome,
            "regime_tags": regime_tags,
            "title": title,
            "summary": summary,
            "lesson": lesson,
            "metrics": {
                "total_return_pct": ret_pct,
                "sharpe_ratio": sharpe,
                "profit_factor": pf,
                "max_drawdown_pct": dd_pct,
                "total_trades": trades,
                "expectancy_r": diag.get("expectancy_r"),
            },
            "tokens": tokens,
        }
    )


def retrieve_similar_cards(
    query_text: str,
    symbol: str | None = None,
    timeframe: str | None = None,
    top_k_win: int = 2,
    top_k_loss: int = 2,
) -> dict[str, list[dict[str, Any]]]:
    """Retrieve top matching winning (edge_proven) and caution/pitfall cards via cosine similarity + metadata boost."""
    all_cards = database.list_experience_cards(include_tokens=True)
    if not all_cards:
        return {"winning": [], "pitfalls": []}

    q_vec = tokenize_text(f"{symbol or ''} {timeframe or ''} {query_text}")
    sym_u = (symbol or "").upper()
    tf_l = (timeframe or "").lower()

    scored_win: list[tuple[float, dict[str, Any]]] = []
    scored_loss: list[tuple[float, dict[str, Any]]] = []

    for card in all_cards:
        c_tokens = card.pop("tokens", None) or build_card_tokens(
            card["symbol"],
            card["timeframe"],
            card["outcome"],
            card.get("regime_tags") or [],
            card["title"],
            card["summary"],
            card["lesson"],
        )
        sim = cosine_similarity(q_vec, c_tokens)
        # Mild boost for exact symbol/timeframe match
        if sym_u and card["symbol"].upper() == sym_u:
            sim += 0.20
        if tf_l and card["timeframe"].lower() == tf_l:
            sim += 0.08
        score = min(0.99, round(sim, 3))
        if score <= 0.05:
            continue
        card["similarity"] = score
        if card["outcome"] == "edge_proven":
            scored_win.append((score, card))
        else:
            scored_loss.append((score, card))

    scored_win.sort(key=lambda x: x[0], reverse=True)
    scored_loss.sort(key=lambda x: x[0], reverse=True)

    return {
        "winning": [c for _, c in scored_win[:top_k_win]],
        "pitfalls": [c for _, c in scored_loss[:top_k_loss]],
    }


def format_memory_prompt_block(retrieved: dict[str, list[dict[str, Any]]]) -> str:
    wins = retrieved.get("winning") or []
    pitfalls = retrieved.get("pitfalls") or []
    if not wins and not pitfalls:
        return ""

    lines = ["\n历史策略研发经验记忆库（自动按相似度召回，请参考成功范式并主动规避历史踩坑）："]
    if wins:
        lines.append("【可借鉴的历史成功案例】")
        for c in wins:
            lines.append(
                f"- ({int(round((c.get('similarity') or 0) * 100))}%相似) {c['title']}：{c['lesson']}"
            )
    if pitfalls:
        lines.append("【必须规避的历史踩坑教训】")
        for c in pitfalls:
            lines.append(
                f"- ({int(round((c.get('similarity') or 0) * 100))}%相似) {c['title']}：{c['lesson']}"
            )
    return "\n".join(lines)
