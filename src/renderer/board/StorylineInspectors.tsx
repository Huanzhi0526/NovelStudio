import { MarkerType, type Edge } from "@xyflow/react";
import { Trash2, X } from "lucide-react";
import type {
  BookContextInfo,
  BookVisualBoard,
  StorylineCard,
  StorylineEdge,
  StorylineLane,
  WorkspaceMode
} from "../../shared/types";
import {
  BOARD_PALETTE_COLORS,
  isBoardLinkActiveFile,
  isBrokenBoardLink,
  type BookMdChoice
} from "./board-utils";
import { CommitInput } from "./CommitInput";
import type { StorylineFlowNode } from "./StorylineCardNode";

export function buildStorylineFlowNodes(
  board: BookVisualBoard,
  book: BookContextInfo,
  mode: WorkspaceMode,
  activeRelPath: string | null,
  mdChoices: ReadonlyArray<BookMdChoice>,
  handlers: {
    onOpenFile: (bookRelPath: string) => void;
    onEditCard: (cardId: string) => void;
    onDeleteCard: (cardId: string) => void;
    onRebindLink?: (cardId: string, nextBookRelPath?: string) => void;
  }
): StorylineFlowNode[] {
  const laneMap = new Map(board.storylineBoard.lanes.map((l) => [l.id, l]));
  return board.storylineBoard.cards.map((card) => {
    const lane = card.laneId ? laneMap.get(card.laneId) : undefined;
    return {
      id: card.id,
      type: "storylineCard",
      position: { x: card.position.x, y: card.position.y },
      style: card.width ? { width: card.width } : { width: 236 },
      data: {
        cardId: card.id,
        title: card.title,
        summary: card.summary,
        laneName: lane?.name,
        laneColor: lane?.color,
        linkedRelPath: card.linkedRelPath,
        isBrokenLink: isBrokenBoardLink(card.linkedRelPath, mdChoices),
        mdChoices,
        isActiveFile: isBoardLinkActiveFile(activeRelPath, book, mode, card.linkedRelPath),
        ...handlers
      }
    };
  });
}

export function buildStorylineFlowEdges(board: BookVisualBoard): Edge[] {
  return board.storylineBoard.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: edge.label,
    type: "smoothstep",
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
}

export interface StorylineLanePanelProps {
  lanes: ReadonlyArray<StorylineLane>;
  newLaneName: string;
  newLaneColor: string;
  onNewLaneNameChange: (val: string) => void;
  onNewLaneColorChange: (color: string) => void;
  onAddLane: () => void;
  onUpdateLane: (lane: StorylineLane) => void;
  onDeleteLane: (laneId: string) => void;
}

