import { AlertCircle, Cpu, KeyRound, Library, Puzzle, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { ModalShell } from "../layout/ModalShell";
import { useSettingsStore, type SettingsTabId } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { AboutUpdateTab } from "./AboutUpdateTab";
import { ApiConnectionsTab } from "./ApiConnectionsTab";
import { EditorExpansionTab } from "./EditorExpansionTab";
import { HarnessSettingsTab } from "./HarnessSettingsTab";
import { ReferenceShelfTab } from "./ReferenceShelfTab";
import { SkillsManagerTab } from "./SkillsManagerTab";

const TABS: ReadonlyArray<{ id: SettingsTabId; label: string; icon: typeof KeyRound }> = [
  { id: "providers", label: "API 接口", icon: KeyRound },
  { id: "harnesses", label: "AI 引擎", icon: Cpu },
  { id: "skills", label: "技能包", icon: Puzzle },
  { id: "editor", label: "编辑器", icon: SlidersHorizontal },
  { id: "reference", label: "参考书架", icon: Library },
  { id: "about", label: "关于与更新", icon: RefreshCw }
];

export function SettingsModal() {
  const modalOpen = useSettingsStore((s) => s.modalOpen);
  const activeTab = useSettingsStore((s) => s.activeTab);
  const errorMessage = useSettingsStore((s) => s.errorMessage);
  const closeModal = useSettingsStore((s) => s.closeModal);
  const setActiveTab = useSettingsStore((s) => s.setActiveTab);
  const clearError = useSettingsStore((s) => s.clearError);
  const updateStatus = useUpdaterStore((s) => s.state?.status);
  const hasPendingUpdate = updateStatus === "available" || updateStatus === "downloaded";

  return (
    <ModalShell
      open={modalOpen}
      onClose={closeModal}
      title="创作设置中心"
      icon={<SlidersHorizontal size={16} style={{ color: "var(--accent-primary)" }} />}
      size="lg"
      bodyClassName="ns-settings-dialog-body"
    >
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
              {t.id === "about" && hasPendingUpdate && (
                <span className="ns-update-dot" aria-label="有可用更新" />
              )}
            </button>
          );
        })}
      </div>

      {errorMessage && (
        <div className="ns-asst-error-banner" role="alert">
          <AlertCircle size={13} />
          <span>{errorMessage}</span>
          <button type="button" className="ns-icon-btn" onClick={clearError} aria-label="关闭错误提示">
            <X size={12} />
          </button>
        </div>
      )}

      <div className="ns-settings-modal-body">
        {activeTab === "providers" && <ApiConnectionsTab />}
        {activeTab === "harnesses" && <HarnessSettingsTab />}
        {activeTab === "skills" && <SkillsManagerTab />}
        {activeTab === "editor" && <EditorExpansionTab />}
        {activeTab === "reference" && <ReferenceShelfTab />}
        {activeTab === "about" && <AboutUpdateTab />}
      </div>
    </ModalShell>
  );
}
