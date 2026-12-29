"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type LintDiagnostic } from "@/lib/api";

interface PythonCodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  minHeight?: number;
}

interface CompletionItem {
  label: string;
  insertText: string;
  kind: "fn" | "key" | "kw" | "var" | "snippet";
  detail: string;
}

const PY_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "case", "class", "continue",
  "def", "del", "elif", "else", "except", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "match", "nonlocal", "not", "or",
  "pass", "raise", "return", "try", "while", "with", "yield",
]);

const PY_CONSTANTS = new Set(["True", "False", "None", "self", "cls"]);

const PY_BUILTINS = new Set([
  "abs", "all", "any", "bool", "dict", "enumerate", "filter", "float", "int",
  "isinstance", "len", "list", "map", "max", "min", "print", "range", "round",
  "set", "sorted", "str", "sum", "tuple", "type", "zip",
  "np", "pd", "bt",
  "compute_mbo_features", "compute_l2_features", "compute_volume_profile_features",
  "compute_options_features", "align_symbol", "load_symbol",
]);

// EdgeFinder Quant Strategy Completions
const EF_GLOBAL_COMPLETIONS: CompletionItem[] = [
  {
    label: "generate_signals(df)",
    insertText: "def generate_signals(df):\n    sig = np.zeros(len(df), dtype=np.int8)\n    return sig",
    kind: "snippet",
    detail: "FastVector 向量化策略入口",
  },
  {
    label: "compute_mbo_features(df)",
    insertText: "compute_mbo_features(df)",
    kind: "fn",
    detail: "L3 MBO 12维订单流因子 (OFI/吸收/冰山补墙)",
  },
  {
    label: "compute_volume_profile_features(df, window=240, bins=24)",
    insertText: "compute_volume_profile_features(df, window=240, bins=24)",
    kind: "fn",
    detail: "零未来函数 Volume Profile (POC/VAH/VAL)",
  },
  {
    label: "compute_l2_features(df, levels=10)",
    insertText: "compute_l2_features(df, levels=10)",
    kind: "fn",
    detail: "L2 10档盘口失衡 / 动态 OFI / 补墙评分",
  },
  {
    label: "compute_options_features(df, 'BTCOPT')",
    insertText: 'compute_options_features(df, "BTCOPT")',
    kind: "fn",
    detail: "OPT 期权微结构雷达 (IV/RR25/Gamma Wall)",
  },
  {
    label: "align_symbol(df, 'VIX')",
    insertText: 'align_symbol(df, "VIX")',
    kind: "fn",
    detail: "跨品种零未来函数时间对齐",
  },
  {
    label: "load_symbol('VIX')",
    insertText: 'load_symbol("VIX")',
    kind: "fn",
    detail: "加载同周期跨品种行情",
  },
  {
    label: 'df.attrs["bracket_trades"]',
    insertText: 'df.attrs["bracket_trades"] = ',
    kind: "snippet",
    detail: "盘中精确 Limit-TP / Stop-SL 挂单通道",
  },
  {
    label: 'df.attrs["trade_annotations"]',
    insertText: 'df.attrs["trade_annotations"] = ',
    kind: "snippet",
    detail: "逐笔订单流图表自动标注 (level/zone/text)",
  },
];

