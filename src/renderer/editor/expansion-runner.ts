import { useEffect } from "react";
import { cleanMarkdownForPrompt } from "../../shared/markdown-clean";
import { chapterContext, trimRepeatedContext } from "../../shared/materials-rank";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  ResolvedMaterial
} from "../../shared/types";
import type { EditorExpansionTarget } from "./extensions/expansion-targets";

const KIND_LABEL: Record<ResolvedMaterial["kind"], string> = {
  outline: "大纲",
  character: "角色",
  setting: "设定"
};

export function countPreviewChars(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) || []).length;
}

export function makeExpansionRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function resolveMaterialsForQuickExpansion(
  book: BookContextInfo | null,
  autoInclude: boolean,
  target: EditorExpansionTarget,
  docText: string
): Promise<ResolvedMaterial[]> {
  if (!autoInclude || !book || typeof window === "undefined" || !window.novelApi) {
    return [];
  }
  const res = await window.novelApi.book.resolveExpansionMaterials({
    bookId: book.id,
    bookRoot: book.bookRoot,
    prompt: target.prompt,
    before: docText.slice(0, target.from),
    after: docText.slice(target.to)
  });
  return res.ok ? res.data : [];
}

export interface ExpansionInvokeParams {
  requestId: string;
  activeBook: BookContextInfo | null;
  chapterTitle: string;
  chapterRelPath: string;
  chapterText: string;
  target: EditorExpansionTarget;
  useMaterials: boolean;
  materials: ResolvedMaterial[];
  kbCardDocIds?: string[];
  promptOverride?: string;
  extraInstruction?: string;
  stylePrompt?: string;
  targetLength: ExpansionTargetLength;
}

export type ExpansionInvokeResult =
  | { ok: true; text: string }
  | { ok: false; code?: string; error: string };

export async function invokeExpansionGeneration(
  params: ExpansionInvokeParams
): Promise<ExpansionInvokeResult> {
  const api = typeof window !== "undefined" ? window.novelApi : undefined;
  if (!api) {
    return {
      ok: false,
      code: "EXPAND_NOT_CONFIGURED",
      error: "当前不在桌面应用环境，无法调用扩写接口。"
    };
  }

  const ctx = chapterContext(params.chapterText, {
    from: params.target.from,
    to: params.target.to
  });
  const cleanBefore = cleanMarkdownForPrompt(ctx.before).slice(-5200);
  const cleanAfter = cleanMarkdownForPrompt(ctx.after, { stripFrontmatter: false }).slice(0, 5200);

  const bookMaterials =
    params.useMaterials && params.activeBook
      ? params.materials
          .filter((m) => m.selected)
          .map((m) => ({
            type: KIND_LABEL[m.kind],
            title: m.title,
            text: m.excerpt
          }))
      : [];
  const kbCardDocIds = Array.isArray(params.kbCardDocIds)
    ? Array.from(new Set(params.kbCardDocIds.filter((id) => Boolean(id?.trim())))).slice(0, 3)
    : [];

  const res = await api.expansion.generate({
    requestId: params.requestId,
    bookId: params.activeBook?.id,
    bookRoot: params.activeBook?.bookRoot,
    workTitle: params.activeBook?.title,
    chapterTitle: params.chapterTitle,
    chapterRelPath: params.chapterRelPath,
    chapterText: params.chapterText,
    from: params.target.from,
    to: params.target.to,
    prompt: params.target.prompt,
    ...(params.promptOverride?.trim() ? { promptOverride: params.promptOverride.trim() } : {}),
    ...(params.extraInstruction?.trim()
      ? { extraInstruction: params.extraInstruction.trim().slice(0, 200) }
      : {}),
    ...(typeof params.stylePrompt === "string"
      ? { stylePrompt: params.stylePrompt.trim().slice(0, 300) }
      : {}),
    targetLength: params.targetLength,
    useMaterials: Boolean((params.useMaterials && params.activeBook) || kbCardDocIds.length > 0),
    cleanBefore,
    cleanAfter,
    materials: bookMaterials,
    ...(kbCardDocIds.length > 0 ? { kbCardDocIds } : {})
  });

  if (!res.ok) {
    return { ok: false, code: res.code, error: res.error };
  }

  const trimmed = trimRepeatedContext(res.data.text ?? "", {
    before: cleanBefore,
    after: cleanAfter
  });
  return { ok: true, text: trimmed };
}

export function useExpansionSessionHotkeys(params: {
  modalOpen: boolean;
  getStatus: () => "generating" | "ready" | "editing" | "error" | null;
  onCommit: () => void;
  onExitEditing: () => void;
  onStopGenerating: () => void;
  onDiscard: () => void;
  onReadyEsc: () => void;
}): void {
  const {
    modalOpen,
    getStatus,
    onCommit,
    onExitEditing,
    onStopGenerating,
    onDiscard,
    onReadyEsc
  } = params;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const status = getStatus();
      if (!status || modalOpen) return;
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        if (status === "ready" || status === "editing") {
          event.preventDefault();
          event.stopPropagation();
          onCommit();
        }
        return;
      }
      if (event.key === "Escape") {
        if (document.querySelector("dialog[open]")) return;
        event.preventDefault();
        event.stopPropagation();
        if (status === "editing") return onExitEditing();
        if (status === "generating") return onStopGenerating();
        if (status === "ready") return onReadyEsc();
        onDiscard();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [getStatus, modalOpen, onCommit, onDiscard, onExitEditing, onReadyEsc, onStopGenerating]);
}
