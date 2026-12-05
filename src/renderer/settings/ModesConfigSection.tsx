import {
  ArrowCounterClockwise,
  Plus,
  SlidersHorizontal,
  Trash
} from "@phosphor-icons/react";
import { useState } from "react";
import type { AssistantModeIcon, AssistantModeSpec } from "../../shared/types";
import { ASSISTANT_MODE_ICON_OPTIONS, AssistantModeIconGlyph } from "../assistant/AssistantModeIcon";
import { MinimalCheck } from "../components/ui";
import { useSettingsStore } from "../stores/settings-store";

export function ModesConfigSection() {
  const assistantModes = useSettingsStore((s) => s.assistantModes);
  const skillsOverview = useSettingsStore((s) => s.skillsOverview);
  const saveAssistantMode = useSettingsStore((s) => s.saveAssistantMode);
  const deleteAssistantMode = useSettingsStore((s) => s.deleteAssistantMode);
  const resetAssistantMode = useSettingsStore((s) => s.resetAssistantMode);

  const [editingModeId, setEditingModeId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [draftName, setDraftName] = useState("");
  const [draftIcon, setDraftIcon] = useState<AssistantModeIcon>("sliders");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftRoleDirective, setDraftRoleDirective] = useState("");
  const [draftBoundSkillIds, setDraftBoundSkillIds] = useState<string[]>([]);
  const [draftStarterText, setDraftStarterText] = useState("");

  const availableSkills = skillsOverview?.skills ?? [];
  const skillById = new Map(availableSkills.map((sk) => [sk.id, sk]));

  const startEdit = (mode: AssistantModeSpec) => {
    setConfirmDeleteId(null);
    setFeedback(null);
    setEditingModeId(mode.id);
    setDraftName(mode.name);
    setDraftIcon(mode.icon);
    setDraftDescription(mode.description);
    setDraftRoleDirective(mode.roleDirective);
    setDraftBoundSkillIds([...mode.boundSkillIds]);
    setDraftStarterText(mode.starterPrompts.slice(0, 3).join("\n"));
  };

  const startCreateNew = () => {
    setConfirmDeleteId(null);
    setFeedback(null);
    setEditingModeId("__new__");
    setDraftName("");
    setDraftIcon("sliders");
    setDraftDescription("");
    setDraftRoleDirective("");
    setDraftBoundSkillIds([]);
    setDraftStarterText("");
  };

  const cancelEdit = () => {
    setEditingModeId(null);
  };

  const toggleSkillBinding = (skillId: string, checked: boolean) => {
    setDraftBoundSkillIds((prev) =>
      checked ? (prev.includes(skillId) ? prev : [...prev, skillId]) : prev.filter((id) => id !== skillId)
    );
  };

  const handleSave = async () => {
    const name = draftName.trim();
    const roleDirective = draftRoleDirective.trim();
    if (!name || !roleDirective || saving) return;

    const starterPrompts = draftStarterText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 3);

    setSaving(true);
    setFeedback(null);
    const ok = await saveAssistantMode({
      ...(editingModeId && editingModeId !== "__new__" ? { id: editingModeId } : {}),
      name,
      icon: draftIcon,
      description: draftDescription.trim(),
      roleDirective,
      boundSkillIds: draftBoundSkillIds,
      starterPrompts
    });
    setSaving(false);

    if (ok) {
      setEditingModeId(null);
      setFeedback({ kind: "ok", text: `已保存创作模式「${name}」配置。` });
    } else {
      setFeedback({ kind: "error", text: "保存创作模式失败，请检查名称或指引内容。" });
    }
  };

  const handleReset = async (mode: AssistantModeSpec) => {
    setFeedback(null);
    const ok = await resetAssistantMode(mode.id);
    if (ok) {
      if (editingModeId === mode.id) setEditingModeId(null);
      setFeedback({ kind: "ok", text: `已将内置模式「${mode.name}」恢复为官方默认配置。` });
    }
  };

  const handleDelete = async (mode: AssistantModeSpec) => {
    setFeedback(null);
    const ok = await deleteAssistantMode(mode.id);
    setConfirmDeleteId(null);
    if (ok) {
      if (editingModeId === mode.id) setEditingModeId(null);
      setFeedback({ kind: "ok", text: `已删除自定义模式「${mode.name}」。` });
    }
  };

  const renderModeEditorForm = (title: string) => (
    <div className="ns-mode-editor">
      <div className="ns-mode-editor-title">{title}</div>
      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">模式名称</span>
          <input
            type="text"
            className="ns-input"
            maxLength={40}
            value={draftName}
            placeholder="例如：世界观考据"
            onChange={(e) => setDraftName(e.target.value)}
          />
        </label>
        <label className="ns-field">
          <span className="ns-field-label">一句话简介</span>
          <input
            type="text"
            className="ns-input"
            maxLength={240}
            value={draftDescription}
            placeholder="简述该模式专注解决的创作环节"
            onChange={(e) => setDraftDescription(e.target.value)}
          />
        </label>
      </div>

      <div className="ns-field">
        <span className="ns-field-label">模式图标</span>
        <div className="ns-mode-icon-picker" role="group" aria-label="模式图标">
          {ASSISTANT_MODE_ICON_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={draftIcon === opt.id}
              className={`ns-chip-btn ${draftIcon === opt.id ? "is-active" : ""}`}
              onClick={() => setDraftIcon(opt.id)}
              title={opt.label}
            >
              <AssistantModeIconGlyph icon={opt.id} size={13} />
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="ns-field">
        <span className="ns-field-label">
          绑定技能包（可选 0～N 个，支持用自导技能替换官方预设）
        </span>
        {availableSkills.length === 0 ? (
          <div className="ns-muted-text">暂无可选技能包，请先在下方导入技能或恢复官方预设。</div>
        ) : (
          <div className="ns-mode-skill-picker">
            {availableSkills.map((sk) => (
              <MinimalCheck
                key={sk.id}
                checked={draftBoundSkillIds.includes(sk.id)}
                onChange={(checked) => toggleSkillBinding(sk.id, checked)}
                label={
                  <span className="ns-mode-skill-check-label">
                    <span>{sk.name}</span>
                    {sk.builtInPreset && <span className="ns-badge is-accent">官方预设</span>}
                  </span>
                }
              />
            ))}
          </div>
        )}
      </div>

      <label className="ns-field">
        <span className="ns-field-label">模式角色指引（注入系统上下文）</span>
        <textarea
          className="ns-mode-textarea"
          rows={4}
          maxLength={4000}
          value={draftRoleDirective}
          placeholder="描述助手在该模式下的工作方式、审视维度与输出规范…"
          onChange={(e) => setDraftRoleDirective(e.target.value)}
        />
      </label>

      <label className="ns-field">
        <span className="ns-field-label">开场推荐提示词（每行 1 条，最多 3 条）</span>
        <textarea
          className="ns-mode-textarea"
          rows={3}
          value={draftStarterText}
          placeholder="每行输入一条快捷开场词，空会话欢迎页将自动展示"
          onChange={(e) => setDraftStarterText(e.target.value)}
        />
      </label>

      <div className="ns-settings-form-actions">
        <button type="button" className="ns-btn ns-btn-compact" onClick={cancelEdit} disabled={saving}>
          取消
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          disabled={!draftName.trim() || !draftRoleDirective.trim() || saving}
          onClick={() => void handleSave()}
        >
          {saving ? "保存中…" : "保存配置"}
        </button>
      </div>
    </div>
  );

  return (
    <section className="ns-modes-section">
      <div className="ns-settings-toolbar">
        <div>
          <h4>创作模式预设</h4>
          <p>为不同创作阶段配置专属角色指引与绑定技能包，切换模式即刻生效。</p>
        </div>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={startCreateNew}
        >
          <Plus size={13} aria-hidden="true" />
          <span>新建自定义模式</span>
        </button>
      </div>

      {feedback && (
        <div className={`ns-ref-banner ${feedback.kind === "ok" ? "is-success" : "is-error"}`}>
          {feedback.text}
        </div>
      )}

      {editingModeId === "__new__" && renderModeEditorForm("新建自定义创作模式")}

      <div className="ns-modes-list">
        {assistantModes.map((mode) => {
          const isEditing = editingModeId === mode.id;
          return (
            <div key={mode.id} className={`ns-mode-card ${isEditing ? "is-editing" : ""}`}>
              <div className="ns-mode-card-head">
                <div className="ns-mode-card-title-wrap">
                  <div className="ns-mode-card-title">
                    <span className="ns-mode-card-icon">
                      <AssistantModeIconGlyph icon={mode.icon} size={14} weight="duotone" />
                    </span>
                    <span>{mode.name}</span>
                    <span className={`ns-badge ${mode.builtIn ? "" : "is-accent"}`}>
                      {mode.builtIn ? "内置预设" : "自定义"}
                    </span>
                  </div>
                  {mode.description && <div className="ns-mode-card-desc">{mode.description}</div>}
                </div>

                <div className="ns-mode-card-actions">
                  {mode.builtIn ? (
                    <button
                      type="button"
                      className="ns-btn ns-btn-compact"
                      onClick={() => void handleReset(mode)}
                      title="将该内置模式恢复为官方默认配置"
                    >
                      <ArrowCounterClockwise size={12} aria-hidden="true" />
                      <span>恢复默认</span>
                    </button>
                  ) : confirmDeleteId === mode.id ? (
                    <>
                      <button
                        type="button"
                        className="ns-btn ns-btn-compact ns-btn-danger"
                        onClick={() => void handleDelete(mode)}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        className="ns-btn ns-btn-compact"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="ns-icon-btn"
                      onClick={() => setConfirmDeleteId(mode.id)}
                      title="删除此自定义模式"
                      aria-label={`删除 ${mode.name}`}
                    >
                      <Trash size={14} aria-hidden="true" />
                    </button>
                  )}

                  <button
                    type="button"
                    className={`ns-btn ns-btn-compact ${isEditing ? "is-active" : ""}`}
                    aria-expanded={isEditing}
                    onClick={() => (isEditing ? cancelEdit() : startEdit(mode))}
                  >
                    <SlidersHorizontal size={12} aria-hidden="true" />
                    <span>{isEditing ? "收起" : "配置"}</span>
                  </button>
                </div>
              </div>

              <div className="ns-mode-bound-tags">
                {mode.boundSkillIds.length === 0 ? (
                  <span className="ns-badge is-muted">跟随常规启用技能</span>
                ) : (
                  mode.boundSkillIds.map((skillId) => {
                    const sk = skillById.get(skillId);
                    return (
                      <span
                        key={skillId}
                        className={`ns-badge ${sk ? "is-accent" : "is-warning"}`}
                        title={sk ? sk.id : `未找到技能包 ${skillId}`}
                      >
                        {sk ? sk.name : `缺失: ${skillId}`}
                      </span>
                    );
                  })
                )}
              </div>

              {isEditing && renderModeEditorForm(`配置模式：${mode.name}`)}
            </div>
          );
        })}
      </div>
    </section>
  );
}
