import { useEffect } from "react";
import { AlertCircle, Cpu, KeyRound, Library, Puzzle, SlidersHorizontal, X } from "lucide-react";
import { useSettingsStore, type SettingsTabId } from "../stores/settings-store";
import { EditorExpansionTab } from "./EditorExpansionTab";
import { HarnessSettingsTab } from "./HarnessSettingsTab";
import { ProviderWizardTab } from "./ProviderWizardTab";
import { ReferenceShelfTab } from "./ReferenceShelfTab";
import { SkillsManagerTab } from "./SkillsManagerTab";

const TABS: ReadonlyArray<{ id: SettingsTabId; label: string; icon: typeof KeyRound }> = [
  { id: "providers", label: "十大平台与 Key 向导", icon: KeyRound },
  { id: "harnesses", label: "Agent Harness", icon: Cpu },
  { id: "skills", label: "技能包 Skills", icon: Puzzle },
  { id: "editor", label: "扩写与编辑器", icon: SlidersHorizontal },
  { id: "reference", label: "参考书架", icon: Library }
];

export function SettingsModal() {
  const modalOpen = useSettingsStore((s) => s.modalOpen);
  const activeTab = useSettingsStore((s) => s.activeTab);
  const errorMessage = useSettingsStore((s) => s.errorMessage);
  const closeModal = useSettingsStore((s) => s.closeModal);
  const setActiveTab = useSettingsStore((s) => s.setActiveTab);
  const clearError = useSettingsStore((s) => s.clearError);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen, closeModal]);

  if (!modalOpen) return null;

  return (
    <div
      className="ns-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="模型、Harness 与创作设置中心"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div className="ns-settings-modal">
        <div className="ns-settings-modal-header">
          <div className="ns-modal-title-row">
            <SlidersHorizontal size={16} style={{ color: "var(--accent-primary)" }} />
            <span>模型、Harness 与创作设置中心</span>
          </div>
          <button
            type="button"
            className="ns-icon-btn"
            onClick={closeModal}
            aria-label="关闭设置中心"
          >
            <X size={15} />
          </button>
        </div>

        <div className="ns-settings-tabs" role="tablist">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ns-settings-tab ${active ? "is-active" : ""}`}
                onClick={() => setActiveTab(t.id)}
              >
                <Icon size={13} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {errorMessage && (
          <div className="ns-asst-error-banner" role="alert">
            <AlertCircle size={13} />
            <span>{errorMessage}</span>
            <button type="button" className="ns-icon-btn" onClick={clearError}>
              <X size={12} />
            </button>
          </div>
        )}

        <div className="ns-settings-modal-body">
          {activeTab === "providers" && <ProviderWizardTab />}
          {activeTab === "harnesses" && <HarnessSettingsTab />}
          {activeTab === "skills" && <SkillsManagerTab />}
          {activeTab === "editor" && <EditorExpansionTab />}
          {activeTab === "reference" && <ReferenceShelfTab />}
        </div>
      </div>
    </div>
  );
}
