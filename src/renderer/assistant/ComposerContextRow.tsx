import {
  Books,
  CaretDown,
  Eye,
  EyeSlash,
  Paperclip,
  Trash,
  X
} from "@phosphor-icons/react";
import type { RefObject } from "react";
import { stripDocExtension } from "../../shared/doc-templates";
import type {
  AssistantModeSpec,
  AssistantRuntimeState,
  SelectionAttachment,
  SelectionQuickAction
} from "../../shared/types";
import { BookKbMountPopover } from "../components/BookKbMountPopover";
import { AssistantModeSelector } from "./AssistantModeSelector";
import { AssistantPermissionPopover } from "./AssistantPermissionPopover";

export interface ComposerContextRowProps {
  runtime: AssistantRuntimeState | null;
  modes: readonly AssistantModeSpec[];
  activeModeId?: string;
  busy: boolean;
  kbPriorityEnabled: boolean;
  displayKbCount: number;
  kbPopoverOpen: boolean;
  kbMountAnchorRef: RefObject<HTMLButtonElement | null>;
  activeBookRoot: string | null;
  activeBookTitle: string | null;
  hasUsableActiveDoc: boolean;
  activeRelPath: string | null;
  includeActiveDoc: boolean;
  activeDocDirty: boolean;
  attachments: readonly SelectionAttachment[];
  selectionQuickActions: readonly SelectionQuickAction[];
  onToggleKbPriority: () => void;
  onToggleKbPopover: () => void;
  onCloseKbPopover: () => void;
  onKbCountChanged: (count: number) => void;
  onToggleIncludeActiveDoc: () => void;
  onRemoveAttachment: (id: string) => void;
  onClearAttachments: () => void;
  onApplyQuickAction: (action: SelectionQuickAction) => void;
}

export function ComposerContextRow({
  runtime,
  modes,
  activeModeId,
  busy,
  kbPriorityEnabled,
  displayKbCount,
  kbPopoverOpen,
  kbMountAnchorRef,
  activeBookRoot,
  activeBookTitle,
  hasUsableActiveDoc,
  activeRelPath,
  includeActiveDoc,
  activeDocDirty,
  attachments,
  selectionQuickActions,
  onToggleKbPriority,
  onToggleKbPopover,
  onCloseKbPopover,
  onKbCountChanged,
  onToggleIncludeActiveDoc,
  onRemoveAttachment,
  onClearAttachments,
  onApplyQuickAction
}: ComposerContextRowProps) {
  return (
    <div className="ns-asst-composer-top">
      <div className="ns-asst-composer-context-row">
        <AssistantModeSelector
          modes={modes}
          activeModeId={activeModeId}
          busy={busy}
          bookKey={activeBookRoot ?? undefined}
        />

        <AssistantPermissionPopover
          runtime={runtime}
          activeBookRoot={activeBookRoot}
          activeBookTitle={activeBookTitle}
          busy={busy}
        />

        <div className={`ns-asst-kb-split-pill ${kbPriorityEnabled ? "is-active" : ""}`}>
          <button
            type="button"
            className="ns-asst-kb-split-toggle"
            aria-pressed={kbPriorityEnabled}
            onClick={onToggleKbPriority}
            title={
              kbPriorityEnabled
                ? `已开启知识库优先（当前生效 ${displayKbCount} 库）：回答优先遵循与引用本地知识库方法论和卡片（点击关闭）`
                : "已暂停知识库优先预检索（点击开启）"
            }
          >
            <Books size={12} />
            <span>{kbPriorityEnabled ? "知识库优先" : "知识库已关"}</span>
          </button>
          <button
            ref={kbMountAnchorRef}
            type="button"
            className={`ns-asst-kb-split-mount ${kbPopoverOpen ? "is-open" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={kbPopoverOpen}
            onClick={onToggleKbPopover}
            title="点击勾选当前作品挂载的知识库与参考书架"
          >
            <span>· {displayKbCount}库</span>
            <CaretDown size={10} weight="bold" />
          </button>
        </div>

        <BookKbMountPopover
          open={kbPopoverOpen}
          mode="popover"
          placement="up"
          align="left"
          bookKey={activeBookRoot}
          bookTitle={activeBookTitle}
          anchorEl={kbMountAnchorRef.current}
          onClose={onCloseKbPopover}
          onChanged={(summary) => onKbCountChanged(summary.totalActiveCount)}
        />

        {hasUsableActiveDoc && activeRelPath && (
          <button
            type="button"
            className={`ns-asst-active-doc-chip ${includeActiveDoc ? "is-active" : ""}`}
            aria-pressed={includeActiveDoc}
            onClick={onToggleIncludeActiveDoc}
            title={
              includeActiveDoc
                ? "发送时将附带当前正在编辑的章节内容（点击关闭）"
                : "已暂停附带当前文档内容（点击开启）"
            }
          >
            {includeActiveDoc ? <Eye size={12} /> : <EyeSlash size={12} />}
            <span className="ns-ellipsis">
              {stripDocExtension(activeRelPath)}
              {activeDocDirty ? " · 未保存" : ""}
            </span>
          </button>
        )}

        {attachments.map((att) => (
          <span
            key={att.id}
            className="ns-asst-composer-att-chip"
            title={`${att.relPath} (L${att.startLine}${att.endLine > att.startLine ? `-${att.endLine}` : ""})\n${att.text}`}
          >
            <Paperclip size={11} />
            <span className="ns-ellipsis">
              {att.relPath.split("/").pop()} · L{att.startLine}
              {att.endLine > att.startLine ? `-${att.endLine}` : ""}
            </span>
            <button
              type="button"
              className="ns-asst-chip-remove"
              onClick={() => onRemoveAttachment(att.id)}
              aria-label="移除选区附件"
              title="移除选区附件"
            >
              <X size={10} />
            </button>
          </span>
        ))}

        {attachments.length > 1 && (
          <button
            type="button"
            className="ns-icon-btn ns-asst-att-clear-btn"
            onClick={onClearAttachments}
            title="清空全部选区附件"
            aria-label="清空全部选区附件"
          >
            <Trash size={11} />
          </button>
        )}
      </div>

      {attachments.length > 0 && selectionQuickActions.length > 0 && (
        <div className="ns-asst-composer-quick-row">
          {selectionQuickActions.map((act) => (
            <button
              key={act.id}
              type="button"
              className="ns-asst-quick-pill"
              onClick={() => onApplyQuickAction(act)}
              title={act.prompt}
            >
              {act.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
