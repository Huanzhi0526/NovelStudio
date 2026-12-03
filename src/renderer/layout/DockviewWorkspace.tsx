import { useEffect, useMemo } from "react";
import {
  DockviewReact,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps
} from "dockview-react";
import {
  ArrowSquareOut,
  BookOpen,
  BookBookmark,
  Clock,
  FilePlus,
  FileText,
  FolderOpen,
  Graph,
  Sparkle,
  SquaresFour,
  Trash,
  X
} from "@phosphor-icons/react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import { formatShortcut } from "../../shared/shortcut-label";
import type { FileTreeNode } from "../../shared/types";
import { EntityGraphPane } from "../canvas-graph/EntityGraphPane";
import { CentaureaLogo } from "../components/CentaureaLogo";
import { NovelEditorPane } from "../editor/NovelEditorPane";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ENTITY_GRAPH_PANEL_ID, setDockviewApi } from "./dockview-bridge";
import { THEME_CATALOG } from "./theme-catalog";

const NOVEL_DOCKVIEW_THEME: DockviewTheme = {
  name: "novel-studio",
  className: "dockview-theme-novel-studio",
  gap: 0,
  dndOverlayMounting: "absolute",
  dndPanelOverlay: "group",
  dndTabIndicator: "line"
};

function LegacyCanvasRedirectPane({ relPath }: { relPath: string }) {
  const setBottomDrawerOpen = useWorkspaceStore((s) => s.setBottomDrawerOpen);
  return (
    <div className="ns-watermark">
      <SquaresFour size={32} weight="duotone" style={{ color: "var(--accent-primary)", opacity: 0.85 }} />
      <h3>白板已统一整合至底部白板引擎</h3>
      <p>
        旧版文件「{stripDocExtension(relPath.split("/").pop() ?? relPath)}」的节点与连线已自动无损迁移至本书底部「白板」。
      </p>
      <div className="ns-watermark-actions">
        <button
          type="button"
          className="ns-btn ns-btn-primary"
          onClick={() => setBottomDrawerOpen(true)}
        >
          <SquaresFour size={14} />
          <span>打开底部白板</span>
        </button>
      </div>
    </div>
  );
}

function MarkdownPanelRenderer(props: IDockviewPanelProps<{ relPath: string }>) {
  const relPath = props.params?.relPath ?? props.api.id;
  if (relPath.toLowerCase().endsWith(".canvas")) {
    return <LegacyCanvasRedirectPane relPath={relPath} />;
  }
  return <NovelEditorPane relPath={relPath} />;
}

function EntityGraphPanelRenderer() {
  return <EntityGraphPane />;
}

function WorkspaceTabHeader(props: IDockviewPanelHeaderProps<{ relPath: string }>) {
  const relPath = props.params?.relPath ?? props.api.id;
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const registerTabCloseHandler = useWorkspaceStore((s) => s.registerTabCloseHandler);
  const requestCloseTab = useWorkspaceStore((s) => s.requestCloseTab);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const isEntityGraph = relPath === ENTITY_GRAPH_PANEL_ID;
  const buf = isEntityGraph ? undefined : openFiles[relPath];
  const rawTitle = relPath.split("/").pop() ?? relPath;
  const title = isEntityGraph ? "人物与设定关系图谱" : stripDocExtension(rawTitle);
  const isCanvas = !isEntityGraph && relPath.toLowerCase().endsWith(".canvas");
  const isDirty = Boolean(buf?.dirty);

  useEffect(() => {
    if (isEntityGraph) return;
    registerTabCloseHandler(relPath, () => props.api.close());
    return () => registerTabCloseHandler(relPath, null);
  }, [isEntityGraph, props.api, registerTabCloseHandler, relPath]);

  const handleClose = () => {
    if (isEntityGraph) {
      props.api.close();
      return;
    }
    requestCloseTab(relPath);
  };

  const handlePopout = async () => {
    if (!window.novelApi || isEntityGraph) return;
    if (isDirty) {
      await useWorkspaceStore.getState().saveFile(relPath);
    }
    const res = await window.novelApi.window.openPopout({ relPath, title });
    if (!res.ok) {
      flashStatus(`弹出副窗口失败：${res.error}`);
    }
  };

  return (
    <div className="ns-dv-tab" title={title}>
      <span className="ns-dv-tab-icon">
        {isEntityGraph ? (
          <Graph size={13} />
        ) : isCanvas ? (
          <SquaresFour size={13} />
        ) : (
          <FileText size={13} />
        )}
      </span>
      <span className="ns-dv-tab-title">{title}</span>
      {isDirty && <span className="ns-dirty-dot" title="未保存" />}
      {!isEntityGraph && !isCanvas && (
        <button
          type="button"
          className="ns-dv-tab-action"
          title="弹出为独立副窗口"
          aria-label={`弹出 ${title} 为独立副窗口`}
          onClick={(e) => {
            e.stopPropagation();
            void handlePopout();
          }}
        >
          <ArrowSquareOut size={12} />
        </button>
      )}
      <button
        type="button"
        className="ns-dv-tab-action is-close"
        title="关闭标签页"
        aria-label={`关闭标签页 ${title}`}
        onClick={(e) => {
          e.stopPropagation();
          handleClose();
        }}
      >
        <X size={15} weight="bold" />
      </button>
    </div>
  );
}

