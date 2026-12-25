"use client";

import React, { useRef, useState } from "react";
import { Check, Copy, Plug, Terminal, X } from "lucide-react";
import type { McpInfo } from "@/lib/api";

export function McpModal({
  info,
  onClose,
}: {
  info: McpInfo | null;
  onClose: () => void;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const backdropMouseDown = useRef(false);

  const stdioJson = info ? JSON.stringify(info.stdio_config, null, 2) : "";

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Fallback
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
      <div className="modal-card" style={{ maxWidth: 680 }}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Plug size={16} className={info?.available ? "text-emerald" : "text-amber"} />
            <h3 style={{ margin: 0 }}>MCP 服务连接指南</h3>
            <span
              className={`dc-status-pill ${info?.available ? "ok" : "warn"}`}
              style={{ fontSize: 11 }}
            >
              {info?.available ? `就绪 · ${info.tool_count} 个工具` : "未检测到 MCP SDK"}
            </span>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <p style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.6 }}>
            EdgeFinder MCP 与当前网页端共享同一个数据库与本地行情目录。在你的自定义 Harness、Claude
            Code、Cursor 或 Antigravity 中接入后，即可直接调用策略创建、高速向量化回测与 IS/OOS/FULL
            三步验证。
          </p>

          {/* Stdio Config */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                方式 1：Stdio 连接配置（推荐，直接粘贴到 MCP 配置文件）
              </span>
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: "4px 10px", fontSize: 11.5 }}
                onClick={() => copyText("stdio", stdioJson)}
              >
                {copiedKey === "stdio" ? (
                  <>
                    <Check size={12} className="text-emerald" /> 已复制
                  </>
                ) : (
                  <>
                    <Copy size={12} /> 复制 JSON
                  </>
                )}
              </button>
            </div>
            <pre
              className="mono"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 8,
                padding: "11px 13px",
                fontSize: 11.5,
                lineHeight: 1.55,
                overflowX: "auto",
                color: "#d1d9e6",
              }}
            >
              {stdioJson || "加载中..."}
            </pre>
          </div>

          {/* Streamable HTTP / SSE Command */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Terminal size={13} className="text-muted" /> 方式 2：Streamable HTTP 服务启动命令（端口 8001）
              </span>
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: "4px 10px", fontSize: 11.5 }}
                onClick={() => copyText("http", info?.http_command || "")}
              >
                {copiedKey === "http" ? (
                  <>
                    <Check size={12} className="text-emerald" /> 已复制
                  </>
                ) : (
                  <>
                    <Copy size={12} /> 复制命令
                  </>
                )}
              </button>
            </div>
            <pre
              className="mono"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                borderRadius: 8,
                padding: "9px 13px",
                fontSize: 11.5,
                overflowX: "auto",
                color: "#d1d9e6",
              }}
            >
              {info?.http_command || ""}
            </pre>
          </div>

          {/* Available Tools List */}
          {info?.tools && info.tools.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                可用 MCP 工具清单（{info.tools.length}）
              </span>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 6,
                }}
              >
                {info.tools.map((t) => (
                  <div
                    key={t.name}
                    style={{
                      background: "var(--bg-rail)",
                      border: "1px solid var(--border-subtle)",
                      borderRadius: 7,
                      padding: "7px 10px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                    }}
                  >
                    <span className="mono text-emerald" style={{ fontSize: 11.5, fontWeight: 600 }}>
                      {t.name}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {t.description}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