const DOT_COMPLETIONS: Record<string, CompletionItem[]> = {
  df: [
    { label: '["close"]', insertText: '["close"]', kind: "key", detail: "收盘价 Series" },
    { label: '["open"]', insertText: '["open"]', kind: "key", detail: "开盘价 Series" },
    { label: '["high"]', insertText: '["high"]', kind: "key", detail: "最高价 Series" },
    { label: '["low"]', insertText: '["low"]', kind: "key", detail: "最低价 Series" },
    { label: '["volume"]', insertText: '["volume"]', kind: "key", detail: "成交量 Series" },
    { label: '["timestamp"]', insertText: '["timestamp"]', kind: "key", detail: "UTC 时间戳" },
    { label: "attrs", insertText: "attrs", kind: "var", detail: "bracket_trades / trade_annotations" },
    { label: "rolling(20).mean()", insertText: "rolling(20).mean()", kind: "fn", detail: "滚动均值" },
    { label: "ewm(span=20).mean()", insertText: "ewm(span=20).mean()", kind: "fn", detail: "指数移动平均" },
    { label: "shift(1)", insertText: "shift(1)", kind: "fn", detail: "正向滞后 (零未来函数)" },
    { label: "to_numpy()", insertText: "to_numpy(dtype=np.float64)", kind: "fn", detail: "零拷贝转 NumPy" },
  ],
  np: [
    { label: "zeros(len(df), dtype=np.int8)", insertText: "zeros(len(df), dtype=np.int8)", kind: "fn", detail: "初始化信号数组" },
    { label: "where(cond, a, b)", insertText: "where(", kind: "fn", detail: "向量化条件选择" },
    { label: "cumsum(x)", insertText: "cumsum(", kind: "fn", detail: "前缀和 (O(N) 滑窗)" },
    { label: "clip(x, lo, hi)", insertText: "clip(", kind: "fn", detail: "区间裁剪" },
    { label: "maximum(a, b)", insertText: "maximum(", kind: "fn", detail: "逐元素最大值" },
    { label: "minimum(a, b)", insertText: "minimum(", kind: "fn", detail: "逐元素最小值" },
    { label: "abs(x)", insertText: "abs(", kind: "fn", detail: "绝对值" },
    { label: "log(x)", insertText: "log(", kind: "fn", detail: "自然对数" },
    { label: "nan_to_num(x, nan=0.0)", insertText: "nan_to_num(", kind: "fn", detail: "NaN 安全替换" },
    { label: "int8", insertText: "int8", kind: "var", detail: "信号数组推荐 dtype" },
    { label: "float64", insertText: "float64", kind: "var", detail: "双精度浮点" },
  ],
};

const KEY_COMPLETIONS: Record<string, CompletionItem[]> = {
  mbo: [
    { label: "mbo_ofi", insertText: "mbo_ofi", kind: "key", detail: "Order Flow Imbalance" },
    { label: "mbo_delta", insertText: "mbo_delta", kind: "key", detail: "主动买卖净差" },
    { label: "mbo_cvd", insertText: "mbo_cvd", kind: "key", detail: "累计成交量 Delta" },
    { label: "mbo_absorption", insertText: "mbo_absorption", kind: "key", detail: "盘口主动吸收强度" },
    { label: "mbo_wall_refill", insertText: "mbo_wall_refill", kind: "key", detail: "冰山补墙评分" },
    { label: "mbo_spoof_pressure", insertText: "mbo_spoof_pressure", kind: "key", detail: "假墙撤单异动" },
    { label: "mbo_cancel_ratio", insertText: "mbo_cancel_ratio", kind: "key", detail: "撤单占比" },
    { label: "mbo_add_imbalance", insertText: "mbo_add_imbalance", kind: "key", detail: "新增挂单失衡" },
    { label: "mbo_aggressor_ratio", insertText: "mbo_aggressor_ratio", kind: "key", detail: "主动吃单比" },
    { label: "mbo_intensity", insertText: "mbo_intensity", kind: "key", detail: "委托流活跃度" },
    { label: "mbo_spread", insertText: "mbo_spread", kind: "key", detail: "盘口价差" },
  ],
  vp: [
    { label: "vp_poc", insertText: "vp_poc", kind: "key", detail: "控制点 POC" },
    { label: "vp_vah", insertText: "vp_vah", kind: "key", detail: "价值区上沿 VAH" },
    { label: "vp_val", insertText: "vp_val", kind: "key", detail: "价值区下沿 VAL" },
    { label: "vp_in_va", insertText: "vp_in_va", kind: "key", detail: "是否位于价值区内" },
    { label: "vp_hvn_dist", insertText: "vp_hvn_dist", kind: "key", detail: "距高成交量节点距离" },
    { label: "vp_acceptance", insertText: "vp_acceptance", kind: "key", detail: "价值区突破接受" },
    { label: "vp_rejection", insertText: "vp_rejection", kind: "key", detail: "假突破拒绝信号" },
  ],
  l2: [
    { label: "dynamic_ofi_5", insertText: "dynamic_ofi_5", kind: "key", detail: "5档动态 OFI" },
    { label: "bid_refill_score", insertText: "bid_refill_score", kind: "key", detail: "买盘补墙评分" },
    { label: "ask_refill_score", insertText: "ask_refill_score", kind: "key", detail: "卖盘补墙评分" },
  ],
  opt: [
    { label: "opt_atm_iv", insertText: "opt_atm_iv", kind: "key", detail: "平值隐含波动率" },
    { label: "opt_iv_term_slope", insertText: "opt_iv_term_slope", kind: "key", detail: "期限结构斜率" },
    { label: "opt_rr25", insertText: "opt_rr25", kind: "key", detail: "25-Delta 偏度" },
    { label: "opt_call_wall_dist", insertText: "opt_call_wall_dist", kind: "key", detail: "距 Call Wall 距离" },
    { label: "opt_put_wall_dist", insertText: "opt_put_wall_dist", kind: "key", detail: "距 Put Wall 距离" },
    { label: "opt_gamma_regime", insertText: "opt_gamma_regime", kind: "key", detail: "正/负 Gamma 体制" },
  ],
};