function countManuscriptChaptersForBook(
  tree: readonly FileTreeNode[],
  bookId: string,
  mode: "vault" | "single-book"
): number {
  const targetPrefix = mode === "single-book" ? MANUSCRIPT_DIR_NAME : `${bookId}/${MANUSCRIPT_DIR_NAME}`;
  let count = 0;
  const walk = (nodes: readonly FileTreeNode[]) => {
    for (const n of nodes) {
      if (n.kind === "file" && n.extension === ".md") {
        if (n.relPath === targetPrefix || n.relPath.startsWith(`${targetPrefix}/`)) {
          count += 1;
        }
      } else if (n.children) {
        walk(n.children);
      }
    }
  };
  walk(tree);
  return count;
}

function WorkspaceWatermark() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
  const createBook = useWorkspaceStore((s) => s.createBook);
  const pickAndOpenFolder = useWorkspaceStore((s) => s.pickAndOpenFolder);
  const openCreateDocModal = useWorkspaceStore((s) => s.openCreateDocModal);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const isEmptyVault = Boolean(snapshot && snapshot.books.length === 0);
  const hasZeroChapters = Boolean(
    snapshot &&
      activeBook &&
      countManuscriptChaptersForBook(snapshot.tree, activeBook.id, snapshot.mode) === 0
  );

  if (isEmptyVault) {
    return (
      <div className="ns-watermark">
        <BookOpen size={32} style={{ color: "var(--accent-primary)", opacity: 0.8 }} />
        <h3>当前书库还没有小说作品</h3>
        <p>创建一个作品目录后，将自动初始化 正文 / 大纲 / 人物 / 设定 标准结构</p>
        <div className="ns-watermark-actions">
          <button
            type="button"
            className="ns-btn ns-btn-primary"
            onClick={() =>
              setPromptDialog({
                kind: "input",
                title: "新建第一部作品",
                placeholder: "输入作品名称（自动初始化正文/大纲/人物/设定）",
                defaultValue: "",
                confirmLabel: "创建作品",
                onSubmit: async (title) => {
                  await createBook(title);
                }
              })
            }
          >
            <BookBookmark size={14} />
            <span>新建第一部作品</span>
          </button>
          <button
            type="button"
            className="ns-btn"
            onClick={() => void pickAndOpenFolder()}
          >
            <FolderOpen size={14} />
            <span>打开其他书库文件夹</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ns-watermark">
      <BookOpen size={30} style={{ color: "var(--accent-primary)", opacity: 0.7 }} />
      <h3>{hasZeroChapters && activeBook ? `《${activeBook.title}》尚未开始写正文` : "选择左侧章节或设定开始创作"}</h3>
      <p>
        {hasZeroChapters
          ? "点击下方按钮新建第一章，或展开左侧目录树继续规划设定与大纲"
          : "支持拖拽标签页左右/上下分屏对照，或将任意文档弹出为独立副窗口"}
      </p>
      <div className="ns-watermark-actions">
        {hasZeroChapters && (
          <button
            type="button"
            className="ns-btn ns-btn-primary"
            onClick={() => openCreateDocModal({ category: "chapter" })}
          >
            <FilePlus size={14} />
            <span>新建第一章开始写作</span>
          </button>
        )}
        <button
          type="button"
          className="ns-btn"
          onClick={() => setCommandPaletteOpen(true)}
        >
          <span>快速跳转文件</span>
          <kbd>{formatShortcut("Mod+P")}</kbd>
        </button>
        <button type="button" className="ns-btn" onClick={toggleBottomDrawer}>
          <span>唤起白板</span>
          <kbd>{formatShortcut("Alt+B")}</kbd>
        </button>
      </div>
    </div>
  );
}

const PANEL_COMPONENTS = {
  markdownPane: MarkdownPanelRenderer,
  entityGraphPane: EntityGraphPanelRenderer
};

const TAB_COMPONENTS = {
  workspaceTab: WorkspaceTabHeader
};

