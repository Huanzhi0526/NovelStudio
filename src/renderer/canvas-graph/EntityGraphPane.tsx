import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph from "force-graph";
import { AlertCircle, Maximize2, RefreshCw, Search, Share2 } from "lucide-react";
import type { EntityGraphData, EntityGraphNode } from "../../shared/types";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  fitGraphViewport,
  MAX_GRAPH_ZOOM,
  type ForceLink,
  type ForceNode
} from "./graph-viewport";

function getThemePalette() {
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

function getEndpointId(endpoint: string | ForceNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

export function EntityGraphPane() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const theme = useWorkspaceStore((s) => s.theme);

  const activeBook = useMemo(() => {
    if (!snapshot || snapshot.books.length === 0) return null;
    return snapshot.books.find((b) => b.id === activeBookId) ?? snapshot.books[0];
  }, [snapshot, activeBookId]);

  const [includeOutline, setIncludeOutline] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [graphData, setGraphData] = useState<EntityGraphData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<EntityGraphNode | null>(null);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraph<ForceNode, ForceLink> | null>(null);
  const liveNodesRef = useRef<ForceNode[]>([]);
  const pendingInitialFitRef = useRef(false);
  const hoveredIdRef = useRef<string | null>(null);
  const neighborSetRef = useRef<Set<string>>(new Set());
  const adjacencyMapRef = useRef<Map<string, Set<string>>>(new Map());
  const searchQueryRef = useRef<string>("");
  const paletteRef = useRef(getThemePalette());

  searchQueryRef.current = searchQuery.trim().toLowerCase();

  useEffect(() => {
    paletteRef.current = getThemePalette();
  }, [theme]);

  const fetchGraph = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !activeBook) return;
    setLoading(true);
    setError(null);
    const res = await api.graph.getEntityGraph({
      bookId: activeBook.id,
      bookRoot: activeBook.bookRoot,
      includeOutline
    });
    if (!res.ok) {
      setError(res.error);
      setLoading(false);
      return;
    }
    setGraphData(res.data);
    setLoading(false);
  }, [activeBook, includeOutline]);

  useEffect(() => {
    void fetchGraph();
  }, [fetchGraph]);

  const adjacencyMap = useMemo(() => {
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
  }, [graphData]);

  adjacencyMapRef.current = adjacencyMap;

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const fg = new ForceGraph<ForceNode, ForceLink>(container);
    fgRef.current = fg;

    fg.nodeId("id")
      .minZoom(0.25)
      .maxZoom(MAX_GRAPH_ZOOM)
      .nodeRelSize(6)
      .nodeVal((n) => 2 + Math.min(8, n.degree || 0))
      .linkDirectionalArrowLength(4.5)
      .linkDirectionalArrowRelPos(0.86)
      .linkCurvature(0.1)
      .d3AlphaDecay(0.03)
      .d3VelocityDecay(0.32)
      .cooldownTicks(140)
      .onEngineStop(() => {
        if (pendingInitialFitRef.current) {
          pendingInitialFitRef.current = false;
          fitGraphViewport(fgRef.current, liveNodesRef.current, hostRef.current);
        }
      })
      .onNodeHover((node) => {
        container.style.cursor = node ? "pointer" : "grab";
        hoveredIdRef.current = node ? node.id : null;
        if (node) {
          const neighbors = new Set<string>(adjacencyMapRef.current.get(node.id) ?? []);
          neighbors.add(node.id);
          neighborSetRef.current = neighbors;
          setHoveredNode(node);
        } else {
          neighborSetRef.current = new Set();
          setHoveredNode(null);
        }
      })
      .onNodeClick((node) => {
        if (node?.workspaceRelPath) {
          void openWorkspaceTab(node.workspaceRelPath);
        }
      })
      .linkColor((link) => {
        const pal = paletteRef.current;
        const hId = hoveredIdRef.current;
        if (hId) {
          const sId = getEndpointId(link.source);
          const tId = getEndpointId(link.target);
          if (sId !== hId && tId !== hId) {
            return pal.dimLink;
          }
          return link.origin === "yaml_relation" ? pal.character : pal.setting;
        }
        return pal.borderDefault;
      })
      .linkWidth((link) => {
        const hId = hoveredIdRef.current;
        if (!hId) return 1.3;
        const sId = getEndpointId(link.source);
        const tId = getEndpointId(link.target);
        return sId === hId || tId === hId ? 2.2 : 0.8;
      })
      .nodeCanvasObjectMode(() => "replace")
      .nodeCanvasObject((node, ctx, globalScale) => {
        const pal = paletteRef.current;
        const x = node.x ?? 0;
        const y = node.y ?? 0;
        const radius = Math.sqrt(Math.max(2, 2 + Math.min(8, node.degree || 0))) * 3.4;

        const baseColor =
          node.kind === "character"
            ? pal.character
            : node.kind === "outline"
              ? pal.outline
              : pal.setting;

        const hId = hoveredIdRef.current;
        const q = searchQueryRef.current;
        const matchesSearch =
          !q ||
          node.title.toLowerCase().includes(q) ||
          node.aliases.some((a) => a.toLowerCase().includes(q)) ||
          node.summary.toLowerCase().includes(q);
        const isNeighbor = !hId || neighborSetRef.current.has(node.id);
        const dimmed = (!isNeighbor || !matchesSearch) && hId !== node.id;

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.2 : 1;

        if (hId === node.id || (q && matchesSearch)) {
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
      })
      .linkCanvasObjectMode(() => "after")
      .linkCanvasObject((link, ctx, globalScale) => {
        if (!link.label || globalScale < 0.55) return;
        const s = typeof link.source === "object" ? link.source : null;
        const t = typeof link.target === "object" ? link.target : null;
        if (!s || !t || s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
          return;
        }

        const hId = hoveredIdRef.current;
        const sId = getEndpointId(link.source);
        const tId = getEndpointId(link.target);
        if (hId && sId !== hId && tId !== hId) return;

        const pal = paletteRef.current;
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
      });

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        fg.width(Math.floor(rect.width)).height(Math.floor(rect.height));
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    return () => {
      ro.disconnect();
      fg._destructor();
      fgRef.current = null;
    };
  }, []);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || !graphData) return;
    paletteRef.current = getThemePalette();
    fg.backgroundColor(paletteRef.current.bgCanvas);
    const clonedNodes: ForceNode[] = graphData.nodes.map((n) => ({ ...n }));
    liveNodesRef.current = clonedNodes;
    pendingInitialFitRef.current = clonedNodes.length > 0;
    fg.graphData({
      nodes: clonedNodes,
      links: graphData.links.map((l) => ({ ...l }))
    });
    const timer = setTimeout(() => {
      fitGraphViewport(fgRef.current, liveNodesRef.current, hostRef.current);
    }, 280);
    return () => clearTimeout(timer);
  }, [graphData]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    paletteRef.current = getThemePalette();
    fg.backgroundColor(paletteRef.current.bgCanvas);
    // Trigger an immediate repaint even after force simulation cooldown pauses.
    fg.nodeCanvasObject(fg.nodeCanvasObject());
  }, [theme, searchQuery]);

  if (!activeBook) {
    return (
      <div className="ns-editor-empty">
        请先打开一本小说，再查看人物与设定关系图谱。
      </div>
    );
  }

  return (
    <div className="ns-editor-pane ns-graph-pane">
      <div className="ns-editor-subbar ns-graph-toolbar">
        <div className="ns-editor-subbar-left">
          <Share2 size={14} style={{ color: "var(--accent-primary)" }} />
          <span className="ns-pane-title">《{activeBook.title}》人物与设定关系图谱</span>
          <div className="ns-graph-legend">
            <span className="ns-legend-item">
              <i className="ns-legend-dot is-character" /> 人物
            </span>
            <span className="ns-legend-item">
              <i className="ns-legend-dot is-setting" /> 设定
            </span>
            {includeOutline && (
              <span className="ns-legend-item">
                <i className="ns-legend-dot is-outline" /> 大纲
              </span>
            )}
          </div>
        </div>

        <div className="ns-editor-subbar-right">
          <div className="ns-graph-search">
            <Search size={12} />
            <input
              type="text"
              placeholder="过滤角色 / 设定…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <label className="ns-checkbox-inline">
            <input
              type="checkbox"
              checked={includeOutline}
              onChange={(e) => setIncludeOutline(e.target.checked)}
            />
            <span>纳入大纲</span>
          </label>

          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => fitGraphViewport(fgRef.current, liveNodesRef.current, hostRef.current)}
            title="居中缩放适配全图"
          >
            <Maximize2 size={12} />
            <span>居中</span>
          </button>

          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void fetchGraph()}
            disabled={loading}
            title="重新扫描人物与设定"
          >
            <RefreshCw size={12} />
            <span>{loading ? "扫描中…" : "刷新"}</span>
          </button>
        </div>
      </div>

      <div className="ns-graph-stage">
        <div ref={hostRef} className="ns-graph-canvas-host" />

        {error && (
          <div className="ns-graph-overlay-card is-error">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        {!loading && !error && graphData && graphData.nodes.length === 0 && (
          <div className="ns-graph-overlay-card">
            当前作品的 <code>人物/</code> 与 <code>设定/</code> 目录暂无 Markdown 实体卡
          </div>
        )}

        {hoveredNode && (
          <div className="ns-graph-hover-card">
            <div className="ns-graph-hover-head">
              <span
                className={`ns-kind-pill ${
                  hoveredNode.kind === "character"
                    ? "is-character"
                    : hoveredNode.kind === "outline"
                      ? "is-outline"
                      : "is-setting"
                }`}
              >
                {hoveredNode.kind === "character"
                  ? "人物"
                  : hoveredNode.kind === "outline"
                    ? "大纲"
                    : "设定"}
              </span>
              <strong>{hoveredNode.title}</strong>
              <span className="ns-status-muted">关联 {hoveredNode.degree}</span>
            </div>
            {hoveredNode.aliases.length > 0 && (
              <div className="ns-graph-hover-aliases">
                别名：{hoveredNode.aliases.join("、")}
              </div>
            )}
            <p className="ns-graph-hover-summary">
              {hoveredNode.summary || "（暂无正文摘要）"}
            </p>
            <div className="ns-graph-hover-hint">单击节点即可打开 {hoveredNode.bookRelPath}</div>
          </div>
        )}
      </div>
    </div>
  );
}
