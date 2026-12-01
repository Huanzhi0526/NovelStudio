import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Library, Plus, Search, Sparkles } from "lucide-react";
import { formatShortcut } from "../../shared/shortcut-label";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  KbDocSummary,
  ResolvedMaterial
} from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";
import { ChannelModelPicker } from "../components/ChannelModelPicker";

const KIND_LABEL: Record<ResolvedMaterial["kind"], string> = {
  outline: "大纲",
  character: "角色",
  setting: "设定"
};

const MATCHED_BY_LABEL: Record<ResolvedMaterial["matchedBy"], string> = {
  wikilink: "双链匹配",
  mention: "名称提及",
  manual: "手动添加",
  fallback: "兜底推荐"
};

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

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [allMaterials, setAllMaterials] = useState<ResolvedMaterial[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  const [kbSectionOpen, setKbSectionOpen] = useState(false);
  const [kbQuery, setKbQuery] = useState("");
  const [kbNoteDocs, setKbNoteDocs] = useState<KbDocSummary[]>([]);
  const [kbLoading, setKbLoading] = useState(false);
  const [selectedKbCards, setSelectedKbCards] = useState<ExpansionKbCardRef[]>([]);

  const submitBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setPromptDraft(initialPromptOverride ?? originalPrompt);
    setTargetLength(initialTargetLength ?? defaultTargetLength ?? "default");
    setExtraInstruction(initialExtraInstruction ?? "");
    setPickerOpen(false);
    setPickerQuery("");
    setKbQuery("");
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

  useEffect(() => {
    if (!open || !kbSectionOpen || !window.novelApi) return;
    let alive = true;
    setKbLoading(true);
    const trimmed = kbQuery.trim();
    const run = async () => {
      if (trimmed) {
        const res = await window.novelApi!.kb.search({
          query: trimmed,
          bookKey: book?.bookRoot ?? null,
          docKind: "note",
          limit: 20
        });
        if (!alive) return;
        setKbLoading(false);
        if (res.ok) {
          setKbNoteDocs(
            res.data.hits.map((h) => ({
              docId: h.docId,
              mountId: h.mountId,
              mountName: h.mountName,
              relPath: h.relPath,
              folderPath: "",
              title: h.title,
              format: h.format,
              docKind: h.docKind,
              charCount: 0,
              paragraphCount: h.paragraphEnd,
              tags: h.tags,
              aliases: [],
              headings: [],
              updatedAt: ""
            }))
          );
        }
      } else {
        const res = await window.novelApi!.kb.listTree({
          bookKey: book?.bookRoot ?? null,
          docKind: "note",
          limit: 60
        });
        if (!alive) return;
        setKbLoading(false);
        if (res.ok) {
          setKbNoteDocs(res.data.docs);
        }
      }
    };
    const timer = setTimeout(() => void run(), trimmed ? 180 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, kbSectionOpen, kbQuery, book?.bookRoot]);

  const toggleKbCard = (doc: KbDocSummary) => {
    setSelectedKbCards((prev) => {
      if (prev.some((c) => c.docId === doc.docId)) {
        return prev.filter((c) => c.docId !== doc.docId);
      }
      if (prev.length >= 3) return prev;
      return [
        ...prev,
        {
          docId: doc.docId,
          title: doc.title,
          mountName: doc.mountName
        }
      ];
    });
  };

  const pickerCandidates = useMemo(() => {
    const existingPaths = new Set(materials.map((m) => m.path));
    const q = pickerQuery.trim().toLowerCase();
    return allMaterials
      .filter((m) => !existingPaths.has(m.path))
      .filter(
        (m) =>
          !q ||
          m.title.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          m.path.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [allMaterials, materials, pickerQuery]);

  const openMaterialPicker = async () => {
    if (!book || !window.novelApi) return;
    setPickerOpen((prev) => !prev);
    if (allMaterials.length > 0) return;
    setPickerLoading(true);
    const res = await window.novelApi.book.listAllMaterials({
      bookId: book.id,
      bookRoot: book.bookRoot
    });
    setPickerLoading(false);
    if (res.ok) {
      setAllMaterials(res.data);
    }
  };

  const handleAddPickedMaterial = (picked: ResolvedMaterial) => {
    setMaterials((prev) => {
      if (prev.some((m) => m.path === picked.path)) return prev;
      return [{ ...picked, matchedBy: "manual", selected: true }, ...prev];
    });
    setPickerOpen(false);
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
        ? {
            kbCards: selectedKbCards.map((c) => ({ ...c }))
          }
        : {}),
      promptOverride,
      extraInstruction: trimmedExtra || undefined,
      targetLength
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter") return;
    const isMod = event.ctrlKey || event.metaKey;
    const active = document.activeElement;
    if (!isMod && active instanceof HTMLTextAreaElement) return;
    if (!isMod && active instanceof HTMLButtonElement && active !== submitBtnRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    handleSubmit();
  };

  const selectedCount = materials.filter((m) => m.selected).length;

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="AI 括号扩写"
      subtitle={book ? `当前作品：《${book.title}》 · ${chapterName}` : `独立章节 · ${chapterName}`}
      icon={<Sparkles size={15} style={{ color: "var(--accent-primary)" }} />}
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
          <span className="ns-field-label">扩写专用通道与模型（独立于创作助手 · 无状态隔离）</span>
          <ChannelModelPicker slot="expansion" compact placement="inline" />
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
        </div>

        <div className="ns-field-block">
          <div className="ns-materials-top">
            <label className="ns-checkbox-label">
              <input
                type="checkbox"
                checked={useMaterials}
                disabled={!book}
                onChange={(e) => setUseMaterials(e.target.checked)}
              />
              <span>同时读取本作品的大纲、角色和设定</span>
            </label>
            {book && useMaterials && (
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void openMaterialPicker()}
              >
                <Plus size={12} />
                <span>添加设定</span>
              </button>
            )}
          </div>

          {pickerOpen && (
            <div className="ns-material-picker-box">
              <div className="ns-search-input-wrap">
                <Search size={13} className="ns-search-icon" />
                <input
                  type="text"
                  className="ns-search-input"
                  placeholder="检索设定卡标题或路径…"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="ns-material-picker-list">
                {pickerLoading ? (
                  <span className="ns-word-stat">正在加载本书设定列表…</span>
                ) : pickerCandidates.length === 0 ? (
                  <span className="ns-word-stat">没有可添加的设定文档</span>
                ) : (
                  pickerCandidates.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      className="ns-material-picker-item"
                      onClick={() => handleAddPickedMaterial(item)}
                    >
                      <span className="ns-pill-kind">{KIND_LABEL[item.kind]}</span>
                      <span className="ns-ellipsis">{item.title}</span>
                      <span className="ns-word-stat ns-ellipsis">{item.path}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {book && useMaterials && (
            <div className="ns-materials-pills">
              {loadingMaterials ? (
                <span className="ns-word-stat">正在打分匹配关联设定笔记…</span>
              ) : materials.length === 0 ? (
                <span className="ns-word-stat">
                  未自动命中关联设定，可点击右上角「+ 添加设定」手动挑选。
                </span>
              ) : (
                materials.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    className={`ns-material-pill ${item.selected ? "is-selected" : ""}`}
                    title={`${item.path}（${MATCHED_BY_LABEL[item.matchedBy]}，分值 ${item.score}）`}
                    onClick={() => toggleMaterial(item.path)}
                  >
                    <span>{item.selected ? "✓" : "+"}</span>
                    <span className="ns-pill-kind">{KIND_LABEL[item.kind]}</span>
                    <span>{item.title}</span>
                  </button>
                ))
              )}
            </div>
          )}

          <p className="ns-exp-helper">
            将发送扩写提示与光标前后局部章节内容，并在正文原位直接预览。
            {book && useMaterials && selectedCount > 0 ? ` 已选中 ${selectedCount} 份关联设定。` : ""}
          </p>
        </div>

        <div className="ns-field-block ns-kb-exp-section">
          <button
            type="button"
            className="ns-kb-exp-toggle"
            aria-expanded={kbSectionOpen}
            onClick={() => setKbSectionOpen((v) => !v)}
          >
            {kbSectionOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <Library size={13} style={{ color: "var(--accent-primary)" }} />
            <span>附加知识库写作技巧/文风卡（可选，最多 3 张）</span>
            {selectedKbCards.length > 0 && (
              <span className="ns-badge is-success" style={{ marginLeft: "auto" }}>
                已选 {selectedKbCards.length}/3
              </span>
            )}
          </button>

          {kbSectionOpen && (
            <div className="ns-material-picker-box">
              {selectedKbCards.length > 0 && (
                <div className="ns-materials-pills" style={{ marginBottom: 6 }}>
                  {selectedKbCards.map((card) => (
                    <button
                      key={card.docId}
                      type="button"
                      className="ns-material-pill is-selected"
                      onClick={() =>
                        setSelectedKbCards((prev) => prev.filter((c) => c.docId !== card.docId))
                      }
                      title="点击取消附加此知识库卡片"
                    >
                      <span>✓</span>
                      <span className="ns-pill-kind">技巧卡</span>
                      <span>{card.title}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="ns-search-input-wrap">
                <Search size={13} className="ns-search-icon" />
                <input
                  type="text"
                  className="ns-search-input"
                  placeholder="检索已启用知识库中的技巧卡 / 文风卡…"
                  value={kbQuery}
                  onChange={(e) => setKbQuery(e.target.value)}
                />
              </div>

              <div className="ns-material-picker-list">
                {kbLoading ? (
                  <span className="ns-word-stat">正在检索知识库卡片…</span>
                ) : kbNoteDocs.length === 0 ? (
                  <span className="ns-word-stat">
                    当前无匹配的技巧/文风卡片（请确认已在设置中挂载本地知识库文件夹）。
                  </span>
                ) : (
                  kbNoteDocs.map((doc) => {
                    const checked = selectedKbCards.some((c) => c.docId === doc.docId);
                    const disabled = !checked && selectedKbCards.length >= 3;
                    return (
                      <button
                        key={doc.docId}
                        type="button"
                        disabled={disabled}
                        className={`ns-material-picker-item ${checked ? "is-selected" : ""}`}
                        onClick={() => toggleKbCard(doc)}
                      >
                        <span className="ns-pill-kind">{checked ? "✓" : "+"}</span>
                        <span className="ns-ellipsis">{doc.title}</span>
                        <span className="ns-word-stat ns-ellipsis">
                          {doc.mountName}/{doc.relPath}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
}
