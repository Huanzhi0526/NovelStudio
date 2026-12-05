import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Sparkle } from "@phosphor-icons/react";
import { formatShortcut } from "../../shared/shortcut-label";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  KbDocSummary,
  ResolvedMaterial
} from "../../shared/types";
import { ChannelTargetControls } from "../components/ChannelTargetControls";
import { ModalShell } from "../layout/ModalShell";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { ExpansionKbSection } from "./ExpansionKbSection";
import { ExpansionMaterialsSection } from "./ExpansionMaterialsSection";

const LENGTH_OPTIONS: Array<{ value: ExpansionTargetLength; label: string }> = [
  { value: "default", label: "默认" },
  { value: "short", label: "短 ~150字" },
  { value: "medium", label: "中 ~400字" },
  { value: "long", label: "长 ~800字" }
];

export interface ExpansionKbCardRef {
  docId: string;
  title: string;
  mountName: string;
}

export interface ExpansionModalSubmitPayload {
  useMaterials: boolean;
  materials: ResolvedMaterial[];
  kbCards?: ExpansionKbCardRef[];
  promptOverride?: string;
  extraInstruction?: string;
  targetLength: ExpansionTargetLength;
}

export interface ExpansionModalProps {
  open: boolean;
  book: BookContextInfo | null;
  chapterName: string;
  originalPrompt: string;
  beforeText: string;
  afterText: string;
  autoIncludeMaterials: boolean;
  defaultTargetLength: ExpansionTargetLength;
  initialUseMaterials?: boolean;
  initialMaterials?: ResolvedMaterial[];
  initialKbCards?: ExpansionKbCardRef[];
  initialPromptOverride?: string;
  initialExtraInstruction?: string;
  initialTargetLength?: ExpansionTargetLength;
  onClose: () => void;
  onSubmit: (payload: ExpansionModalSubmitPayload) => void;
}

