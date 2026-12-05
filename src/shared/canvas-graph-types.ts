import type { BookVisualBoard } from "./types";

export type JsonCanvasColor = "1" | "2" | "3" | "4" | "5" | "6" | (string & {});

export type JsonCanvasSide = "top" | "right" | "bottom" | "left";

export type JsonCanvasEdgeEnd = "none" | "arrow";

export interface JsonCanvasNodeBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: JsonCanvasColor;
}

export interface JsonCanvasTextNode extends JsonCanvasNodeBase {
  type: "text";
  text: string;
}

export interface JsonCanvasFileNode extends JsonCanvasNodeBase {
  type: "file";
  file: string;
  subpath?: string;
}

export interface JsonCanvasLinkNode extends JsonCanvasNodeBase {
  type: "link";
  url: string;
}

export interface JsonCanvasGroupNode extends JsonCanvasNodeBase {
  type: "group";
  label?: string;
  background?: string;
  backgroundStyle?: "cover" | "ratio" | "repeat";
}

export type JsonCanvasNode =
  | JsonCanvasTextNode
  | JsonCanvasFileNode
  | JsonCanvasLinkNode
  | JsonCanvasGroupNode;

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: JsonCanvasSide;
  fromEnd?: JsonCanvasEdgeEnd;
  toNode: string;
  toSide?: JsonCanvasSide;
  toEnd?: JsonCanvasEdgeEnd;
  color?: JsonCanvasColor;
  label?: string;
}

export interface JsonCanvasDocument {
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
}

export type ParseJsonCanvasResult =
  | { ok: true; doc: JsonCanvasDocument }
  | { ok: false; error: string };

export interface EntityGraphNode {
  id: string;
  title: string;
  bookRelPath: string;
  workspaceRelPath: string;
  kind: "character" | "setting" | "outline";
  aliases: string[];
  summary: string;
  degree: number;
}

export interface EntityGraphLink {
  id: string;
  source: string;
  target: string;
  label?: string;
  origin: "yaml_relation" | "wikilink";
}

export interface EntityGraphData {
  bookId: string;
  includeOutline: boolean;
  nodes: EntityGraphNode[];
  links: EntityGraphLink[];
}

export interface AutoOutlineItem {
  id: string;
  parentId: string | null;
  title: string;
  kind: "section" | "folder" | "outline" | "chapter";
  bookRelPath?: string;
  workspaceRelPath?: string;
  synopsis?: string;
  wordCount?: number;
  order: number;
}

export interface BoardChangedEvent {
  bookId?: string;
  bookRoot: string;
  board: BookVisualBoard;
}

