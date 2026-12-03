import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowsOutSimple,
  CornersOut,
  Export,
  FileText,
  FrameCorners,
  PencilSimple,
  Plus,
  PushPin,
  Trash,
  TreeStructure,
  X
} from "@phosphor-icons/react";
import type { BookCard, BookCardColor, StoryCanvasFrame } from "../../shared/types";
import { CARD_PALETTE_OPTIONS } from "./board-utils";

export type WhiteboardContextTarget =
  | {
      kind: "pane";
      screenPos: { x: number; y: number };
      flowPos: { x: number; y: number };
    }
  | {
      kind: "card";
      screenPos: { x: number; y: number };
      placementId: string;
      card: BookCard | null;
      selectedPlacementIds: string[];
    }
  | {
      kind: "frame";
      screenPos: { x: number; y: number };
      frame: StoryCanvasFrame;
    };

export interface WhiteboardContextMenuProps {
  target: WhiteboardContextTarget | null;
  isPopout?: boolean;
  importingOutline?: boolean;
  floatingCardIds: readonly string[];
  onClose: () => void;
  onCreateCardAt: (flowPos: { x: number; y: number }) => void;
  onCreateFrameAt: (flowPos: { x: number; y: number }) => void;
  onImportFromOutline: () => void;
  onFitView: () => void;
  onInlineEditPlacement: (placementId: string) => void;
  onOpenDetailModal: (placementId: string) => void;
  onChangeCardColor: (card: BookCard, color: BookCardColor) => void;
  onPinCard: (cardId: string) => void;
  onExportSelectedToCard: (selectedIds: readonly string[]) => void;
  onExportSelectedToMd: (selectedIds: readonly string[]) => void;
  onExportSingleCardToMd: (card: BookCard) => void;
  onRemovePlacement: (placementId: string) => void;
  onRenameFrame: (frame: StoryCanvasFrame) => void;
  onChangeFrameColor: (frameId: string, color: BookCardColor) => void;
  onDeleteFrame: (frameId: string) => void;
}

