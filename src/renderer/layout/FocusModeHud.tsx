import { ArrowsInSimple } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { formatShortcut } from "../../shared/shortcut-label";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type { BookContextInfo } from "../../shared/types";
import { normalizeBookCacheKey, useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface FocusModeHudProps {
  activeBook: BookContextInfo | null;
}

export function FocusModeHud({ activeBook }: FocusModeHudProps) {
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const activeContent = useWorkspaceStore((s) =>
    s.activeRelPath ? s.openFiles[s.activeRelPath]?.content ?? "" : ""
  );

  const bookCacheKey = activeBook
    ? normalizeBookCacheKey(activeBook.id, activeBook.bookRoot)
    : null;
  const activeBookStats = useEditorPrefsStore((s) =>
    bookCacheKey ? s.writingStatsById[bookCacheKey] : undefined
  );
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);

  const [focusEnterToast, setFocusEnterToast] = useState(true);

  useEffect(() => {
    setFocusEnterToast(true);
    const timer = setTimeout(() => setFocusEnterToast(false), 2800);
    return () => clearTimeout(timer);
  }, []);

  const activeWords = activeRelPath
    ? countNovelNetWords(activeContent, { syntax: expansionSyntax, prefix: expansionPrefix })
    : 0;
  const focusShortcutHint = `${formatShortcut("F11")} / ${formatShortcut("Mod+Shift+Enter")}`;

  return (
    <>
      {focusEnterToast && (
        <div className="ns-focus-enter-toast" role="status">
          专注模式 · 按 Esc 或 {formatShortcut("F11")} 退出
        </div>
      )}
      <button
        type="button"
        className="ns-exit-focus-pill"
        onClick={toggleFocusMode}
        title={`退出专注模式 (${focusShortcutHint})`}
      >
        <ArrowsInSimple size={14} />
        <span>退出专注模式</span>
      </button>
      {(activeRelPath || activeBookStats) && (
        <div className="ns-focus-wordcount" aria-live="polite">
          {activeRelPath && <span>本章 {activeWords.toLocaleString("zh-CN")} 字</span>}
          {activeRelPath && activeBookStats && <span> · </span>}
          {activeBookStats && (
            <span>
              今日 +{activeBookStats.todayDelta.toLocaleString("zh-CN")} /{" "}
              {activeBookStats.dailyWordGoal.toLocaleString("zh-CN")}
            </span>
          )}
        </div>
      )}
    </>
  );
}
