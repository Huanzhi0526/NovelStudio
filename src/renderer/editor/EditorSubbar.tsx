import {
  AlignCenterVertical,
  BookMarked,
  BookText,
  Code2,
  Copy,
  Eye,
  History,
  Link2,
  Pilcrow,
  Save,
  ShieldCheck,
  Sparkles
} from "lucide-react";
import { stripDocExtension } from "../../shared/doc-templates";
import { formatShortcut } from "../../shared/shortcut-label";

export interface EditorSubbarProps {
  relPath: string;
  isManuscript: boolean;
  localToast: string | null;
  livePreview: boolean;
  firstLineIndent: boolean;
  entityHighlightEnabled: boolean;
  typewriterMode: boolean;
  backlinksCount: number;
  backlinksOpen: boolean;
  timeMachineOpen: boolean;
  netWords: number;
  dirty: boolean;
  saving: boolean;
  lastSavedAt?: string;
  onToggleLivePreview: () => void;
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
  isManuscript,
  localToast,
  livePreview,
  firstLineIndent,
  entityHighlightEnabled,
  typewriterMode,
  backlinksCount,
  backlinksOpen,
  timeMachineOpen,
  netWords,
  dirty,
  saving,
  lastSavedAt,
  onToggleLivePreview,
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

  return (
    <div className="ns-editor-subbar">
      <div className="ns-editor-subbar-left">
        <BookText size={13} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        <span className="ns-editor-path" title={stripDocExtension(relPath)}>
          {breadcrumb}
        </span>
        {isManuscript && (
          <span className="ns-zone-badge is-safe" title="AI 创作助手禁止直接改写正文目录">
            <ShieldCheck size={11} />
            <span className="ns-subbar-label">正文保护区</span>
          </span>
        )}
        {localToast && <span className="ns-status-flash">{localToast}</span>}
      </div>

      <div className="ns-editor-subbar-right">
        {/* Group 1: View */}
        <div className="ns-segmented" role="group" aria-label="编辑器视图选项">
          <button
            type="button"
            aria-pressed={livePreview}
            className={`ns-seg-btn ns-icon-btn ${livePreview ? "is-active" : ""}`}
            onClick={onToggleLivePreview}
            title={
              livePreview
                ? "当前：实时预览模式（点击切为纯源码）"
                : "当前：纯源码模式（点击切为实时预览）"
            }
          >
            {livePreview ? <Eye size={13} /> : <Code2 size={13} />}
          </button>
          <button
            type="button"
            aria-pressed={firstLineIndent}
            className={`ns-seg-btn ns-icon-btn ${firstLineIndent ? "is-active" : ""}`}
            onClick={onToggleFirstLineIndent}
            title="切换视觉段首空两格（不插入空格污染原稿）"
          >
            <Pilcrow size={13} />
          </button>
          <button
            type="button"
            aria-pressed={entityHighlightEnabled}
            className={`ns-seg-btn ns-icon-btn ${entityHighlightEnabled ? "is-active" : ""}`}
            onClick={onToggleEntityHighlight}
            title="切换免双链防吃书设定词条高亮"
          >
            <BookMarked size={13} />
          </button>
          <button
            type="button"
            aria-pressed={typewriterMode}
            className={`ns-seg-btn ns-icon-btn ${typewriterMode ? "is-active" : ""}`}
            onClick={onToggleTypewriterMode}
            title="切换打字机居中滚动"
          >
            <AlignCenterVertical size={13} />
          </button>
        </div>

        <div className="ns-divider-v" />

        {/* Group 2: AI */}
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={onTriggerExpansion}
          title={`原位括号扩写 (${formatShortcut("Alt+E")} / ${formatShortcut("Alt+Shift+E")})`}
        >
          <Sparkles size={13} />
          <span className="ns-subbar-label">扩写</span>
        </button>

        <div className="ns-divider-v" />

        {/* Group 3: Tools */}
        <div className="ns-editor-toolbar-group">
          <button
            type="button"
            className="ns-icon-btn"
            onClick={onCopyPureManuscript}
            title={`一键复制本章纯净正文 (${formatShortcut("Mod+Shift+C")})`}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${backlinksOpen ? "is-active" : ""}`}
            onClick={onToggleBacklinks}
            title="查看引用当前笔记的反向链接"
          >
            <Link2 size={12} />
            <span>{backlinksCount}</span>
          </button>
          {isManuscript && (
            <button
              type="button"
              className={`ns-btn ns-btn-compact ${timeMachineOpen ? "is-active" : ""}`}
              onClick={onToggleTimeMachine}
              title="历史快照（查看/回退过往版本，不等同于保存当前原稿）"
            >
              <History size={12} />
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
              <Save size={12} />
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
