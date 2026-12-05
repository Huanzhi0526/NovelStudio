import { useEffect, useMemo, useState } from "react";
import { MagnifyingGlass, NoteBlank, Plus, X } from "@phosphor-icons/react";
import type {
  BookCard,
  BookCardColor,
  BookContextInfo,
  WorkspaceSnapshot
} from "../../shared/types";
import { collectBookMdChoices, isBrokenBoardLink } from "../board/board-utils";
import { FlatSelect } from "../components/ui";
import { toWorkspaceRelPath, useBoardStore } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { CardBoxComposer } from "./CardBoxComposer";
import {
  COLOR_FILTER_OPTIONS,
  confirmDeleteCardFromBox,
  jumpToCardOrigin,
  ORIGIN_FILTER_OPTIONS
} from "./card-box-helpers";
import { CardDetailEditorModal } from "./CardDetailEditorModal";
import { CardItemView } from "./CardItemView";
import { ExportCardToDocModal, type ExportCardToDocTarget } from "./ExportCardToDocModal";

export interface CardBoxPanelProps {
  activeBook: BookContextInfo | null;
  snapshot: WorkspaceSnapshot | null;
}

export function CardBoxPanel({ activeBook, snapshot }: CardBoxPanelProps) {
  const cards = useCardStore((s) => s.cards);
  const loadedBookRoot = useCardStore((s) => s.bookRoot);
  const loading = useCardStore((s) => s.loading);
  const error = useCardStore((s) => s.error);
  const floatingCardIds = useCardStore((s) => s.floatingCardIds);
  const loadCards = useCardStore((s) => s.loadCards);
  const upsertCard = useCardStore((s) => s.upsertCard);
  const deleteCard = useCardStore((s) => s.deleteCard);
  const toggleFloatingCard = useCardStore((s) => s.toggleFloatingCard);

  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const [query, setQuery] = useState("");
  const [colorFilter, setColorFilter] = useState<string>("all");
  const [originFilter, setOriginFilter] = useState<string>("all");

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newColor, setNewColor] = useState<BookCardColor>("yellow");
  const [newTags, setNewTags] = useState("");
  const [savingNew, setSavingNew] = useState(false);
  const [detailCardId, setDetailCardId] = useState<string | null>(null);
  const [exportTarget, setExportTarget] = useState<ExportCardToDocTarget | null>(null);

  const activeBookId = activeBook?.id ?? null;
  const activeBookRoot = activeBook?.bookRoot ?? null;

  useEffect(() => {
    if (!activeBookId || !activeBookRoot) return;
    const platform = typeof window !== "undefined" ? window.novelApi?.platform : undefined;
    if (!sameWorkspacePath(loadedBookRoot, activeBookRoot, platform)) {
      void loadCards(activeBookId, activeBookRoot);
    }
  }, [activeBookId, activeBookRoot, loadedBookRoot, loadCards]);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = cards.filter((card) => {
      if (colorFilter !== "all" && card.color !== colorFilter) return false;
      if (originFilter !== "all" && card.origin.kind !== originFilter) return false;
      if (!q) return true;
      return (
        card.title.toLowerCase().includes(q) ||
        card.content.toLowerCase().includes(q) ||
        card.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      const aFloat = floatingCardIds.includes(a.id) ? 1 : 0;
      const bFloat = floatingCardIds.includes(b.id) ? 1 : 0;
      if (aFloat !== bFloat) return bFloat - aFloat;
      const aPin = a.pinnedTop ? 1 : 0;
      const bPin = b.pinnedTop ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [cards, colorFilter, floatingCardIds, originFilter, query]);

  const handleCreateSubmit = async () => {
    const title = newTitle.trim();
    if (!title && !newContent.trim()) return;
    setSavingNew(true);
    const parsedTags = Array.from(
      new Set(
        newTags
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean)
      )
    ).slice(0, 12);

    const created = await upsertCard({
      title: title || "灵感便签",
      content: newContent,
      color: newColor,
      tags: parsedTags,
      origin: { kind: "manual" }
    });
    setSavingNew(false);
    if (created) {
      setCreating(false);
      setNewTitle("");
      setNewContent("");
      setNewTags("");
      setNewColor("yellow");
    }
  };

  const handleToggleFloating = (id: string) => {
    const outcome = toggleFloatingCard(id);
    if (outcome === "limit") {
      flashStatus("最多同时悬浮置顶 3 张便签卡片，请先关闭其中一张");
    }
  };

  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const detailCard = useMemo(
    () => (detailCardId ? (cards.find((c) => c.id === detailCardId) ?? null) : null),
    [cards, detailCardId]
  );

  const detailCardDocRel =
    detailCard &&
    (detailCard.origin.kind === "doc-excerpt" || detailCard.origin.kind === "doc-whole")
      ? detailCard.origin.relPath
      : undefined;

  const handleRequestExportToMd = (card: BookCard) => {
    setExportTarget({ cardId: card.id, title: card.title, content: card.content });
  };

  const handleOpenLinkedFile = (bookRelPath: string) => {
    if (!activeBook || !snapshot) return;
    const workspaceRelPath = toWorkspaceRelPath(activeBook, snapshot.mode, bookRelPath);
    void useWorkspaceStore.getState().jumpToDocumentLocation(workspaceRelPath);
  };

  if (!activeBook) {
    return (
      <div className="ns-cardbox-panel">
        <div className="ns-ui-empty-plain">
          <NoteBlank size={28} weight="duotone" style={{ color: "var(--text-muted)" }} />
          <div className="ns-ui-empty-plain-title">未打开作品</div>
          <p className="ns-ui-empty-plain-desc">打开任意作品后即可管理随书卡片盒与悬浮便签。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="ns-cardbox-panel" aria-label="随书卡片盒">
      <div className="ns-cardbox-header">
        <div className="ns-cardbox-title-group">
          <span className="ns-cardbox-title">卡片盒</span>
          <span className="ns-badge">{cards.length}</span>
          {floatingCardIds.length > 0 && (
            <span className="ns-badge is-accent" title="编辑区已置顶悬浮便签数量">
              悬浮 {floatingCardIds.length}/3
            </span>
          )}
        </div>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={() => setCreating((v) => !v)}
        >
          <Plus size={13} weight="bold" />
          <span>新建卡片</span>
        </button>
      </div>

      <div className="ns-cardbox-controls">
        <div className="ns-cardbox-search-wrap">
          <MagnifyingGlass size={13} className="ns-cardbox-search-icon" />
          <input
            type="text"
            className="ns-input ns-cardbox-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索标题、内容或 #标签…"
            aria-label="搜索卡片"
          />
          {query && (
            <button
              type="button"
              className="ns-icon-btn ns-cardbox-clear-btn"
              aria-label="清空搜索"
              onClick={() => setQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="ns-cardbox-filters">
          <FlatSelect
            compact
            value={colorFilter}
            onChange={setColorFilter}
            options={COLOR_FILTER_OPTIONS}
            ariaLabel="按颜色筛选卡片"
          />
          <FlatSelect
            compact
            value={originFilter}
            onChange={setOriginFilter}
            options={ORIGIN_FILTER_OPTIONS}
            ariaLabel="按来源筛选卡片"
          />
        </div>
      </div>

      {creating && (
        <CardBoxComposer
          newTitle={newTitle}
          newContent={newContent}
          newColor={newColor}
          newTags={newTags}
          savingNew={savingNew}
          onChangeTitle={setNewTitle}
          onChangeContent={setNewContent}
          onChangeColor={setNewColor}
          onChangeTags={setNewTags}
          onCancel={() => setCreating(false)}
          onSubmit={() => void handleCreateSubmit()}
        />
      )}

      {error && (
        <div className="ns-home-form-error" role="alert">
          {error}
        </div>
      )}

      <div className="ns-cardbox-list">
        {loading && cards.length === 0 ? (
          <div className="ns-ui-empty-plain">
            <span className="ns-ui-empty-plain-desc">正在加载卡片盒…</span>
          </div>
        ) : filteredCards.length === 0 ? (
          <div className="ns-ui-empty-plain">
            <NoteBlank size={28} weight="duotone" style={{ color: "var(--accent-primary)" }} />
            <div className="ns-ui-empty-plain-title">
              {cards.length === 0 ? "还没有灵感卡片" : "没有匹配的卡片"}
            </div>
            <p className="ns-ui-empty-plain-desc">
              {cards.length === 0
                ? "点击「新建卡片」，或在正文选中文本右键「创建为卡片」，也可将卡片直接拖入故事线白板。"
                : "请尝试调整搜索词或筛选条件。"}
            </p>
          </div>
        ) : (
          filteredCards.map((card) => (
            <CardItemView
              key={card.id}
              card={card}
              isFloating={floatingCardIds.includes(card.id)}
              canPinMore={floatingCardIds.length < 3}
              onToggleFloating={handleToggleFloating}
              onOpenDetailModal={(target) => setDetailCardId(target.id)}
              onDelete={async (cardId) => {
                confirmDeleteCardFromBox(cardId, cards, deleteCard, flashStatus);
              }}
              onRequestExportToMd={handleRequestExportToMd}
              onJumpOrigin={(origin) => jumpToCardOrigin(origin, activeBook, snapshot)}
            />
          ))
        )}
      </div>

      <CardDetailEditorModal
        open={Boolean(detailCard)}
        card={detailCard}
        activeBook={activeBook}
        snapshot={snapshot}
        isFloatingPinned={detailCard ? floatingCardIds.includes(detailCard.id) : false}
        isBrokenLink={isBrokenBoardLink(detailCardDocRel, mdChoices)}
        onClose={() => setDetailCardId(null)}
        onSave={async (input) => {
          await upsertCard(input);
        }}
        onTogglePin={handleToggleFloating}
        onOpenLinkedFile={handleOpenLinkedFile}
        onFocusBoardTarget={(pageId, nodeIds) => {
          useWorkspaceStore.getState().setBottomDrawerOpen(true);
          useBoardStore.getState().focusBoardTarget(pageId, nodeIds);
        }}
        onRequestExportToMd={(draft) => {
          setDetailCardId(null);
          setExportTarget(draft);
        }}
      />

      <ExportCardToDocModal
        open={Boolean(exportTarget)}
        target={exportTarget}
        activeBook={activeBook}
        snapshot={snapshot}
        onClose={() => setExportTarget(null)}
      />
    </div>
  );
}
