import { Plus, TreeStructure } from "@phosphor-icons/react";
import type {
  BookCard,
  BookCardColor,
  BookCardUpsertInput,
  BookContextInfo,
  StoryBoardEdge,
  StoryCanvasFrame,
  WorkspaceSnapshot
} from "../../shared/types";
import { CardDetailEditorModal } from "../cards/CardDetailEditorModal";
import { ExportCardToDocModal, type ExportCardToDocTarget } from "../cards/ExportCardToDocModal";
import { useCardStore } from "../stores/card-store";
import { isBrokenBoardLink, type BookMdChoice } from "./board-utils";
import { StoryNodeInspector } from "./StoryNodeInspector";
import { WhiteboardContextMenu, type WhiteboardContextTarget } from "./WhiteboardContextMenu";

export interface StorylineCanvasOverlaysProps {
  isEmptyPage: boolean;
  contextTarget: WhiteboardContextTarget | null;
  isPopout: boolean;
  importingOutline: boolean;
  floatingCardIds: string[];
  editingFrame: StoryCanvasFrame | null;
  editingEdge: StoryBoardEdge | null;
  selectedPlacementIds: string[];
  toastMessage: string | null;
  detailCard: BookCard | null;
  detailInitialDraft: { title: string; content: string } | null;
  exportDocTarget: ExportCardToDocTarget | null;
  activeBook: BookContextInfo;
  snapshot: WorkspaceSnapshot;
  mdChoices: BookMdChoice[];
  onCloseContextMenu: () => void;
  onCreateCardAt: (pos: { x: number; y: number }) => void;
  onCreateFrameAt: (pos: { x: number; y: number }) => void;
  onImportFromOutline: () => void;
  onFitView: () => void;
  onStartInlineEdit: (placementId: string) => void;
  onOpenDetailModal: (placementId: string) => void;
  onUpdateCard: (input: BookCardUpsertInput) => void;
  onPinCard: (cardId: string) => void;
  onExportSelectedToCard: (ids?: readonly string[]) => void;
  onExportSelectionToMd: (ids?: readonly string[]) => void;
  onExportSingleCardToMd: (card: BookCard) => void;
  onRemovePlacement: (placementId: string) => void;
  onRenameFrame: (frame: StoryCanvasFrame) => void;
  onUpdateFrame: (frameId: string, patch: { title?: string; color?: BookCardColor }) => void;
  onDeleteFrame: (frameId: string) => void;
  onUpdateEdge: (edge: StoryBoardEdge) => void;
  onDeleteEdge: (edgeId: string) => void;
  onWrapSelectedInFrame: () => void;
  onRemoveSelectedPlacements: () => void;
  onClearSelectionAndInspector: () => void;
  onCloseDetailModal: () => void;
  onOpenFile: (bookRelPath: string) => void;
  onFocusBoardTarget: (pageId: string, nodeIds: string[]) => void;
  onRequestExportToMdFromDetail: (draft: ExportCardToDocTarget) => void;
  onCloseExportDocModal: () => void;
}

