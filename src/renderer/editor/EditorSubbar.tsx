import {
  AlignCenterVerticalSimple,
  ClockCounterClockwise,
  Copy,
  FileText,
  FloppyDisk,
  HighlighterCircle,
  LinkSimple,
  PencilSimpleLine,
  ShieldCheck,
  Sparkle,
  TextIndent
} from "@phosphor-icons/react";
import { stripDocExtension } from "../../shared/doc-templates";
import { formatShortcut } from "../../shared/shortcut-label";
import { useAssistantStore } from "../stores/assistant-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { EditorAppearancePopovers } from "./EditorAppearancePopovers";
import { EditorExpansionQuickPopover } from "./EditorExpansionQuickPopover";

export interface EditorSubbarProps {
  relPath: string;
  bookId?: string | null;
  bookRoot?: string;
  isManuscript: boolean;
  isSecondary?: boolean;
  localToast: string | null;
  firstLineIndent: boolean;
  entityHighlightEnabled: boolean;
  typewriterMode: boolean;
  outgoingCount?: number;
  backlinksCount: number;
  backlinksOpen: boolean;
  timeMachineOpen: boolean;
  netWords: number;
  dirty: boolean;
  saving: boolean;
  lastSavedAt?: string;
  onToggleFirstLineIndent: () => void;
  onToggleEntityHighlight: () => void;
  onToggleTypewriterMode: () => void;
  onTriggerExpansion: () => void;
  onCopyPureManuscript: () => void;
  onToggleBacklinks: () => void;
  onToggleTimeMachine: () => void;
  onSave: () => void;
}

function formatBreadcrumbPath(relPath: string): string {
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length <= 1) return stripDocExtension(relPath);
  const tail = parts.slice(-2);
  return tail
    .map((part, idx) => (idx === tail.length - 1 ? stripDocExtension(part) : part))
    .join(" › ");
}

