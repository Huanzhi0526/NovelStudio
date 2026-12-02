import type { ExpansionTargetLength, ExpansionTriggerSyntax } from "../../shared/types";
import { ChannelTargetControls } from "../components/ChannelTargetControls";
import { FlatSelect, SwitchToggle } from "../components/ui";
import {
  useEditorPrefsStore,
  EDITOR_COMFORT_PRESETS,
  EDITOR_FONT_PRESETS,
  EDITOR_WIDTH_PRESETS,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorWidthPreset
} from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";

const COMFORT_ORDER: readonly EditorComfortPreset[] = ["compact", "standard", "relaxed"];
const WIDTH_ORDER: readonly EditorWidthPreset[] = ["standard", "wide", "full"];
const FONT_ORDER: readonly EditorFontPreset[] = ["sans", "lxgw-wenkai", "noto-serif", "custom"];

const SYNTAX_OPTIONS = [
  { value: "double", label: "双括号（（…））（默认）" },
  { value: "prefixed", label: "前缀括号（AI: …）" },
  { value: "paren", label: "单括号（…）" }
] as const;

const LENGTH_OPTIONS = [
  { value: "default", label: "标准短段（约 60~160 字）" },
  { value: "short", label: "紧凑（约 100~180 字）" },
  { value: "medium", label: "中等展开（约 300~450 字）" },
  { value: "long", label: "充分铺陈（约 650~900 字）" }
] as const;

export function EditorExpansionTab() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const wsSettings = useWorkspaceStore((s) => s.settings);
  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const appSettings = useSettingsStore((s) => s.appSettings);
  const setAutoSaveEnabled = useSettingsStore((s) => s.setAutoSaveEnabled);
  const autoSaveEnabled = (appSettings?.autoSaveEnabled ?? wsSettings?.autoSaveEnabled) !== false;

  const editorComfort = useEditorPrefsStore((s) => s.editorComfort);
  const editorWidthPreset = useEditorPrefsStore((s) => s.editorWidthPreset);
  const editorFontPreset = useEditorPrefsStore((s) => s.editorFontPreset);
  const customEditorFont = useEditorPrefsStore((s) => s.customEditorFont);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);
  const expansionQuickMode = useEditorPrefsStore((s) => s.expansionQuickMode);
  const expansionDefaultLength = useEditorPrefsStore((s) => s.expansionDefaultLength);
  const autoIncludeMaterials = useEditorPrefsStore((s) => s.autoIncludeMaterials);
  const dailyWordGoal = useEditorPrefsStore((s) => s.dailyWordGoal);
  const selectionQuickActions = useEditorPrefsStore((s) => s.selectionQuickActions);

  const setEditorComfort = useEditorPrefsStore((s) => s.setEditorComfort);
  const setEditorWidthPreset = useEditorPrefsStore((s) => s.setEditorWidthPreset);
  const setEditorFontPreset = useEditorPrefsStore((s) => s.setEditorFontPreset);
  const setCustomEditorFont = useEditorPrefsStore((s) => s.setCustomEditorFont);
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
            <p>调整中央稿纸的字号、行距、字距与行宽。</p>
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

        <div className="ns-field">
          <span className="ns-field-label">稿纸版幅宽窄</span>
          <div className="ns-length-chips" role="radiogroup" aria-label="稿纸版幅宽窄">
            {WIDTH_ORDER.map((preset) => {
              const spec = EDITOR_WIDTH_PRESETS[preset];
              return (
                <button
                  key={preset}
                  type="button"
                  role="radio"
                  aria-checked={editorWidthPreset === preset}
                  className={`ns-chip-btn ${editorWidthPreset === preset ? "is-active" : ""}`}
                  onClick={() => setEditorWidthPreset(preset)}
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

        <div className="ns-field">
          <span className="ns-field-label">正文字体</span>
          <div className="ns-length-chips" role="radiogroup" aria-label="正文字体">
            {FONT_ORDER.map((preset) => {
              const spec = EDITOR_FONT_PRESETS[preset];
              return (
                <button
                  key={preset}
                  type="button"
                  role="radio"
                  aria-checked={editorFontPreset === preset}
                  className={`ns-chip-btn ${editorFontPreset === preset ? "is-active" : ""}`}
                  onClick={() => setEditorFontPreset(preset)}
                  title={spec.desc}
                >
                  <span>{spec.label}</span>
                </button>
              );
            })}
          </div>
          {editorFontPreset === "custom" && (
            <input
              type="text"
              className="ns-input"
              style={{ marginTop: 6 }}
              value={customEditorFont}
              onChange={(e) => setCustomEditorFont(e.target.value)}
              placeholder="输入本机已安装字体名称，例如：方正书宋、LXGW WenKai"
              aria-label="自定义正文字体名称"
            />
          )}
        </div>
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>正文括号扩写与保存</h4>
            <p>选中（…）右键呼出「AI 扩写」，或输入（（…））按 Alt+E 触发。</p>
          </div>
        </div>

        <div className="ns-field">
          <span className="ns-field-label">扩写默认模型</span>
          <ChannelTargetControls slot="expansion" placement="down" />
        </div>

        <div className="ns-field-row-2">
          <div className="ns-field">
            <span className="ns-field-label">Alt+E 识别方式</span>
            <FlatSelect
              ariaLabel="Alt+E 识别方式"
              value={expansionSyntax}
              options={SYNTAX_OPTIONS}
              onChange={(val) => setExpansionSyntax(val as ExpansionTriggerSyntax)}
            />
          </div>

          <label className="ns-field">
            <span className="ns-field-label">前缀触发词</span>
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
          <div className="ns-field">
            <span className="ns-field-label">默认扩写篇幅</span>
            <FlatSelect
              ariaLabel="默认扩写篇幅"
              value={expansionDefaultLength}
              options={LENGTH_OPTIONS}
              onChange={(val) => setExpansionDefaultLength(val as ExpansionTargetLength)}
            />
          </div>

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

        <SwitchToggle
          checked={expansionQuickMode}
          onChange={setExpansionQuickMode}
          label="快速扩写模式"
          description="开启后按 Alt+E 直接流式生成，仍可用 Alt+Shift+E 打开参数弹窗微调。"
        />

        <SwitchToggle
          checked={autoIncludeMaterials}
          onChange={setAutoIncludeMaterials}
          label="自动关联召回人物与设定卡"
          description="扩写时按双链、别名与场景词自动引入相关设定卡，不会混入其他章节正文。"
        />

        <SwitchToggle
          checked={autoSaveEnabled}
          onChange={(checked) => void setAutoSaveEnabled(checked)}
          label="停笔自动保存原稿"
          description="默认开启，停笔片刻后自动将修改写入原稿；关闭后仅通过手动保存。"
        />
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>Alt+L 选区投递 4 个快捷动作</h4>
            <p>选中片段按 Alt+L 投递到右侧助手后，可一键填入以下预设指令。</p>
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