interface Token {
  type: "plain" | "comment" | "string" | "decorator" | "keyword" | "constant" | "builtin" | "func" | "kwarg" | "number" | "op";
  text: string;
}

function tokenizePython(code: string): Token[] {
  const tokens: Token[] = [];
  const n = code.length;
  let i = 0;
  let prevKeyword = "";

  const push = (type: Token["type"], text: string) => {
    if (!text) return;
    const last = tokens[tokens.length - 1];
    if (last && last.type === type) {
      last.text += text;
    } else {
      tokens.push({ type, text });
    }
  };

  while (i < n) {
    const ch = code[i];

    if (ch === "#") {
      let j = i + 1;
      while (j < n && code[j] !== "\n") j++;
      push("comment", code.slice(i, j));
      i = j;
      continue;
    }

    if (
      ch === "'" ||
      ch === '"' ||
      (/[rfbuRFBU]/.test(ch) && (code[i + 1] === "'" || code[i + 1] === '"' || (/[rfbuRFBU]/.test(code[i + 1] || "") && (code[i + 2] === "'" || code[i + 2] === '"'))))
    ) {
      let j = i;
      while (j < n && /[rfbuRFBU]/.test(code[j])) j++;
      const quote = code[j];
      const isTriple = code[j + 1] === quote && code[j + 2] === quote;
      const delimLen = isTriple ? 3 : 1;
      j += delimLen;
      while (j < n) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (isTriple) {
          if (code[j] === quote && code[j + 1] === quote && code[j + 2] === quote) {
            j += 3;
            break;
          }
        } else if (code[j] === quote || code[j] === "\n") {
          if (code[j] === quote) j++;
          break;
        }
        j++;
      }
      push("string", code.slice(i, j));
      i = j;
      prevKeyword = "";
      continue;
    }

    if (ch === "@" && (i === 0 || code[i - 1] === "\n" || /[ \t]/.test(code[i - 1]))) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_.]/.test(code[j])) j++;
      if (j > i + 1) {
        push("decorator", code.slice(i, j));
        i = j;
        prevKeyword = "";
        continue;
      }
    }

    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(code[i + 1] || ""))) {
      let j = i;
      if (code[j] === "0" && /[xXbBoO]/.test(code[j + 1] || "")) {
        j += 2;
        while (j < n && /[0-9a-fA-F_]/.test(code[j])) j++;
      } else {
        while (j < n && /[0-9_]/.test(code[j])) j++;
        if (code[j] === "." && /[0-9]/.test(code[j + 1] || "")) {
          j++;
          while (j < n && /[0-9_]/.test(code[j])) j++;
        }
        if (/[eE]/.test(code[j] || "")) {
          j++;
          if (code[j] === "+" || code[j] === "-") j++;
          while (j < n && /[0-9_]/.test(code[j])) j++;
        }
      }
      push("number", code.slice(i, j));
      i = j;
      prevKeyword = "";
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(code[j])) j++;
      const word = code.slice(i, j);
      let k = j;
      while (k < n && (code[k] === " " || code[k] === "\t")) k++;
      const nextCh = code[k];
      const nextCh2 = code[k + 1];

      if (PY_KEYWORDS.has(word)) {
        push("keyword", word);
        prevKeyword = word;
      } else if (PY_CONSTANTS.has(word)) {
        push("constant", word);
        prevKeyword = "";
      } else if (prevKeyword === "def" || prevKeyword === "class") {
        push("func", word);
        prevKeyword = "";
      } else if (PY_BUILTINS.has(word)) {
        push("builtin", word);
        prevKeyword = "";
      } else if (nextCh === "(") {
        push("func", word);
        prevKeyword = "";
      } else if (nextCh === "=" && nextCh2 !== "=") {
        push("kwarg", word);
        prevKeyword = "";
      } else {
        push("plain", word);
        prevKeyword = "";
      }
      i = j;
      continue;
    }

    if (/[=+\-*/%<>!&|^~:]/.test(ch)) {
      push("op", ch);
      i++;
      continue;
    }

    push("plain", ch);
    if (ch === "\n") prevKeyword = "";
    i++;
  }

  return tokens;
}

