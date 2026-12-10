import {
  CaretDown,
  Check,
  ClockCounterClockwise,
  Info,
  LockSimple,
  PencilSimpleLine,
  ShieldCheck
} from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ACP_TOOL_PERMISSION_OPTIONS,
  ACP_TOOL_PERMISSION_SECTION_LABEL,
  getAcpPermissionModeLabel
} from "../../shared/acp-permission-labels";
import {
  normalizeAcpToolPermissionMode,
  type AcpToolPermissionMode,
  type AssistantRuntimeState
} from "../../shared/types";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface AssistantPermissionPopoverProps {
  runtime: AssistantRuntimeState | null;
  activeBookRoot: string | null;
  activeBookTitle: string | null;
  busy: boolean;
}

interface PopoverGeometry {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

function computePopoverGeometry(rect: DOMRect, showAcpSection: boolean): PopoverGeometry {
  const margin = 8;
  const width = Math.min(336, Math.max(276, window.innerWidth - margin * 2));
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  const estHeight = showAcpSection ? 420 : 250;
  const spaceAbove = rect.top - margin;
  const spaceBelow = window.innerHeight - rect.bottom - margin;
  const openAbove = spaceAbove >= estHeight || spaceAbove >= spaceBelow;
  return openAbove
    ? {
        bottom: window.innerHeight - rect.top + 6,
        left,
        width,
        maxHeight: Math.max(180, Math.min(460, spaceAbove - 4))
      }
    : {
        top: rect.bottom + 6,
        left,
        width,
        maxHeight: Math.max(180, Math.min(460, spaceBelow - 4))
      };
}

export function AssistantPermissionPopover({
  runtime,
  activeBookRoot,
  activeBookTitle,
  busy
}: AssistantPermissionPopoverProps) {
  const appSettings = useSettingsStore((s) => s.appSettings);
  const setAcpToolPermissionMode = useSettingsStore((s) => s.setAcpToolPermissionMode);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const dialogId = useId();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [geometry, setGeometry] = useState<PopoverGeometry | null>(null);

  const manuscriptEditEnabled = Boolean(runtime?.manuscriptEditPermission?.enabled);
  const bookAllowed = Boolean(runtime?.manuscriptEditPermission?.bookAllowed);
  const manuscriptStateKey = !manuscriptEditEnabled
    ? "readonly"
    : bookAllowed
      ? "book"
      : "session";
  const manuscriptChannelSupported = runtime?.manuscriptWriteChannelSupported !== false;
  const effectiveManuscriptEnabled = manuscriptEditEnabled && manuscriptChannelSupported;
  const showAcpSection =
    runtime?.activeTarget?.kind === "external-cli" && runtime?.activeCliProtocol !== "headless-cli";
  const acpMode = normalizeAcpToolPermissionMode(
    appSettings?.acpToolPermissionMode ?? runtime?.acpToolPermissionMode
  );
  const acpModeLabel = getAcpPermissionModeLabel(acpMode);

  const closeAndReturnFocus = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  const updatePosition = useCallback(() => {
    if (triggerRef.current) {
      setGeometry(
        computePopoverGeometry(triggerRef.current.getBoundingClientRect(), showAcpSection)
      );
    }
  }, [showAcpSection]);

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    setOpen(false);
  }, [activeBookRoot]);

  useEffect(() => {
    if (!open) return;
    const rafId = requestAnimationFrame(() => {
      const root = popoverRef.current;
      if (!root) return;
      const target =
        root.querySelector<HTMLButtonElement>(".ns-asst-perm-option.is-selected:not(:disabled)") ??
        root.querySelector<HTMLButtonElement>(".ns-asst-perm-option:not(:disabled)");
      target?.focus();
    });
    const onPointerDown = (ev: MouseEvent) => {
      const t = ev.target as Node | null;
      if (t && !triggerRef.current?.contains(t) && !popoverRef.current?.contains(t)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeAndReturnFocus();
        return;
      }
      const root = popoverRef.current;
      if (!root) return;
      const items = Array.from(
        root.querySelectorAll<HTMLButtonElement>(".ns-asst-perm-option:not(:disabled)")
      );
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        const delta = ev.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          currentIdx < 0 ? 0 : (currentIdx + delta + items.length) % items.length;
        items[nextIdx]?.focus();
      } else if (ev.key === "Home") {
        ev.preventDefault();
        items[0]?.focus();
      } else if (ev.key === "End") {
        ev.preventDefault();
        items[items.length - 1]?.focus();
      } else if (ev.key === "Tab") {
        const atEdge =
          (!ev.shiftKey && currentIdx === items.length - 1) ||
          (ev.shiftKey && currentIdx <= 0);
        if (atEdge) setOpen(false);
      }
    };
    const onViewportChange = (ev: Event) => {
      if (
        ev.type === "scroll" &&
        ev.target instanceof Node &&
        popoverRef.current?.contains(ev.target)
      ) {
        return;
      }
      updatePosition();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, updatePosition, closeAndReturnFocus]);

  const handleSelectManuscriptState = async (next: "readonly" | "session" | "book") => {
    if (busy || saving || !activeBookRoot) return;
    if (next !== "readonly" && !manuscriptChannelSupported) return;
    if (next === manuscriptStateKey) {
      closeAndReturnFocus();
      return;
    }
    setSaving(true);
    try {
      const ok =
        next === "readonly"
          ? await useAssistantStore.getState().setManuscriptPermission(false)
          : await useAssistantStore.getState().setManuscriptPermission(true, next);
      if (ok) {
        closeAndReturnFocus();
        useWorkspaceStore
          .getState()
          .flashStatus(
            next === "readonly"
              ? "已切回正文严格只读保护"
              : next === "book"
                ? "已为本书开启创作助手改写正文权限"
                : "已切换为仅本次会话允许改写正文"
          );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSelectAcpMode = async (mode: AcpToolPermissionMode) => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await setAcpToolPermissionMode(mode);
      if (ok) {
        const label = getAcpPermissionModeLabel(mode);
        useWorkspaceStore.getState().flashStatus(`外部 AI 工具调用权限已切换为「${label}」`);
        closeAndReturnFocus();
      }
    } finally {
      setSaving(false);
    }
  };

  const triggerDisabled = busy || (!activeBookRoot && !showAcpSection);
  const triggerTitle = [
    effectiveManuscriptEnabled
      ? `正文编辑：${bookAllowed ? "本书已记住" : "本会话有效"}`
      : manuscriptEditEnabled && !manuscriptChannelSupported
        ? "正文原稿：当前通道仅支持只读（本书改写授权已保留，切回受控通道后生效）"
        : "正文原稿：严格只读保护",
    showAcpSection ? `外部工具权限：${acpModeLabel}` : null,
    "点击展开权限设置"
  ]
    .filter(Boolean)
    .join(" · ");
  const displayBookTitle = activeBookTitle || runtime?.bookTitle || "当前作品";
  const portalTarget = triggerRef.current?.closest("dialog") ?? document.body;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`ns-asst-perm-pill ${effectiveManuscriptEnabled ? "is-enabled" : ""} ${open ? "is-open" : ""}`}
        disabled={triggerDisabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => setOpen((v) => !v)}
        title={triggerTitle}
      >
        {effectiveManuscriptEnabled ? (
          <PencilSimpleLine size={12} weight="duotone" aria-hidden="true" />
        ) : (
          <LockSimple size={12} aria-hidden="true" />
        )}
        <span>{effectiveManuscriptEnabled ? "允许改正文" : "正文只读"}</span>
        {showAcpSection && acpMode === "autonomous" && (
          <span className="ns-asst-perm-auto-dot" aria-hidden="true" />
        )}
        <CaretDown size={10} weight="bold" aria-hidden="true" />
      </button>

      {open &&
        geometry &&
        createPortal(
          <div
            ref={popoverRef}
            id={dialogId}
            role="dialog"
            aria-label="权限与安全设置"
            className="ns-asst-perm-popover"
            style={geometry}
          >
            <div className="ns-asst-perm-section">
              <div className="ns-asst-perm-section-head">
                <ShieldCheck size={13} weight="duotone" aria-hidden="true" />
                <span>正文原稿保护</span>
              </div>

              <div className="ns-asst-perm-options" role="radiogroup" aria-label="正文原稿保护">
                {[
                  {
                    key: "readonly" as const,
                    label: "严格只读保护（推荐）",
                    desc: "不会改动「正文」目录下的章节，仅可读写设定、人物与大纲"
                  },
                  {
                    key: "session" as const,
                    label: "本会话允许改写正文",
                    desc: "仅当前会话有效，新建或切换会话自动回到只读"
                  },
                  {
                    key: "book" as const,
                    label: "本书始终允许改写正文",
                    desc: `为《${displayBookTitle}》记住授权，可随时在此收回`
                  }
                ].map((opt) => {
                  const selected = manuscriptStateKey === opt.key;
                  const disabled =
                    saving ||
                    busy ||
                    !activeBookRoot ||
                    (opt.key !== "readonly" && !manuscriptChannelSupported);
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={disabled}
                      className={`ns-asst-perm-option ${selected ? "is-selected" : ""}`}
                      onClick={() => void handleSelectManuscriptState(opt.key)}
                    >
                      <span className="ns-asst-perm-option-body">
                        <span className="ns-asst-perm-option-title">{opt.label}</span>
                        <span className="ns-asst-perm-option-desc">{opt.desc}</span>
                      </span>
                      {selected && (
                        <Check size={13} weight="bold" className="ns-asst-perm-check" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>

              {!activeBookRoot ? (
                <div className="ns-asst-perm-notice">
                  <Info size={12} aria-hidden="true" />
                  <span>请先打开具体作品后再配置正文改写权限。</span>
                </div>
              ) : !manuscriptChannelSupported ? (
                <div className="ns-asst-perm-notice is-warning">
                  <Info size={12} aria-hidden="true" />
                  <span>当前通道仅支持只读正文（改写正文需切换至内置引擎、Claude Code 或 Codex）。</span>
                </div>
              ) : (
                <div className="ns-asst-perm-notice">
                  <ClockCounterClockwise size={12} aria-hidden="true" />
                  <span>写入前将自动生成时光机快照并支持一键撤回。</span>
                </div>
              )}
            </div>

            {showAcpSection && (
              <div className="ns-asst-perm-section is-bordered">
                <div className="ns-asst-perm-section-head">
                  <span>{ACP_TOOL_PERMISSION_SECTION_LABEL}</span>
                </div>
                <div
                  className="ns-asst-perm-options"
                  role="radiogroup"
                  aria-label={ACP_TOOL_PERMISSION_SECTION_LABEL}
                >
                  {ACP_TOOL_PERMISSION_OPTIONS.map((opt) => {
                    const selected = acpMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={saving}
                        className={`ns-asst-perm-option ${selected ? "is-selected" : ""}`}
                        onClick={() => void handleSelectAcpMode(opt.value)}
                      >
                        <span className="ns-asst-perm-option-body">
                          <span className="ns-asst-perm-option-title">{opt.label}</span>
                          <span className="ns-asst-perm-option-desc">{opt.description}</span>
                        </span>
                        {selected && (
                          <Check size={13} weight="bold" className="ns-asst-perm-check" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>,
          portalTarget
        )}
    </>
  );
}
