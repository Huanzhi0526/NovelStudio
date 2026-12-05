import { useCallback, useEffect, useRef, useState } from "react";
import type { StickyStoryCardNodeData } from "./board-flow-builder";

export function useStickyCardInlineEdit(data: StickyStoryCardNodeData) {
  const {
    placementId,
    card,
    isInlineEditing: controlledInlineEditing,
    onStopInlineEdit,
    onStartInlineEdit,
    onUpdateCard
  } = data;
  const [localEditing, setLocalEditing] = useState(false);
  const isInlineEditing =
    controlledInlineEditing !== undefined ? controlledInlineEditing : localEditing;
  const [draftTitle, setDraftTitle] = useState(card?.title ?? "");
  const [draftContent, setDraftContent] = useState(card?.content ?? "");

  const cardRootRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const finishedEditRef = useRef(false);
  const focusPreferenceRef = useRef<"title" | "body">("body");
  const latestDraftRef = useRef({ title: draftTitle, content: draftContent });
  latestDraftRef.current = { title: draftTitle, content: draftContent };

  const exitInlineEditing = useCallback(() => {
    setLocalEditing(false);
    onStopInlineEdit?.(placementId);
  }, [onStopInlineEdit, placementId]);

  const startInlineEditing = useCallback(
    (prefer: "title" | "body" = "body") => {
      if (!card) return;
      focusPreferenceRef.current = prefer;
      finishedEditRef.current = false;
      setDraftTitle(card.title);
      setDraftContent(card.content);
      setLocalEditing(true);
      onStartInlineEdit?.(placementId);
    },
    [card, onStartInlineEdit, placementId]
  );

  const commitAndExit = useCallback(() => {
    if (!card || finishedEditRef.current) return;
    finishedEditRef.current = true;
    const { title: rawTitle, content: nextContent } = latestDraftRef.current;
    const nextTitle = rawTitle.trim() || card.title || "未命名卡片";
    if (nextTitle !== card.title || nextContent !== card.content) {
      onUpdateCard?.({
        id: card.id,
        title: nextTitle,
        content: nextContent,
        color: card.color
      });
    }
    exitInlineEditing();
  }, [card, exitInlineEditing, onUpdateCard]);

  const cancelAndExit = useCallback(() => {
    if (finishedEditRef.current) return;
    finishedEditRef.current = true;
    if (card) {
      setDraftTitle(card.title);
      setDraftContent(card.content);
    }
    exitInlineEditing();
  }, [card, exitInlineEditing]);

  const cardRef = useRef(card);
  cardRef.current = card;
  const commitAndExitRef = useRef(commitAndExit);
  commitAndExitRef.current = commitAndExit;

  useEffect(() => {
    const activeCard = cardRef.current;
    if (!isInlineEditing || !activeCard) return;
    finishedEditRef.current = false;
    setDraftTitle(activeCard.title);
    setDraftContent(activeCard.content);

    const rafId = requestAnimationFrame(() => {
      const isFreshBlankCard =
        activeCard.origin.kind === "manual" &&
        !activeCard.content.trim() &&
        activeCard.title.startsWith("新剧情卡 ");
      if (isFreshBlankCard || focusPreferenceRef.current === "title") {
        const input = titleInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
      } else {
        const textarea = bodyTextareaRef.current;
        if (textarea) {
          textarea.focus();
          const len = textarea.value.length;
          textarea.setSelectionRange(len, len);
        }
      }
    });

    const onOutsidePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (target && cardRootRef.current?.contains(target)) return;
      commitAndExitRef.current();
    };
    window.addEventListener("mousedown", onOutsidePointerDown, true);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("mousedown", onOutsidePointerDown, true);
    };
  }, [isInlineEditing, card?.id]);

  const blurRafRef = useRef<number>(0);
  useEffect(() => {
    return () => {
      if (blurRafRef.current) cancelAnimationFrame(blurRafRef.current);
    };
  }, []);

  const handleInlineContainerBlur = useCallback(() => {
    if (blurRafRef.current) cancelAnimationFrame(blurRafRef.current);
    blurRafRef.current = requestAnimationFrame(() => {
      blurRafRef.current = 0;
      if (!cardRootRef.current?.contains(document.activeElement)) {
        commitAndExit();
      }
    });
  }, [commitAndExit]);

  return {
    isInlineEditing,
    draftTitle,
    setDraftTitle,
    draftContent,
    setDraftContent,
    cardRootRef,
    titleInputRef,
    bodyTextareaRef,
    composingRef,
    latestDraftRef,
    startInlineEditing,
    commitAndExit,
    cancelAndExit,
    handleInlineContainerBlur
  };
}
