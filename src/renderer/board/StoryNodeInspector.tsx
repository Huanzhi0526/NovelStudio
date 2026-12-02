import {
  ArrowSquareOut,
  Export,
  FrameCorners,
  GitBranch,
  PushPin,
  Trash,
  X
} from "@phosphor-icons/react";
import type {
  BookCard,
  BookCardColor,
  BookCardUpsertInput,
  StoryBoardEdge,
  StoryCanvasCardPlacement,
  StoryCanvasFrame
} from "../../shared/types";
import { FlatSelect, PathToken, SwitchToggle, type FlatSelectOption } from "../components/ui";
import { CARD_PALETTE_OPTIONS, isBrokenBoardLink, type BookMdChoice } from "./board-utils";
import { CommitInput, CommitTextarea } from "./CommitInput";

export interface StoryNodeInspectorProps {
  placement: StoryCanvasCardPlacement | null;
  card: BookCard | null;
  frame: StoryCanvasFrame | null;
  edge: StoryBoardEdge | null;
  selectedPlacementIds: readonly string[];
  mdChoices: ReadonlyArray<BookMdChoice>;
  onUpdateCard: (input: BookCardUpsertInput) => void;
  onPinCard: (cardId: string) => void;
  onRemovePlacement: (placementId: string) => void;
  onDeleteCardFromBox: (card: BookCard, placementId: string) => void;
  onUpdateFrame: (frameId: string, patch: { title?: string; color?: BookCardColor }) => void;
  onDeleteFrame: (frameId: string) => void;
  onUpdateEdge: (edge: StoryBoardEdge) => void;
  onDeleteEdge: (edgeId: string) => void;
  onOpenFile: (bookRelPath: string) => void;
  onFocusBoardTarget: (pageId: string, nodeIds: string[]) => void;
  onExportSelectedToCard: () => void;
  onWrapSelectedInFrame: () => void;
  onClose: () => void;
}

