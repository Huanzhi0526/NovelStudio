import type ForceGraph from "force-graph";
import type { LinkObject, NodeObject } from "force-graph";
import type { EntityGraphLink, EntityGraphNode } from "../../shared/types";

export type ForceNode = NodeObject & EntityGraphNode;
export type ForceLink = LinkObject<ForceNode> &
  Omit<EntityGraphLink, "source" | "target"> & {
    source: string | ForceNode;
    target: string | ForceNode;
  };

export const MAX_GRAPH_ZOOM = 2.2;
const SINGLE_NODE_ZOOM = 1.35;
const FEW_NODES_MAX_ZOOM = 1.65;

let measureCtx: CanvasRenderingContext2D | null | undefined;

function estimateNodeLabelHalfWidth(title: string): number {
  if (!title) return 36;
  if (typeof document !== "undefined") {
    if (measureCtx === undefined) {
      const canvas = document.createElement("canvas");
      measureCtx = canvas.getContext("2d");
    }
    if (measureCtx) {
      measureCtx.font = "500 12px sans-serif";
      return Math.max(36, measureCtx.measureText(title).width / 2 + 12);
    }
  }
  return Math.max(36, title.length * 6.5 + 12);
}

export function fitGraphViewport(
  fg: ForceGraph<ForceNode, ForceLink> | null,
  nodes: readonly ForceNode[],
  container: HTMLElement | null
): void {
  if (!fg || nodes.length === 0) return;

  const rect = container?.getBoundingClientRect();
  const w = rect && rect.width > 0 ? rect.width : 640;
  const h = rect && rect.height > 0 ? rect.height : 420;

  if (nodes.length === 1) {
    const node = nodes[0];
    const nx = node.x ?? 0;
    const ny = node.y ?? 0;
    const halfLabelW = estimateNodeLabelHalfWidth(node.title);
    const spanX = Math.max(140, halfLabelW * 2 + 64);
    const targetZoom = Math.min(SINGLE_NODE_ZOOM, Math.max(0.45, Math.min(w / spanX, h / 140)));
    fg.centerAt(nx, ny + 10, 280);
    fg.zoom(targetZoom, 280);
    return;
  }

  if (nodes.length <= 3) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      const radius = Math.sqrt(Math.max(2, 2 + Math.min(8, n.degree || 0))) * 3.4;
      const halfW = Math.max(radius + 8, estimateNodeLabelHalfWidth(n.title));
      if (x - halfW < minX) minX = x - halfW;
      if (x + halfW > maxX) maxX = x + halfW;
      if (y - radius - 8 < minY) minY = y - radius - 8;
      if (y + radius + 24 > maxY) maxY = y + radius + 24;
    }

    const spanX = Math.max(120, maxX - minX + 64);
    const spanY = Math.max(100, maxY - minY + 64);
    const targetZoom = Math.min(
      FEW_NODES_MAX_ZOOM,
      Math.max(0.45, Math.min(w / spanX, h / spanY))
    );
    fg.centerAt((minX + maxX) / 2, (minY + maxY) / 2, 280);
    fg.zoom(targetZoom, 280);
    return;
  }

  fg.zoomToFit(320, 56);
}
