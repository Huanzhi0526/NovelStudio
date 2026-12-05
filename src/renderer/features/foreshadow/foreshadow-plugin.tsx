import { useEffect, useMemo, useState } from "react";
import { EditorView } from "@codemirror/view";
import { BookmarkSimple, BookmarksSimple } from "@phosphor-icons/react";
import { stripInlineColorTags } from "../../../shared/editor-formatting";
import type { BookContextInfo, ForeshadowItem } from "../../../shared/types";
import type { EditorFeaturePlugin } from "../../editor/plugin-types";
import { toBookRelPath } from "../../stores/board-store";
import { sameWorkspacePath } from "../../stores/workspace-state-types";
import { useWorkspaceStore } from "../../stores/workspace-store";
import {
  findForeshadowAnchorOffset,
  findOverlappingForeshadow,
  foreshadowDecorationsExtension,
  setForeshadowItemsEffect
} from "./foreshadow-decoration";
import { ForeshadowPopover, type ForeshadowPopoverState } from "./ForeshadowPopover";
import { useForeshadowStore } from "./foreshadow-store";

export interface UseForeshadowFeatureOptions {
  viewRef: React.MutableRefObject<EditorView | null>;
  relPath: string;
  activeBook: BookContextInfo | null;
  notify: (msg: string) => void;
  editorReady: boolean;
}

export function useForeshadowFeature(options: UseForeshadowFeatureOptions) {
  const { viewRef, relPath, activeBook, notify, editorReady } = options;
  const snapshotMode = useWorkspaceStore((s) => s.snapshot?.mode ?? "single-book");

  const allItems = useForeshadowStore((s) => s.items);
  const storeBookRoot = useForeshadowStore((s) => s.bookRoot);
  const pendingScrollTarget = useForeshadowStore((s) => s.pendingScrollTarget);
  const upsertForeshadow = useForeshadowStore((s) => s.upsertForeshadow);
  const toggleStatus = useForeshadowStore((s) => s.toggleStatus);
  const deleteForeshadow = useForeshadowStore((s) => s.deleteForeshadow);
  const clearScrollTarget = useForeshadowStore((s) => s.clearScrollTarget);

  const [popover, setPopover] = useState<ForeshadowPopoverState | null>(null);

  const bookRelPath = useMemo(() => {
    if (!activeBook) return relPath;
    return toBookRelPath(activeBook, snapshotMode, relPath);
  }, [activeBook, snapshotMode, relPath]);

  const fileItems = useMemo(() => {
    const platform = typeof window !== "undefined" ? window.novelApi?.platform : undefined;
    if (!activeBook || !sameWorkspacePath(storeBookRoot, activeBook.bookRoot, platform)) {
      return [];
    }
    return allItems.filter((item) => item.relPath === bookRelPath);
  }, [activeBook, storeBookRoot, allItems, bookRelPath]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !editorReady) return;
    try {
      view.dispatch({ effects: setForeshadowItemsEffect.of(fileItems) });
    } catch {
      // ignore destroyed view
    }
  }, [fileItems, editorReady, viewRef]);

  useEffect(() => {
    if (!editorReady || !pendingScrollTarget || pendingScrollTarget.workspaceRelPath !== relPath) {
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    const docText = view.state.doc.toString();
    const offset = findForeshadowAnchorOffset(docText, pendingScrollTarget);
    if (offset) {
      view.dispatch({
        selection: { anchor: offset.from, head: offset.to },
        effects: EditorView.scrollIntoView(offset.from, { y: "center" })
      });
      view.focus();
    } else {
      notify("未在当前章节找到该伏笔原文（可能已被改写）。");
    }
    clearScrollTarget();
  }, [editorReady, pendingScrollTarget, relPath, viewRef, clearScrollTarget, notify]);

  useEffect(() => {
    setPopover(null);
  }, [relPath]);

  const plugin: EditorFeaturePlugin = {
    id: "foreshadow",
    cmExtensions: () => foreshadowDecorationsExtension(fileItems),
    selectionToolbarItems: [
      {
        id: "foreshadow:mark",
        label: (ctx) => {
          const hit = findOverlappingForeshadow(
            ctx.view.state.doc.toString(),
            fileItems,
            ctx.from,
            ctx.to
          );
          return hit ? "查看伏笔" : "标记伏笔";
        },
        icon: <BookmarkSimple size={12} />,
        placement: "actions",
        title: "在旁路台账记录伏笔，零污染正文原稿",
        isVisible: (ctx) =>
          Boolean(activeBook) && ctx.cleanSelectedText.trim().length > 0 && ctx.bookRelPath.toLowerCase().endsWith(".md"),
        onSelect: (ctx) => {
          const docText = ctx.view.state.doc.toString();
          const hit = findOverlappingForeshadow(docText, fileItems, ctx.from, ctx.to);
          const cleanAnchor = stripInlineColorTags(ctx.selectedText).trim();
          if (!cleanAnchor) {
            notify("请先选中有效的正文片段");
            return;
          }
          const rawBefore = stripInlineColorTags(docText.slice(Math.max(0, ctx.from - 60), ctx.from));
          const rawAfter = stripInlineColorTags(docText.slice(ctx.to, Math.min(docText.length, ctx.to + 60)));
          ctx.closeFloatingBar();
          setPopover({
            open: true,
            existingItem: hit ?? undefined,
            anchorText: hit?.anchorText ?? cleanAnchor,
            contextBefore: hit?.contextBefore ?? rawBefore.slice(-24),
            contextAfter: hit?.contextAfter ?? rawAfter.slice(0, 24),
            anchorRect: ctx.anchorRect
          });
        }
      }
    ],
    overlaySlot: (
      <ForeshadowPopover
        state={popover}
        onClose={() => setPopover(null)}
        onSave={async (note) => {
          if (!activeBook || !popover) return;
          const saved = await upsertForeshadow(activeBook.id, activeBook.bookRoot, {
            id: popover.existingItem?.id,
            relPath: popover.existingItem?.relPath ?? bookRelPath,
            anchorText: popover.anchorText,
            contextBefore: popover.contextBefore,
            contextAfter: popover.contextAfter,
            note,
            status: popover.existingItem?.status ?? "open",
            resolvedRelPath: popover.existingItem?.resolvedRelPath
          });
          setPopover(null);
          if (saved) {
            notify(popover.existingItem ? "已更新伏笔备注" : "已标记伏笔");
          }
        }}
        onToggleStatus={async (item: ForeshadowItem) => {
          if (!activeBook) return;
          const nextStatus = item.status === "open" ? "resolved" : "open";
          const updated = await toggleStatus(
            activeBook.id,
            activeBook.bookRoot,
            item.id,
            nextStatus,
            nextStatus === "resolved" ? bookRelPath : undefined
          );
          setPopover(null);
          if (updated) {
            notify(nextStatus === "resolved" ? "已标为已回收" : "已重新开启伏笔");
          }
        }}
        onDelete={async (item: ForeshadowItem) => {
          if (!activeBook) return;
          const ok = await deleteForeshadow(activeBook.id, activeBook.bookRoot, item.id);
          setPopover(null);
          if (ok) {
            notify("已删除伏笔标记");
          }
        }}
      />
    )
  };

  return {
    plugin,
    bookRelPath,
    BookmarkPlusIcon: BookmarksSimple
  };
}