function formatSavedClock(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

export function EditorSubbar({
  relPath,
  bookId,
  bookRoot,
  isManuscript,
  isSecondary = false,
  localToast,
  firstLineIndent,
  entityHighlightEnabled,
  typewriterMode,
  outgoingCount = 0,
  backlinksCount,
  backlinksOpen,
  timeMachineOpen,
  netWords,
  dirty,
  saving,
  lastSavedAt,
  onToggleFirstLineIndent,
  onToggleEntityHighlight,
  onToggleTypewriterMode,
  onTriggerExpansion,
  onCopyPureManuscript,
  onToggleBacklinks,
  onToggleTimeMachine,
  onSave
}: EditorSubbarProps) {
  const breadcrumb = formatBreadcrumbPath(relPath);
  const totalBidirectionalCount = outgoingCount + backlinksCount;
  const assistantBookRoot = useAssistantStore((s) => s.runtime?.bookRoot ?? null);
  const assistantManuscriptEnabled = useAssistantStore((s) =>
    Boolean(s.runtime?.manuscriptEditPermission?.enabled)
  );
  const assistantBusy = useAssistantStore((s) => Boolean(s.runtime?.busy));
  const aiManuscriptWritable = Boolean(
    isManuscript &&
      assistantManuscriptEnabled &&
      bookRoot &&
      assistantBookRoot &&
      sameWorkspacePath(bookRoot, assistantBookRoot, window.novelApi?.platform)
  );

  const handleRevokeAiManuscript = async () => {
    if (assistantBusy) return;
    const ok = await useAssistantStore.getState().setManuscriptPermission(false);
    if (ok) {
      useWorkspaceStore.getState().flashStatus("已收回创作助手的正文编辑权限");
    }
  };

  if (isSecondary) {
    return (
      <div className="ns-editor-subbar is-secondary">
        <div className="ns-editor-subbar-left">
          <FileText size={13} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <span className="ns-editor-path" title={stripDocExtension(relPath)}>
            {breadcrumb}
          </span>
          {localToast && <span className="ns-status-flash">{localToast}</span>}
        </div>
        <div className="ns-editor-subbar-right">
          <span className="ns-word-stat">{netWords.toLocaleString("zh-CN")} 字</span>
          <button
            type="button"
            className="ns-icon-btn"
            onClick={onCopyPureManuscript}
            title={`复制纯净正文 (${formatShortcut("Mod+Shift+C")})`}
            aria-label="复制纯净正文"
          >
            <Copy size={13} />
          </button>
          {dirty || saving ? (
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={saving}
              onClick={onSave}
              title={`保存当前文档 (${formatShortcut("Mod+S")})`}
            >
              <FloppyDisk size={13} />
              <span>{saving ? "保存中" : "保存"}</span>
            </button>
          ) : (
            <span className="ns-save-status-pill" title="已保存至磁盘">
              <span className="ns-save-dot" />
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="ns-editor-subbar">
      <div className="ns-editor-subbar-left">
        <FileText size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        <span className="ns-editor-path" title={stripDocExtension(relPath)}>
          {breadcrumb}
        </span>
        {isManuscript &&
          (aiManuscriptWritable ? (
            <button
              type="button"
              className="ns-zone-badge is-ai-writable"
              disabled={assistantBusy}
              onClick={() => void handleRevokeAiManuscript()}
              title="已授权创作助手编辑本书正文，点击立即收回只读保护"
            >
              <PencilSimpleLine size={12} weight="duotone" aria-hidden="true" />
              <span className="ns-subbar-label">AI 可改正文</span>
            </button>
          ) : (
            <span className="ns-zone-badge is-safe" title="AI 创作助手禁止直接改写正文目录">
              <ShieldCheck size={12} weight="duotone" />
              <span className="ns-subbar-label">正文保护区</span>
            </span>
          ))}
        <div className="ns-divider-v" />
        <EditorAppearancePopovers bookId={bookId} bookRoot={bookRoot} />
        {localToast && <span className="ns-status-flash">{localToast}</span>}
      </div>

      <div className="ns-editor-subbar-right">
        {/* Group 1: View */}
        <div className="ns-segmented" role="group" aria-label="编辑器视图选项">
          <button
            type="button"
            aria-pressed={firstLineIndent}
            className={`ns-seg-btn ns-icon-btn ${firstLineIndent ? "is-active" : ""}`}
            onClick={onToggleFirstLineIndent}
            title="切换视觉段首空两格（不插入空格污染原稿）"
          >
            <TextIndent size={14} />
          </button>
          <button
            type="button"
            aria-pressed={entityHighlightEnabled}
            className={`ns-seg-btn ns-icon-btn ${entityHighlightEnabled ? "is-active" : ""}`}
            onClick={onToggleEntityHighlight}
            title="切换免双链首现词条自动关联高亮"
          >
            <HighlighterCircle size={14} />
          </button>
          <button
            type="button"
            aria-pressed={typewriterMode}
            className={`ns-seg-btn ns-icon-btn ${typewriterMode ? "is-active" : ""}`}
            onClick={onToggleTypewriterMode}
            title="切换打字机居中滚动"
          >
            <AlignCenterVerticalSimple size={14} />
          </button>
        </div>

        <div className="ns-divider-v" />

        {/* Group 2: AI */}
        <div className="ns-expansion-split-btn">
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-expansion-main-btn"
            onClick={onTriggerExpansion}
            title={`原位括号扩写 (${formatShortcut("Alt+E")} / ${formatShortcut("Alt+Shift+E")})`}
          >
            <Sparkle size={14} weight="duotone" />
            <span className="ns-subbar-label">扩写</span>
          </button>
          <EditorExpansionQuickPopover />
        </div>

        <div className="ns-divider-v" />

        {/* Group 3: Tools */}
        <div className="ns-editor-toolbar-group">
          <button
            type="button"
            className="ns-icon-btn"
            onClick={onCopyPureManuscript}
            title={`一键复制本章纯净正文 (${formatShortcut("Mod+Shift+C")})`}
          >
            <Copy size={14} />
          </button>
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${backlinksOpen ? "is-active" : ""}`}
            onClick={onToggleBacklinks}
            title={`查看双链关联（出链 ${outgoingCount} · 入链 ${backlinksCount}）`}
          >
            <LinkSimple size={13} />
            <span>{totalBidirectionalCount}</span>
          </button>
          {isManuscript && (
            <button
              type="button"
              className={`ns-btn ns-btn-compact ${timeMachineOpen ? "is-active" : ""}`}
              onClick={onToggleTimeMachine}
              title="历史快照（查看/回退过往版本，不等同于保存当前原稿）"
            >
              <ClockCounterClockwise size={13} />
              <span className="ns-subbar-label">历史快照</span>
            </button>
          )}
        </div>

        <div className="ns-divider-v" />

        {/* Group 4: Status */}
        <span className="ns-word-stat">{netWords.toLocaleString("zh-CN")} 字</span>
        {dirty || saving ? (
          <>
            {!saving && (
              <span className="ns-unsaved-badge" title="当前文档尚有未写入磁盘的修改">
                ● 未保存
              </span>
            )}
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={saving}
              onClick={onSave}
              title={`保存当前原稿 (${formatShortcut("Mod+S")})`}
            >
              <FloppyDisk size={13} />
              <span>{saving ? "保存中…" : "保存原稿"}</span>
            </button>
          </>
        ) : (
          <span
            className="ns-save-status-pill"
            title={`当前原稿已同步至磁盘 (${formatShortcut("Mod+S")})`}
          >
            <span className="ns-save-dot" />
            <span className="ns-subbar-label">
              {formatSavedClock(lastSavedAt)
                ? `已保存 ${formatSavedClock(lastSavedAt)}`
                : "已保存"}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
