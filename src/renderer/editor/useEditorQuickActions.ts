import { useCallback, type MutableRefObject } from "react";
import type { EditorView } from "@codemirror/view";
import type { BookContextInfo, WorkspaceSnapshot } from "../../shared/types";
import { useCardStore } from "../stores/card-store";
import { flattenWorkspaceFiles } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface UseEditorQuickActionsOptions {
  viewRef: MutableRefObject<EditorView | null>;
  ownerBook: BookContextInfo | null;
  snapshot: WorkspaceSnapshot | null;
  bookRelPath: string;
  notify: (msg: string) => void;
}

export function useEditorQuickActions({
  viewRef,
  ownerBook,
  snapshot,
  bookRelPath,
  notify
}: UseEditorQuickActionsOptions) {
  const handleSearchSelection = useCallback((cleanSelected: string) => {
    const q = cleanSelected.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!q) return;
    const ws = useWorkspaceStore.getState();
    ws.setSearchQuery(q);
    ws.setSidebarTab("search");
    void ws.runSearch(q);
  }, []);

  const handleCreateCardFromSelection = useCallback(
    async (cleanSelected: string, fromOffset: number) => {
      if (!ownerBook) {
        notify("请先打开一部作品后再创建卡片");
        return;
      }
      const flat = cleanSelected.replace(/\s+/g, " ").trim();
      const title = flat.length > 18 ? `${flat.slice(0, 18)}…` : flat || "选段摘录";
      const createdAtLine = viewRef.current
        ? viewRef.current.state.doc.lineAt(
            Math.max(0, Math.min(fromOffset, viewRef.current.state.doc.length))
          ).number
        : undefined;
      const result = await useCardStore.getState().upsertCardForBook(
        ownerBook.id,
        ownerBook.bookRoot,
        {
          title,
          content: cleanSelected.trim(),
          origin: {
            kind: "doc-excerpt",
            relPath: bookRelPath,
            anchorSnippet: cleanSelected.trim().slice(0, 64),
            ...(createdAtLine !== undefined ? { createdAtLine } : {})
          }
        }
      );
      if (!result.ok) {
        notify(`创建卡片失败：${result.error}`);
        return;
      }
      notify(`已创建卡片「${result.card.title}」`);
    },
    [ownerBook, bookRelPath, notify, viewRef]
  );

  const handleQuickCreateEntity = useCallback(
    async (kind: "character" | "setting", rawName: string) => {
      const cleanedName = rawName
        .replace(/[\r\n]+/g, " ")
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
        .replace(/^\.+/, "")
        .trim()
        .slice(0, 24)
        .trim();
      if (!cleanedName) {
        notify("所选文本无法作为有效文档名称");
        return;
      }
      const ws = useWorkspaceStore.getState();
      const folder = kind === "character" ? "人物" : "设定";
      const targetRelPath =
        snapshot?.mode === "vault" && ownerBook
          ? `${ownerBook.id}/${folder}/${cleanedName}.md`
          : `${folder}/${cleanedName}.md`;

      const exists = snapshot
        ? flattenWorkspaceFiles(snapshot.tree).some((f) => f.relPath === targetRelPath)
        : false;
      if (!exists) {
        const template =
          kind === "character"
            ? `# ${cleanedName}\n\n## 基础信息\n- 身份：\n- 性格：\n- 目标：\n\n## 人物弧光\n\n`
            : `# ${cleanedName}\n\n## 核心设定\n\n## 规则与限制\n\n`;
        const ok = await ws.createFile(targetRelPath, template);
        if (!ok) return;
      }
      ws.openEntityDocModal(targetRelPath);
      notify(
        exists
          ? `已打开${kind === "character" ? "人物" : "设定"}「${cleanedName}」`
          : `已新建${kind === "character" ? "人物" : "设定"}「${cleanedName}」`
      );
    },
    [notify, ownerBook, snapshot]
  );

  return {
    handleSearchSelection,
    handleCreateCardFromSelection,
    handleQuickCreateEntity
  };
}
