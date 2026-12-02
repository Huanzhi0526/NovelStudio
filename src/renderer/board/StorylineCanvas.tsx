import { useCallback, useEffect, useMemo, useState } from "react";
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
  type Edge,
  type NodeTypes,
  type OnSelectionChangeParams
} from "@xyflow/react";
import { Plus } from "lucide-react";
import type {
  BookContextInfo,
  BookVisualBoard,
  StoryCanvasPage,
  WorkspaceSnapshot
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { buildStoryFlowGraph, type StoryFlowNode } from "./board-flow-builder";
import { disablePresetKeepCards, disablePresetRemoveNodes } from "./board-preset-engine";
import { collectBookMdChoices, openBoardLinkedFile } from "./board-utils";
import { PacingGuideBackdrop } from "./PacingGuideBackdrop";
import { PresetDisableConfirmModal, StoryCanvasToolbar } from "./StoryCanvasToolbar";
import { StoryCardNode } from "./StoryCardNode";
import { StoryGroupNode } from "./StoryGroupNode";
import { StoryNodeInspector } from "./StoryNodeInspector";
import { useStorylineCanvasActions } from "./useStorylineCanvasActions";

export interface StorylineCanvasProps {
  board: BookVisualBoard;
  page: StoryCanvasPage;
  snapshot: WorkspaceSnapshot;
  activeBook: BookContextInfo;
  activeRelPath: string | null;
  isPopout?: boolean;
  isMaximized?: boolean;
}

const NODE_TYPES: NodeTypes = {
  storyCard: StoryCardNode,
  storyGroup: StoryGroupNode
};

function StorylineCanvasInner({
  board,
  page,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false,
  isMaximized = false
}: StorylineCanvasProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const summariesByRelPath = useBoardStore((s) => s.summariesByRelPath);
  const scratchpadOpen = useBoardStore((s) => s.scratchpadOpen);
  const toggleScratchpad = useBoardStore((s) => s.toggleScratchpad);
  const { screenToFlowPosition } = useReactFlow();

  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [presetDisableModalOpen, setPresetDisableModalOpen] = useState(false);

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

  const handleEditNode = useCallback((id: string) => {
    setEditingEdgeId(null);
    setEditingNodeId(id);
  }, []);

  const actions = useStorylineCanvasActions({
    board,
    page,
    activeBook,
    selectedNodeIds,
    editingNodeId,
    editingEdgeId,
    setEditingNodeId,
    setEditingEdgeId,
    setSelectedNodeIds,
    setPresetDisableModalOpen,
    screenToFlowPosition
  });

  const { nodes: initialNodes, edges: initialEdges } = useMemo(
    () =>
      buildStoryFlowGraph(
        page,
        { activeBook, mode: snapshot.mode, activeRelPath, summariesByRelPath, mdChoices },
        {
          onOpenFile: handleOpenFile,
          onEditNode: handleEditNode,
          onDeleteNode: actions.handleDeleteNode,
          onRebindLink: actions.handleRebindLink,
          onToggleCollapse: actions.handleToggleCollapse,
          onUnpackGroup: actions.handleUnpackGroup,
          onResizeGroup: actions.handleResizeGroup
        }
      ),
    [
      page,
      activeBook,
      snapshot.mode,
      activeRelPath,
      summariesByRelPath,
      mdChoices,
      handleOpenFile,
      handleEditNode,
      actions.handleDeleteNode,
      actions.handleRebindLink,
      actions.handleToggleCollapse,
      actions.handleUnpackGroup,
      actions.handleResizeGroup
    ]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<StoryFlowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);

  useEffect(() => setNodes(initialNodes), [initialNodes, setNodes]);
  useEffect(() => setEdges(initialEdges), [initialEdges, setEdges]);

  const editingNode = editingNodeId ? page.nodes.find((n) => n.id === editingNodeId) ?? null : null;
  const editingEdge = editingEdgeId ? page.edges.find((e) => e.id === editingEdgeId) ?? null : null;

  return (
    <div className="ns-board-view ns-storyline-main">
      <StoryCanvasToolbar
        page={page}
        selectedCount={selectedNodeIds.length}
        scratchpadCount={board.scratchpad.length}
        scratchpadOpen={scratchpadOpen}
        onAddCard={() =>
          actions.createNodeAt("card", {
            x: 80 + (page.nodes.length % 4) * 256,
            y: 70 + Math.floor(page.nodes.length / 4) * 140
          })
        }
        onAddGroup={() =>
          actions.createNodeAt("group", {
            x: 60 + (page.nodes.filter((n) => n.kind === "group").length % 3) * 440,
            y: 50
          })
        }
        onPackSelected={actions.handlePackSelected}
        onToggleEdgeStyle={() =>
          actions.updatePageInBoard((p) => ({
            ...p,
            edgeStyle: p.edgeStyle === "polyline" ? "smooth" : "polyline"
          }))
        }
        onTogglePacingGuides={() =>
          actions.updatePageInBoard((p) => ({ ...p, showPacingGuides: !p.showPacingGuides }))
        }
        onTogglePreset={() => void actions.handleTogglePreset()}
        onToggleScratchpad={toggleScratchpad}
      />

      <div
        className="ns-flow-canvas-wrap"
        onDoubleClick={actions.handlePaneDoubleClick}
        onDragOver={actions.handleDragOver}
        onDrop={actions.handleDrop}
      >
        <ReactFlow
          className={theme === "dark" ? "dark" : "light"}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          connectionMode={ConnectionMode.Loose}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={actions.handleNodeDragStop}
          onConnect={actions.handleConnect}
          onSelectionChange={(params: OnSelectionChangeParams) =>
            setSelectedNodeIds(params.nodes.map((n) => n.id))
          }
          onNodeClick={(_e, node) => {
            setEditingEdgeId(null);
            setEditingNodeId(node.id);
          }}
          onEdgeClick={(_e, edge) => {
            setEditingNodeId(null);
            setEditingEdgeId(edge.id);
          }}
          onPaneClick={() => {
            setEditingNodeId(null);
            setEditingEdgeId(null);
          }}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          deleteKeyCode={null}
          minZoom={0.25}
          maxZoom={1.8}
        >
          <PacingGuideBackdrop visible={page.showPacingGuides} />
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
          <Controls showInteractive={false} />
          {(isMaximized || isPopout) && (
            <MiniMap zoomable pannable style={{ width: 132, height: 88 }} />
          )}
        </ReactFlow>

        {page.nodes.length === 0 && (
          <div className="ns-flow-empty-overlay">
            <div className="ns-flow-empty-card">
              <h4>自由编排故事线</h4>
              <p>
                双击空白处新建卡片，从左侧目录树或右侧便签槽拖入文档，或点击顶栏「目录自动串联」一键生成卷纲串联。
              </p>
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-primary"
                onClick={() => actions.createNodeAt("card", { x: 80, y: 60 })}
              >
                <Plus size={13} />
                <span>新增卡片</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <StoryNodeInspector
        node={editingNode}
        edge={editingEdge}
        selectedNodeCount={selectedNodeIds.length}
        mdChoices={mdChoices}
        onUpdateNode={actions.upsertSingleNode}
        onDeleteNode={actions.handleDeleteNode}
        onMoveToScratchpad={actions.handleMoveCardToScratchpad}
        onToggleGroupCollapse={actions.handleToggleCollapse}
        onUnpackGroup={actions.handleUnpackGroup}
        onPackSelected={actions.handlePackSelected}
        onOpenFile={handleOpenFile}
        onUpdateEdge={actions.handleUpdateEdge}
        onDeleteEdge={actions.handleDeleteEdge}
        onClose={() => {
          setEditingNodeId(null);
          setEditingEdgeId(null);
        }}
      />

      <PresetDisableConfirmModal
        open={presetDisableModalOpen}
        onCancel={() => setPresetDisableModalOpen(false)}
        onRemovePreset={() => {
          setPresetDisableModalOpen(false);
          const cleaned = disablePresetRemoveNodes(page);
          actions.updatePageInBoard((p) => ({
            ...p,
            presetEnabled: false,
            nodes: cleaned.nodes,
            edges: cleaned.edges
          }));
        }}
        onKeepAsFreeform={() => {
          setPresetDisableModalOpen(false);
          const kept = disablePresetKeepCards(page);
          actions.updatePageInBoard((p) => ({
            ...p,
            presetEnabled: false,
            nodes: kept.nodes,
            edges: kept.edges
          }));
        }}
      />
    </div>
  );
}

export function StorylineCanvas(props: StorylineCanvasProps) {
  return (
    <ReactFlowProvider>
      <StorylineCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
