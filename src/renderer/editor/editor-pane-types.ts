export interface StandaloneEditorBuffer {
  relPath: string;
  name: string;
  content: string;
  savedContent: string;
  lastSavedAt?: string;
  dirty: boolean;
  recoveredFromDraft?: boolean;
  loading: boolean;
  saving: boolean;
  error?: string;
  onChange: (nextContent: string) => void;
  onSave: () => Promise<boolean | void> | void;
  onRestored?: (restoredContent: string, contentHash?: string) => void;
  onNotify?: (msg: string) => void;
}

export interface NovelEditorPaneProps {
  relPath: string;
  standaloneBuffer?: StandaloneEditorBuffer;
  /** Secondary mount (compare pane / modal / docked sidebar): avoids duplicating primary autosave timers. */
  isSecondary?: boolean;
}
