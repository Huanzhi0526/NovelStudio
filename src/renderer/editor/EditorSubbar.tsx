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
  return (
    <div className="ns-editor-subbar">
      <div className="ns-editor-subbar-left">
        <BookText size={13} style={{ color: "var(--text-muted)" }} />
        <span className="ns-editor-path" title={relPath}>
          {relPath}
        </span>
        {isManuscript && (
          <span className="ns-zone-badge is-safe" title="AI 创作助手禁止直接改写正文目录">
            <ShieldCheck size={11} />
            <span>正文保护区</span>
          </span>
        )}
        {localToast && <span className="ns-status-flash">{localToast}</span>}
      </div>

      <div className="ns-editor-subbar-right">
        <div className="ns-editor-toolbar-group">
          <button
            type="button"
            className={`ns-icon-btn ${livePreview ? "is-active" : ""}`}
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
            className={`ns-icon-btn ${firstLineIndent ? "is-active" : ""}`}
            onClick={onToggleFirstLineIndent}
            title="切换视觉段首空两格（不插入空格污染原稿）"
          >
            <Pilcrow size={13} />
          </button>
          <button
            type="button"
            className={`ns-icon-btn ${entityHighlightEnabled ? "is-active" : ""}`}
            onClick={onToggleEntityHighlight}
            title="切换免双链防吃书设定词条高亮"
          >
            <BookMarked size={13} />
          </button>
          <button
            type="button"
            className={`ns-icon-btn ${typewriterMode ? "is-active" : ""}`}
            onClick={onToggleTypewriterMode}
            title="切换打字机居中滚动"
          >
            <AlignCenterVertical size={13} />
          </button>
          <button
            type="button"
            className="ns-icon-btn"
            onClick={onTriggerExpansion}
            title="原位括号扩写 (Alt+E / Alt+Shift+E)"
          >
            <Sparkles size={13} />
          </button>
          <button
            type="button"
            className="ns-icon-btn"
            onClick={onCopyPureManuscript}
            title="一键复制本章纯净正文 (Ctrl+Shift+C)"
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${backlinksOpen ? "ns-btn-primary" : ""}`}
            onClick={onToggleBacklinks}
            title="查看引用当前笔记的反向链接"
          >
            <Link2 size={12} />
            <span>{backlinksCount}</span>
          </button>
          {isManuscript && (
            <button
              type="button"
              className={`ns-btn ns-btn-compact ${timeMachineOpen ? "ns-btn-primary" : ""}`}
              onClick={onToggleTimeMachine}
              title="打开本章时光机（历史快照与字符级 Diff 恢复）"
            >
              <History size={12} />
              <span>时光机</span>
            </button>
          )}
        </div>

        <span className="ns-word-stat">净字数 {netWords.toLocaleString("zh-CN")}</span>
        <button
          type="button"
          className={`ns-btn ns-btn-compact ${dirty ? "ns-btn-primary" : ""}`}
          disabled={!dirty || saving}
          onClick={onSave}
          title="保存当前文件 (Ctrl+S)"
        >
          <Save size={12} />
          <span>{saving ? "保存中…" : dirty ? "保存" : "已保存"}</span>
        </button>
      </div>
    </div>
  );
}
