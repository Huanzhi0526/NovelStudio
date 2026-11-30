import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  BarChart3,
  BookPlus,
  Command,
  FileText,
  FolderOpen,
  LayoutGrid,
  Maximize2,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Search,
  Sun
} from "lucide-react";
import { flattenWorkspaceFiles, useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

interface PaletteItem {
  id: string;
  kind: "file" | "action";
  title: string;
  subtitle: string;
  shortcut?: string;
  icon: typeof FileText;
  run: () => void | Promise<void>;
}

function fuzzyScore(text: string, query: string): number {
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  if (!needle) return 1;
  if (hay.includes(needle)) return 100 - hay.indexOf(needle);

  let qi = 0;
  let score = 0;
  for (let i = 0; i < hay.length && qi < needle.length; i++) {
    if (hay[i] === needle[qi]) {
      score += 2;
      qi++;
    }
  }
  return qi === needle.length ? score : -1;
}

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

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIdx(0);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 15);
    return () => clearTimeout(timer);
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: "act:open-folder",
        kind: "action",
        title: "打开工作区文件夹",
        subtitle: "选择多书总书库或单书目录",
        icon: FolderOpen,
        run: () => pickAndOpenFolder()
      },
      ...(snapshot?.mode === "vault"
        ? [
            {
              id: "act:new-book",
              kind: "action" as const,
              title: "新建作品",
              subtitle: "自动初始化正文 / 大纲 / 人物 / 设定结构",
              icon: BookPlus,
              run: () => {
                setPromptDialog({
                  kind: "input",
                  title: "新建作品",
                  placeholder: "输入作品名称",
                  defaultValue: "",
                  confirmLabel: "创建作品",
                  onSubmit: async (title) => {
                    await createBook(title);
                  }
                });
              }
            }
          ]
        : []),
      {
        id: "act:search",
        kind: "action",
        title: "全书全文搜索",
        subtitle: "切换到左侧全文搜索面板",
        shortcut: "Ctrl+Shift+F",
        icon: Search,
        run: () => setSidebarTab("search")
      },
      {
        id: "act:board",
        kind: "action",
        title: "切换底部故事看板",
        subtitle: "打开或收起图形化故事看板抽屉",
        shortcut: "Alt+B",
        icon: BarChart3,
        run: () => toggleBottomDrawer()
      },
      {
        id: "act:focus",
        kind: "action",
        title: "切换专注模式",
        subtitle: "隐藏周边面板聚焦写作",
        shortcut: "F11",
        icon: Maximize2,
        run: () => toggleFocusMode()
      },
      {
        id: "act:left",
        kind: "action",
        title: "折叠 / 展开左侧目录栏",
        subtitle: "切换左侧文件树与搜索面板",
        icon: PanelLeft,
        run: () => toggleLeftSidebar()
      },
      {
        id: "act:right",
        kind: "action",
        title: "折叠 / 展开右侧创作助手栏",
        subtitle: "切换右侧 AI 助手面板",
        icon: PanelRight,
        run: () => toggleRightSidebar()
      },
      {
        id: "act:theme-light",
        kind: "action",
        title: "切换主题：温润纸墨（日间）",
        subtitle: "Light Theme",
        icon: Sun,
        run: () => setTheme("light")
      },
      {
        id: "act:theme-sepia",
        kind: "action",
        title: "切换主题：护眼微黄",
        subtitle: "Sepia Theme",
        icon: Palette,
        run: () => setTheme("sepia")
      },
      {
        id: "act:theme-dark",
        kind: "action",
        title: "切换主题：深夜墨韵（夜间）",
        subtitle: "Dark Theme",
        icon: Moon,
        run: () => setTheme("dark")
      }
    ];

    const files: PaletteItem[] = snapshot
      ? flattenWorkspaceFiles(snapshot.tree).map((file) => ({
          id: `file:${file.relPath}`,
          kind: "file",
          title: file.name,
          subtitle: file.relPath,
          icon: file.extension === ".canvas" ? LayoutGrid : FileText,
          run: () => openWorkspaceTab(file.relPath)
        }))
      : [];

    return [...files, ...actions];
  }, [
    snapshot,
    pickAndOpenFolder,
    setPromptDialog,
    createBook,
    setSidebarTab,
    toggleBottomDrawer,
    toggleFocusMode,
    toggleLeftSidebar,
    toggleRightSidebar,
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

  if (!open) return null;

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    setCommandPaletteOpen(false);
    void item.run();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIdx((i) => (i + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIdx((i) => (i - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeItem(filtered[selectedIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setCommandPaletteOpen(false);
    }
  };

  return (
    <div
      className="ns-palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令与文件跳转"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCommandPaletteOpen(false);
      }}
    >
      <div className="ns-palette-card">
        <div className="ns-palette-input-row">
          <Command size={15} style={{ color: "var(--accent-primary)" }} />
          <input
            ref={inputRef}
            type="text"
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

        <div className="ns-palette-list">
          {filtered.length === 0 ? (
            <div className="ns-palette-empty">未匹配到相关文件或指令</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const selected = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  type="button"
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
    </div>
  );
}
