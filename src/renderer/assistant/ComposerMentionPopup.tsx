import { FileText } from "@phosphor-icons/react";
import type { SlashCommandDef } from "./composer-helpers";

export interface MentionFileItem {
  relPath: string;
  title: string;
}

export interface ComposerMentionPopupProps {
  popupKind: "slash" | "mention" | null;
  popupIdx: number;
  slashCandidates: readonly SlashCommandDef[];
  mentionCandidates: readonly MentionFileItem[];
  onHoverIndex: (idx: number) => void;
  onSelectSlash: (cmd: SlashCommandDef) => void;
  onSelectMention: (relPath: string) => void;
}

export function ComposerMentionPopup({
  popupKind,
  popupIdx,
  slashCandidates,
  mentionCandidates,
  onHoverIndex,
  onSelectSlash,
  onSelectMention
}: ComposerMentionPopupProps) {
  if (popupKind === "slash" && slashCandidates.length > 0) {
    return (
      <div className="ns-asst-popup" role="listbox" aria-label="斜杠指令菜单">
        {slashCandidates.map((item, idx) => (
          <button
            key={item.cmd}
            type="button"
            className={`ns-asst-popup-item ${idx === popupIdx ? "is-selected" : ""}`}
            onMouseEnter={() => onHoverIndex(idx)}
            onClick={() => onSelectSlash(item)}
          >
            <span className="ns-asst-slash-glyph">/</span>
            <span className="ns-asst-popup-key">{item.cmd}</span>
            <span className="ns-asst-popup-desc">{item.desc}</span>
          </button>
        ))}
      </div>
    );
  }

  if (popupKind === "mention" && mentionCandidates.length > 0) {
    return (
      <div className="ns-asst-popup" role="listbox" aria-label="引用本书文件">
        {mentionCandidates.map((file, idx) => (
          <button
            key={file.relPath}
            type="button"
            className={`ns-asst-popup-item ${idx === popupIdx ? "is-selected" : ""}`}
            onMouseEnter={() => onHoverIndex(idx)}
            onClick={() => onSelectMention(file.relPath)}
          >
            <FileText size={13} />
            <span className="ns-asst-popup-key">{file.title}</span>
            <span className="ns-asst-popup-desc">{file.relPath}</span>
          </button>
        ))}
      </div>
    );
  }

  return null;
}
