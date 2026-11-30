import { useEffect, useMemo } from "react";
import {
  DockviewReact,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps
} from "dockview-react";
import {
  BookOpen,
  Clock,
  ExternalLink,
  FileText,
  FolderOpen,
  LayoutGrid,
  Share2,
  Sparkles,
  Trash2,
  X
} from "lucide-react";
import { APP_NAME } from "../../shared/brand";
import { CanvasBoardPane } from "../canvas-graph/CanvasBoardPane";
import { EntityGraphPane } from "../canvas-graph/EntityGraphPane";
import { NovelEditorPane } from "../editor/NovelEditorPane";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ENTITY_GRAPH_PANEL_ID, setDockviewApi } from "./dockview-bridge";

const NOVEL_DOCKVIEW_THEME: DockviewTheme = {
  name: "novel-studio",
  className: "dockview-theme-novel-studio",
  gap: 0,
  dndOverlayMounting: "absolute",
  dndPanelOverlay: "group",
  dndTabIndicator: "line"
};

function MarkdownPanelRenderer(props: IDockviewPanelProps<{ relPath: string }>) {
  const relPath = props.params?.relPath ?? props.api.id;
  if (relPath.toLowerCase().endsWith(".canvas")) {
    return <CanvasBoardPane relPath={relPath} />;
  }
  return <NovelEditorPane relPath={relPath} />;
}

function EntityGraphPanelRenderer() {
  return <EntityGraphPane />;
}

function WorkspaceTabHeader(props: IDockviewPanelHeaderProps<{ relPath: string }>) {
  const relPath = props.params?.relPath ?? props.api.id;
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const closeFileBuffer = useWorkspaceStore((s) => s.closeFileBuffer);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const isEntityGraph = relPath === ENTITY_GRAPH_PANEL_ID;
  const buf = isEntityGraph ? undefined : openFiles[relPath];
  const title = isEntityGraph ? "人物与设定关系图谱" : relPath.split("/").pop() ?? relPath;
  const isCanvas = !isEntityGraph && relPath.toLowerCase().endsWith(".canvas");
  const isDirty = Boolean(buf?.dirty);

  const handleClose = () => {
    if (isEntityGraph) {
      props.api.close();
      return;
    }
    if (isDirty) {
      setPromptDialog({
        kind: "confirm",
        title: "关闭未保存文件",
        message: `「${title}」尚有未保存的修改，确定放弃修改并关闭标签页吗？`,
        confirmLabel: "放弃并关闭",
        danger: true,
        onConfirm: () => {
          closeFileBuffer(relPath);
          props.api.close();
        }
      });
      return;
    }
    closeFileBuffer(relPath);
    props.api.close();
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
          <Share2 size={12} />
        ) : isCanvas ? (
          <LayoutGrid size={12} />
        ) : (
          <FileText size={12} />
        )}
      </span>
      <span className="ns-dv-tab-title">{title}</span>
      {isDirty && <span className="ns-dirty-dot" title="未保存" />}
      {!isEntityGraph && (
        <button
          type="button"
          className="ns-dv-tab-action"
          title="弹出为独立副窗口"
          onClick={(e) => {
            e.stopPropagation();
            void handlePopout();
          }}
        >
          <ExternalLink size={11} />
        </button>
      )}
      <button
        type="button"
        className="ns-dv-tab-action"
        title="关闭标签页"
        onClick={(e) => {
          e.stopPropagation();
          handleClose();
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}

function WorkspaceWatermark() {
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);

  return (
    <div className="ns-watermark">
      <BookOpen size={30} style={{ color: "var(--accent-primary)", opacity: 0.7 }} />
      <h3>选择左侧章节或设定开始创作</h3>
      <p>支持拖拽标签页左右/上下分屏对照，或将任意文档弹出为独立副窗口</p>
      <div className="ns-watermark-actions">
        <button
          type="button"
          className="ns-btn"
          onClick={() => setCommandPaletteOpen(true)}
        >
          <span>快速跳转文件</span>
          <kbd>Ctrl+P</kbd>
        </button>
        <button type="button" className="ns-btn" onClick={toggleBottomDrawer}>
          <span>唤起故事看板</span>
          <kbd>Alt+B</kbd>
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
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const settings = useWorkspaceStore((s) => s.settings);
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
              <BookOpen size={22} />
            </span>
            <div>
              <h1>{APP_NAME}</h1>
              <p>
                本地纯文本 Markdown 小说工作台 · 兼容 Obsidian 书库与单书目录 · 正文区硬性只读守护
              </p>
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
              onClick={() => void createDemoVault()}
            >
              <Sparkles size={15} />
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
                      onClick={() => void openWorkspace(item.path)}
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
                      className="ns-icon-btn"
                      title="从最近记录移除"
                      onClick={() => void removeRecentWorkspace(item.path)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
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
