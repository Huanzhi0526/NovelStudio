import { useCallback } from "react";
import { Sparkle } from "@phosphor-icons/react";
import type { EditorView } from "@codemirror/view";
import { isBracketedExpansionSelection } from "../../../shared/editor-formatting";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  ExpansionTriggerSyntax
} from "../../../shared/types";
import { countPreviewChars } from "../../editor/expansion-runner";
import { ExpansionModal } from "../../editor/ExpansionModal";
import { expansionHighlightExtension } from "../../editor/extensions/expansion-highlight";
import {
  findNextExpansionTargetInView,
  selectExpansionRangeInView
} from "../../editor/extensions/expansion-targets";
import { inlineExpansionPreviewExtension } from "../../editor/extensions/inline-preview-field";
import { InlineReviewBar } from "../../editor/InlineReviewBar";
import type { EditorFeaturePlugin } from "../../editor/plugin-types";
import { useInlineExpansion } from "../../editor/useInlineExpansion";

export interface UseExpansionFeatureOptions {
  viewRef: React.MutableRefObject<EditorView | null>;
  relPath: string;
  chapterName: string;
  activeBook: BookContextInfo | null;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  autoIncludeMaterials: boolean;
  expansionDefaultLength: ExpansionTargetLength;
  notify: (msg: string) => void;
  onContentCommitted: (nextContent: string) => void;
  onOpenProviderSettings: () => void;
}

export function useExpansionFeature(options: UseExpansionFeatureOptions) {
  const expansion = useInlineExpansion({
    viewRef: options.viewRef,
    relPath: options.relPath,
    chapterName: options.chapterName,
    activeBook: options.activeBook,
    notify: options.notify,
    onContentCommitted: options.onContentCommitted
  });

  const expSnap = expansion.snapshot;
  const modalTarget = expansion.modalState.target;
  const { viewRef, expansionSyntax, expansionPrefix, notify } = options;

  const jumpToNextExpansion = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const next = findNextExpansionTargetInView(view, {
      syntax: expansionSyntax,
      prefix: expansionPrefix
    });
    if (!next) {
      notify("当前章节没有待扩写括号。");
      return;
    }
    selectExpansionRangeInView(view, next.from, next.to);
    view.focus();
  }, [viewRef, expansionSyntax, expansionPrefix, notify]);

  const plugin: EditorFeaturePlugin = {
    id: "expansion",
    cmExtensions: () => [
      expansionHighlightExtension({
        syntax: options.expansionSyntax,
        prefix: options.expansionPrefix
      }),
      inlineExpansionPreviewExtension
    ],
    selectionToolbarItems: [
      {
        id: "expansion:trigger",
        label: "AI 扩写",
        icon: <Sparkle size={13} />,
        variant: "primary",
        placement: "primary-top",
        title: "基于所选括号指令原位扩写",
        isVisible: (ctx) => isBracketedExpansionSelection(ctx.cleanSelectedText),
        onSelect: async (ctx) => {
          ctx.closeFloatingBar();
          await expansion.triggerForRange(ctx.from, ctx.to, false);
        }
      }
    ],
    overlaySlot: (
      <>
        {expSnap && (
          <InlineReviewBar
            status={expSnap.status}
            promptPreview={expSnap.promptPreview}
            draftCharCount={countPreviewChars(expSnap.draftText)}
            versionIndex={expSnap.versionIdx}
            versionCount={expSnap.versions.length}
            escArmed={expSnap.escArmed}
            errorMessage={expSnap.errorMessage}
            errorCode={expSnap.errorCode}
            onStopGenerating={expansion.stopGenerating}
            onScrollToPreview={expansion.scrollToPreview}
            onSwitchVersion={expansion.switchVersion}
            onToggleEditing={expansion.toggleEditing}
            onReopenSettings={expansion.reopenSettingsModal}
            onOpenProviderSettings={options.onOpenProviderSettings}
            onRegenerate={expansion.regenerate}
            onDiscard={expansion.discard}
            onCommit={expansion.commit}
          />
        )}
        <ExpansionModal
          open={expansion.modalState.open}
          book={options.activeBook}
          chapterName={options.chapterName}
          originalPrompt={modalTarget?.prompt ?? ""}
          beforeText={modalTarget ? expansion.modalState.chapterText.slice(0, modalTarget.from) : ""}
          afterText={modalTarget ? expansion.modalState.chapterText.slice(modalTarget.to) : ""}
          autoIncludeMaterials={options.autoIncludeMaterials}
          defaultTargetLength={options.expansionDefaultLength}
          initialUseMaterials={expansion.modalState.initialUseMaterials}
          initialMaterials={expansion.modalState.initialMaterials}
          initialKbCards={expansion.modalState.initialKbCards}
          initialPromptOverride={expansion.modalState.initialPromptOverride}
          initialExtraInstruction={expansion.modalState.initialExtraInstruction}
          initialTargetLength={expansion.modalState.initialTargetLength}
          onClose={expansion.closeModal}
          onSubmit={expansion.handleModalSubmit}
        />
      </>
    )
  };

  return {
    plugin,
    hasActiveSession: Boolean(expSnap),
    attachViewCallbacks: expansion.attachViewCallbacks,
    triggerAtCursor: expansion.triggerAtCursor,
    triggerForRange: expansion.triggerForRange,
    jumpToNextExpansion
  };
}