export function PythonCodeEditor({ value, onChange, minHeight = 460 }: PythonCodeEditorProps) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const lineBgRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [diagnostics, setDiagnostics] = useState<LintDiagnostic[]>([]);
  const [linting, setLinting] = useState(false);

  const [acItems, setAcItems] = useState<CompletionItem[]>([]);
  const [acIdx, setAcIdx] = useState(0);
  const [acReplaceStart, setAcReplaceStart] = useState(0);
  const [acPos, setAcPos] = useState<{ top: number; left: number } | null>(null);

  const tokens = useMemo(() => tokenizePython(value), [value]);
  const lineCount = useMemo(() => Math.max(1, value.split("\n").length), [value]);

  const localSymbols = useMemo(() => {
    const found = new Set<string>();
    const re = /\b([A-Za-z_][A-Za-z0-9_]{2,})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(value)) !== null) {
      if (!PY_KEYWORDS.has(m[1]) && !PY_BUILTINS.has(m[1]) && !PY_CONSTANTS.has(m[1])) {
        found.add(m[1]);
      }
    }
    return Array.from(found).slice(0, 60);
  }, [value]);

  useEffect(() => {
    if (!value.trim()) {
      setDiagnostics([]);
      return;
    }
    let cancelled = false;
    setLinting(true);
    const timer = setTimeout(() => {
      api
        .lintStrategyCode(value)
        .then((res) => {
          if (!cancelled) setDiagnostics(res.diagnostics || []);
        })
        .catch(() => {
          // Keep last diagnostics if backend is temporarily unreachable
        })
        .finally(() => {
          if (!cancelled) setLinting(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value]);

  const diagByLine = useMemo(() => {
    const map = new Map<number, LintDiagnostic>();
    for (const d of diagnostics) {
      const existing = map.get(d.line);
      if (!existing || (existing.severity === "warning" && d.severity === "error")) {
        map.set(d.line, d);
      }
    }
    return map;
  }, [diagnostics]);

  const errCount = useMemo(() => diagnostics.filter((d) => d.severity === "error").length, [diagnostics]);
  const warnCount = useMemo(() => diagnostics.filter((d) => d.severity === "warning").length, [diagnostics]);

  const closeAc = useCallback(() => {
    setAcItems([]);
    setAcPos(null);
    setAcIdx(0);
  }, []);

  const computeAutocomplete = useCallback(
    (text: string, caret: number, forceOpen = false) => {
      const el = textareaRef.current;
      if (!el) return;
      const before = text.slice(0, caret);
      const lineStart = before.lastIndexOf("\n") + 1;
      const linePrefix = before.slice(lineStart);

      const lineIdx = before.split("\n").length - 1;
      const colChars = linePrefix.length;
      const lineH = 13.5 * 1.65;
      const top = Math.max(24, Math.min(el.clientHeight - 160, 14 + (lineIdx + 1) * lineH - el.scrollTop + 4));
      const left = Math.max(16, Math.min(el.clientWidth - 280, 16 + colChars * 8.1 - el.scrollLeft));

      const keyMatch = linePrefix.match(/\b(mbo|vp|l2|opt)\[\s*["']([A-Za-z0-9_]*)$/);
      if (keyMatch) {
        const obj = keyMatch[1];
        const pref = keyMatch[2].toLowerCase();
        const items = (KEY_COMPLETIONS[obj] || []).filter((it) => it.label.toLowerCase().includes(pref));
        if (items.length > 0) {
          setAcReplaceStart(caret - keyMatch[2].length);
          setAcItems(items.slice(0, 8));
          setAcIdx(0);
          setAcPos({ top, left });
          return;
        }
      }

      const dotMatch = linePrefix.match(/\b(df|np)\.([A-Za-z0-9_]*)$/);
      if (dotMatch) {
        const obj = dotMatch[1];
        const pref = dotMatch[2].toLowerCase();
        const items = (DOT_COMPLETIONS[obj] || []).filter((it) => it.label.toLowerCase().includes(pref));
        if (items.length > 0) {
          setAcReplaceStart(caret - dotMatch[2].length);
          setAcItems(items.slice(0, 8));
          setAcIdx(0);
          setAcPos({ top, left });
          return;
        }
      }

      const wordMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
      const prefix = wordMatch ? wordMatch[1] : "";
      if (!forceOpen && prefix.length < 2) {
        closeAc();
        return;
      }
      const pLow = prefix.toLowerCase();
      const pool: CompletionItem[] = [
        ...EF_GLOBAL_COMPLETIONS,
        ...Array.from(PY_BUILTINS).map((b) => ({ label: b, insertText: b, kind: "fn" as const, detail: "内置函数 / 量化全局" })),
        ...Array.from(PY_KEYWORDS).map((k) => ({ label: k, insertText: k, kind: "kw" as const, detail: "Python 关键字" })),
        ...localSymbols
          .filter((s) => s !== prefix)
          .map((s) => ({ label: s, insertText: s, kind: "var" as const, detail: "当前文件符号" })),
      ];

      const seen = new Set<string>();
      const matches = pool.filter((item) => {
        if (seen.has(item.label)) return false;
        const ok = !pLow || item.label.toLowerCase().startsWith(pLow) || item.label.toLowerCase().includes(pLow);
        if (ok && item.label !== prefix) {
          seen.add(item.label);
          return true;
        }
        return false;
      });

      matches.sort((a, b) => {
        const aStarts = a.label.toLowerCase().startsWith(pLow) ? 0 : 1;
        const bStarts = b.label.toLowerCase().startsWith(pLow) ? 0 : 1;
        return aStarts - bStarts;
      });

      if (matches.length > 0) {
        setAcReplaceStart(caret - prefix.length);
        setAcItems(matches.slice(0, 8));
        setAcIdx(0);
        setAcPos({ top, left });
      } else {
        closeAc();
      }
    },
    [closeAc, localSymbols]
  );

  const applyCompletion = useCallback(
    (item: CompletionItem) => {
      const el = textareaRef.current;
      if (!el) return;
      const caret = el.selectionStart;
      let start = acReplaceStart;
      if (item.insertText.startsWith("[") && value[start - 1] === ".") {
        start -= 1;
      }
      const next = value.slice(0, start) + item.insertText + value.slice(caret);
      onChange(next);
      closeAc();
      const nextCaret = start + item.insertText.length;
      requestAnimationFrame(() => {
        el.focus();
        el.selectionStart = el.selectionEnd = nextCaret;
      });
    },
    [acReplaceStart, closeAc, onChange, value]
  );

  const syncScroll = (el: HTMLTextAreaElement) => {
    if (preRef.current) {
      preRef.current.scrollTop = el.scrollTop;
      preRef.current.scrollLeft = el.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = el.scrollTop;
    }
    if (lineBgRef.current) {
      lineBgRef.current.scrollTop = el.scrollTop;
    }
  };

  const jumpToLine = (line: number) => {
    const el = textareaRef.current;
    if (!el) return;
    const lines = value.split("\n");
    const targetIdx = Math.max(0, Math.min(lines.length - 1, line - 1));
    let offset = 0;
    for (let i = 0; i < targetIdx; i++) offset += lines[i].length + 1;
    el.focus();
    el.selectionStart = offset;
    el.selectionEnd = offset + lines[targetIdx].length;
    const lineH = 13.5 * 1.65;
    el.scrollTop = Math.max(0, targetIdx * lineH - el.clientHeight * 0.35);
    syncScroll(el);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (acItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAcIdx((i) => (i + 1) % acItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAcIdx((i) => (i - 1 + acItems.length) % acItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applyCompletion(acItems[acIdx]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeAc();
        return;
      }
    }

    if (e.ctrlKey && e.code === "Space") {
      e.preventDefault();
      computeAutocomplete(value, e.currentTarget.selectionStart, true);
      return;
    }

    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = value.slice(0, start) + "    " + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 4;
      });
    }
  };

  return (
    <div className="py-editor-wrap" style={{ minHeight }}>
      <div className="py-editor-statusbar mono">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ color: "#94a3b8" }}>Python · EdgeFinder AST Lint</span>
          {errCount > 0 ? (
            <span className="py-lint-pill is-err">● {errCount} 错误</span>
          ) : warnCount > 0 ? (
            <span className="py-lint-pill is-warn">▲ {warnCount} 警告</span>
          ) : (
            <span className="py-lint-pill is-ok">{linting ? "检查中..." : "✓ 语法与规范通过"}</span>
          )}
        </div>
        <span style={{ color: "#64748b", fontSize: 11 }}>
          Ctrl+Space 代码提示 · Tab 缩进
        </span>
      </div>

      <div className="py-editor-shell">
        <div ref={gutterRef} className="py-editor-gutter" aria-hidden="true">
          {Array.from({ length: lineCount }, (_, idx) => {
            const ln = idx + 1;
            const d = diagByLine.get(ln);
            return (
              <div
                key={idx}
                className={`py-editor-line-num ${d ? (d.severity === "error" ? "has-err" : "has-warn") : ""}`}
                title={d ? d.message : undefined}
              >
                {d && <span className={`py-gutter-dot ${d.severity === "error" ? "is-err" : "is-warn"}`} />}
                {ln}
              </div>
            );
          })}
        </div>

        <div className="py-editor-stage">
          <div ref={lineBgRef} className="py-editor-linebg" aria-hidden="true">
            {Array.from({ length: lineCount }, (_, idx) => {
              const d = diagByLine.get(idx + 1);
              return (
                <div
                  key={idx}
                  className={`py-editor-bg-row ${d ? (d.severity === "error" ? "is-err" : "is-warn") : ""}`}
                />
              );
            })}
          </div>

          <pre ref={preRef} className="py-editor-highlight" aria-hidden="true">
            <code>
              {tokens.map((tok, idx) =>
                tok.type === "plain" ? (
                  tok.text
                ) : (
                  <span key={idx} className={`py-tok-${tok.type}`}>
                    {tok.text}
                  </span>
                )
              )}
              {value.endsWith("\n") ? " " : ""}
            </code>
          </pre>

          <textarea
            ref={textareaRef}
            className="py-editor-textarea"
            value={value}
            onChange={(e) => {
              const nextVal = e.target.value;
              const caret = e.target.selectionStart;
              onChange(nextVal);
              computeAutocomplete(nextVal, caret, false);
            }}
            onScroll={(e) => syncScroll(e.currentTarget)}
            onKeyDown={handleKeyDown}
            onClick={() => closeAc()}
            onBlur={() => setTimeout(closeAc, 140)}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
          />

          {acItems.length > 0 && acPos && (
            <div className="py-ac-popup mono" style={{ top: acPos.top, left: acPos.left }}>
              {acItems.map((it, idx) => (
                <button
                  key={`${it.kind}-${it.label}`}
                  type="button"
                  className={`py-ac-item ${idx === acIdx ? "active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyCompletion(it);
                  }}
                >
                  <span className={`py-ac-badge is-${it.kind}`}>{it.kind}</span>
                  <span className="py-ac-label">{it.label}</span>
                  <span className="py-ac-detail">{it.detail}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {diagnostics.length > 0 && (
        <div className="py-diag-panel mono">
          {diagnostics.map((d, idx) => (
            <button
              key={`${d.line}-${d.code}-${idx}`}
              type="button"
              className={`py-diag-row ${d.severity === "error" ? "is-err" : "is-warn"}`}
              onClick={() => jumpToLine(d.line)}
            >
              <span className="py-diag-loc">L{d.line}:{d.col}</span>
              <span className="py-diag-code">{d.code}</span>
              <span className="py-diag-msg">{d.message}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