function clampMenuPosition(params: {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { left: number; top: number } {
  const margin = params.margin ?? 12;
  const maxLeft = Math.max(margin, params.viewportWidth - params.menuWidth - margin);
  const maxTop = Math.max(margin, params.viewportHeight - params.menuHeight - margin);
  return {
    left: Math.max(margin, Math.min(maxLeft, params.x)),
    top: Math.max(margin, Math.min(maxTop, params.y))
  };
}

export function WhiteboardContextMenu({
  target,
  isPopout = false,
  importingOutline = false,
  floatingCardIds,
  onClose,
  onCreateCardAt,
  onCreateFrameAt,
  onImportFromOutline,
  onFitView,
  onInlineEditPlacement,
  onOpenDetailModal,
  onChangeCardColor,
  onPinCard,
  onExportSelectedToCard,
  onExportSelectedToMd,
  onExportSingleCardToMd,
  onRemovePlacement,
  onRenameFrame,
  onChangeFrameColor,
  onDeleteFrame
}: WhiteboardContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    if (!target || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    setPos(
      clampMenuPosition({
        x: target.screenPos.x,
        y: target.screenPos.y,
        menuWidth: rect.width || 220,
        menuHeight: rect.height || 180,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      })
    );
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const el = e.target as Node | null;
      if (menuRef.current?.contains(el)) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [target, onClose]);

  if (!target) return null;

  return createPortal(
    <div
      ref={menuRef}
      className="ns-board-context-menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      role="menu"
      aria-label="白板右键菜单"
      onContextMenu={(e) => e.preventDefault()}
    >
      {target.kind === "pane" && (
        <>
          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item"
            onClick={() => {
              onCreateCardAt(target.flowPos);
              onClose();
            }}
          >
            <Plus size={14} />
            <span>在此处新建卡片</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item"
            onClick={() => {
              onCreateFrameAt(target.flowPos);
              onClose();
            }}
          >
            <FrameCorners size={14} />
            <span>在此处新建画框</span>
          </button>

          <div className="ns-ctx-sep" />

          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item"
            disabled={importingOutline}
            onClick={() => {
              onImportFromOutline();
              onClose();
            }}
          >
            <TreeStructure size={14} />
            <span>{importingOutline ? "正在导入大纲…" : "从大纲导入卡片链"}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item"
            onClick={() => {
              onFitView();
              onClose();
            }}
          >
            <CornersOut size={14} />
            <span>适应视图</span>
          </button>
        </>
      )}

      {target.kind === "card" && (
        <>
          {target.card && (
            <>
              <button
                type="button"
                role="menuitem"
                className="ns-ctx-item"
                onClick={() => {
                  onInlineEditPlacement(target.placementId);
                  onClose();
                }}
              >
                <PencilSimple size={14} />
                <span>原位编辑内容</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="ns-ctx-item"
                onClick={() => {
                  onOpenDetailModal(target.placementId);
                  onClose();
                }}
              >
                <ArrowsOutSimple size={14} />
                <span>展开详情编辑</span>
              </button>

              <div className="ns-board-ctx-palette-row" role="group" aria-label="切换卡片颜色">
                <span className="ns-board-ctx-palette-label">切换颜色</span>
                <div className="ns-color-dots">
                  {CARD_PALETTE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`ns-color-dot ${target.card?.color === opt.id ? "is-selected" : ""}`}
                      style={{
                        backgroundColor: opt.bgVar,
                        borderColor: opt.borderVar
                      }}
                      title={opt.name}
                      aria-label={`颜色：${opt.name}`}
                      onClick={() => {
                        if (target.card) {
                          onChangeCardColor(target.card, opt.id);
                        }
                        onClose();
                      }}
                    />
                  ))}
                </div>
              </div>

              {!isPopout && (
                <button
                  type="button"
                  role="menuitem"
                  className="ns-ctx-item"
                  onClick={() => {
                    if (target.card) {
                      onPinCard(target.card.id);
                    }
                    onClose();
                  }}
                >
                  <PushPin
                    size={14}
                    weight={floatingCardIds.includes(target.card.id) ? "fill" : "regular"}
                  />
                  <span>
                    {floatingCardIds.includes(target.card.id)
                      ? "取消悬浮便签"
                      : "钉为悬浮便签"}
                  </span>
                </button>
              )}

              {target.selectedPlacementIds.length >= 2 ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="ns-ctx-item"
                    onClick={() => {
                      onExportSelectedToCard(target.selectedPlacementIds);
                      onClose();
                    }}
                  >
                    <Export size={14} />
                    <span>汇总为新卡片 ({target.selectedPlacementIds.length})</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ns-ctx-item"
                    onClick={() => {
                      onExportSelectedToMd(target.selectedPlacementIds);
                      onClose();
                    }}
                  >
                    <FileText size={14} />
                    <span>导出为文档 (.md) ({target.selectedPlacementIds.length})</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className="ns-ctx-item"
                  onClick={() => {
                    if (target.card) {
                      onExportSingleCardToMd(target.card);
                    }
                    onClose();
                  }}
                >
                  <FileText size={14} />
                  <span>导出为文档 (.md)</span>
                </button>
              )}

              <div className="ns-ctx-sep" />
            </>
          )}

          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item is-danger"
            onClick={() => {
              onRemovePlacement(target.placementId);
              onClose();
            }}
          >
            <X size={14} />
            <span>从白板移出</span>
          </button>
        </>
      )}

      {target.kind === "frame" && (
        <>
          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item"
            onClick={() => {
              onRenameFrame(target.frame);
              onClose();
            }}
          >
            <PencilSimple size={14} />
            <span>重命名画框</span>
          </button>

          <div className="ns-board-ctx-palette-row" role="group" aria-label="切换画框色标">
            <span className="ns-board-ctx-palette-label">切换色标</span>
            <div className="ns-color-dots">
              {CARD_PALETTE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`ns-color-dot ${(target.frame.color ?? "gray") === opt.id ? "is-selected" : ""}`}
                  style={{
                    backgroundColor: opt.bgVar,
                    borderColor: opt.borderVar
                  }}
                  title={opt.name}
                  aria-label={`色标：${opt.name}`}
                  onClick={() => {
                    onChangeFrameColor(target.frame.id, opt.id);
                    onClose();
                  }}
                />
              ))}
            </div>
          </div>

          <div className="ns-ctx-sep" />

          <button
            type="button"
            role="menuitem"
            className="ns-ctx-item is-danger"
            onClick={() => {
              onDeleteFrame(target.frame.id);
              onClose();
            }}
          >
            <Trash size={14} />
            <span>删除画框（保留框内卡片）</span>
          </button>
        </>
      )}
    </div>,
    document.body
  );
}