export function DockviewWorkspace() {
  const theme = useWorkspaceStore((s) => s.theme);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const settings = useWorkspaceStore((s) => s.settings);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const pickAndOpenFolder = useWorkspaceStore((s) => s.pickAndOpenFolder);
  const openWorkspace = useWorkspaceStore((s) => s.openWorkspace);
  const createDemoVault = useWorkspaceStore((s) => s.createDemoVault);
  const removeRecentWorkspace = useWorkspaceStore((s) => s.removeRecentWorkspace);
  const setActiveRelPath = useWorkspaceStore((s) => s.setActiveRelPath);

  const recentList = useMemo(() => settings?.recentWorkspaces ?? [], [settings]);
  const workspaceKey = snapshot?.workspaceRoot ?? null;

  useEffect(() => {
    return () => {
      setDockviewApi(null);
    };
  }, [workspaceKey]);

  const handleReady = (event: DockviewReadyEvent) => {
    setDockviewApi(event.api);
    event.api.onDidActivePanelChange((change) => {
      const panel = change.panel;
      const relPath =
        (panel?.params as { relPath?: string } | undefined)?.relPath ?? panel?.id ?? null;
      setActiveRelPath(relPath === ENTITY_GRAPH_PANEL_ID ? null : relPath);
    });
  };

  if (!snapshot) {
    return (
      <div className="ns-welcome-host">
        <section className="ns-welcome-card">
          <div className="ns-welcome-hero">
            <span className="ns-welcome-icon">
              <CentaureaLogo size={24} />
            </span>
            <div>
              <h1>开始写你的长篇</h1>
              <p>本地 Markdown 书稿 · 兼容 Obsidian · AI 只读正文、只改设定</p>
            </div>
          </div>

          <div className="ns-welcome-cta-row">
            <button
              type="button"
              className="ns-btn ns-btn-primary"
              onClick={() => void pickAndOpenFolder()}
            >
              <FolderOpen size={15} />
              <span>打开小说书库 / 作品文件夹</span>
            </button>

            <button
              type="button"
              className="ns-btn"
              onClick={() => void createDemoVault({ confirmUnsaved: true })}
            >
              <Sparkle size={15} weight="duotone" />
              <span>快速新建示例书库</span>
            </button>
          </div>

          <div className="ns-recent-section">
            <div className="ns-recent-title">
              <Clock size={13} />
              <span>最近打开的工作区</span>
            </div>

            {recentList.length === 0 ? (
              <div className="ns-recent-empty">
                暂无历史记录，可点击上方按钮打开现有 Obsidian 小说库或新建示例书库。
              </div>
            ) : (
              <div className="ns-recent-list">
                {recentList.map((item) => (
                  <div key={item.path} className="ns-recent-row">
                    <button
                      type="button"
                      className="ns-recent-open-btn"
                      onClick={() => void openWorkspace(item.path, { confirmUnsaved: true })}
                    >
                      <div className="ns-recent-main">
                        <span className="ns-recent-name">{item.name}</span>
                        <span className="ns-mode-pill">
                          {item.mode === "vault" ? "多书总书库" : "单书专享"}
                        </span>
                      </div>
                      <span className="ns-recent-path">{item.path}</span>
                    </button>
                    <button
                      type="button"
                      className="ns-icon-btn ns-recent-remove-btn"
                      title="从最近记录移除"
                      aria-label={`从最近记录移除 ${item.name}`}
                      onClick={() => void removeRecentWorkspace(item.path)}
                    >
                      <Trash size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="ns-welcome-footer">
            <div className="ns-welcome-shortcuts">
              <span className="ns-welcome-shortcut-item">
                <kbd className="ns-kbd-hint">{formatShortcut("Mod+P")}</kbd>
                <span>全局跳转</span>
              </span>
              <span className="ns-welcome-shortcut-item">
                <kbd className="ns-kbd-hint">{formatShortcut("Alt+E")}</kbd>
                <span>原位扩写</span>
              </span>
              <span className="ns-welcome-shortcut-item">
                <kbd className="ns-kbd-hint">{formatShortcut("F11")}</kbd>
                <span>专注写作</span>
              </span>
            </div>

            <div className="ns-segmented" role="group" aria-label="快捷切换主题">
              {THEME_CATALOG.map((item) => {
                const active = theme === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`ns-seg-btn ${active ? "is-active" : ""}`}
                    aria-pressed={active}
                    title={item.label}
                    onClick={() => void setTheme(item.id)}
                  >
                    <span className="ns-theme-swatch" data-theme-preview={item.id} aria-hidden="true">
                      <span className="ns-theme-swatch-accent" />
                    </span>
                    <span>{item.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="ns-dockview-host">
      <DockviewReact
        key={snapshot.workspaceRoot}
        theme={NOVEL_DOCKVIEW_THEME}
        components={PANEL_COMPONENTS}
        tabComponents={TAB_COMPONENTS}
        watermarkComponent={WorkspaceWatermark}
        onReady={handleReady}
      />
    </div>
  );
}
