import type { ExpansionTargetLength, ExpansionTriggerSyntax } from "../../shared/types";
import { ChannelModelPicker } from "../components/ChannelModelPicker";
import { useEditorPrefsStore, EDITOR_COMFORT_PRESETS, type EditorComfortPreset } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";

const COMFORT_ORDER: readonly EditorComfortPreset[] = ["compact", "standard", "relaxed"];

export function EditorExpansionTab() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const wsSettings = useWorkspaceStore((s) => s.settings);
  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const appSettings = useSettingsStore((s) => s.appSettings);
  const setAutoSaveEnabled = useSettingsStore((s) => s.setAutoSaveEnabled);
  const autoSaveEnabled = Boolean(appSettings?.autoSaveEnabled ?? wsSettings?.autoSaveEnabled);

  const editorComfort = useEditorPrefsStore((s) => s.editorComfort);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);
  const expansionQuickMode = useEditorPrefsStore((s) => s.expansionQuickMode);
  const expansionDefaultLength = useEditorPrefsStore((s) => s.expansionDefaultLength);
  const autoIncludeMaterials = useEditorPrefsStore((s) => s.autoIncludeMaterials);
  const dailyWordGoal = useEditorPrefsStore((s) => s.dailyWordGoal);
  const selectionQuickActions = useEditorPrefsStore((s) => s.selectionQuickActions);

  const setEditorComfort = useEditorPrefsStore((s) => s.setEditorComfort);
  const setExpansionSyntax = useEditorPrefsStore((s) => s.setExpansionSyntax);
  const setExpansionQuickMode = useEditorPrefsStore((s) => s.setExpansionQuickMode);
  const setExpansionDefaultLength = useEditorPrefsStore((s) => s.setExpansionDefaultLength);
  const setAutoIncludeMaterials = useEditorPrefsStore((s) => s.setAutoIncludeMaterials);
  const setDailyWordGoal = useEditorPrefsStore((s) => s.setDailyWordGoal);
  const updateSelectionQuickAction = useEditorPrefsStore((s) => s.updateSelectionQuickAction);

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>稿纸排版舒适度</h4>
            <p>调整中央稿纸的字号、行距、字距与最佳行宽（即时生效）。</p>
          </div>
        </div>
        <div className="ns-length-chips" role="radiogroup" aria-label="稿纸排版舒适度">
          {COMFORT_ORDER.map((preset) => {
            const spec = EDITOR_COMFORT_PRESETS[preset];
            return (
              <button
                key={preset}
                type="button"
                role="radio"
                aria-checked={editorComfort === preset}
                className={`ns-chip-btn ${editorComfort === preset ? "is-active" : ""}`}
                onClick={() => setEditorComfort(preset)}
                title={spec.desc}
              >
                <span>{spec.label}</span>
                <span className="ns-muted-text" style={{ fontSize: 11 }}>
                  ({spec.desc})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>Alt+E 原位括号扩写规则</h4>
            <p>控制扩写独立通道、正文括号识别语法、默认篇幅与设定召回策略。</p>
          </div>
        </div>

        <div className="ns-field">
          <span className="ns-field-label">AI 原位扩写默认通道（完全独立于创作助手）</span>
          <ChannelModelPicker slot="expansion" placement="down" />
        </div>

        <div className="ns-field-row-2">
          <label className="ns-field">
            <span className="ns-field-label">扩写括号识别语法</span>
            <select
              className="ns-input"
              value={expansionSyntax}
              onChange={(e) => setExpansionSyntax(e.target.value as ExpansionTriggerSyntax)}
            >
              <option value="prefixed">前缀括号（推荐防误触，如 (AI: 描写动作)）</option>
              <option value="double">双括号（如 ((描写动作))）</option>
              <option value="paren">普通括号（如 (描写动作)）</option>
            </select>
          </label>

          <label className="ns-field">
            <span className="ns-field-label">前缀触发词（仅前缀模式生效）</span>
            <input
              type="text"
              className="ns-input"
              disabled={expansionSyntax !== "prefixed"}
              value={expansionPrefix}
              onChange={(e) => setExpansionSyntax(expansionSyntax, e.target.value)}
              placeholder="AI"
            />
          </label>
        </div>

        <div className="ns-field-row-2">
          <label className="ns-field">
            <span className="ns-field-label">默认扩写篇幅</span>
            <select
              className="ns-input"
              value={expansionDefaultLength}
              onChange={(e) => setExpansionDefaultLength(e.target.value as ExpansionTargetLength)}
            >
              <option value="default">标准短段（约 60~160 字）</option>
              <option value="short">紧凑（约 100~180 字）</option>
              <option value="medium">中等展开（约 300~450 字）</option>
              <option value="long">充分铺陈（约 650~900 字）</option>
            </select>
          </label>

          <label className="ns-field">
            <span className="ns-field-label">
              每日码字目标字数{activeBook ? `（《${activeBook.title}》）` : ""}
            </span>
            <input
              type="number"
              min={100}
              max={200000}
              step={500}
              className="ns-input"
              value={dailyWordGoal}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 100) {
                  void setDailyWordGoal(n, activeBook?.id, activeBook?.bookRoot);
                }
              }}
            />
          </label>
        </div>

        <label className="ns-toggle-row">
          <div className="ns-toggle-text">
            <span className="ns-toggle-title">快速扩写模式（Alt+E 直接流式生成）</span>
            <span className="ns-toggle-sub">
              开启后按 Alt+E 跳过参数弹窗直接生成（仍可用 Alt+Shift+E 打开弹窗微调设定）。
            </span>
          </div>
          <input
            type="checkbox"
            checked={expansionQuickMode}
            onChange={(e) => setExpansionQuickMode(e.target.checked)}
          />
        </label>

        <label className="ns-toggle-row">
          <div className="ns-toggle-text">
            <span className="ns-toggle-title">自动关联召回人物与设定卡</span>
            <span className="ns-toggle-sub">
              扩写时按双链、别名与场景词自动挑选相关设定卡注入上下文（严禁扫入其他正文）。
            </span>
          </div>
          <input
            type="checkbox"
            checked={autoIncludeMaterials}
            onChange={(e) => setAutoIncludeMaterials(e.target.checked)}
          />
        </label>

        <label className="ns-toggle-row">
          <div className="ns-toggle-text">
            <span className="ns-toggle-title">停笔自动保存原稿（1.5 秒防抖）</span>
            <span className="ns-toggle-sub">
              默认需按 Ctrl+S 显式保存；开启后在无文件冲突且非扩写审阅态时停笔 1.5 秒自动写入原稿。
            </span>
          </div>
          <input
            type="checkbox"
            checked={autoSaveEnabled}
            onChange={(e) => void setAutoSaveEnabled(e.target.checked)}
          />
        </label>
      </div>

      <div className="ns-settings-form-card" style={{ marginTop: 12 }}>
        <div className="ns-settings-form-head">
          <div>
            <h4>Alt+L 选区投递 4 个快捷动作</h4>
            <p>在正文选中片段按 Alt+L 投递到右侧助手后，可一键填入以下预设指令。</p>
          </div>
        </div>

        <div className="ns-quick-edit-list">
          {selectionQuickActions.map((act, idx) => (
            <div key={act.id} className="ns-quick-edit-row">
              <input
                type="text"
                className="ns-input ns-quick-edit-label"
                aria-label={`快捷动作 ${idx + 1} 名称`}
                value={act.label}
                onChange={(e) => updateSelectionQuickAction(act.id, { label: e.target.value })}
              />
              <input
                type="text"
                className="ns-input ns-quick-edit-prompt"
                aria-label={`快捷动作 ${idx + 1} 提示词`}
                value={act.prompt}
                onChange={(e) => updateSelectionQuickAction(act.id, { prompt: e.target.value })}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