export function StorylineLanePanel({
  lanes,
  newLaneName,
  newLaneColor,
  onNewLaneNameChange,
  onNewLaneColorChange,
  onAddLane,
  onUpdateLane,
  onDeleteLane
}: StorylineLanePanelProps) {
  return (
    <div className="ns-board-subpanel">
      <div className="ns-lane-editor-row">
        <input
          type="text"
          className="ns-input-compact"
          placeholder="新增故事线名称（如：主线 / 暗线 / 感情线）"
          value={newLaneName}
          onChange={(e) => onNewLaneNameChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onAddLane();
          }}
        />
        <div className="ns-color-dots">
          {BOARD_PALETTE_COLORS.map((c) => (
            <button
              key={c.color}
              type="button"
              className={`ns-color-dot ${newLaneColor === c.color ? "is-selected" : ""}`}
              style={{ backgroundColor: c.color }}
              title={c.name}
              onClick={() => onNewLaneColorChange(c.color)}
            />
          ))}
        </div>
        <button type="button" className="ns-btn ns-btn-compact" onClick={onAddLane}>
          添加标签
        </button>
      </div>

      {lanes.length > 0 && (
        <div className="ns-lane-list-edit">
          {lanes.map((lane) => (
            <div key={lane.id} className="ns-lane-edit-item">
              <input
                type="color"
                value={lane.color}
                onChange={(e) => onUpdateLane({ ...lane, color: e.target.value })}
                aria-label={`${lane.name} 颜色`}
              />
              <CommitInput
                value={lane.name}
                required
                ariaLabel={`${lane.name} 名称`}
                onCommit={(val) => onUpdateLane({ ...lane, name: val })}
              />
              <button
                type="button"
                className="ns-icon-btn"
                title="删除故事线"
                onClick={() => onDeleteLane(lane.id)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface StorylineCardInspectorProps {
  card: StorylineCard;
  lanes: ReadonlyArray<StorylineLane>;
  mdChoices: ReadonlyArray<BookMdChoice>;
  onUpdateCard: (card: StorylineCard) => void;
  onClose: () => void;
}

export function StorylineCardInspector({
  card,
  lanes,
  mdChoices,
  onUpdateCard,
  onClose
}: StorylineCardInspectorProps) {
  return (
    <div className="ns-inspector-bar">
      <div className="ns-inspector-field">
        <label>标题</label>
        <CommitInput
          key={`${card.id}-title`}
          value={card.title}
          required
          onCommit={(v) => onUpdateCard({ ...card, title: v })}
        />
      </div>

      <div className="ns-inspector-field is-wide">
        <label>梗概</label>
        <CommitInput
          key={`${card.id}-summary`}
          placeholder="简短剧情备注…"
          value={card.summary ?? ""}
          onCommit={(v) => onUpdateCard({ ...card, summary: v.trim() || undefined })}
        />
      </div>

      <div className="ns-inspector-field">
        <label>故事线</label>
        <select
          className="ns-select-compact"
          value={card.laneId ?? ""}
          onChange={(e) => onUpdateCard({ ...card, laneId: e.target.value || undefined })}
        >
          <option value="">（无分类）</option>
          {lanes.map((lane) => (
            <option key={lane.id} value={lane.id}>
              {lane.name}
            </option>
          ))}
        </select>
      </div>

      <div className="ns-inspector-field is-wide">
        <label>绑定 .md</label>
        <select
          className="ns-select-compact"
          value={card.linkedRelPath ?? ""}
          onChange={(e) => onUpdateCard({ ...card, linkedRelPath: e.target.value || undefined })}
        >
          <option value="">（不绑定文件）</option>
          {card.linkedRelPath && isBrokenBoardLink(card.linkedRelPath, mdChoices) && (
            <option value={card.linkedRelPath}>[链接已失效] {card.linkedRelPath}</option>
          )}
          {mdChoices.map((ch) => (
            <option key={ch.bookRelPath} value={ch.bookRelPath}>
              {ch.label}
            </option>
          ))}
        </select>
      </div>

      <button type="button" className="ns-icon-btn" title="关闭属性栏" onClick={onClose}>
        <X size={13} />
      </button>
    </div>
  );
}

export interface StorylineEdgeInspectorProps {
  edge: StorylineEdge;
  onUpdateEdge: (edge: StorylineEdge) => void;
  onDeleteEdge: (edgeId: string) => void;
  onClose: () => void;
}

export function StorylineEdgeInspector({
  edge,
  onUpdateEdge,
  onDeleteEdge,
  onClose
}: StorylineEdgeInspectorProps) {
  return (
    <div className="ns-inspector-bar">
      <div className="ns-inspector-field is-wide">
        <label>连线关系</label>
        <CommitInput
          key={`${edge.id}-label`}
          placeholder="例如：伏笔引出 / 因果递进"
          value={edge.label ?? ""}
          onCommit={(v) => onUpdateEdge({ ...edge, label: v.trim() || undefined })}
        />
      </div>

      <label className="ns-checkbox-inline">
        <input
          type="checkbox"
          checked={Boolean(edge.dashed)}
          onChange={(e) => onUpdateEdge({ ...edge, dashed: e.target.checked })}
        />
        <span>虚线（暗线/伏笔）</span>
      </label>

      <button
        type="button"
        className="ns-btn ns-btn-compact ns-btn-danger"
        onClick={() => onDeleteEdge(edge.id)}
      >
        <Trash2 size={12} />
        <span>删除连线</span>
      </button>

      <div className="ns-flex-spacer" />
      <button type="button" className="ns-icon-btn" title="关闭" onClick={onClose}>
        <X size={13} />
      </button>
    </div>
  );
}
