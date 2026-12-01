import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent
} from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type NodeTypes,
  type OnNodeDrag
} from "@xyflow/react";
import { Plus, Tags } from "lucide-react";
import type {
  BookContextInfo,
  BookVisualBoard,
  StorylineCard,
  StorylineEdge,
  StorylineLane,
  WorkspaceSnapshot
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  BOARD_PALETTE_COLORS,
  collectBookMdChoices,
  createBoardItemId,
  FILE_DND_MIME,
  openBoardLinkedFile,
  type DraggedBookFilePayload
} from "./board-utils";
import { StorylineCardNode, type StorylineFlowNode } from "./StorylineCardNode";
import {
  buildStorylineFlowEdges,
  buildStorylineFlowNodes,
  StorylineCardInspector,
  StorylineEdgeInspector,
  StorylineLanePanel
} from "./StorylineInspectors";

export interface StorylineFlowTabProps {
  board: BookVisualBoard;
  snapshot: WorkspaceSnapshot;
  activeBook: BookContextInfo;
  activeRelPath: string | null;
  isPopout?: boolean;
  isMaximized?: boolean;
}

const NODE_TYPES: NodeTypes = {
  storylineCard: StorylineCardNode
};

function StorylineFlowInner({
  board,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false,
  isMaximized = false
}: StorylineFlowTabProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const { screenToFlowPosition } = useReactFlow();

  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [showLanesPanel, setShowLanesPanel] = useState(false);
  const [newLaneName, setNewLaneName] = useState("");
  const [newLaneColor, setNewLaneColor] = useState(BOARD_PALETTE_COLORS[0].color);

  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const handleOpenFile = useCallback(
    (bookRelPath: string) => {
      void openBoardLinkedFile(activeBook, snapshot.mode, bookRelPath, isPopout);
    },
    [activeBook, snapshot.mode, isPopout]
  );

  const handleEditCard = useCallback((cardId: string) => {
    setEditingEdgeId(null);
    setEditingCardId(cardId);
  }, []);

  const handleDeleteCard = useCallback(
    (cardId: string) => {
      if (editingCardId === cardId) setEditingCardId(null);
      void patchBoard([{ op: "deleteCard", id: cardId }], (prev) => ({
        ...prev,
        storylineBoard: {
          ...prev.storylineBoard,
          cards: prev.storylineBoard.cards.filter((c) => c.id !== cardId),
          edges: prev.storylineBoard.edges.filter((e) => e.source !== cardId && e.target !== cardId)
        }
      }));
    },
    [editingCardId, patchBoard]
  );

  const handleRebindCardLink = useCallback(
    (cardId: string, nextBookRelPath?: string) => {
      const existing = board.storylineBoard.cards.find((c) => c.id === cardId);
      if (!existing) return;
      const updated: StorylineCard = {
        ...existing,
        linkedRelPath: nextBookRelPath || undefined
      };
      void patchBoard([{ op: "upsertCard", card: updated }], (prev) => ({
        ...prev,
        storylineBoard: {
          ...prev.storylineBoard,
          cards: prev.storylineBoard.cards.map((c) => (c.id === cardId ? updated : c))
        }
      }));
    },
    [board.storylineBoard.cards, patchBoard]
  );

  const initialNodes = useMemo(
    () =>
      buildStorylineFlowNodes(board, activeBook, snapshot.mode, activeRelPath, mdChoices, {
        onOpenFile: handleOpenFile,
        onEditCard: handleEditCard,
        onDeleteCard: handleDeleteCard,
        onRebindLink: handleRebindCardLink
      }),
    [
      board,
      activeBook,
      snapshot.mode,
      activeRelPath,
      mdChoices,
      handleOpenFile,
      handleEditCard,
      handleDeleteCard,
      handleRebindCardLink
    ]
  );
  const initialEdges = useMemo(() => buildStorylineFlowEdges(board), [board]);

  const [nodes, setNodes, onNodesChange] = useNodesState<StorylineFlowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);

  useEffect(() => setNodes(initialNodes), [initialNodes, setNodes]);
  useEffect(() => setEdges(initialEdges), [initialEdges, setEdges]);

  const createCardAt = useCallback(
    (pos: { x: number; y: number }, init?: Partial<StorylineCard>) => {
      const defaultLaneId = board.storylineBoard.lanes[0]?.id;
      const card: StorylineCard = {
        id: createBoardItemId("card"),
        title: init?.title?.trim() || "新剧情节点",
        ...(init?.summary ? { summary: init.summary } : {}),
        ...(init?.laneId ?? defaultLaneId ? { laneId: init?.laneId ?? defaultLaneId } : {}),
        ...(init?.linkedRelPath ? { linkedRelPath: init.linkedRelPath } : {}),
        position: { x: Math.round(pos.x), y: Math.round(pos.y) },
        width: 236
      };
      setEditingEdgeId(null);
      setEditingCardId(card.id);
      void patchBoard([{ op: "upsertCard", card }], (prev) => ({
        ...prev,
        storylineBoard: {
          ...prev.storylineBoard,
          cards: [...prev.storylineBoard.cards, card]
        }
      }));
    },
    [board.storylineBoard.lanes, patchBoard]
  );

  const handlePaneDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target || !target.classList.contains("react-flow__pane")) return;
    createCardAt(screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes(FILE_DND_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    const raw = e.dataTransfer.getData(FILE_DND_MIME);
    if (!raw) return;
    e.preventDefault();
    try {
      const payload = JSON.parse(raw) as DraggedBookFilePayload;
      if (!payload.bookRelPath || !payload.bookRelPath.toLowerCase().endsWith(".md")) return;
      const title = payload.name.replace(/\.md$/i, "").trim() || payload.bookRelPath;
      createCardAt(screenToFlowPosition({ x: e.clientX, y: e.clientY }), {
        title,
        linkedRelPath: payload.bookRelPath
      });
    } catch {
      // ignore invalid drag payload
    }
  };

  const handleNodeDragStop: OnNodeDrag<StorylineFlowNode> = useCallback(
    (_event, movedNode) => {
      const existing = board.storylineBoard.cards.find((c) => c.id === movedNode.id);
      if (!existing) return;
      const nextX = Math.round(movedNode.position.x);
      const nextY = Math.round(movedNode.position.y);
      if (existing.position.x === nextX && existing.position.y === nextY) return;
      const updated: StorylineCard = { ...existing, position: { x: nextX, y: nextY } };
      void patchBoard([{ op: "upsertCard", card: updated }], (prev) => ({
        ...prev,
        storylineBoard: {
          ...prev.storylineBoard,
          cards: prev.storylineBoard.cards.map((c) => (c.id === updated.id ? updated : c))
        }
      }));
    },
    [board.storylineBoard.cards, patchBoard]
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      const newEdge: StorylineEdge = {
        id: createBoardItemId("edge"),
        source: conn.source,
        target: conn.target,
        label: "推进"
      };
      setEditingCardId(null);
      setEditingEdgeId(newEdge.id);
      void patchBoard([{ op: "upsertEdge", edge: newEdge }], (prev) => ({
        ...prev,
        storylineBoard: {
          ...prev.storylineBoard,
          edges: [...prev.storylineBoard.edges, newEdge]
        }
      }));
    },
    [patchBoard]
  );

  const editingCard = editingCardId
    ? board.storylineBoard.cards.find((c) => c.id === editingCardId) ?? null
    : null;
  const editingEdge = editingEdgeId
    ? board.storylineBoard.edges.find((e) => e.id === editingEdgeId) ?? null
    : null;

  const updateCard = (nextCard: StorylineCard) => {
    void patchBoard([{ op: "upsertCard", card: nextCard }], (prev) => ({
      ...prev,
      storylineBoard: {
        ...prev.storylineBoard,
        cards: prev.storylineBoard.cards.map((c) => (c.id === nextCard.id ? nextCard : c))
      }
    }));
  };

  const updateEdge = (nextEdge: StorylineEdge) => {
    void patchBoard([{ op: "upsertEdge", edge: nextEdge }], (prev) => ({
      ...prev,
      storylineBoard: {
        ...prev.storylineBoard,
        edges: prev.storylineBoard.edges.map((e) => (e.id === nextEdge.id ? nextEdge : e))
      }
    }));
  };

  const deleteEdge = (edgeId: string) => {
    if (editingEdgeId === edgeId) setEditingEdgeId(null);
    void patchBoard([{ op: "deleteEdge", id: edgeId }], (prev) => ({
      ...prev,
      storylineBoard: {
        ...prev.storylineBoard,
        edges: prev.storylineBoard.edges.filter((e) => e.id !== edgeId)
      }
    }));
  };

  const addLane = () => {
    const clean = newLaneName.trim();
    if (!clean) return;
    const lane: StorylineLane = { id: createBoardItemId("lane"), name: clean, color: newLaneColor };
    setNewLaneName("");
    void patchBoard([{ op: "upsertLane", lane }], (prev) => ({
      ...prev,
      storylineBoard: { ...prev.storylineBoard, lanes: [...prev.storylineBoard.lanes, lane] }
    }));
  };

  const updateLane = (lane: StorylineLane) => {
    void patchBoard([{ op: "upsertLane", lane }], (prev) => ({
      ...prev,
      storylineBoard: {
        ...prev.storylineBoard,
        lanes: prev.storylineBoard.lanes.map((l) => (l.id === lane.id ? lane : l))
      }
    }));
  };

  const deleteLane = (laneId: string) => {
    void patchBoard([{ op: "deleteLane", id: laneId }], (prev) => ({
      ...prev,
      storylineBoard: {
        ...prev.storylineBoard,
        lanes: prev.storylineBoard.lanes.filter((l) => l.id !== laneId)
      }
    }));
  };

  return (
    <div className="ns-board-view">
      <div className="ns-board-toolbar">
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={() => {
            const count = board.storylineBoard.cards.length;
            createCardAt({ x: 60 + (count % 4) * 260, y: 40 + Math.floor(count / 4) * 145 });
          }}
        >
          <Plus size={13} />
          <span>新增卡片</span>
        </button>

        <button
          type="button"
          className={`ns-btn ns-btn-compact ${showLanesPanel ? "is-active" : ""}`}
          onClick={() => setShowLanesPanel((v) => !v)}
        >
          <Tags size={13} />
          <span>故事线标签 ({board.storylineBoard.lanes.length})</span>
        </button>

        <div className="ns-lane-chips">
          {board.storylineBoard.lanes.map((lane) => (
            <span
              key={lane.id}
              className="ns-lane-chip"
              style={{
                ["--lane" as string]: lane.color,
                borderColor: lane.color,
                color: "color-mix(in srgb, var(--lane) 65%, var(--text-primary))"
              }}
            >
              <span className="ns-lane-dot" style={{ backgroundColor: lane.color }} />
              {lane.name}
            </span>
          ))}
        </div>

        <div className="ns-flex-spacer" />
        <span className="ns-board-hint">双击空白处建卡 · 从目录树拖入 .md 图标生成卡片</span>
      </div>

      {showLanesPanel && (
        <StorylineLanePanel
          lanes={board.storylineBoard.lanes}
          newLaneName={newLaneName}
          newLaneColor={newLaneColor}
          onNewLaneNameChange={setNewLaneName}
          onNewLaneColorChange={setNewLaneColor}
          onAddLane={addLane}
          onUpdateLane={updateLane}
          onDeleteLane={deleteLane}
        />
      )}

      <div
        className="ns-flow-canvas-wrap"
        onDoubleClick={handlePaneDoubleClick}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <ReactFlow
          className={theme === "dark" ? "dark" : "light"}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          connectionMode={ConnectionMode.Loose}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={handleNodeDragStop}
          onConnect={handleConnect}
          onNodeClick={(_e, node) => {
            setEditingEdgeId(null);
            setEditingCardId(node.id);
          }}
          onEdgeClick={(_e, edge) => {
            setEditingCardId(null);
            setEditingEdgeId(edge.id);
          }}
          onPaneClick={() => {
            setEditingCardId(null);
            setEditingEdgeId(null);
          }}
          fitView
          fitViewOptions={{ padding: 0.25 }}
          deleteKeyCode={null}
          minZoom={0.25}
          maxZoom={1.8}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
          <Controls showInteractive={false} />
          {(isMaximized || isPopout) && (
            <MiniMap zoomable pannable style={{ width: 132, height: 88 }} />
          )}
        </ReactFlow>

        {board.storylineBoard.cards.length === 0 && (
          <div className="ns-flow-empty-overlay">
            <div className="ns-flow-empty-card">
              <h4>开始编排故事线</h4>
              <p>
                双击空白处新建卡片，或从左侧目录树拖拽 <code>.md</code> 文件到此生成绑定节点
              </p>
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-primary"
                onClick={() => createCardAt({ x: 80, y: 60 })}
              >
                <Plus size={13} />
                <span>新增卡片</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {editingCard && (
        <StorylineCardInspector
          card={editingCard}
          lanes={board.storylineBoard.lanes}
          mdChoices={mdChoices}
          onUpdateCard={updateCard}
          onClose={() => setEditingCardId(null)}
        />
      )}

      {editingEdge && (
        <StorylineEdgeInspector
          edge={editingEdge}
          onUpdateEdge={updateEdge}
          onDeleteEdge={deleteEdge}
          onClose={() => setEditingEdgeId(null)}
        />
      )}
    </div>
  );
}

export function StorylineFlowTab(props: StorylineFlowTabProps) {
  return (
    <ReactFlowProvider>
      <StorylineFlowInner {...props} />
    </ReactFlowProvider>
  );
}
