"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, RefreshCw, Search, Sparkles } from "lucide-react";

export function ModelPicker({
  value,
  models,
  loading = false,
  error = null,
  onChange,
  onRefresh,
  compact = false,
  placeholder = "选择模型",
}: {
  value: string;
  models: string[];
  loading?: boolean;
  error?: string | null;
  onChange: (modelId: string) => void;
  onRefresh?: () => void;
  compact?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) {
      document.addEventListener("mousedown", handleOutside);
      setTimeout(() => searchRef.current?.focus(), 20);
    }
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  const allOptions = useMemo(() => {
    const set = new Set<string>(models);
    if (value && value.trim()) set.add(value.trim());
    return Array.from(set);
  }, [models, value]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allOptions;
    return allOptions.filter((m) => m.toLowerCase().includes(q));
  }, [allOptions, query]);

  const trimmedQuery = query.trim();
  const canUseCustom = trimmedQuery.length > 0 && !allOptions.includes(trimmedQuery);

  return (
    <div ref={wrapRef} className={`model-picker ${compact ? "compact" : ""}`}>
      <button
        type="button"
        className={`model-picker-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="model-picker-trigger-left">
          <Sparkles size={14} className="text-emerald" style={{ flexShrink: 0 }} />
          <span className="model-picker-label mono">{value || placeholder}</span>
        </span>
        <ChevronDown
          size={14}
          className="text-muted"
          style={{
            flexShrink: 0,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 0.15s ease",
          }}
        />
      </button>

      {open && (
        <div className="model-picker-popover" role="listbox">
          <div className="model-picker-search-row">
            <div className="model-picker-search">
              <Search size={13} className="text-muted" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索或输入模型 ID..."
              />
            </div>
            {onRefresh && (
              <button
                type="button"
                className="model-picker-refresh"
                onClick={(e) => {
                  e.stopPropagation();
                  onRefresh();
                }}
                disabled={loading}
                title="从 API 重新拉取可用模型列表"
              >
                <RefreshCw size={13} className={loading ? "spin" : ""} />
              </button>
            )}
          </div>

          {error && <div className="model-picker-hint error">{error}</div>}
          {!error && loading && (
            <div className="model-picker-hint">正在从服务商拉取可用模型...</div>
          )}
          {!error && !loading && models.length > 0 && (
            <div className="model-picker-hint">
              已自动获取 {models.length} 个可用模型
            </div>
          )}

          <div className="model-picker-list">
            {canUseCustom && (
              <button
                type="button"
                className="model-picker-item"
                onClick={() => {
                  onChange(trimmedQuery);
                  setQuery("");
                  setOpen(false);
                }}
              >
                <span className="model-picker-item-left">
                  <Sparkles size={13} className="text-blue" />
                  <span className="mono">使用自定义模型：{trimmedQuery}</span>
                </span>
              </button>
            )}

            {filtered.map((m) => {
              const isSelected = m === value;
              return (
                <button
                  key={m}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`model-picker-item ${isSelected ? "selected" : ""}`}
                  onClick={() => {
                    onChange(m);
                    setOpen(false);
                  }}
                >
                  <span className="model-picker-item-left">
                    <Sparkles
                      size={13}
                      className={isSelected ? "text-emerald" : "text-muted"}
                      style={{ flexShrink: 0 }}
                    />
                    <span className="mono model-picker-item-name">{m}</span>
                  </span>
                  {isSelected && <Check size={14} className="text-emerald" />}
                </button>
              );
            })}

            {filtered.length === 0 && !canUseCustom && (
              <div className="model-picker-empty">
                未获取到匹配模型，请检查 Base URL 与 API Key 后点击刷新
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
