import { ArrowCounterClockwise } from "@phosphor-icons/react";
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
  type EditorGridLinesMode,
  type EditorWidthPreset
} from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import "../styles/settings-v07.css";

const COMFORT_ORDER: readonly EditorComfortPreset[] = ["compact", "standard", "relaxed"];
const WIDTH_ORDER: readonly EditorWidthPreset[] = ["standard", "wide", "full"];
const FONT_ORDER: readonly EditorFontPreset[] = ["sans", "lxgw-wenkai", "noto-serif", "custom"];
const GRID_LINE_OPTIONS: ReadonlyArray<{ mode: EditorGridLinesMode; label: string }> = [
  { mode: "none", label: "无横线" },
  { mode: "dashed", label: "虚线稿纸" },
  { mode: "solid", label: "实线稿纸" }
];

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
  const editorFontSize = useEditorPrefsStore((s) => s.editorFontSize);
  const editorLineHeight = useEditorPrefsStore((s) => s.editorLineHeight);
  const editorLineWidthPx = useEditorPrefsStore((s) => s.editorLineWidthPx);
  const editorBoldText = useEditorPrefsStore((s) => s.editorBoldText);
  const editorParagraphGap = useEditorPrefsStore((s) => s.editorParagraphGap);
  const editorGridLines = useEditorPrefsStore((s) => s.editorGridLines);
  const firstLineIndent = useEditorPrefsStore((s) => s.firstLineIndent);
  const typewriterMode = useEditorPrefsStore((s) => s.typewriterMode);
  const livePreview = useEditorPrefsStore((s) => s.livePreview);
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
  const setEditorFontSize = useEditorPrefsStore((s) => s.setEditorFontSize);
  const setEditorLineHeight = useEditorPrefsStore((s) => s.setEditorLineHeight);
  const setEditorLineWidthPx = useEditorPrefsStore((s) => s.setEditorLineWidthPx);
  const setEditorBoldText = useEditorPrefsStore((s) => s.setEditorBoldText);
  const setEditorParagraphGap = useEditorPrefsStore((s) => s.setEditorParagraphGap);
  const setEditorGridLines = useEditorPrefsStore((s) => s.setEditorGridLines);
  const toggleFirstLineIndent = useEditorPrefsStore((s) => s.toggleFirstLineIndent);
  const toggleTypewriterMode = useEditorPrefsStore((s) => s.toggleTypewriterMode);
  const toggleLivePreview = useEditorPrefsStore((s) => s.toggleLivePreview);
  const setExpansionSyntax = useEditorPrefsStore((s) => s.setExpansionSyntax);
  const setExpansionQuickMode = useEditorPrefsStore((s) => s.setExpansionQuickMode);
  const setExpansionDefaultLength = useEditorPrefsStore((s) => s.setExpansionDefaultLength);
  const setAutoIncludeMaterials = useEditorPrefsStore((s) => s.setAutoIncludeMaterials);
  const setDailyWordGoal = useEditorPrefsStore((s) => s.setDailyWordGoal);
  const updateSelectionQuickAction = useEditorPrefsStore((s) => s.updateSelectionQuickAction);

  const effectiveWidthValue = editorLineWidthPx === 0 ? 1200 : Math.max(560, Math.min(1200, editorLineWidthPx));

  const handleResetTypographyPresets = () => {
    setEditorComfort(editorComfort);
    setEditorWidthPreset(editorWidthPreset);
  };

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
            <h4>精细排版与稿纸外观</h4>
            <p>控制稿纸网格横线、字号、行高、版心最大宽度及段落书写行为，与编辑器快捷浮层实时同步。</p>
          </div>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={handleResetTypographyPresets}
            title="将字号、行高与版心宽度恢复为当前预设默认数值"
          >
            <ArrowCounterClockwise size={12} />
            <span>恢复预设数值</span>
          </button>
        </div>

        <div className="ns-field">
          <span className="ns-field-label">稿纸背景横线</span>
          <div className="ns-length-chips" role="radiogroup" aria-label="稿纸背景横线">
            {GRID_LINE_OPTIONS.map((opt) => {
              const active = editorGridLines === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`ns-chip-btn ${active ? "is-active" : ""}`}
                  onClick={() => setEditorGridLines(opt.mode)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="ns-settings-stepper-list">
          <div className="ns-settings-stepper-row">
            <span className="ns-settings-stepper-label">字号</span>
            <div className="ns-settings-stepper-controls">
              <button
                type="button"
                className="ns-settings-step-btn"
                aria-label="减小字号"
                disabled={editorFontSize <= 13}
                onClick={() => setEditorFontSize(editorFontSize - 0.5)}
              >
                -
              </button>
              <input
                type="range"
                min={13}
                max={28}
                step={0.5}
                value={editorFontSize}
                aria-label="调整正文字号"
                className="ns-settings-stepper-slider"
                onChange={(e) => setEditorFontSize(Number(e.target.value))}
              />
              <button
                type="button"
                className="ns-settings-step-btn"
                aria-label="增大字号"
                disabled={editorFontSize >= 28}
                onClick={() => setEditorFontSize(editorFontSize + 0.5)}
              >
                +
              </button>
              <span className="ns-settings-stepper-val">{editorFontSize}px</span>
            </div>
          </div>

          <div className="ns-settings-stepper-row">
            <span className="ns-settings-stepper-label">行高</span>
            <div className="ns-settings-stepper-controls">
              <button
                type="button"
                className="ns-settings-step-btn"
                aria-label="减小行高"
                disabled={editorLineHeight <= 1.4}
                onClick={() => setEditorLineHeight(editorLineHeight - 0.05)}
              >
                -
              </button>
              <input
                type="range"
                min={1.4}
                max={2.4}
                step={0.05}
                value={editorLineHeight}
                aria-label="调整正文行高"
                className="ns-settings-stepper-slider"
                onChange={(e) => setEditorLineHeight(Number(e.target.value))}
              />
              <button
                type="button"
                className="ns-settings-step-btn"
                aria-label="增大行高"
                disabled={editorLineHeight >= 2.4}
                onClick={() => setEditorLineHeight(editorLineHeight + 0.05)}
              >
                +
              </button>
              <span className="ns-settings-stepper-val">{editorLineHeight.toFixed(2)}</span>
            </div>
          </div>

          <div className="ns-settings-stepper-row">
            <span className="ns-settings-stepper-label">版心最大宽度</span>
            <div className="ns-settings-stepper-controls">
              <button
                type="button"
                className="ns-settings-step-btn"
                aria-label="减小版心宽度"
                disabled={editorLineWidthPx !== 0 && editorLineWidthPx <= 560}
                onClick={() =>
                  setEditorLineWidthPx((editorLineWidthPx === 0 ? 1200 : editorLineWidthPx) - 20)
                }
              >
                -
              </button>
              <input
                type="range"
                min={560}
                max={1200}
                step={20}
                value={effectiveWidthValue}
                aria-label="调整版心最大宽度"
                className="ns-settings-stepper-slider"
                onChange={(e) => setEditorLineWidthPx(Number(e.target.value))}
              />
              <button
                type="button"
                className="ns-settings-step-btn"
                aria-label="增大版心宽度"
                disabled={editorLineWidthPx === 0 || editorLineWidthPx >= 1200}
                onClick={() => setEditorLineWidthPx(effectiveWidthValue + 20)}
              >
                +
              </button>
              <button
                type="button"
                className={`ns-appearance-width-chip ${editorLineWidthPx === 0 ? "is-active" : ""}`}
                title="点击切换铺满全宽"
                onClick={() => setEditorLineWidthPx(editorLineWidthPx === 0 ? 900 : 0)}
              >
                {editorLineWidthPx === 0 ? "铺满" : `${editorLineWidthPx}px`}
              </button>
            </div>
          </div>
        </div>

        <div className="ns-settings-divider" />

        <div className="ns-settings-toggle-stack">
          <SwitchToggle
            checked={editorBoldText}
            onChange={setEditorBoldText}
            label="正文文字加粗"
            description="增强正文笔画视觉重量，适合长时间高分辨率屏幕阅读。"
          />
          <SwitchToggle
            checked={firstLineIndent}
            onChange={() => void toggleFirstLineIndent(activeBook?.id, activeBook?.bookRoot)}
            label="段首两字缩进"
            description="视觉呈现首行空两格（包括新回车空白行），绝不在原稿插入全角空格。"
          />
          <SwitchToggle
            checked={editorParagraphGap}
            onChange={setEditorParagraphGap}
            label="段落之间留白空行"
            description="在各自然段之间增加呼吸间距，提升长篇连载阅读节奏。"
          />
          <SwitchToggle
            checked={typewriterMode}
            onChange={() => void toggleTypewriterMode(activeBook?.id, activeBook?.bookRoot)}
            label="打字机居中滚动"
            description="输入时将当前行平滑保持在视口中央附近，减少低头盯底部的疲劳。"
          />
          <SwitchToggle
            checked={livePreview}
            onChange={() => toggleLivePreview()}
            label="无源码实时预览"
            description="默认隐藏 # 标题符号与 Frontmatter，还原纯粹清爽的所见即所得稿纸。"
          />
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