export function StorylineCanvasOverlays({
  isEmptyPage,
  contextTarget,
  isPopout,
  importingOutline,
  floatingCardIds,
  editingFrame,
  editingEdge,
  selectedPlacementIds,
  toastMessage,
  detailCard,
  detailInitialDraft,
  exportDocTarget,
  activeBook,
  snapshot,
  mdChoices,
  onCloseContextMenu,
  onCreateCardAt,
  onCreateFrameAt,
  onImportFromOutline,
  onFitView,
  onStartInlineEdit,
  onOpenDetailModal,
  onUpdateCard,
  onPinCard,
  onExportSelectedToCard,
  onExportSelectionToMd,
  onExportSingleCardToMd,
  onRemovePlacement,
  onRenameFrame,
  onUpdateFrame,
  onDeleteFrame,
  onUpdateEdge,
  onDeleteEdge,
  onWrapSelectedInFrame,
  onRemoveSelectedPlacements,
  onClearSelectionAndInspector,
  onCloseDetailModal,
  onOpenFile,
  onFocusBoardTarget,
  onRequestExportToMdFromDetail,
  onCloseExportDocModal
}: StorylineCanvasOverlaysProps) {
  const detailCardDocRel =
    detailCard &&
    (detailCard.origin.kind === "doc-excerpt" || detailCard.origin.kind === "doc-whole")
      ? detailCard.origin.relPath
      : undefined;

  return (
    <>
      {isEmptyPage && (
        <div className="ns-flow-empty-overlay">
          <div className="ns-flow-empty-card">
            <h4>自由编排故事线</h4>
            <p>
              双击空白处新建便签卡，从右侧「卡片盒」或左侧目录树拖入文档，或点击「从大纲导入」一键生成剧情卡片链。
            </p>
            <div className="ns-flow-empty-actions">
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-primary"
                onClick={() => onCreateCardAt({ x: 80, y: 60 })}
              >
                <Plus size={13} weight="bold" />
                <span>新增卡片</span>
              </button>
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                disabled={importingOutline}
                onClick={onImportFromOutline}
              >
                <TreeStructure size={13} />
                <span>从大纲导入</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <WhiteboardContextMenu
        target={contextTarget}
        isPopout={isPopout}
        importingOutline={importingOutline}
        floatingCardIds={floatingCardIds}
        onClose={onCloseContextMenu}
        onCreateCardAt={onCreateCardAt}
        onCreateFrameAt={onCreateFrameAt}
        onImportFromOutline={onImportFromOutline}
        onFitView={onFitView}
        onInlineEditPlacement={onStartInlineEdit}
        onOpenDetailModal={onOpenDetailModal}
        onChangeCardColor={(card, color) =>
          onUpdateCard({
            id: card.id,
            title: card.title,
            content: card.content,
            color
          })
        }
        onPinCard={onPinCard}
        onExportSelectedToCard={onExportSelectedToCard}
        onExportSelectedToMd={onExportSelectionToMd}
        onExportSingleCardToMd={onExportSingleCardToMd}
        onRemovePlacement={onRemovePlacement}
        onRenameFrame={onRenameFrame}
        onChangeFrameColor={(frameId, color) => onUpdateFrame(frameId, { color })}
        onDeleteFrame={onDeleteFrame}
      />

      <StoryNodeInspector
        frame={editingFrame}
        edge={editingEdge}
        selectedPlacementIds={selectedPlacementIds}
        onUpdateFrame={onUpdateFrame}
        onDeleteFrame={onDeleteFrame}
        onUpdateEdge={onUpdateEdge}
        onDeleteEdge={onDeleteEdge}
        onExportSelectedToCard={() => onExportSelectedToCard(selectedPlacementIds)}
        onExportSelectedToMd={() => onExportSelectionToMd(selectedPlacementIds)}
        onWrapSelectedInFrame={onWrapSelectedInFrame}
        onRemoveSelectedPlacements={onRemoveSelectedPlacements}
        onClose={onClearSelectionAndInspector}
      />

      {toastMessage && (
        <div className="ns-board-toast" role="status">
          <span>{toastMessage}</span>
        </div>
      )}

      <CardDetailEditorModal
        open={Boolean(detailCard)}
        card={detailCard}
        initialDraft={detailInitialDraft}
        activeBook={activeBook}
        snapshot={snapshot}
        isPopout={isPopout}
        isFloatingPinned={detailCard ? floatingCardIds.includes(detailCard.id) : false}
        isBrokenLink={isBrokenBoardLink(detailCardDocRel, mdChoices)}
        onClose={onCloseDetailModal}
        onSave={async (input) => useCardStore.getState().upsertCard(input)}
        onTogglePin={onPinCard}
        onOpenLinkedFile={onOpenFile}
        onFocusBoardTarget={onFocusBoardTarget}
        onRequestExportToMd={onRequestExportToMdFromDetail}
      />

      <ExportCardToDocModal
        open={Boolean(exportDocTarget)}
        target={exportDocTarget}
        activeBook={activeBook}
        snapshot={snapshot}
        isPopout={isPopout}
        onClose={onCloseExportDocModal}
      />
    </>
  );
}