export function StoryNodeInspector({
  placement,
  card,
  frame,
  edge,
  selectedPlacementIds,
  mdChoices,
  onUpdateCard,
  onPinCard,
  onRemovePlacement,
  onDeleteCardFromBox,
  onUpdateFrame,
  onDeleteFrame,
  onUpdateEdge,
  onDeleteEdge,
  onOpenFile,
  onFocusBoardTarget,
  onExportSelectedToCard,
  onWrapSelectedInFrame,
  onClose
}: StoryNodeInspectorProps) {
  const isMultiSelect = selectedPlacementIds.length >= 2 && !edge && !frame;

  if (!isMultiSelect && !edge && !frame && !placement) {
    return null;
  }

  if (isMultiSelect) {
    return (
      <div className="ns-inspector-bar">
        <span className="ns-badge is-accent">已选 {selectedPlacementIds.length} 张卡片</span>

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={onExportSelectedToCard}
        >
          <Export size={13} />
          <span>导出为新卡片</span>
        </button>

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={onWrapSelectedInFrame}
        >
          <FrameCorners size={13} />
          <span>用画框框起</span>
        </button>

        <div className="ns-flex-spacer" />
        <button type="button" className="ns-icon-btn" onClick={onClose} title="收起属性栏">
          <X size={13} />
        </button>
      </div>
    );
  }

  if (edge) {
    return (
      <div className="ns-inspector-bar">
        <div className="ns-inspector-field">
          <label>连线注释</label>
          <CommitInput
            key={`${edge.id}-label`}
            value={edge.label ?? ""}
            placeholder="因果 / 转折 / 伏笔回收…"
            ariaLabel="连线注释"
            onCommit={(val) =>
              onUpdateEdge({ ...edge, label: val.trim() ? val.trim() : undefined })
            }
          />
        </div>

        <SwitchToggle
          size="sm"
          checked={Boolean(edge.dashed)}
          label="虚线暗线"
          onChange={(checked) => onUpdateEdge({ ...edge, dashed: checked || undefined })}
        />

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-danger"
          onClick={() => onDeleteEdge(edge.id)}
        >
          <Trash size={12} />
          <span>删除连线</span>
        </button>

        <div className="ns-flex-spacer" />
        <button type="button" className="ns-icon-btn" onClick={onClose} title="收起属性栏">
          <X size={13} />
        </button>
      </div>
    );
  }

  if (frame) {
    const activeColor: BookCardColor = frame.color ?? "gray";
    return (
      <div className="ns-inspector-bar">
        <div className="ns-inspector-field">
          <label>画框名称</label>
          <CommitInput
            key={`${frame.id}-title`}
            value={frame.title}
            required
            ariaLabel="画框名称"
            onCommit={(val) => onUpdateFrame(frame.id, { title: val })}
          />
        </div>

        <div className="ns-inspector-field">
          <label>色标</label>
          <div className="ns-color-dots">
            {CARD_PALETTE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`ns-color-dot ${activeColor === opt.id ? "is-selected" : ""}`}
                style={{
                  backgroundColor: opt.bgVar,
                  borderColor: opt.borderVar
                }}
                title={opt.name}
                onClick={() => onUpdateFrame(frame.id, { color: opt.id })}
              />
            ))}
          </div>
        </div>

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-danger"
          title="仅删除背景画框，保留框内所有卡片"
          onClick={() => onDeleteFrame(frame.id)}
        >
          <Trash size={12} />
          <span>删除画框</span>
        </button>

        <div className="ns-flex-spacer" />
        <button type="button" className="ns-icon-btn" onClick={onClose} title="收起属性栏">
          <X size={13} />
        </button>
      </div>
    );
  }

  if (!placement) return null;

  if (!card) {
    return (
      <div className="ns-inspector-bar">
        <span className="ns-board-hint">该画布节点对应的卡片原件已从卡片盒删除</span>
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => onRemovePlacement(placement.id)}
        >
          <X size={12} />
          <span>从画布移除</span>
        </button>
        <div className="ns-flex-spacer" />
        <button type="button" className="ns-icon-btn" onClick={onClose} title="收起属性栏">
          <X size={13} />
        </button>
      </div>
    );
  }

  const origin = card.origin;
  const docRelPath =
    origin.kind === "doc-excerpt" || origin.kind === "doc-whole" ? origin.relPath : undefined;
  const isBroken = isBrokenBoardLink(docRelPath, mdChoices);

  const docSelectOptions: FlatSelectOption[] = [
    { value: "", label: "（不关联文档）" },
    ...mdChoices.map((ch) => ({ value: ch.bookRelPath, label: ch.label }))
  ];

  const canBindDocOrigin = origin.kind === "manual" || origin.kind === "doc-whole";

  return (
    <div className="ns-inspector-bar ns-inspector-card-mode">
      <div className="ns-inspector-field">
        <label>标题</label>
        <CommitInput
          key={`${card.id}-title`}
          value={card.title}
          required
          ariaLabel="卡片标题"
          onCommit={(val) =>
            onUpdateCard({
              id: card.id,
              title: val,
              content: card.content,
              color: card.color
            })
          }
        />
      </div>

      <div className="ns-inspector-field ns-inspector-field-textarea">
        <label>内容</label>
        <CommitTextarea
          key={`${card.id}-content`}
          value={card.content}
          rows={2}
          placeholder="记录剧情要点、反转线索或设定摘录…"
          ariaLabel="卡片内容"
          onCommit={(val) =>
            onUpdateCard({
              id: card.id,
              title: card.title,
              content: val,
              color: card.color
            })
          }
        />
      </div>

      <div className="ns-inspector-field">
        <label>色标</label>
        <div className="ns-color-dots">
          {CARD_PALETTE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`ns-color-dot ${card.color === opt.id ? "is-selected" : ""}`}
              style={{
                backgroundColor: opt.bgVar,
                borderColor: opt.borderVar
              }}
              title={opt.name}
              onClick={() =>
                onUpdateCard({
                  id: card.id,
                  title: card.title,
                  content: card.content,
                  color: opt.id
                })
              }
            />
          ))}
        </div>
      </div>

      {canBindDocOrigin && (
        <div className="ns-inspector-field is-wide">
          <label>关联文档</label>
          <FlatSelect
            compact
            value={origin.kind === "doc-whole" ? origin.relPath : ""}
            options={docSelectOptions}
            placeholder="（不关联文档）"
            ariaLabel="关联文档"
            className="ns-inspector-flat-select"
            onChange={(nextRel) =>
              onUpdateCard({
                id: card.id,
                title: card.title,
                content: card.content,
                color: card.color,
                origin: nextRel
                  ? { kind: "doc-whole", relPath: nextRel }
                  : { kind: "manual" }
              })
            }
          />
          {docRelPath && !isBroken && (
            <button
              type="button"
              className="ns-icon-btn"
              title={`打开 ${docRelPath}`}
              onClick={() => onOpenFile(docRelPath)}
            >
              <ArrowSquareOut size={13} />
            </button>
          )}
        </div>
      )}

      {origin.kind === "doc-excerpt" && (
        <div className="ns-inspector-field">
          <label>摘录来源</label>
          <button
            type="button"
            className={`ns-inspector-origin-btn ${isBroken ? "is-broken" : ""}`}
            title={isBroken ? `原文件不存在：${origin.relPath}` : `打开 ${origin.relPath}`}
            onClick={() => {
              if (!isBroken) onOpenFile(origin.relPath);
            }}
          >
            <PathToken>{origin.relPath}</PathToken>
            {!isBroken && <ArrowSquareOut size={12} />}
          </button>
        </div>
      )}

      {origin.kind === "storyline-export" && (
        <div className="ns-inspector-field">
          <label>折线来源</label>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            title={`跳转到画布「${origin.pageName}」`}
            onClick={() => onFocusBoardTarget(origin.pageId, origin.nodeIds)}
          >
            <GitBranch size={12} />
            <span>{origin.pageName}</span>
          </button>
        </div>
      )}

      <div className="ns-inspector-actions-group">
        <button
          type="button"
          className={`ns-btn ns-btn-compact ${card.pinnedTop ? "is-active" : ""}`}
          title="将此卡片钉为编辑区置顶悬浮便签"
          onClick={() => onPinCard(card.id)}
        >
          <PushPin size={12} weight={card.pinnedTop ? "fill" : "regular"} />
          <span>{card.pinnedTop ? "已置顶" : "悬浮置顶"}</span>
        </button>

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          title="仅从当前故事线画布移除，卡片仍保留在卡片盒中"
          onClick={() => onRemovePlacement(placement.id)}
        >
          <X size={12} />
          <span>从画布移除</span>
        </button>

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-danger"
          title="从卡片盒中永久删除此卡片"
          onClick={() => onDeleteCardFromBox(card, placement.id)}
        >
          <Trash size={12} />
          <span>删除原卡</span>
        </button>
      </div>

      <div className="ns-flex-spacer" />
      <button type="button" className="ns-icon-btn" onClick={onClose} title="收起属性栏">
        <X size={13} />
      </button>
    </div>
  );
}