const VALID_SIDES = new Set<JsonCanvasSide>(["top", "right", "bottom", "left"]);
const VALID_ENDS = new Set<JsonCanvasEdgeEnd>(["none", "arrow"]);
const VALID_BG_STYLES = new Set(["cover", "ratio", "repeat"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseCanvasNode(raw: unknown, index: number): JsonCanvasNode | string {
  if (!isRecord(raw)) {
    return `nodes[${index}] 必须为对象`;
  }
  if (typeof raw.id !== "string" || !raw.id.trim()) {
    return `nodes[${index}].id 必须为非空字符串`;
  }
  if (!isFiniteNum(raw.x) || !isFiniteNum(raw.y) || !isFiniteNum(raw.width) || !isFiniteNum(raw.height)) {
    return `nodes[${index}] 坐标与宽高 (x, y, width, height) 必须为有效数字`;
  }
  const color = typeof raw.color === "string" && raw.color.trim() ? raw.color.trim() : undefined;
  const base: JsonCanvasNodeBase = {
    id: raw.id,
    x: raw.x,
    y: raw.y,
    width: Math.max(40, raw.width),
    height: Math.max(32, raw.height),
    ...(color ? { color } : {})
  };

  switch (raw.type) {
    case "text":
      if (typeof raw.text !== "string") {
        return `nodes[${index}].text 必须为字符串`;
      }
      return { ...base, type: "text", text: raw.text };
    case "file":
      if (typeof raw.file !== "string" || !raw.file.trim()) {
        return `nodes[${index}].file 必须为非空路径字符串`;
      }
      return {
        ...base,
        type: "file",
        file: raw.file,
        ...(typeof raw.subpath === "string" && raw.subpath ? { subpath: raw.subpath } : {})
      };
    case "link":
      if (typeof raw.url !== "string") {
        return `nodes[${index}].url 必须为字符串`;
      }
      return { ...base, type: "link", url: raw.url };
    case "group": {
      const bgStyle =
        typeof raw.backgroundStyle === "string" && VALID_BG_STYLES.has(raw.backgroundStyle)
          ? (raw.backgroundStyle as "cover" | "ratio" | "repeat")
          : undefined;
      return {
        ...base,
        type: "group",
        ...(typeof raw.label === "string" ? { label: raw.label } : {}),
        ...(typeof raw.background === "string" && raw.background ? { background: raw.background } : {}),
        ...(bgStyle ? { backgroundStyle: bgStyle } : {})
      };
    }
    default:
      return `nodes[${index}].type 不受支持: ${String(raw.type)}`;
  }
}

function parseCanvasEdge(raw: unknown, index: number): JsonCanvasEdge | string {
  if (!isRecord(raw)) {
    return `edges[${index}] 必须为对象`;
  }
  if (typeof raw.id !== "string" || !raw.id.trim()) {
    return `edges[${index}].id 必须为非空字符串`;
  }
  if (typeof raw.fromNode !== "string" || !raw.fromNode.trim()) {
    return `edges[${index}].fromNode 必须为非空字符串`;
  }
  if (typeof raw.toNode !== "string" || !raw.toNode.trim()) {
    return `edges[${index}].toNode 必须为非空字符串`;
  }

  const fromSide =
    typeof raw.fromSide === "string" && VALID_SIDES.has(raw.fromSide as JsonCanvasSide)
      ? (raw.fromSide as JsonCanvasSide)
      : undefined;
  const toSide =
    typeof raw.toSide === "string" && VALID_SIDES.has(raw.toSide as JsonCanvasSide)
      ? (raw.toSide as JsonCanvasSide)
      : undefined;
  const fromEnd =
    typeof raw.fromEnd === "string" && VALID_ENDS.has(raw.fromEnd as JsonCanvasEdgeEnd)
      ? (raw.fromEnd as JsonCanvasEdgeEnd)
      : undefined;
  const toEnd =
    typeof raw.toEnd === "string" && VALID_ENDS.has(raw.toEnd as JsonCanvasEdgeEnd)
      ? (raw.toEnd as JsonCanvasEdgeEnd)
      : undefined;
  const color = typeof raw.color === "string" && raw.color.trim() ? raw.color.trim() : undefined;
  const label = typeof raw.label === "string" ? raw.label : undefined;

  return {
    id: raw.id,
    fromNode: raw.fromNode,
    ...(fromSide ? { fromSide } : {}),
    ...(fromEnd ? { fromEnd } : {}),
    toNode: raw.toNode,
    ...(toSide ? { toSide } : {}),
    ...(toEnd ? { toEnd } : {}),
    ...(color ? { color } : {}),
    ...(label !== undefined ? { label } : {})
  };
}

export function createEmptyJsonCanvas(): JsonCanvasDocument {
  return {
    nodes: [],
    edges: []
  };
}

export function parseJsonCanvas(raw: string): ParseJsonCanvasResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "Canvas 内容必须为字符串" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, doc: createEmptyJsonCanvas() };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch (err) {
    return {
      ok: false,
      error: `JSON Canvas 语法解析失败: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: "JSON Canvas 根节点必须为 JSON 对象" };
  }

  const rawNodes = parsed.nodes === undefined ? [] : parsed.nodes;
  const rawEdges = parsed.edges === undefined ? [] : parsed.edges;
  if (!Array.isArray(rawNodes)) {
    return { ok: false, error: "JSON Canvas nodes 必须为数组" };
  }
  if (!Array.isArray(rawEdges)) {
    return { ok: false, error: "JSON Canvas edges 必须为数组" };
  }

  const nodes: JsonCanvasNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const node = parseCanvasNode(rawNodes[i], i);
    if (typeof node === "string") {
      return { ok: false, error: node };
    }
    nodes.push(node);
  }

  const edges: JsonCanvasEdge[] = [];
  for (let i = 0; i < rawEdges.length; i++) {
    const edge = parseCanvasEdge(rawEdges[i], i);
    if (typeof edge === "string") {
      return { ok: false, error: edge };
    }
    edges.push(edge);
  }

  return { ok: true, doc: { nodes, edges } };
}

export function serializeJsonCanvas(doc: JsonCanvasDocument): string {
  const normalized: JsonCanvasDocument = {
    nodes: Array.isArray(doc.nodes) ? doc.nodes : [],
    edges: Array.isArray(doc.edges) ? doc.edges : []
  };
  return `${JSON.stringify(normalized, null, 2)}\n`;
}
