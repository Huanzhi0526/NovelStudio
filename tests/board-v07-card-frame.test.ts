import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exportBookCardToMarkdown,
  listBookCards,
  upsertBookCard
} from "../src/main/book/card-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { buildStoryFlowGraph } from "../src/renderer/board/board-flow-builder";
import {
  buildExportedStorylineCard,
  buildMarkdownFromStorylineSelection,
  collectExportableBookDirectories,
  pickDefaultExportDirectory
} from "../src/renderer/board/storyline-card-exporter";
import type {
  BookCard,
  BookContextInfo,
  StoryCanvasPage,
  WorkspaceSnapshot
} from "../src/shared/types";

vi.mock("@xyflow/react", () => ({
  MarkerType: { ArrowClosed: "arrowclosed" },
  NodeResizer: () => null
}));

vi.mock("@phosphor-icons/react", () => ({
  Palette: () => null,
  Trash: () => null
}));

async function loadStoryFrameNode(): Promise<ComponentType<Record<string, unknown>>> {
  const storyFrameSpecifier = "../src/renderer/board/StoryFrameNode.tsx";
  const mod = (await import(/* @vite-ignore */ storyFrameSpecifier)) as {
    StoryFrameNode: ComponentType<Record<string, unknown>>;
  };
  return mod.StoryFrameNode;
}

interface SimpleDomNode {
  tag: string;
  classes: Set<string>;
  parentElement: SimpleDomNode | null;
  children: SimpleDomNode[];
  matches: (selector: string) => boolean;
}

/**
 * Lightweight HTML-to-DOM tree builder matching `@xyflow/system` `hasSelector`
 * semantics (`matches` + `parentElement` traversal up to `domNode`).
 */
function parseRenderedHtmlTree(html: string): SimpleDomNode {
  const root: SimpleDomNode = {
    tag: "div",
    classes: new Set(["react-flow__node", "react-flow__node-storyFrame"]),
    parentElement: null,
    children: [],
    matches: (sel) => {
      const cls = sel.startsWith(".") ? sel.slice(1) : sel;
      return root.classes.has(cls);
    }
  };

  const stack: SimpleDomNode[] = [root];
  const tagRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>/g;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(html)) !== null) {
    const isClose = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attrs = match[3] ?? "";
    const selfClosing = attrs.trimEnd().endsWith("/") || tag === "input" || tag === "br";

    if (isClose) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const classMatch = /\bclass="([^"]*)"/.exec(attrs);
    const classes = new Set((classMatch?.[1] ?? "").split(/\s+/).filter(Boolean));
    const parent = stack[stack.length - 1];
    const node: SimpleDomNode = {
      tag,
      classes,
      parentElement: parent,
      children: [],
      matches: (sel: string) => {
        const cls = sel.startsWith(".") ? sel.slice(1) : sel;
        return node.classes.has(cls);
      }
    };
    parent.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

/** Exact replica of `@xyflow/system` `hasSelector(target, selector, domNode)` */
function xyflowHasSelector(
  target: SimpleDomNode | null,
  selector: string,
  domNode: SimpleDomNode
): boolean {
  let current: SimpleDomNode | null = target;
  do {
    if (current?.matches?.(selector)) return true;
    if (current === domNode) return false;
    current = current?.parentElement ?? null;
  } while (current);
  return false;
}

function canStartXyflowDrag(
  target: SimpleDomNode,
  domNode: SimpleDomNode,
  handleSelector: string,
  noDragClassName = "nodrag"
): boolean {
  return (
    !xyflowHasSelector(target, `.${noDragClassName}`, domNode) &&
    xyflowHasSelector(target, handleSelector, domNode)
  );
}

function findFirstByClass(root: SimpleDomNode, cls: string): SimpleDomNode | null {
  if (root.classes.has(cls)) return root;
  for (const child of root.children) {
    const found = findFirstByClass(child, cls);
    if (found) return found;
  }
  return null;
}

