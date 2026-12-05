import type { EntityGraphData } from "../../shared/types";
import type { ForceLink, ForceNode } from "./graph-viewport";

export interface ThemePalette {
  bgCanvas: string;
  bgSurface: string;
  textPrimary: string;
  textSecondary: string;
  borderDefault: string;
  dimLink: string;
  character: string;
  setting: string;
  outline: string;
}

export function getThemePalette(): ThemePalette {
  const cs = getComputedStyle(document.documentElement);
  const readVar = (name: string) => cs.getPropertyValue(name).trim();
  return {
    bgCanvas: readVar("--bg-canvas"),
    bgSurface: readVar("--bg-surface"),
    textPrimary: readVar("--text-primary"),
    textSecondary: readVar("--text-secondary"),
    borderDefault: readVar("--border-default"),
    dimLink: readVar("--graph-dim-link"),
    character: readVar("--entity-character"),
    setting: readVar("--entity-setting"),
    outline: readVar("--entity-outline")
  };
}

export function getEndpointId(endpoint: string | ForceNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

export function buildAdjacencyMap(graphData: EntityGraphData | null): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  if (!graphData) return map;
  for (const link of graphData.links) {
    const sSet = map.get(link.source) ?? new Set<string>();
    sSet.add(link.target);
    map.set(link.source, sSet);
    const tSet = map.get(link.target) ?? new Set<string>();
    tSet.add(link.source);
    map.set(link.target, tSet);
  }
  return map;
}

export function resolveLinkColor(
  link: ForceLink,
  pal: ThemePalette,
  hoveredId: string | null
): string {
  if (hoveredId) {
    const sId = getEndpointId(link.source);
    const tId = getEndpointId(link.target);
    if (sId !== hoveredId && tId !== hoveredId) {
      return pal.dimLink;
    }
    return link.origin === "yaml_relation" ? pal.character : pal.setting;
  }
  return pal.borderDefault;
}

export function resolveLinkWidth(link: ForceLink, hoveredId: string | null): number {
  if (!hoveredId) return 1.3;
  const sId = getEndpointId(link.source);
  const tId = getEndpointId(link.target);
  return sId === hoveredId || tId === hoveredId ? 2.2 : 0.8;
}

export function drawEntityNode(
  node: ForceNode,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  pal: ThemePalette,
  hoveredId: string | null,
  neighbors: ReadonlySet<string>,
  query: string
): void {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const radius = Math.sqrt(Math.max(2, 2 + Math.min(8, node.degree || 0))) * 3.4;

  const baseColor =
    node.kind === "character"
      ? pal.character
      : node.kind === "outline"
        ? pal.outline
        : pal.setting;

  const matchesSearch =
    !query ||
    node.title.toLowerCase().includes(query) ||
    node.aliases.some((a) => a.toLowerCase().includes(query)) ||
    node.summary.toLowerCase().includes(query);
  const isNeighbor = !hoveredId || neighbors.has(node.id);
  const dimmed = (!isNeighbor || !matchesSearch) && hoveredId !== node.id;

  ctx.save();
  ctx.globalAlpha = dimmed ? 0.2 : 1;

  if (hoveredId === node.id || (query && matchesSearch)) {
    ctx.beginPath();
    ctx.arc(x, y, radius + 3.5, 0, Math.PI * 2);
    ctx.fillStyle = baseColor;
    ctx.globalAlpha = dimmed ? 0.15 : 0.26;
    ctx.fill();
    ctx.globalAlpha = dimmed ? 0.2 : 1;
  }

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = baseColor;
  ctx.fill();
  ctx.lineWidth = 1.5 / Math.max(0.6, globalScale);
  ctx.strokeStyle = pal.bgSurface;
  ctx.stroke();

  const fontSize = Math.max(9, Math.min(13, 12 / Math.sqrt(globalScale)));
  ctx.font = `500 ${fontSize}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = pal.textPrimary;
  ctx.fillText(node.title, x, y + radius + 3);
  ctx.restore();
}

export function drawEntityLinkLabel(
  link: ForceLink,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  pal: ThemePalette,
  hoveredId: string | null
): void {
  if (!link.label || globalScale < 0.55) return;
  const s = typeof link.source === "object" ? link.source : null;
  const t = typeof link.target === "object" ? link.target : null;
  if (!s || !t || s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
    return;
  }

  const sId = getEndpointId(link.source);
  const tId = getEndpointId(link.target);
  if (hoveredId && sId !== hoveredId && tId !== hoveredId) return;

  const midX = (s.x + t.x) / 2;
  const midY = (s.y + t.y) / 2;
  const fontSize = Math.max(8, Math.min(11, 10 / Math.sqrt(globalScale)));

  ctx.save();
  ctx.font = `500 ${fontSize}px sans-serif`;
  const textWidth = ctx.measureText(link.label).width;
  const padX = 4;
  const padY = 2;
  ctx.fillStyle = pal.bgSurface;
  ctx.globalAlpha = 0.88;
  ctx.fillRect(
    midX - textWidth / 2 - padX,
    midY - fontSize / 2 - padY,
    textWidth + padX * 2,
    fontSize + padY * 2
  );
  ctx.globalAlpha = 1;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = pal.textSecondary;
  ctx.fillText(link.label, midX, midY);
  ctx.restore();
}
