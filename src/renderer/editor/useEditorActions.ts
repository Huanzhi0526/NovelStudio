import { useCallback, useEffect } from "react";
import type { EditorView } from "@codemirror/view";
import { cleanMarkdownForPureCopy, countNovelNetWords } from "../../shared/markdown-clean";
import type { ExpansionTriggerSyntax } from "../../shared/types";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { registerActiveEditorHandlers } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { copyTextToClipboard } from "./cm6-setup";

export function useEditorActions(options: {
  viewRef: React.MutableRefObject<EditorView | null>;
  relPath: string;
  activeRelPath: string | null;
  isStandalone: boolean;
  bufferContent: string;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  notify: (msg: string) => void;
  onSaveRef: React.MutableRefObject<() => Promise<boolean>>;
  onTriggerExpansion: (forceModal: boolean) => Promise<void> | void;
  onJumpToNextExpansion: () => void;
}) {
  const {
    viewRef,
    relPath,
    activeRelPath,
    isStandalone,
    bufferContent,
    expansionSyntax,
    expansionPrefix,
    notify,
    onSaveRef,
    onTriggerExpansion,
    onJumpToNextExpansion
  } = options;

  const addAttachment = useAssistantDraftStore((s) => s.addAttachment);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);

  const copyPureManuscript = useCallback(async () => {
    const docText = viewRef.current?.state.doc.toString() ?? bufferContent;
    const pure = cleanMarkdownForPureCopy(docText, {
      syntax: expansionSyntax,
      prefix: expansionPrefix
    });
    if (!pure) {
      notify("当前文档清洗后为空，未复制。");
      return;
    }
    const ok = await copyTextToClipboard(pure);
    notify(
      ok
        ? `已复制纯净正文（${countNovelNetWords(pure).toLocaleString("zh-CN")} 字）`
        : "写入剪贴板失败，请检查系统剪贴板权限。"
    );
  }, [bufferContent, expansionPrefix, expansionSyntax, notify, viewRef]);

  const sendSelectionToAssistant = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    const from = sel.empty ? line.from : sel.from;
    const to = sel.empty ? line.to : sel.to;
    const text = view.state.sliceDoc(from, to).trim();
    if (!text) {
      notify("请先选中正文内容或将光标置于非空行再按 Alt+L。");
      return;
    }
    const startLine = view.state.doc.lineAt(from).number;
    const endLine = view.state.doc.lineAt(Math.max(from, to - (to > from ? 1 : 0))).number;
    addAttachment({ relPath, startLine, endLine, text });
    if (!isStandalone && !rightSidebarOpen) toggleRightSidebar();
    notify(`已投递 L${startLine}${endLine > startLine ? `-L${endLine}` : ""} 选区到右侧助手`);
  }, [addAttachment, isStandalone, notify, relPath, rightSidebarOpen, toggleRightSidebar, viewRef]);

  useEffect(() => {
    if (isStandalone || activeRelPath !== relPath) return;
    registerActiveEditorHandlers({
      jumpToNextExpansion: onJumpToNextExpansion,
      copyPureManuscript
    });
    return () => registerActiveEditorHandlers(null);
  }, [activeRelPath, copyPureManuscript, isStandalone, onJumpToNextExpansion, relPath]);

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    const lower = event.key.toLowerCase();
    if (mod && !event.shiftKey && lower === "s") {
      event.preventDefault();
      void onSaveRef.current();
    } else if (mod && event.shiftKey && lower === "c") {
      event.preventDefault();
      void copyPureManuscript();
    } else if (event.altKey && !mod && lower === "e") {
      event.preventDefault();
      event.stopPropagation();
      void onTriggerExpansion(event.shiftKey);
    } else if (event.altKey && !mod && !event.shiftKey && lower === "l") {
      event.preventDefault();
      event.stopPropagation();
      sendSelectionToAssistant();
    } else if (event.key === "F2" && !mod && !event.altKey) {
      event.preventDefault();
      onJumpToNextExpansion();
    }
  };

  return { copyPureManuscript, handleContainerKeyDown };
}
