import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowCounterClockwise,
  Books,
  Check,
  DotsThree,
  DownloadSimple,
  FolderOpen,
  Image,
  Trash,
  UploadSimple
} from "@phosphor-icons/react";
import type { BookshelfBookEntry, BookshelfCatalogState } from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";
import { useWorkspaceStore } from "../stores/workspace-store";
import { DEFAULT_COVER_PRESETS, resolveDefaultCoverPreset } from "./default-cover-presets";
import "../styles/bookshelf-kb-v07.css";

export interface BookCoverCardProps {
  entry: BookshelfBookEntry;
  isActiveBook?: boolean;
  onOpen: (entry: BookshelfBookEntry) => void;
  onCatalogUpdated: (catalog: BookshelfCatalogState) => void;
  onExportBook: (entry: BookshelfBookEntry) => void;
  onManageKb?: (entry: BookshelfBookEntry) => void;
  onDeleteBook?: (entry: BookshelfBookEntry) => void;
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
  onExportBook,
  onManageKb,
  onDeleteBook
}: BookCoverCardProps) {
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [savingCover, setSavingCover] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const updateMenuPosition = () => {
    const btn = menuBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 204;
    const estimatedHeight = 264;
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

  const handleOpenCoverPicker = () => {
    setMenuOpen(false);
    setCoverPickerOpen(true);
  };

  const handleSelectPresetCover = async (presetId: string, label: string) => {
    const api = window.novelApi;
    if (!api?.bookshelf || savingCover) return;
    setSavingCover(true);
    const res = await api.bookshelf.setCoverPreset({
      bookRoot: entry.bookRoot,
      presetId
    });
    setSavingCover(false);
    if (!res.ok) {
      flashStatus(`更换封面失败：${res.error}`);
      return;
    }
    onCatalogUpdated(res.data);
    setCoverPickerOpen(false);
    flashStatus(`已将《${entry.title}》封面设为「${label}」`);
  };

  const handlePickAndSetCover = async () => {
    setMenuOpen(false);
    const api = window.novelApi;
    if (!api?.bookshelf || savingCover) return;
    const picked = await api.bookshelf.pickCoverImage();
    if (!picked.ok) {
      flashStatus(`选择封面失败：${picked.error}`);
      return;
    }
    if (picked.data.canceled || !picked.data.path) return;
    setSavingCover(true);
    const res = await api.bookshelf.setCover({
      bookRoot: entry.bookRoot,
      imagePath: picked.data.path
    });
    setSavingCover(false);
    if (!res.ok) {
      flashStatus(`更换封面失败：${res.error}`);
      return;
    }
    onCatalogUpdated(res.data);
    setCoverPickerOpen(false);
    flashStatus(`已更新《${entry.title}》封面`);
  };

  const handleClearCover = async () => {
    setMenuOpen(false);
    const api = window.novelApi;
    if (!api?.bookshelf || savingCover) return;
    setSavingCover(true);
    const res = await api.bookshelf.clearCover({ bookRoot: entry.bookRoot });
    setSavingCover(false);
    if (!res.ok) {
      flashStatus(`恢复封面失败：${res.error}`);
      return;
    }
    onCatalogUpdated(res.data);
    setCoverPickerOpen(false);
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
    void useWorkspaceStore.getState().closeBookTab(entry.bookRoot, { confirmUnsaved: false });
    flashStatus(`已从书架移除《${entry.title}》（本地文件保留未删）`);
  };

  const defaultPreset = resolveDefaultCoverPreset(entry.coverPresetId, entry.coverColorIndex);
  const coverSrc = entry.coverDataUrl || defaultPreset.src;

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
          <img
            src={coverSrc}
            alt={entry.title}
            className="ns-book-cover-img"
            draggable={false}
          />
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
          <span className="ns-book-card-words">
            {formatNetWordCount(entry.wordCount)}
            {isActiveBook && <span className="ns-book-active-inline"> · 写作中</span>}
          </span>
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
              onClick={handleOpenCoverPicker}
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
            {onManageKb && (
              <button
                type="button"
                role="menuitem"
                className="ns-book-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  onManageKb(entry);
                }}
              >
                <Books size={14} />
                <span>挂载知识库…</span>
              </button>
            )}
            {(entry.source === "standalone" || Boolean(onDeleteBook)) && (
              <hr className="ns-book-menu-sep" />
            )}
            {entry.source === "standalone" && (
              <button
                type="button"
                role="menuitem"
                className="ns-book-menu-item"
                title="仅从书架列表移除，不会删除磁盘上的本地文件"
                onClick={() => void handleRemoveFromShelf()}
              >
                <FolderOpen size={14} />
                <span>从书架移除（不删文件）</span>
              </button>
            )}
            {onDeleteBook && (
              <button
                type="button"
                role="menuitem"
                className="ns-book-menu-item is-danger"
                title="将整书文件夹移入系统回收站 / 废纸篓（可找回）"
                onClick={() => {
                  setMenuOpen(false);
                  onDeleteBook(entry);
                }}
              >
                <Trash size={14} />
                <span>删除作品（移入回收站）</span>
              </button>
            )}
          </div>,
          document.body
        )}

      <ModalShell
        open={coverPickerOpen}
        onClose={() => {
          if (!savingCover) setCoverPickerOpen(false);
        }}
        title="更换封面"
        subtitle={`为《${entry.title}》挑选海报封面或上传本地图片`}
        icon={<Image size={16} weight="duotone" style={{ color: "var(--accent-primary)" }} />}
        size="sm"
        footer={
          <div className="ns-cover-picker-footer">
            <div className="ns-cover-picker-footer-left">
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickAndSetCover()}
                disabled={savingCover}
              >
                <UploadSimple size={13} />
                <span>上传本地图片</span>
              </button>
              {entry.coverDataUrl && (
                <button
                  type="button"
                  className="ns-btn ns-btn-compact ns-btn-ghost"
                  onClick={() => void handleClearCover()}
                  disabled={savingCover}
                >
                  <ArrowCounterClockwise size={13} />
                  <span>恢复默认</span>
                </button>
              )}
            </div>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => setCoverPickerOpen(false)}
              disabled={savingCover}
            >
              关闭
            </button>
          </div>
        }
      >
        <div className="ns-cover-preset-grid" role="group" aria-label="内置海报封面列表">
          {DEFAULT_COVER_PRESETS.map((preset) => {
            const isSelected = !entry.coverDataUrl && defaultPreset.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`ns-cover-preset-item ${isSelected ? "is-selected" : ""}`}
                aria-pressed={isSelected}
                title={preset.label}
                disabled={savingCover}
                onClick={() => void handleSelectPresetCover(preset.id, preset.label)}
              >
                <span className="ns-cover-preset-thumb">
                  <img src={preset.src} alt={preset.label} draggable={false} />
                  {isSelected && (
                    <span className="ns-cover-preset-check" aria-hidden="true">
                      <Check size={11} weight="bold" />
                    </span>
                  )}
                </span>
                <span className="ns-cover-preset-label">{preset.label}</span>
              </button>
            );
          })}
        </div>
      </ModalShell>
    </article>
  );
}
