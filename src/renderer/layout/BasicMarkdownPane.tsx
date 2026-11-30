import { useMemo, type KeyboardEvent } from "react";
import { AlertCircle, BookText, Save, ShieldCheck } from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import { formatShortcut } from "../../shared/shortcut-label";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface BasicMarkdownPaneProps {
  relPath: string;
}

function isManuscriptRelPath(relPath: string): boolean {
  const parts = relPath.split("/");
  return parts[0] === MANUSCRIPT_DIR_NAME || parts[1] === MANUSCRIPT_DIR_NAME;
}

/**
 * Clean Milestone 1 Markdown / Canvas source editor pane.
 * Designed with a minimal { relPath } boundary so Milestone 2 can drop in
 * the CodeMirror 6 Live Preview + Alt+E engine without altering Dockview wiring.
 */
export function BasicMarkdownPane({ relPath }: BasicMarkdownPaneProps) {
  const buffer = useWorkspaceStore((s) => s.openFiles[relPath]);
  const updateFileContent = useWorkspaceStore((s) => s.updateFileContent);
  const saveFile = useWorkspaceStore((s) => s.saveFile);

  const isCanvas = relPath.toLowerCase().endsWith(".canvas");
  const isManuscript = isManuscriptRelPath(relPath);

  const netWords = useMemo(() => {
    if (!buffer || isCanvas) return 0;
    return countNovelNetWords(buffer.content);
  }, [buffer, isCanvas]);

  if (!buffer || buffer.loading) {
    return (
      <div className="ns-editor-empty">
        <span>正在读取 {relPath}…</span>
      </div>
    );
  }

  if (buffer.error) {
    return (
      <div className="ns-editor-empty is-error">
        <AlertCircle size={18} />
        <span>无法打开文件：{buffer.error}</span>
      </div>
    );
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void saveFile(relPath);
    }
  };

  return (
    <div className="ns-editor-pane">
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
          {isCanvas && <span className="ns-zone-badge">JSON Canvas 源码</span>}
        </div>

        <div className="ns-editor-subbar-right">
          {!isCanvas && (
            <span className="ns-word-stat">净字数 {netWords.toLocaleString("zh-CN")}</span>
          )}
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${buffer.dirty ? "ns-btn-primary" : ""}`}
            disabled={!buffer.dirty || buffer.saving}
            onClick={() => void saveFile(relPath)}
            title={`保存当前文件 (${formatShortcut("Mod+S")})`}
          >
            <Save size={12} />
            <span>{buffer.saving ? "保存中…" : buffer.dirty ? "保存" : "已保存"}</span>
          </button>
        </div>
      </div>

      <div className="ns-editor-scroll">
        <textarea
          aria-label={`编辑 ${buffer.name}`}
          className={`ns-basic-textarea ${isCanvas ? "is-mono" : "is-prose"}`}
          value={buffer.content}
          onChange={(e) => updateFileContent(relPath, e.target.value)}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          placeholder={isCanvas ? "JSON Canvas 数据…" : "开始创作你的故事…"}
        />
      </div>
    </div>
  );
}
