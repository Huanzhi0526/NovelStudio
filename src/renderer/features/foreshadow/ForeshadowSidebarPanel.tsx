import { useMemo, useState } from "react";
import { BookmarkSimple, CheckCircle, ArrowCounterClockwise, Trash } from "@phosphor-icons/react";
import { stripDocExtension } from "../../../shared/doc-templates";
import type { ForeshadowItem, ForeshadowStatus } from "../../../shared/types";
import { openWorkspaceTab } from "../../layout/dockview-bridge";
import { toBookRelPath, toWorkspaceRelPath } from "../../stores/board-store";
import { useWorkspaceStore } from "../../stores/workspace-store";
import { useForeshadowStore } from "./foreshadow-store";

function formatChapterName(bookRelPath: string): string {
  const base = bookRelPath.split("/").pop() ?? bookRelPath;
  return stripDocExtension(base);
}

export function ForeshadowSidebarPanel() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const items = useForeshadowStore((s) => s.items);
  const loading = useForeshadowStore((s) => s.loading);
  const toggleStatus = useForeshadowStore((s) => s.toggleStatus);
  const deleteForeshadow = useForeshadowStore((s) => s.deleteForeshadow);
  const requestScrollTarget = useForeshadowStore((s) => s.requestScrollTarget);

  const [filterStatus, setFilterStatus] = useState<ForeshadowStatus>("open");

  const activeBook = useMemo(
    () => snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null,
    [snapshot, activeBookId]
  );

  const { openItems, resolvedItems } = useMemo(() => {
    const open: ForeshadowItem[] = [];
    const resolved: ForeshadowItem[] = [];
    for (const item of items) {
      if (item.status === "resolved") resolved.push(item);
      else open.push(item);
    }
    return { openItems: open, resolvedItems: resolved };
  }, [items]);

  const visibleItems = filterStatus === "open" ? openItems : resolvedItems;

  if (!snapshot || !activeBook) {
    return (
      <div className="ns-sidebar-empty">
        打开作品后，可在此查看待回收与已回收的伏笔线索。
      </div>
    );
  }

  const handleJump = async (item: ForeshadowItem) => {
    const wsRelPath = toWorkspaceRelPath(activeBook, snapshot.mode, item.relPath);
    if (!wsRelPath) return;
    requestScrollTarget({
      workspaceRelPath: wsRelPath,
      id: item.id,
      anchorText: item.anchorText,
      contextBefore: item.contextBefore,
      contextAfter: item.contextAfter
    });
    await openWorkspaceTab(wsRelPath);
  };

  const handleToggle = async (item: ForeshadowItem) => {
    const nextStatus: ForeshadowStatus = item.status === "open" ? "resolved" : "open";
    const activeBookRel =
      nextStatus === "resolved" && activeRelPath
        ? toBookRelPath(activeBook, snapshot.mode, activeRelPath)
        : undefined;
    const validResolvedRel =
      activeBookRel && activeBookRel.toLowerCase().endsWith(".md") ? activeBookRel : undefined;
    const updated = await toggleStatus(
      activeBook.id,
      activeBook.bookRoot,
      item.id,
      nextStatus,
      validResolvedRel
    );
    if (updated) {
      flashStatus(nextStatus === "resolved" ? "已标为已回收伏笔" : "已重新开启伏笔");
    }
  };

  const handleDelete = async (item: ForeshadowItem) => {
    const ok = await deleteForeshadow(activeBook.id, activeBook.bookRoot, item.id);
    if (ok) {
      flashStatus("已删除伏笔标记");
    }
  };

  return (
    <div className="ns-foreshadow-panel">
      <div className="ns-foreshadow-filter-bar">
        <div className="ns-segmented ns-foreshadow-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={filterStatus === "open"}
            className={`ns-seg-btn ${filterStatus === "open" ? "is-active" : ""}`}
            onClick={() => setFilterStatus("open")}
          >
            待回收 ({openItems.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterStatus === "resolved"}
            className={`ns-seg-btn ${filterStatus === "resolved" ? "is-active" : ""}`}
            onClick={() => setFilterStatus("resolved")}
          >
            已回收 ({resolvedItems.length})
          </button>
        </div>
      </div>

      <div className="ns-foreshadow-list">
        {loading && items.length === 0 ? (
          <div className="ns-sidebar-empty">正在加载伏笔…</div>
        ) : visibleItems.length === 0 ? (
          <div className="ns-sidebar-empty">
            {filterStatus === "open"
              ? "暂无待回收伏笔。在正文中选中句子即可点击「标记伏笔」。"
              : "暂无已回收伏笔。"}
          </div>
        ) : (
          visibleItems.map((item) => {
            const chapterTitle = formatChapterName(item.relPath);
            return (
              <div key={item.id} className="ns-foreshadow-card">
                <button
                  type="button"
                  className="ns-foreshadow-card-body"
                  onClick={() => void handleJump(item)}
                  title={`跳转到「${chapterTitle}」`}
                >
                  <div className="ns-foreshadow-card-head">
                    <BookmarkSimple size={12} className="ns-foreshadow-card-icon" />
                    <span className="ns-foreshadow-chapter">{chapterTitle}</span>
                  </div>
                  <div className="ns-foreshadow-anchor-text">“{item.anchorText}”</div>
                  {item.note && <div className="ns-foreshadow-note">{item.note}</div>}
                  {item.status === "resolved" && item.resolvedRelPath && (
                    <div className="ns-foreshadow-resolved-tag">
                      回收于：{formatChapterName(item.resolvedRelPath)}
                    </div>
                  )}
                </button>
                <div className="ns-foreshadow-card-actions">
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() => void handleToggle(item)}
                    title={item.status === "open" ? "标为已回收" : "重新开启"}
                  >
                    {item.status === "open" ? <CheckCircle size={12} /> : <ArrowCounterClockwise size={12} />}
                    <span>{item.status === "open" ? "已回收" : "重开"}</span>
                  </button>
                  <button
                    type="button"
                    className="ns-icon-btn"
                    onClick={() => void handleDelete(item)}
                    title="删除伏笔"
                    aria-label="删除伏笔"
                  >
                    <Trash size={12} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
