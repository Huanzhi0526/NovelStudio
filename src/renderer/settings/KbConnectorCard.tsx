import {
  ChevronDown,
  ChevronUp,
  Database,
  FileText,
  Globe,
  RefreshCw,
  Save,
  Sparkles,
  Terminal,
  Trash2
} from "lucide-react";
import type { KbConnectorStatus } from "../../shared/types";

export interface KbConnectorCardProps {
  conn: KbConnectorStatus;
  bookKey: string | null;
  activeBookTitle?: string | null;
  isOnboarding: boolean;
  isExpanded: boolean;
  isSavingProfile: boolean;
  profileDraft: string;
  onOnboard: () => void;
  onToggleProfile: () => void;
  onProfileDraftChange: (val: string) => void;
  onSaveProfile: () => void;
  onCloseProfile: () => void;
  onRemove: () => void;
  onToggleDefault: (enabled: boolean) => void;
  onBookScopeChange: (mode: "inherit" | "enable" | "disable") => void;
}

function kindLabel(conn: KbConnectorStatus): string {
  switch (conn.kind) {
    case "local-data":
      return conn.rootType === "sqlite-file" ? "SQLite" : "本地目录";
    case "mcp-stdio":
      return "MCP stdio";
    case "mcp-http":
      return "MCP HTTP";
    case "http-api":
      return "HTTP 接口";
  }
}

function connectorSummaryTarget(conn: KbConnectorStatus): string {
  if (conn.kind === "local-data") return conn.rootPath ?? "";
  if (conn.kind === "mcp-stdio") {
    const argsStr = conn.args?.length ? ` ${conn.args.join(" ")}` : "";
    return `${conn.command ?? ""}${argsStr}`;
  }
  return conn.endpointUrl ?? "";
}

export function KbConnectorCard({
  conn,
  bookKey,
  activeBookTitle,
  isOnboarding,
  isExpanded,
  isSavingProfile,
  profileDraft,
  onOnboard,
  onToggleProfile,
  onProfileDraftChange,
  onSaveProfile,
  onCloseProfile,
  onRemove,
  onToggleDefault,
  onBookScopeChange
}: KbConnectorCardProps) {
  const bookMode: "inherit" | "enable" | "disable" = !bookKey
    ? "inherit"
    : conn.currentBookOverride === true
      ? "enable"
      : conn.currentBookOverride === false
        ? "disable"
        : "inherit";

  const metaParts: string[] = [
    conn.lastProbedAt
      ? `最近探查：${new Date(conn.lastProbedAt).toLocaleString("zh-CN")}`
      : "尚未执行识库探查"
  ];
  if (conn.discoveredTools && conn.discoveredTools.length > 0) {
    metaParts.push(`${conn.discoveredTools.length} 个只读工具`);
  }
  if (conn.hasAuthToken) {
    metaParts.push("已加密保存令牌");
  }
  if (conn.lastError) {
    metaParts.push(`错误：${conn.lastError}`);
  }

  return (
    <div className="ns-kb-mount-card">
      <div className="ns-kb-mount-top">
        <div className="ns-kb-mount-info">
          <div className="ns-ref-work-title">
            {conn.kind === "local-data" ? (
              <Database size={13} />
            ) : conn.kind === "mcp-stdio" ? (
              <Terminal size={13} />
            ) : (
              <Globe size={13} />
            )}
            <span>{conn.name}</span>
            <span className="ns-badge">{kindLabel(conn)}</span>
            <span className={`ns-badge ${conn.effectiveEnabled ? "is-success" : "is-muted"}`}>
              {conn.effectiveEnabled ? "已生效" : "未启用"}
            </span>
            <span className={`ns-badge ${conn.hasProfile ? "is-accent" : ""}`}>
              {conn.hasProfile ? "已建档" : "待识别"}
            </span>
          </div>

          <code className="ns-ref-path">{connectorSummaryTarget(conn)}</code>
          <div className="ns-ref-work-sub">{metaParts.join(" · ")}</div>
        </div>

        <div className="ns-kb-mount-actions">
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={isOnboarding}
            onClick={onOnboard}
            title="由助手自动探查结构或工具并生成《知识库调用指南》"
          >
            {isOnboarding ? <RefreshCw size={12} className="ns-spin" /> : <Sparkles size={12} />}
            <span>
              {isOnboarding ? "识别中…" : conn.hasProfile ? "重新识别" : "识别适配"}
            </span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onToggleProfile}
            title="查看或微调《知识库调用指南》"
          >
            <FileText size={12} />
            <span>调用指南</span>
            {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          <button type="button" className="ns-icon-btn" title="移除此连接器" onClick={onRemove}>
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="ns-kb-mount-scopes">
        <label className="ns-checkbox-label">
          <input
            type="checkbox"
            checked={conn.enabledByDefault}
            onChange={(e) => onToggleDefault(e.target.checked)}
          />
          <span>全局默认启用</span>
        </label>

        {bookKey && activeBookTitle && (
          <div className="ns-kb-book-scope">
            <span className="ns-muted-text">《{activeBookTitle}》独立开关：</span>
            <select
              aria-label={`${conn.name} 本书启用策略`}
              className="ns-select-compact"
              value={bookMode}
              onChange={(e) =>
                onBookScopeChange(e.target.value as "inherit" | "enable" | "disable")
              }
            >
              <option value="inherit">跟随全局（{conn.enabledByDefault ? "启用" : "停用"}）</option>
              <option value="enable">仅本书强制启用</option>
              <option value="disable">仅本书停用</option>
            </select>
          </div>
        )}
      </div>

      {isExpanded && (
        <div className="ns-kb-profile-drawer">
          <div className="ns-kb-profile-head">
            <span>《知识库调用指南》（自动注入对话上下文，建议 ≤ 1,200 字）</span>
            <span className="ns-muted-text">{profileDraft.length} 字</span>
          </div>
          <textarea
            className="ns-kb-profile-textarea"
            rows={8}
            value={profileDraft}
            placeholder="点击「识别适配」自动生成，也可在此手动补充库表字段与检索技巧…"
            onChange={(e) => onProfileDraftChange(e.target.value)}
          />
          <div className="ns-kb-profile-actions">
            <button type="button" className="ns-btn ns-btn-compact" onClick={onCloseProfile}>
              收起
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={isSavingProfile}
              onClick={onSaveProfile}
            >
              <Save size={12} />
              <span>{isSavingProfile ? "保存中…" : "保存指南"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
