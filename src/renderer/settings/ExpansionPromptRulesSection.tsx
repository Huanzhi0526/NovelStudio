import type {
  BookContextInfo,
  ExpansionTargetLength,
  ExpansionTriggerSyntax,
  SelectionQuickAction
} from "../../shared/types";
import { ChannelTargetControls } from "../components/ChannelTargetControls";
import { FlatSelect, SwitchToggle } from "../components/ui";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";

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

export interface ExpansionPromptRulesSectionProps {
  activeBook: BookContextInfo | null;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  expansionDefaultLength: ExpansionTargetLength;
  dailyWordGoal: number;
  expansionQuickMode: boolean;
  autoIncludeMaterials: boolean;
  autoSaveEnabled: boolean;
  selectionQuickActions: readonly SelectionQuickAction[];
  onSetExpansionSyntax: (syntax: ExpansionTriggerSyntax, prefix?: string) => void;
  onSetExpansionDefaultLength: (len: ExpansionTargetLength) => void;
  onSetDailyWordGoal: (goal: number, bookId?: string, bookRoot?: string) => void;
  onSetExpansionQuickMode: (enabled: boolean) => void;
  onSetAutoIncludeMaterials: (enabled: boolean) => void;
  onSetAutoSaveEnabled: (enabled: boolean) => void;
  onUpdateSelectionQuickAction: (
    id: SelectionQuickAction["id"],
    patch: Partial<Pick<SelectionQuickAction, "label" | "prompt">>
  ) => void;
}

export function ExpansionPromptRulesSection({
  activeBook,
  expansionSyntax,
  expansionPrefix,
  expansionDefaultLength,
  dailyWordGoal,
  expansionQuickMode,
  autoIncludeMaterials,
  autoSaveEnabled,
  selectionQuickActions,
  onSetExpansionSyntax,
  onSetExpansionDefaultLength,
  onSetDailyWordGoal,
  onSetExpansionQuickMode,
  onSetAutoIncludeMaterials,
  onSetAutoSaveEnabled,
  onUpdateSelectionQuickAction
}: ExpansionPromptRulesSectionProps) {
  const expansionStylePrompt = useEditorPrefsStore((s) => s.expansionStylePrompt);
  const setExpansionStylePrompt = useEditorPrefsStore((s) => s.setExpansionStylePrompt);

  return (
    <>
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
              onChange={(val) => onSetExpansionSyntax(val as ExpansionTriggerSyntax)}
            />
          </div>

          <label className="ns-field">
            <span className="ns-field-label">前缀触发词</span>
            <input
              type="text"
              className="ns-input"
              disabled={expansionSyntax !== "prefixed"}
              value={expansionPrefix}
              onChange={(e) => onSetExpansionSyntax(expansionSyntax, e.target.value)}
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
              onChange={(val) => onSetExpansionDefaultLength(val as ExpansionTargetLength)}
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
                  onSetDailyWordGoal(n, activeBook?.id, activeBook?.bookRoot);
                }
              }}
            />
          </label>
        </div>

        <SwitchToggle
          checked={expansionQuickMode}
          onChange={onSetExpansionQuickMode}
          label="快速扩写模式"
          description="开启后按 Alt+E 直接流式生成，仍可用 Alt+Shift+E 打开参数弹窗微调。"
        />

        <SwitchToggle
          checked={autoIncludeMaterials}
          onChange={onSetAutoIncludeMaterials}
          label="自动关联召回人物与设定卡"
          description="扩写时按双链、别名与场景词自动引入相关设定卡，不会混入其他章节正文。"
        />

        <SwitchToggle
          checked={autoSaveEnabled}
          onChange={onSetAutoSaveEnabled}
          label="停笔自动保存原稿"
          description="默认开启，停笔片刻后自动将修改写入原稿；关闭后仅通过手动保存。"
        />

        <label className="ns-field">
          <span className="ns-field-label">
            常驻扩写文风要求（全局生效，{expansionStylePrompt.trim().length}/300）
          </span>
          <textarea
            className="ns-input"
            rows={2}
            maxLength={300}
            value={expansionStylePrompt}
            onChange={(e) => setExpansionStylePrompt(e.target.value)}
            placeholder="例：冷峻克制、多用白描微动作、少心理旁白"
          />
        </label>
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
                onChange={(e) => onUpdateSelectionQuickAction(act.id, { label: e.target.value })}
              />
              <input
                type="text"
                className="ns-input ns-quick-edit-prompt"
                aria-label={`快捷动作 ${idx + 1} 提示词`}
                value={act.prompt}
                onChange={(e) => onUpdateSelectionQuickAction(act.id, { prompt: e.target.value })}
              />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
