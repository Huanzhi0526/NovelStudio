import {
  AlignCenterVertical,
  BarChart3,
  BookMarked,
  BookPlus,
  ClipboardCopy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  Library,
  Maximize2,
  MessageSquarePlus,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Pilcrow,
  RefreshCw,
  Search,
  Settings,
  Share2,
  Sparkles,
  Sun
} from "lucide-react";
import { formatShortcut } from "../../shared/shortcut-label";
import type { ThemeMode, WorkspaceSnapshot } from "../../shared/types";
import type { SettingsTabId } from "../stores/settings-store";
import type { PromptDialogState, SidebarTab } from "../stores/workspace-state-types";
import { openEntityGraphTab } from "./dockview-bridge";

export interface PaletteItem {
  id: string;
  kind: "file" | "action";
  title: string;
  subtitle: string;
  shortcut?: string;
  icon: typeof FileText;
  run: () => void | Promise<void>;
}

export function fuzzyScore(text: string, query: string): number {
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

export interface PaletteActionsDeps {
  snapshot: WorkspaceSnapshot | null;
  activeBookId: string | null;
  lastLostDraft: string | null;
  rightSidebarOpen: boolean;
  pickAndOpenFolder: () => Promise<void>;
  setPromptDialog: (dialog: PromptDialogState | null) => void;
  createBook: (title: string) => Promise<unknown>;
  setSidebarTab: (tab: SidebarTab) => void;
  toggleBottomDrawer: () => void;
  flashStatus: (msg: string) => void;
  toggleLivePreview: () => void;
  toggleFirstLineIndent: (bookId?: string, bookRoot?: string) => Promise<void> | void;
  toggleEntityHighlight: (bookId?: string, bookRoot?: string) => Promise<void> | void;
  toggleTypewriterMode: (bookId?: string, bookRoot?: string) => Promise<void> | void;
  toggleFocusMode: () => void;
  toggleLeftSidebar: () => void;
  toggleRightSidebar: () => void;
  openSettingsModal: (tab?: SettingsTabId) => Promise<void>;
  setExportModalOpen: (open: boolean) => void;
  newAssistantThread: () => Promise<void>;
  setTheme: (theme: ThemeMode) => Promise<void>;
  getEditorHandlers: () => {
    copyPureManuscript: () => Promise<void>;
    jumpToNextExpansion: () => void;
  } | null;
}

export function buildPaletteActions(deps: PaletteActionsDeps): PaletteItem[] {
  const activeBook =
    deps.snapshot?.books.find((b) => b.id === deps.activeBookId) ?? deps.snapshot?.books[0];

  return [
    {
      id: "act:open-folder",
      kind: "action",
      title: "打开工作区文件夹",
      subtitle: "选择多书总书库或单书目录",
      icon: FolderOpen,
      run: () => deps.pickAndOpenFolder()
    },
    ...(deps.snapshot?.mode === "vault"
      ? [
          {
            id: "act:new-book",
            kind: "action" as const,
            title: "新建作品",
            subtitle: "自动初始化正文 / 大纲 / 人物 / 设定结构",
            icon: BookPlus,
            run: () => {
              deps.setPromptDialog({
                kind: "input",
                title: "新建作品",
                placeholder: "输入作品名称",
                defaultValue: "",
                confirmLabel: "创建作品",
                onSubmit: async (title) => {
                  await deps.createBook(title);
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
      shortcut: formatShortcut("Mod+Shift+F"),
      icon: Search,
      run: () => deps.setSidebarTab("search")
    },
    {
      id: "act:open-kb-sidebar",
      kind: "action",
      title: "打开知识库侧边栏",
      subtitle: "切换到左侧「知识库」标签页进行繁简检索、精读与摘录",
      shortcut: formatShortcut("Mod+Shift+K"),
      icon: Library,
      run: () => deps.setSidebarTab("kb")
    },
    {
      id: "act:sync-kb",
      kind: "action",
      title: "同步本地知识库",
      subtitle: "增量扫描已挂载外部知识库文件夹并更新 FTS5 索引",
      icon: RefreshCw,
      run: async () => {
        if (!window.novelApi) return;
        const res = await window.novelApi.kb.syncAll(activeBook?.bookRoot ?? null);
        if (res.ok) {
          deps.flashStatus(`本地知识库同步完成（共 ${res.data.totalDocs} 份资料）`);
        } else {
          deps.flashStatus(`知识库同步失败：${res.error}`);
        }
      }
    },
    {
      id: "act:board",
      kind: "action",
      title: "切换底部故事看板",
      subtitle: "打开或收起图形化故事看板抽屉",
      shortcut: formatShortcut("Alt+B"),
      icon: BarChart3,
      run: () => deps.toggleBottomDrawer()
    },
    {
      id: "act:entity-graph",
      kind: "action",
      title: "打开人物与设定关系图谱",
      subtitle: "可视化查看当前作品的人物与设定双链关系网",
      icon: Share2,
      run: () => openEntityGraphTab()
    },
    {
      id: "act:copy-pure-manuscript",
      kind: "action",
      title: "一键复制本章纯净正文",
      subtitle: "剥离 Markdown 标记、双链括号与未采纳扩写提示后写入剪贴板",
      shortcut: formatShortcut("Mod+Shift+C"),
      icon: ClipboardCopy,
      run: async () => {
        const handlers = deps.getEditorHandlers();
        if (!handlers) {
          deps.flashStatus("请先打开一篇 Markdown 正文或设定文档");
          return;
        }
        await handlers.copyPureManuscript();
      }
    },
    {
      id: "act:next-expansion",
      kind: "action",
      title: "跳转到下一个待扩写提示",
      subtitle: "定位当前章下一个待扩写括号并选中",
      shortcut: "F2",
      icon: Sparkles,
      run: () => {
        const handlers = deps.getEditorHandlers();
        if (!handlers) {
          deps.flashStatus("请先打开一篇 Markdown 文档");
          return;
        }
        handlers.jumpToNextExpansion();
      }
    },
    {
      id: "act:copy-lost-draft",
      kind: "action",
      title: "复制上次未采纳的扩写",
      subtitle: deps.lastLostDraft
        ? `可找回最近放弃/意外清除的扩写稿（${deps.lastLostDraft.length} 字符）`
        : "暂无可找回的未采纳扩写稿",
      icon: ClipboardCopy,
      run: async () => {
        if (!deps.lastLostDraft) {
          deps.flashStatus("暂无可找回的未采纳扩写草稿");
          return;
        }
        try {
          await navigator.clipboard.writeText(deps.lastLostDraft);
          deps.flashStatus("已复制上次未采纳的扩写草稿到剪贴板");
        } catch {
          deps.flashStatus("剪贴板写入失败");
        }
      }
    },
    {
      id: "act:toggle-live-preview",
      kind: "action",
      title: "切换实时预览 / 源码",
      subtitle: "切换 CodeMirror 6 Live Preview 语法隐藏与纯源码编辑",
      icon: Eye,
      run: () => deps.toggleLivePreview()
    },
    {
      id: "act:toggle-indent",
      kind: "action",
      title: "切换段首空两格",
      subtitle: "视觉级中文段首缩进（不改动底层 .md 文件内容）",
      icon: Pilcrow,
      run: () => deps.toggleFirstLineIndent(activeBook?.id, activeBook?.bookRoot)
    },
    {
      id: "act:toggle-entity-highlight",
      kind: "action",
      title: "切换防吃书词条高亮",
      subtitle: "开启或关闭正文内角色/设定词条柔和虚线下划线与悬停卡",
      icon: BookMarked,
      run: () => deps.toggleEntityHighlight(activeBook?.id, activeBook?.bookRoot)
    },
    {
      id: "act:toggle-typewriter",
      kind: "action",
      title: "切换打字机模式",
      subtitle: "打字时保持当前光标行居中滚动",
      icon: AlignCenterVertical,
      run: () => deps.toggleTypewriterMode(activeBook?.id, activeBook?.bookRoot)
    },
    {
      id: "act:focus",
      kind: "action",
      title: "切换专注模式",
      subtitle: "隐藏周边面板聚焦写作",
      shortcut: `${formatShortcut("F11")} / ${formatShortcut("Mod+Shift+Enter")}`,
      icon: Maximize2,
      run: () => deps.toggleFocusMode()
    },
    {
      id: "act:left",
      kind: "action",
      title: "折叠 / 展开左侧目录栏",
      subtitle: "切换左侧文件树与搜索面板",
      icon: PanelLeft,
      run: () => deps.toggleLeftSidebar()
    },
    {
      id: "act:right",
      kind: "action",
      title: "折叠 / 展开右侧创作助手栏",
      subtitle: "切换右侧 AI 助手面板",
      icon: PanelRight,
      run: () => deps.toggleRightSidebar()
    },
    {
      id: "act:open-settings",
      kind: "action",
      title: "打开模型、Harness 与设置中心",
      subtitle: "配置十大平台 API Key、本机 CLI、Skills 技能包与扩写规则",
      icon: Settings,
      run: () => deps.openSettingsModal("providers")
    },
    {
      id: "act:open-reference-shelf",
      kind: "action",
      title: "管理本地知识库与参考书架",
      subtitle: "挂载多文件夹知识库、导入参考书或挂载 reference-v2.sqlite",
      icon: Library,
      run: () => deps.openSettingsModal("reference")
    },
    {
      id: "act:check-updates",
      kind: "action",
      title: "检查软件更新与关于信息",
      subtitle: "检查 GitHub Releases 新版本并在软件内下载安装",
      icon: Download,
      run: () => deps.openSettingsModal("about")
    },
    ...(deps.snapshot && deps.snapshot.books.length > 0
      ? [
          {
            id: "act:export-book",
            kind: "action" as const,
            title: "导出整书 / 分卷（TXT / EPUB3 / DOCX）",
            subtitle: "按 .novel-studio/order.json 真实排章顺序导出纯净正文",
            icon: Download,
            run: () => deps.setExportModalOpen(true)
          }
        ]
      : []),
    {
      id: "act:new-assistant-thread",
      kind: "action",
      title: "新建 AI 创作助手对话",
      subtitle: "为当前作品开启一条新的助手对话线程",
      icon: MessageSquarePlus,
      run: async () => {
        if (!deps.rightSidebarOpen) {
          deps.toggleRightSidebar();
        }
        await deps.newAssistantThread();
      }
    },
    {
      id: "act:theme-light",
      kind: "action",
      title: "切换主题：温润纸墨（日间）",
      subtitle: "Light Theme",
      icon: Sun,
      run: () => deps.setTheme("light")
    },
    {
      id: "act:theme-sepia",
      kind: "action",
      title: "切换主题：护眼微黄",
      subtitle: "Sepia Theme",
      icon: Palette,
      run: () => deps.setTheme("sepia")
    },
    {
      id: "act:theme-dark",
      kind: "action",
      title: "切换主题：深夜墨韵（夜间）",
      subtitle: "Dark Theme",
      icon: Moon,
      run: () => deps.setTheme("dark")
    }
  ];
}
