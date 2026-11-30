import { create } from "zustand";
import type { SelectionAttachment, SelectionQuickAction } from "../../shared/types";

export interface AssistantDraftState {
  attachments: SelectionAttachment[];
  draftPrompt: string;
  lastAddedId: string | null;

  addAttachment(input: Omit<SelectionAttachment, "id">): SelectionAttachment;
  removeAttachment(id: string): void;
  clearAttachments(): void;
  setDraftPrompt(text: string): void;
  applyQuickAction(action: SelectionQuickAction): void;
}

function makeAttachmentId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const useAssistantDraftStore = create<AssistantDraftState>((set) => ({
  attachments: [],
  draftPrompt: "",
  lastAddedId: null,

  addAttachment: (input) => {
    const cleanText = input.text.trim();
    const item: SelectionAttachment = {
      id: makeAttachmentId(),
      relPath: input.relPath,
      startLine: input.startLine,
      endLine: input.endLine,
      text: cleanText
    };
    set((state) => {
      const duplicate = state.attachments.find(
        (a) =>
          a.relPath === item.relPath &&
          a.startLine === item.startLine &&
          a.endLine === item.endLine &&
          a.text === item.text
      );
      if (duplicate) {
        return { lastAddedId: duplicate.id };
      }
      const nextList = [...state.attachments, item].slice(-8);
      return {
        attachments: nextList,
        lastAddedId: item.id
      };
    });
    return item;
  },

  removeAttachment: (id) =>
    set((state) => ({
      attachments: state.attachments.filter((a) => a.id !== id),
      lastAddedId: state.lastAddedId === id ? null : state.lastAddedId
    })),

  clearAttachments: () => set({ attachments: [], lastAddedId: null }),

  setDraftPrompt: (draftPrompt) => set({ draftPrompt }),

  applyQuickAction: (action) =>
    set((state) => {
      const cur = state.draftPrompt.trim();
      const next = cur && !cur.includes(action.prompt) ? `${cur}\n${action.prompt}` : action.prompt;
      return { draftPrompt: next };
    })
}));
