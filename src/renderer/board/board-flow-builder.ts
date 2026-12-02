import { MarkerType, type Edge } from "@xyflow/react";
import type {
  BookContextInfo,
  StoryCanvasPage,
  WorkspaceMode
} from "../../shared/types";
import {
  buildGroupSparkline,
  CARD_WIDTH,
  projectPageForCollapsedGroups
} from "./board-hierarchy";
import {
  isBoardLinkActiveFile,
  isBrokenBoardLink,
  type BookMdChoice
} from "./board-utils";
import type { StoryCardFlowNode } from "./StoryCardNode";
import type { StoryGroupFlowNode } from "./StoryGroupNode";

export type StoryFlowNode = StoryCardFlowNode | StoryGroupFlowNode;

export interface BuildStoryFlowHandlers {
  onOpenFile: (bookRelPath: string) => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onRebindLink: (nodeId: string, nextBookRelPath?: string) => void;
  onToggleCollapse: (nodeId: string) => void;
  onUnpackGroup: (nodeId: string) => void;
  onResizeGroup: (nodeId: string, width: number, height: number, x: number, y: number) => void;
}

export function buildStoryFlowGraph(
  page: StoryCanvasPage,
  ctx: {
    activeBook: BookContextInfo;
    mode: WorkspaceMode;
    activeRelPath: string | null;
    summariesByRelPath: Record<string, string>;
    mdChoices: ReadonlyArray<BookMdChoice>;
  },
  handlers: BuildStoryFlowHandlers
): { nodes: StoryFlowNode[]; edges: Edge[] } {
  const projected = projectPageForCollapsedGroups(page);
  const childCountByGroup = new Map<string, number>();
  for (const n of page.nodes) {
    if (n.parentId) {
      childCountByGroup.set(n.parentId, (childCountByGroup.get(n.parentId) ?? 0) + 1);
    }
  }

  const nodes: StoryFlowNode[] = projected.visibleNodes.map((node) => {
    if (node.kind === "group") {
      const collapsed = Boolean(node.collapsed);
      const w = collapsed ? CARD_WIDTH : (node.expandedSize?.width ?? 420);
      const h = collapsed ? 104 : (node.expandedSize?.height ?? 260);
      return {
        id: node.id,
        type: "storyGroup",
        position: { x: node.position.x, y: node.position.y },
        ...(node.parentId ? { parentId: node.parentId } : {}),
        style: { width: w, height: h, ...(collapsed ? {} : { zIndex: 0 }) },
        data: {
          nodeId: node.id,
          title: node.title,
          summary: node.summary,
          color: node.color,
          collapsed,
          childCount: childCountByGroup.get(node.id) ?? 0,
          sparkline: collapsed ? buildGroupSparkline(node.id, page.nodes) : null,
          onToggleCollapse: handlers.onToggleCollapse,
          onEditNode: handlers.onEditNode,
          onUnpackGroup: handlers.onUnpackGroup,
          onDeleteNode: handlers.onDeleteNode,
          onResizeGroup: handlers.onResizeGroup
        }
      };
    }

    const docPreview = node.linkedRelPath ? ctx.summariesByRelPath[node.linkedRelPath] : undefined;
    return {
      id: node.id,
      type: "storyCard",
      position: { x: node.position.x, y: node.position.y },
      ...(node.parentId ? { parentId: node.parentId } : {}),
      style: { width: CARD_WIDTH, zIndex: 2 },
      data: {
        nodeId: node.id,
        title: node.title,
        summary: node.summary,
        docPreview,
        color: node.color,
        linkedRelPath: node.linkedRelPath,
        isBrokenLink: isBrokenBoardLink(node.linkedRelPath, ctx.mdChoices),
        mdChoices: ctx.mdChoices,
        isActiveFile: isBoardLinkActiveFile(
          ctx.activeRelPath,
          ctx.activeBook,
          ctx.mode,
          node.linkedRelPath
        ),
        onOpenFile: handlers.onOpenFile,
        onEditNode: handlers.onEditNode,
        onDeleteNode: handlers.onDeleteNode,
        onRebindLink: handlers.onRebindLink
      }
    };
  });

  const edgeType = page.edgeStyle === "smooth" ? "default" : "smoothstep";
  const edges: Edge[] = projected.redirectedEdges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: "right",
    targetHandle: "left",
    label: edge.label,
    type: edgeType,
    animated: Boolean(edge.dashed),
    style: {
      strokeWidth: 1.7,
      stroke: "var(--accent-primary)",
      ...(edge.dashed ? { strokeDasharray: "6 4" } : {})
    },
    labelStyle: { fill: "var(--text-primary)", fontSize: 11, fontWeight: 500 },
    labelBgStyle: { fill: "var(--bg-surface)", fillOpacity: 0.92 },
    labelBgPadding: [6, 3] as [number, number],
    labelBgBorderRadius: 4,
    markerEnd: { type: MarkerType.ArrowClosed, color: "var(--accent-primary)" }
  }));

  return { nodes, edges };
}
