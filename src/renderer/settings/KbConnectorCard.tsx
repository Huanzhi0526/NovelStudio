import {
  ArrowsClockwise,
  CaretDown,
  CaretUp,
  Database,
  FileText,
  FloppyDisk,
  Globe,
  Sparkle,
  Terminal,
  Trash
} from "@phosphor-icons/react";
import type { KbConnectorStatus } from "../../shared/types";
import { FlatSelect, PathToken, SwitchToggle } from "../components/ui";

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
      : "尚未探查"
  ];
  if (conn.discoveredTools && conn.discoveredTools.length > 0) {
    metaParts.push(`${conn.discoveredTools.length} 个只读工具`);
  }
  if (conn.hasAuthToken) {
    metaParts.push("令牌已加密");
  }
  if (conn.lastError) {
    metaParts.push(`错误：${conn.lastError}`);
  }

  const scopeOptions = [
    {
      value: "inherit",
      label: `跟随新书默认（${conn.enabledByDefault ? "自动挂载" : "不挂载"}）`
    },
    { value: "enable", label: "仅本书强制启用" },
    { value: "disable", label: "仅本书停用" }
  ];

  const targetSummary = connectorSummaryTarget(conn);

  return (
    <div className="ns-kb-mount-card">
      <div className="ns-kb-mount-top">
        <div className="ns-kb-mount-info">
          <div className="ns-ref-work-title">
            {conn.kind === "local-data" ? (
              <Database size={14} />
            ) : conn.kind === "mcp-stdio" ? (
              <Terminal size={14} />
            ) : (
              <Globe size={14} />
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

          {targetSummary && (
            <div>
              <PathToken mono title={targetSummary}>
                {targetSummary}
              </PathToken>
            </div>
          )}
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
            {isOnboarding ? <ArrowsClockwise size={13} className="ns-spin" /> : <Sparkle size={13} />}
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
            <FileText size={13} />
            <span>调用指南</span>
            {isExpanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
          </button>
          <button type="button" className="ns-icon-btn" title="移除此连接器" onClick={onRemove}>
            <Trash size={14} />
          </button>
        </div>
      </div>

      <div className="ns-kb-mount-scopes">
        <SwitchToggle
          size="sm"
          checked={conn.enabledByDefault}
          onChange={onToggleDefault}
          label="新书默认自动挂载（可选）"
        />

        {bookKey && activeBookTitle && (
          <div className="ns-kb-book-scope">
            <span className="ns-muted-text">《{activeBookTitle}》：</span>
            <FlatSelect
              compact
              className="ns-kb-scope-select"
              ariaLabel={`${conn.name} 本书启用策略`}
              value={bookMode}
              options={scopeOptions}
              onChange={(val) => onBookScopeChange(val as "inherit" | "enable" | "disable")}
            />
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
              <FloppyDisk size={13} />
              <span>{isSavingProfile ? "保存中…" : "保存指南"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