function makeCard(
  id: string,
  title: string,
  content = "",
  origin: BookCard["origin"] = { kind: "manual" }
): BookCard {
  const now = "2026-12-04T00:00:00.000Z";
  return {
    id,
    title,
    content,
    color: "yellow",
    tags: [],
    origin,
    createdAt: now,
    updatedAt: now
  };
}

describe("v0.7.0 Milestone 2: StoryFrame drag zone, inline/modal card edit & dual-channel export", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = "ns-v07-m2-"): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function makeBookFixture(): { root: string; bookDir: string; outsideDir: string } {
    const root = makeTempDir();
    const bookDir = join(root, "书库", "暮雪长歌");
    const outsideDir = join(root, "outside");
    mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
    mkdirSync(join(bookDir, "大纲", "卷纲一"), { recursive: true });
    mkdirSync(join(bookDir, "人物", "主要人物"), { recursive: true });
    mkdirSync(join(bookDir, "设定", "世界观"), { recursive: true });
    mkdirSync(join(bookDir, ".novel-studio"), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    return { root, bookDir, outsideDir };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  describe("#2.2 StoryFrame dragHandle & selector chain", () => {
    it("configures dragHandle as .ns-story-frame-drag-zone and passes xyflow hasSelector checks on header + 4 borders", async () => {
      const { bookDir } = makeBookFixture();
      const page: StoryCanvasPage = {
        id: "page-main",
        name: "主线",
        edgeStyle: "polyline",
        frames: [
          {
            id: "frame-1",
            title: "第一卷 · 群雄并起",
            color: "blue",
            position: { x: 40, y: 40 },
            size: { width: 640, height: 360 }
          }
        ],
        placements: [],
        edges: []
      };
      const activeBook: BookContextInfo = {
        id: "book-1",
        title: "暮雪长歌",
        bookRoot: bookDir,
        workspaceMode: "single-book"
      };

      const { nodes } = buildStoryFlowGraph(
        page,
        {
          activeBook,
          mode: "single-book",
          activeRelPath: null,
          cardsById: {},
          summariesByRelPath: {},
          mdChoices: []
        },
        {
          onOpenFile: vi.fn(),
          onFocusBoardTarget: vi.fn(),
          onEditPlacement: vi.fn(),
          onPinCard: vi.fn(),
          onRemovePlacement: vi.fn(),
          onUpdateFrame: vi.fn(),
          onDeleteFrame: vi.fn(),
          onResizeFrameLive: vi.fn(),
          onResizeFrameEnd: vi.fn(),
          onResizeCardLive: vi.fn(),
          onResizeCardEnd: vi.fn()
        }
      );

      expect(nodes).toHaveLength(1);
      expect(nodes[0].type).toBe("storyFrame");
      expect(nodes[0].dragHandle).toBe(".ns-story-frame-drag-zone");

      const frameNodeProps = {
        id: "frame-1",
        type: "storyFrame" as const,
        data: nodes[0].data,
        selected: true,
        dragging: false,
        zIndex: 0,
        selectable: true,
        deletable: true,
        draggable: true,
        isConnectable: false,
        positionAbsoluteX: 40,
        positionAbsoluteY: 40
      };

      const StoryFrameNode = await loadStoryFrameNode();
      const markup = renderToStaticMarkup(
        createElement(StoryFrameNode, frameNodeProps) as ReactNode
      );
      const domNode = parseRenderedHtmlTree(markup);
      const dragHandleSelector = nodes[0].dragHandle!;

      // Header bar & title span must trigger drag
      const headerEl = findFirstByClass(domNode, "ns-story-frame-header");
      const titleSpanEl = findFirstByClass(domNode, "ns-story-frame-title");
      expect(headerEl).not.toBeNull();
      expect(titleSpanEl).not.toBeNull();
      expect(canStartXyflowDrag(headerEl!, domNode, dragHandleSelector)).toBe(true);
      expect(canStartXyflowDrag(titleSpanEl!, domNode, dragHandleSelector)).toBe(true);

      // All 4 inner border hit strips must trigger drag
      for (const edgeCls of [
        "ns-story-frame-hit-top",
        "ns-story-frame-hit-right",
        "ns-story-frame-hit-bottom",
        "ns-story-frame-hit-left"
      ]) {
        const edgeEl = findFirstByClass(domNode, edgeCls);
        expect(edgeEl, `Missing ${edgeCls}`).not.toBeNull();
        expect(edgeEl!.classes.has("ns-story-frame-drag-zone")).toBe(true);
        expect(canStartXyflowDrag(edgeEl!, domNode, dragHandleSelector)).toBe(true);
      }

      // Action buttons (nodrag) and frame center void must NOT hijack drag
      const actionsEl = findFirstByClass(domNode, "ns-story-frame-actions");
      const frameRootEl = findFirstByClass(domNode, "ns-story-frame");
      expect(actionsEl).not.toBeNull();
      expect(frameRootEl).not.toBeNull();
      expect(canStartXyflowDrag(actionsEl!, domNode, dragHandleSelector)).toBe(false);
      expect(canStartXyflowDrag(frameRootEl!, domNode, dragHandleSelector)).toBe(false);

      // Verify CSS preserves void pointer-events: none and offsets 12px inner edge zones
      const readBundledCss = (entryPath: string): string => {
        const raw = readFileSync(entryPath, "utf8");
        const dir = resolve(entryPath, "..");
        return raw.replace(/@import\s+["']([^"']+)["'];/g, (_m, rel) =>
          readBundledCss(resolve(dir, rel))
        );
      };
      const css = readBundledCss(resolve("src/renderer/styles/board-canvas.css"));
      expect(css).toContain(".react-flow__node.react-flow__node-storyFrame");
      expect(css).toContain("pointer-events: none;");
      expect(css).toContain(".ns-story-frame-drag-zone");
      expect(css).toContain("height: 12px;");
      expect(css).toContain("width: 12px;");
    });
  });

  describe("#2.1 storyline-card-exporter multi-line section formatting & direct selection export", () => {
    it("preserves multi-line paragraphs and ordered ### headings for exported cards and direct markdown", () => {
      const page: StoryCanvasPage = {
        id: "page-main",
        name: "主线剧情",
        edgeStyle: "polyline",
        frames: [],
        placements: [
          { id: "p2", cardId: "c2", position: { x: 400, y: 120 } },
          { id: "p1", cardId: "c1", position: { x: 100, y: 120 } },
          { id: "p3", cardId: "c3", position: { x: 700, y: 200 } }
        ],
        edges: [{ id: "e1", source: "p1", target: "p2" }]
      };

      const cardsById: Record<string, BookCard> = {
        c1: makeCard(
          "c1",
          "雨夜相遇",
          "第一段：暴雨倾盆，少年躲入破庙。\n\n第二段：发现半块刻有星纹的玉佩：\n- 线索一：冷光微闪\n- 线索二：背面刻字"
        ),
        c2: makeCard("c2", "密室对峙", "反派现身。\n\n双方拔剑对峙。"),
        c3: makeCard("c3", "留白转折", "")
      };

      const exportedCard = buildExportedStorylineCard({ page, cardsById });
      expect(exportedCard).not.toBeNull();
      expect(exportedCard!.title).toBe("主线剧情（剧情汇总）");
      expect(exportedCard!.content).toBe(
        [
          "### 1. 雨夜相遇",
          "",
          "第一段：暴雨倾盆，少年躲入破庙。",
          "",
          "第二段：发现半块刻有星纹的玉佩：",
          "- 线索一：冷光微闪",
          "- 线索二：背面刻字",
          "",
          "### 2. 密室对峙",
          "",
          "反派现身。",
          "",
          "双方拔剑对峙。",
          "",
          "### 3. 留白转折"
        ].join("\n")
      );

      const directMd = buildMarkdownFromStorylineSelection({
        page,
        cardsById,
        selectedPlacementIds: ["p2", "p1"]
      });
      expect(directMd).not.toBeNull();
      expect(directMd!.title).toBe("雨夜相遇 → 密室对峙");
      expect(directMd!.nodeIds).toEqual(["p1", "p2"]);
      expect(directMd!.content).toContain("### 1. 雨夜相遇\n\n第一段：暴雨倾盆");
      expect(directMd!.content).toContain("- 线索一：冷光微闪\n- 线索二：背面刻字");
      expect(directMd!.content).toContain("### 2. 密室对峙\n\n反派现身。\n\n双方拔剑对峙。");
    });
  });

  describe("#2.1 exportBookCardToMarkdown dual-channel export, security & origin rebinding", () => {
    it("exports to nested subdirs, increments duplicate filenames, rebinds card origin, and supports direct export without cardId", () => {
      const { bookDir, outsideDir } = makeBookFixture();
      const adapter = new VaultBookAdapter({ bookRoot: bookDir });

      const { card: created } = upsertBookCard(bookDir, {
        id: "card-outline-1",
        title: "第一卷总纲",
        content: "开篇立意\n\n冲突升级与高潮。",
        color: "blue",
        tags: ["卷纲", "核心"],
        origin: { kind: "manual" }
      });
      expect(created.origin.kind).toBe("manual");

      // 1. Export single card into custom 2-level subdirectory -> auto-binds doc-whole origin
      const exp1 = exportBookCardToMarkdown(adapter, {
        cardId: "card-outline-1",
        targetDir: "大纲/卷纲一"
      });
      expect(exp1.relPath).toBe("大纲/卷纲一/第一卷总纲.md");
      expect(exp1.card?.origin).toEqual({
        kind: "doc-whole",
        relPath: "大纲/卷纲一/第一卷总纲.md"
      });
      expect(exp1.collection?.cards[0].origin).toEqual({
        kind: "doc-whole",
        relPath: "大纲/卷纲一/第一卷总纲.md"
      });
      expect(listBookCards(bookDir).cards[0].origin).toEqual({
        kind: "doc-whole",
        relPath: "大纲/卷纲一/第一卷总纲.md"
      });
      const written1 = readFileSync(join(bookDir, exp1.relPath), "utf8");
      expect(written1).toContain('title: "第一卷总纲"');
      expect(written1).toContain("开篇立意\n\n冲突升级与高潮。");

      // 2. Duplicate export auto-increments filename and binds to new file unless bindOrigin: false
      const exp2 = exportBookCardToMarkdown(adapter, {
        cardId: "card-outline-1",
        targetDir: "大纲/卷纲一",
        bindOrigin: false
      });
      expect(exp2.relPath).toBe("大纲/卷纲一/第一卷总纲 (2).md");
      expect(exp2.card).toBeUndefined();
      // Origin remains bound to exp1 since bindOrigin was false
      expect(listBookCards(bookDir).cards[0].origin).toEqual({
        kind: "doc-whole",
        relPath: "大纲/卷纲一/第一卷总纲.md"
      });

      // 3. Export to 人物/主要人物 & 设定/世界观
      const expChar = exportBookCardToMarkdown(adapter, {
        cardId: "card-outline-1",
        title: "顾长风",
        content: "外冷内热。",
        targetDir: "人物/主要人物"
      });
      expect(expChar.relPath).toBe("人物/主要人物/顾长风.md");
      expect(existsSync(join(bookDir, expChar.relPath))).toBe(true);

      // 4. Direct multi-card export without cardId
      const directExp = exportBookCardToMarkdown(adapter, {
        title: "序章剧情线",
        content: "### 1. 开端\n\n夜雨。\n\n### 2. 转折\n\n遇敌。",
        targetDir: "设定/世界观"
      });
      expect(directExp.relPath).toBe("设定/世界观/序章剧情线.md");
      expect(directExp.card).toBeUndefined();
      expect(readFileSync(join(bookDir, directExp.relPath), "utf8")).toContain(
        "### 1. 开端\n\n夜雨。"
      );

      // 5. Security guards: block 正文, 正文/第一卷, path traversal, hidden dirs, and symlinks
      expect(() =>
        exportBookCardToMarkdown(adapter, { cardId: "card-outline-1", targetDir: "正文" })
      ).toThrowError(/FORBIDDEN_MANUSCRIPT_WRITE|禁止将卡片导出到正文/);
      expect(() =>
        exportBookCardToMarkdown(adapter, { cardId: "card-outline-1", targetDir: "正文/第一卷" })
      ).toThrowError(/FORBIDDEN_MANUSCRIPT_WRITE|禁止将卡片导出到正文/);
      expect(() =>
        exportBookCardToMarkdown(adapter, { cardId: "card-outline-1", targetDir: "../outside" })
      ).toThrow();
      expect(() =>
        exportBookCardToMarkdown(adapter, { cardId: "card-outline-1", targetDir: ".novel-studio" })
      ).toThrow();

      // Symlinked subfolder inside 大纲 must be rejected
      symlinkSync(outsideDir, join(bookDir, "大纲", "越界链接"));
      expect(() =>
        exportBookCardToMarkdown(adapter, { cardId: "card-outline-1", targetDir: "大纲/越界链接" })
      ).toThrow();
    });

    it("scans exportable non-manuscript directories and defaults to 大纲/卷纲一 or 大纲", () => {
      const activeBook: BookContextInfo = {
        id: "book-1",
        title: "暮雪长歌",
        bookRoot: "/tmp/book",
        workspaceMode: "single-book"
      };
      const snapshot: WorkspaceSnapshot = {
        workspaceRoot: "/tmp/book",
        workspaceName: "暮雪长歌",
        mode: "single-book",
        books: [activeBook],
        tree: [
          {
            id: "d-ms",
            name: "正文",
            relPath: "正文",
            kind: "folder",
            children: [{ id: "d-ms-1", name: "第一卷", relPath: "正文/第一卷", kind: "folder" }]
          },
          {
            id: "d-out",
            name: "大纲",
            relPath: "大纲",
            kind: "folder",
            children: [{ id: "d-out-1", name: "卷纲一", relPath: "大纲/卷纲一", kind: "folder" }]
          },
          {
            id: "d-char",
            name: "人物",
            relPath: "人物",
            kind: "folder",
            children: [{ id: "d-char-1", name: "主要人物", relPath: "人物/主要人物", kind: "folder" }]
          },
          {
            id: "d-hidden",
            name: ".novel-studio",
            relPath: ".novel-studio",
            kind: "folder"
          }
        ]
      };

      const dirs = collectExportableBookDirectories(snapshot, activeBook);
      expect(dirs).toContain("大纲");
      expect(dirs).toContain("大纲/卷纲一");
      expect(dirs).toContain("人物");
      expect(dirs).toContain("人物/主要人物");
      expect(dirs.some((d) => d.includes("正文"))).toBe(false);
      expect(dirs.some((d) => d.startsWith("."))).toBe(false);

      expect(pickDefaultExportDirectory(dirs)).toBe("大纲/卷纲一");
      expect(pickDefaultExportDirectory(["人物", "大纲", "设定"])).toBe("大纲");
    });
  });

  describe("Inline editing & inspector retirement structural invariants", () => {
    it("retires legacy bottom text inputs and outdated placeholder copy", () => {
      const stickySrc = readFileSync(
        resolve("src/renderer/board/StickyStoryCardNode.tsx"),
        "utf8"
      );
      expect(stickySrc).not.toContain("选中后在底栏补全便签内容");
      expect(stickySrc).toContain("双击直接输入内容…");
      expect(stickySrc).toContain("nodrag nowheel nopan");
      expect(stickySrc).toContain("isComposing");
      expect(stickySrc).toContain("ArrowsOutSimple");

      const inspectorSrc = readFileSync(
        resolve("src/renderer/board/StoryNodeInspector.tsx"),
        "utf8"
      );
      expect(inspectorSrc).not.toContain("CommitTextarea");
      expect(inspectorSrc).not.toContain("<textarea");
    });
  });
});