export function ExpansionModal({
  open,
  book,
  chapterName,
  originalPrompt,
  beforeText,
  afterText,
  autoIncludeMaterials,
  defaultTargetLength,
  initialUseMaterials,
  initialMaterials,
  initialKbCards,
  initialPromptOverride,
  initialExtraInstruction,
  initialTargetLength,
  onClose,
  onSubmit
}: ExpansionModalProps) {
  const [useMaterials, setUseMaterials] = useState(true);
  const [materials, setMaterials] = useState<ResolvedMaterial[]>([]);
  const [loadingMaterials, setLoadingMaterials] = useState(false);
  const [promptDraft, setPromptDraft] = useState("");
  const [targetLength, setTargetLength] = useState<ExpansionTargetLength>("default");
  const [extraInstruction, setExtraInstruction] = useState("");
  const [kbSectionOpen, setKbSectionOpen] = useState(false);
  const [selectedKbCards, setSelectedKbCards] = useState<ExpansionKbCardRef[]>([]);
  const expansionStylePrompt = useEditorPrefsStore((s) => s.expansionStylePrompt);
  const submitBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setPromptDraft(initialPromptOverride ?? originalPrompt);
    setTargetLength(initialTargetLength ?? defaultTargetLength ?? "default");
    setExtraInstruction(initialExtraInstruction ?? "");
    const seededKb = (initialKbCards ?? []).slice(0, 3).map((c) => ({
      docId: c.docId,
      title: c.title,
      mountName: c.mountName
    }));
    setSelectedKbCards(seededKb);
    setKbSectionOpen(seededKb.length > 0);

    const nextUse =
      initialUseMaterials !== undefined
        ? Boolean(book) && initialUseMaterials
        : Boolean(book) && autoIncludeMaterials;
    setUseMaterials(nextUse);

    if (initialMaterials) {
      setMaterials(initialMaterials.map((m) => ({ ...m })));
      setLoadingMaterials(false);
    } else if (book && window.novelApi) {
      let alive = true;
      setLoadingMaterials(true);
      void window.novelApi.book
        .resolveExpansionMaterials({
          bookId: book.id,
          bookRoot: book.bookRoot,
          prompt: originalPrompt,
          before: beforeText,
          after: afterText
        })
        .then((res) => {
          if (!alive) return;
          setMaterials(res.ok ? res.data : []);
        })
        .finally(() => {
          if (alive) setLoadingMaterials(false);
        });
      return () => {
        alive = false;
      };
    } else {
      setMaterials([]);
    }
  }, [
    open,
    book,
    originalPrompt,
    beforeText,
    afterText,
    autoIncludeMaterials,
    defaultTargetLength,
    initialUseMaterials,
    initialMaterials,
    initialKbCards,
    initialPromptOverride,
    initialExtraInstruction,
    initialTargetLength
  ]);

  const toggleKbCard = (doc: KbDocSummary) => {
    setSelectedKbCards((prev) => {
      if (prev.some((c) => c.docId === doc.docId)) {
        return prev.filter((c) => c.docId !== doc.docId);
      }
      if (prev.length >= 3) return prev;
      return [...prev, { docId: doc.docId, title: doc.title, mountName: doc.mountName }];
    });
  };

  const handleAddPickedMaterial = (picked: ResolvedMaterial) => {
    setMaterials((prev) => {
      if (prev.some((m) => m.path === picked.path)) return prev;
      return [{ ...picked, matchedBy: "manual", selected: true }, ...prev];
    });
  };

  const toggleMaterial = (path: string) => {
    setMaterials((prev) =>
      prev.map((m) => (m.path === path ? { ...m, selected: !m.selected } : m))
    );
  };

  const handleSubmit = () => {
    const editedPrompt = promptDraft.trim();
    const promptOverride =
      editedPrompt && editedPrompt !== originalPrompt.trim() ? editedPrompt : undefined;
    const trimmedExtra = extraInstruction.trim().slice(0, 200);
    onClose();
    onSubmit({
      useMaterials: Boolean(useMaterials && book),
      materials: materials.map((m) => ({ ...m })),
      ...(selectedKbCards.length > 0
        ? { kbCards: selectedKbCards.map((c) => ({ ...c })) }
        : {}),
      promptOverride,
      extraInstruction: trimmedExtra || undefined,
      targetLength
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key !== "Enter") return;
    const isMod = event.ctrlKey || event.metaKey;
    const active = document.activeElement;
    if (!isMod && active instanceof HTMLTextAreaElement) return;
    if (!isMod && active instanceof HTMLButtonElement && active !== submitBtnRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    handleSubmit();
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="AI 括号扩写"
      subtitle={book ? `当前作品：《${book.title}》 · ${chapterName}` : `独立章节 · ${chapterName}`}
      icon={<Sparkle size={15} style={{ color: "var(--accent-primary)" }} />}
      size="md"
      footer={
        <>
          <button type="button" className="ns-btn" onClick={onClose}>
            <span>取消</span>
            <kbd className="ns-kbd-hint">Esc</kbd>
          </button>
          <button
            ref={submitBtnRef}
            data-autofocus="true"
            type="button"
            className="ns-btn ns-btn-primary"
            onClick={handleSubmit}
          >
            <span>生成并预览</span>
            <kbd className="ns-kbd-hint">{formatShortcut("Enter")}</kbd>
          </button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} onKeyDown={handleKeyDown}>
        <div className="ns-field-block">
          <span className="ns-field-label">扩写模型与思考强度</span>
          <ChannelTargetControls slot="expansion" placement="inline" />
        </div>

        <div className="ns-field-block">
          <label className="ns-field-label" htmlFor="ns-exp-prompt">
            扩写提示（仅本次生效，不改动正文括号原文）
          </label>
          <textarea
            id="ns-exp-prompt"
            className="ns-exp-textarea"
            rows={3}
            maxLength={1200}
            value={promptDraft}
            placeholder="输入扩写要求…"
            onChange={(e) => setPromptDraft(e.target.value)}
          />
        </div>

        <div className="ns-field-block">
          <span className="ns-field-label">目标篇幅</span>
          <div className="ns-length-chips" role="radiogroup" aria-label="目标篇幅">
            {LENGTH_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={targetLength === opt.value}
                className={`ns-chip-btn ${targetLength === opt.value ? "is-active" : ""}`}
                onClick={() => setTargetLength(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="ns-field-block">
          <label className="ns-field-label" htmlFor="ns-exp-extra">
            补充要求（可选，最多 200 字）
          </label>
          <input
            id="ns-exp-extra"
            type="text"
            className="ns-input"
            maxLength={200}
            value={extraInstruction}
            placeholder="例如：偏冷峻、着重环境氛围、少用心理独白…"
            onChange={(e) => setExtraInstruction(e.target.value)}
          />
          {expansionStylePrompt.trim() && (
            <span className="ns-muted-text" style={{ fontSize: "var(--fs-xs)" }}>
              已附带常驻文风：{expansionStylePrompt.trim()}
            </span>
          )}
        </div>

        <ExpansionMaterialsSection
          book={book}
          useMaterials={useMaterials}
          onUseMaterialsChange={setUseMaterials}
          materials={materials}
          loadingMaterials={loadingMaterials}
          onAddMaterial={handleAddPickedMaterial}
          onToggleMaterial={toggleMaterial}
        />

        <ExpansionKbSection
          open={open}
          bookRoot={book?.bookRoot ?? null}
          sectionOpen={kbSectionOpen}
          onToggleSection={() => setKbSectionOpen((v) => !v)}
          selectedKbCards={selectedKbCards}
          onToggleKbCard={toggleKbCard}
          onRemoveKbCard={(docId) =>
            setSelectedKbCards((prev) => prev.filter((c) => c.docId !== docId))
          }
        />
      </div>
    </ModalShell>
  );
}
