import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Command, FileText, SquaresFour } from "@phosphor-icons/react";
import { stripDocExtension } from "../../shared/doc-templates";
import { useAssistantStore } from "../stores/assistant-store";
import {
  getActiveEditorHandlers,
  useEditorPrefsStore
} from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { flattenWorkspaceFiles, useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";
import { buildPaletteActions, fuzzyScore, type PaletteItem } from "./palette-actions";

export function CommandPalette() {
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const pickAndOpenFolder = useWorkspaceStore((s) => s.pickAndOpenFolder);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const toggleLeftSidebar = useWorkspaceStore((s) => s.toggleLeftSidebar);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
  const createBook = useWorkspaceStore((s) => s.createBook);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const setExportModalOpen = useWorkspaceStore((s) => s.setExportModalOpen);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);

  const toggleLivePreview = useEditorPrefsStore((s) => s.toggleLivePreview);
  const toggleFirstLineIndent = useEditorPrefsStore((s) => s.toggleFirstLineIndent);
  const toggleEntityHighlight = useEditorPrefsStore((s) => s.toggleEntityHighlight);
  const toggleTypewriterMode = useEditorPrefsStore((s) => s.toggleTypewriterMode);
  const lastLostDraft = useEditorPrefsStore((s) => s.lastLostDraft);
  const openSettingsModal = useSettingsStore((s) => s.openModal);
  const newAssistantThread = useAssistantStore((s) => s.newThread);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocusRef.current = previouslyFocused;

    setQuery("");
    setSelectedIdx(0);
    if (!dialog.open) {
      dialog.showModal();
    }
    const rafId = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    return () => {
      cancelAnimationFrame(rafId);
      if (dialog.open) {
        dialog.close();
      }
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus());
      }
    };
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const actions = buildPaletteActions({
      snapshot,
      activeBookId,
      lastLostDraft,
      rightSidebarOpen,
      pickAndOpenFolder,
      setPromptDialog,
      createBook,
      setSidebarTab,
      toggleBottomDrawer,
      flashStatus,
      toggleLivePreview,
      toggleFirstLineIndent,
      toggleEntityHighlight,
      toggleTypewriterMode,
      toggleFocusMode,
      toggleLeftSidebar,
      toggleRightSidebar,
      openSettingsModal,
      setExportModalOpen,
      newAssistantThread,
      setTheme,
      getEditorHandlers: getActiveEditorHandlers
    });

    const files: PaletteItem[] = snapshot
      ? flattenWorkspaceFiles(snapshot.tree).map((file) => ({
          id: `file:${file.relPath}`,
          kind: "file",
          title: stripDocExtension(file.name),
          subtitle: stripDocExtension(file.relPath),
          icon: file.extension === ".canvas" ? SquaresFour : FileText,
          run: () => openWorkspaceTab(file.relPath)
        }))
      : [];

    return [...files, ...actions];
  }, [
    snapshot,
    activeBookId,
    lastLostDraft,
    rightSidebarOpen,
    pickAndOpenFolder,
    setPromptDialog,
    createBook,
    setSidebarTab,
    toggleBottomDrawer,
    flashStatus,
    toggleLivePreview,
    toggleFirstLineIndent,
    toggleEntityHighlight,
    toggleTypewriterMode,
    toggleFocusMode,
    toggleLeftSidebar,
    toggleRightSidebar,
    openSettingsModal,
    setExportModalOpen,
    newAssistantThread,
    setTheme
  ]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return allItems.slice(0, 40);
    return allItems
      .map((item) => ({
        item,
        score: Math.max(fuzzyScore(item.title, q), fuzzyScore(item.subtitle, q) - 10)
      }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map((x) => x.item);
  }, [allItems, query]);

  useEffect(() => {
    setSelectedIdx((idx) => (filtered.length === 0 ? 0 : Math.min(idx, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIdx, filtered.length]);

  if (!open) return null;

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    setCommandPaletteOpen(false);
    void item.run();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) setSelectedIdx((i) => (i + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) setSelectedIdx((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeItem(filtered[selectedIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setCommandPaletteOpen(false);
    }
  };

  const activeItem = filtered[selectedIdx];
  const activeOptionId = activeItem ? `ns-palette-opt-${activeItem.id}` : undefined;

  return (
    <dialog
      ref={dialogRef}
      className="ns-palette-dialog"
      aria-label="全局命令与文件跳转"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setCommandPaletteOpen(false);
      }}
      onMouseDown={(e) => {
        if (e.target === dialogRef.current) setCommandPaletteOpen(false);
      }}
    >
      <div className="ns-palette-card">
        <div className="ns-palette-input-row">
          <Command size={15} style={{ color: "var(--accent-primary)" }} />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="ns-palette-listbox"
            aria-activedescendant={activeOptionId}
            className="ns-palette-input"
            placeholder="输入文件名、路径或指令名称（↑/↓ 选择，Enter 打开）…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={handleKeyDown}
          />
          <kbd className="ns-kbd-hint">Esc</kbd>
        </div>

        <div id="ns-palette-listbox" className="ns-palette-list" role="listbox" aria-label="匹配结果">
          {filtered.length === 0 ? (
            <div className="ns-palette-empty">未匹配到相关文件或指令</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const selected = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  id={`ns-palette-opt-${item.id}`}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`ns-palette-item ${selected ? "is-selected" : ""}`}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => executeItem(item)}
                >
                  <span className="ns-palette-item-icon">
                    <Icon size={14} />
                  </span>
                  <div className="ns-palette-item-text">
                    <span className="ns-palette-item-title">{item.title}</span>
                    <span className="ns-palette-item-sub">{item.subtitle}</span>
                  </div>
                  <span className="ns-palette-item-tag">
                    {item.shortcut ? (
                      <kbd>{item.shortcut}</kbd>
                    ) : item.kind === "action" ? (
                      "指令"
                    ) : (
                      "文件"
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </dialog>
  );
}
