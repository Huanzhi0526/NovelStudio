import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph from "force-graph";
import {
  ArrowsClockwise,
  ArrowsOutSimple,
  MagnifyingGlass,
  ShareNetwork,
  WarningCircle
} from "@phosphor-icons/react";
import type { EntityGraphData, EntityGraphNode } from "../../shared/types";
import { MinimalCheck } from "../components/ui/MinimalCheck";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  buildAdjacencyMap,
  drawEntityLinkLabel,
  drawEntityNode,
  getThemePalette,
  resolveLinkColor,
  resolveLinkWidth
} from "./entity-graph-layout";
import {
  fitGraphViewport,
  MAX_GRAPH_ZOOM,
  type ForceLink,
  type ForceNode
} from "./graph-viewport";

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
  const fetchSeqRef = useRef(0);
  const hasActiveBook = Boolean(activeBook);

  searchQueryRef.current = searchQuery.trim().toLowerCase();

  useEffect(() => {
    paletteRef.current = getThemePalette();
  }, [theme]);

  const fetchGraph = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !activeBook) return;
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    const res = await api.graph.getEntityGraph({
      bookId: activeBook.id,
      bookRoot: activeBook.bookRoot,
      includeOutline
    });
    if (seq !== fetchSeqRef.current) return;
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

  const adjacencyMap = useMemo(() => buildAdjacencyMap(graphData), [graphData]);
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
      .linkColor((link) => resolveLinkColor(link, paletteRef.current, hoveredIdRef.current))
      .linkWidth((link) => resolveLinkWidth(link, hoveredIdRef.current))
      .nodeCanvasObjectMode(() => "replace")
      .nodeCanvasObject((node, ctx, globalScale) =>
        drawEntityNode(
          node,
          ctx,
          globalScale,
          paletteRef.current,
          hoveredIdRef.current,
          neighborSetRef.current,
          searchQueryRef.current
        )
      )
      .linkCanvasObjectMode(() => "after")
      .linkCanvasObject((link, ctx, globalScale) =>
        drawEntityLinkLabel(link, ctx, globalScale, paletteRef.current, hoveredIdRef.current)
      );

    let paused = false;
    const syncPlayback = (visibleRect: DOMRect) => {
      const shouldPause = document.hidden || visibleRect.width <= 0 || visibleRect.height <= 0;
      if (shouldPause && !paused) {
        paused = true;
        fg.pauseAnimation();
      } else if (!shouldPause && paused) {
        paused = false;
        fg.resumeAnimation();
      }
    };

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        fg.width(Math.floor(rect.width)).height(Math.floor(rect.height));
      }
      syncPlayback(rect);
    };
    const onVisibilityChange = () => {
      syncPlayback(container.getBoundingClientRect());
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      ro.disconnect();
      fg._destructor();
      fgRef.current = null;
    };
  }, [hasActiveBook]);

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
  }, [graphData, hasActiveBook]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    paletteRef.current = getThemePalette();
    fg.backgroundColor(paletteRef.current.bgCanvas);
    // Trigger an immediate repaint even after force simulation cooldown pauses.
    fg.nodeCanvasObject(fg.nodeCanvasObject());
  }, [theme]);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    // Repaint filter highlight without forcing style recalculation.
    fg.nodeCanvasObject(fg.nodeCanvasObject());
  }, [searchQuery]);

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
          <ShareNetwork size={14} style={{ color: "var(--accent-primary)" }} />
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
            <MagnifyingGlass size={12} />
            <input
              type="text"
              placeholder="过滤角色 / 设定…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <MinimalCheck
            className="ns-checkbox-inline"
            checked={includeOutline}
            onChange={setIncludeOutline}
            label="纳入大纲"
          />

          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => fitGraphViewport(fgRef.current, liveNodesRef.current, hostRef.current)}
            title="居中缩放适配全图"
          >
            <ArrowsOutSimple size={12} />
            <span>居中</span>
          </button>

          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void fetchGraph()}
            disabled={loading}
            title="重新扫描人物与设定"
          >
            <ArrowsClockwise size={12} />
            <span>{loading ? "扫描中…" : "刷新"}</span>
          </button>
        </div>
      </div>

      <div className="ns-graph-stage">
        <div ref={hostRef} className="ns-graph-canvas-host" />

        {error && (
          <div className="ns-graph-overlay-card is-error">
            <WarningCircle size={15} />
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
