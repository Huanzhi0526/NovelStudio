import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowCounterClockwise,
  DotsThree,
  DownloadSimple,
  FolderOpen,
  Image,
  Trash
} from "@phosphor-icons/react";
import type { BookshelfBookEntry, BookshelfCatalogState } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface BookCoverCardProps {
  entry: BookshelfBookEntry;
  isActiveBook?: boolean;
  onOpen: (entry: BookshelfBookEntry) => void;
  onCatalogUpdated: (catalog: BookshelfCatalogState) => void;
  onExportBook: (entry: BookshelfBookEntry) => void;
}

function formatNetWordCount(wordCount: number): string {
  if (wordCount >= 10000) {
    return `${(wordCount / 10000).toFixed(1)} 万字`;
  }
  return `${wordCount.toLocaleString("zh-CN")} 字`;
}

export function BookCoverCard({
  entry,
  isActiveBook = false,
  onOpen,
  onCatalogUpdated,
  onExportBook
}: BookCoverCardProps) {
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const updateMenuPosition = () => {
    const btn = menuBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 164;
    const estimatedHeight = 196;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const top =
      spaceBelow < estimatedHeight && rect.top > estimatedHeight
        ? Math.max(8, rect.top - estimatedHeight - 4)
        : rect.bottom + 4;
    setMenuPos({ top, left });
  };

  useLayoutEffect(() => {
    if (menuOpen) updateMenuPosition();
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !menuBtnRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
        requestAnimationFrame(() => menuBtnRef.current?.focus());
      }
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updateMenuPosition);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updateMenuPosition);
    };
  }, [menuOpen]);

  const handleToggleMenu = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setMenuOpen((v) => !v);
  };

  const handlePickAndSetCover = async () => {
    setMenuOpen(false);
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const picked = await api.bookshelf.pickCoverImage();
    if (!picked.ok) {
      flashStatus(`选择封面失败：${picked.error}`);
      return;
    }
    if (picked.data.canceled || !picked.data.path) return;
    const res = await api.bookshelf.setCover({
      bookRoot: entry.bookRoot,
      imagePath: picked.data.path
    });
    if (!res.ok) {
      flashStatus(`更换封面失败：${res.error}`);
      return;
    }
    onCatalogUpdated(res.data);
    flashStatus(`已更新《${entry.title}》封面`);
  };

  const handleClearCover = async () => {
    setMenuOpen(false);
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.clearCover({ bookRoot: entry.bookRoot });
    if (!res.ok) {
      flashStatus(`恢复封面失败：${res.error}`);
      return;
    }
    onCatalogUpdated(res.data);
    flashStatus(`已恢复《${entry.title}》默认封面`);
  };

  const handleRevealFolder = async () => {
    setMenuOpen(false);
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.revealFolder({ bookRoot: entry.bookRoot });
    if (!res.ok) {
      flashStatus(`打开文件夹失败：${res.error}`);
    }
  };

  const handleRemoveFromShelf = async () => {
    setMenuOpen(false);
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.removeFromShelf({ bookRoot: entry.bookRoot });
    if (!res.ok) {
      flashStatus(`移除失败：${res.error}`);
      return;
    }
    onCatalogUpdated(res.data);
    flashStatus(`已从书架移除《${entry.title}》（本地文件保留未删）`);
  };

  const coverIndex = ((entry.coverColorIndex % 6) + 6) % 6;

  return (
    <article className={`ns-book-card ${isActiveBook ? "is-active-book" : ""}`}>
      <button
        type="button"
        className="ns-book-cover-btn"
        onClick={() => onOpen(entry)}
        title={`打开《${entry.title}》`}
      >
        <div className="ns-book-cover-frame">
          <span className="ns-book-cover-spine" aria-hidden="true" />
          {entry.coverDataUrl ? (
            <img
              src={entry.coverDataUrl}
              alt={entry.title}
              className="ns-book-cover-img"
              draggable={false}
            />
          ) : (
            <div className={`ns-book-cover-art is-cover-${coverIndex}`}>
              <div className="ns-book-cover-band" aria-hidden="true" />
              <div className="ns-book-cover-title-art">{entry.title}</div>
              <div className="ns-book-cover-subtitle-art">
                {entry.chapterCount > 0 ? `${entry.chapterCount} 章` : "新作品"}
              </div>
            </div>
          )}
          {isActiveBook && <span className="ns-book-active-badge">写作中</span>}
        </div>
      </button>

      <div className="ns-book-card-info">
        <button
          type="button"
          className="ns-book-card-title-btn"
          onClick={() => onOpen(entry)}
          title={entry.title}
        >
          <span className="ns-book-card-title">{entry.title}</span>
        </button>

        <div className="ns-book-card-meta-row">
          <span className="ns-book-card-words">{formatNetWordCount(entry.wordCount)}</span>
          <button
            ref={menuBtnRef}
            type="button"
            className={`ns-icon-btn ns-book-menu-btn ${menuOpen ? "is-active" : ""}`}
            aria-label={`《${entry.title}》更多操作`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={handleToggleMenu}
          >
            <DotsThree size={16} weight="bold" />
          </button>
        </div>
      </div>

      {menuOpen &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`《${entry.title}》操作菜单`}
            className="ns-book-context-popover"
            style={{ top: menuPos.top, left: menuPos.left }}
          >
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item"
              onClick={() => void handlePickAndSetCover()}
            >
              <Image size={14} />
              <span>更换封面</span>
            </button>
            {entry.coverDataUrl && (
              <button
                type="button"
                role="menuitem"
                className="ns-book-menu-item"
                onClick={() => void handleClearCover()}
              >
                <ArrowCounterClockwise size={14} />
                <span>恢复默认封面</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item"
              onClick={() => {
                setMenuOpen(false);
                onExportBook(entry);
              }}
            >
              <DownloadSimple size={14} />
              <span>导出全书</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item"
              onClick={() => void handleRevealFolder()}
            >
              <FolderOpen size={14} />
              <span>打开所在文件夹</span>
            </button>
            {entry.source === "standalone" && (
              <>
                <hr className="ns-book-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="ns-book-menu-item is-danger"
                  title="仅从书架列表移除，不会删除磁盘上的本地文件"
                  onClick={() => void handleRemoveFromShelf()}
                >
                  <Trash size={14} />
                  <span>从书架移除</span>
                </button>
              </>
            )}
          </div>,
          document.body
        )}
    </article>
  );
}
