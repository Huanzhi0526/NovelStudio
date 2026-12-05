import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_ASSISTANT_MODE_ID,
  type AssistantModeIcon,
  type AssistantModeSavePayload,
  type AssistantModeSpec,
  type BuiltinAssistantModeId
} from "../../shared/assistant-mode-types";
import { atomicWriteJson } from "./session-record-helpers";
import { assertValidSafeSkillId } from "./skills-archive-importer";

const MAX_CUSTOM_MODES = 40;

const VALID_ICONS = new Set<AssistantModeIcon>([
  "sparkle",
  "compass",
  "tree",
  "users",
  "stethoscope",
  "feather",
  "book",
  "sliders"
]);

const BUILTIN_MODE_IDS = new Set<BuiltinAssistantModeId>([
  "free",
  "topic",
  "outline",
  "character",
  "plot"
]);

export const BUILTIN_ASSISTANT_MODES: readonly AssistantModeSpec[] = [
  {
    id: "free",
    name: "自由协作",
    icon: "sparkle",
    description: "通用创作问答、设定查漏与文案润色，按需挂载常规启用的自定义技能",
    roleDirective:
      "你当前处于「自由协作」通用模式。请围绕作者当前问题提供清晰、务实的构思建议、设定核查、看板整理或文案润色；不强行套用长流程模板，并严格遵守本书进度边界与沙盒规则。",
    boundSkillIds: [],
    starterPrompts: [
      "结合 AGENTS.md 帮我盘点当前作品还缺少哪些关键设定支点",
      "检查我最近写完的设定和角色卡有没有前后逻辑冲突",
      "帮我为下一段剧情头脑风暴 2 个反差感更强的走向"
    ],
    builtIn: true
  },
  {
    id: "topic",
    name: "选题立项",
    icon: "compass",
    description: "提炼核心梗与金手指唯一性，选定全书母题、三代布局与开篇切入点",
    roleDirective:
      "你当前处于「选题立项」专项模式。请优先调用本模式绑定技能手册，帮助作者提炼反复型/一次性核心梗、确立排他性爽感载体、选定全书母题与总体布局，并设计黄金三章开篇切入点与阈值梯度；输出时隐去抽象理论黑话，直给 2～3 套可比选具象方案。",
    boundSkillIds: ["preset-topic-conception"],
    starterPrompts: [
      "帮我打磨本书的核心梗与金手指唯一性，对比 2 套差异化开局切入点",
      "评估我目前构思的题材适合单主线、主支线还是单元副本流布局",
      "帮我检查前三章开篇的冲突切入点是否够快、爽感阈值有没有过早透支"
    ],
    builtIn: true
  },
  {
    id: "outline",
    name: "大纲构建",
    icon: "tree",
    description: "规划总纲、分卷三幕波浪折线、单元起承转合与递进爽点节奏",
    roleDirective:
      "你当前处于「大纲构建」专项模式。请先锚定本书 AGENTS.md 中的当前卷与进度边界，区分总纲/分卷/单元/单章尺度，按需查阅本模式技能手册中的三幕波浪折线、双线 2+1 交织、单元起承转合与七步升级循环；交付大纲时按幕/阶段分节呈现具体戏剧冲突、利益死结与下阶段钩子，绝不堆砌教程术语。",
    boundSkillIds: ["preset-story-outline"],
    starterPrompts: [
      "帮我搭建第一卷的三幕波浪大纲，标出中间点蜕变、至暗时刻和三连高潮",
      "用起承转合把接下来 1～2 万字单元故事的铺垫、反转与收获排出来",
      "梳理当前事业线和感情线的双线交织节奏，防止多线分散主线"
    ],
    builtIn: true
  },
  {
    id: "character",
    name: "人设关系",
    icon: "users",
    description: "塑造表里双层立体角色、五阶层关系信息差与克制防油腻感情线",
    roleDirective:
      "你当前处于「人设关系」专项模式。请按需查阅本模式技能手册，围绕人物四维与单点前史、表里性格反差与高压价值抉择、单单元核心角色 <=5 合并减法、五阶层关系网信息差及双向好感度防油腻铁律展开设计；用具体言行和微动作塑造人物，写入人物卡时保留 aliases 与 [[双链]]。",
    boundSkillIds: ["preset-character-design"],
    starterPrompts: [
      "帮我用表里反差和高压抉择深化核心主角团与反派的立体动机",
      "按五阶层三阵营搭一张本卷人物关系网，让反派轻敌合乎信息差逻辑",
      "帮我设计男女主自然破冰的拉近距离桥段，把控好感度分寸不油腻"
    ],
    builtIn: true
  },
  {
    id: "plot",
    name: "剧情推演与卡文诊断",
    icon: "stethoscope",
    description: "严守防剧透锚点，对症急救卡文、组合故事卡与单章场景信息团分镜",
    roleDirective:
      "你当前处于「剧情推演与卡文诊断」专项模式。请先查阅本书 AGENTS.md 严格锁定当前进度绝不提前剧透，再按需查阅本模式技能手册，先诊断作者卡在事件外壳、中段波折、人物动机、多线张力还是微观画面，再以贴合本书人设文风的具体行动、80/20 意外波折与单章 3～5 场景信息团给出可直接落笔的推演方案，隐去所有理论黑话。",
    boundSkillIds: ["preset-plot-diagnosis"],
    starterPrompts: [
      "我写到这里卡住了，帮我诊断卡文症结并给 2 套不降智的破局推进方案",
      "知道高潮怎么赢但中间撑不起篇幅，帮我加 1～2 轮计划与意外波折",
      "把下一章细化为 3 个带期待引线与留白微动作分镜的场景章纲"
    ],
    builtIn: true
  }
];

interface BuiltinModeOverride {
  name?: string;
  icon?: AssistantModeIcon;
  description?: string;
  roleDirective?: string;
  boundSkillIds?: string[];
  starterPrompts?: string[];
}

interface ModesConfigFile {
  version: 1;
  builtinOverrides: Record<string, BuiltinModeOverride>;
  customModes: AssistantModeSpec[];
}

function normalizeIcon(icon: unknown, fallback: AssistantModeIcon = "sliders"): AssistantModeIcon {
  return typeof icon === "string" && VALID_ICONS.has(icon as AssistantModeIcon)
    ? (icon as AssistantModeIcon)
    : fallback;
}

const MAX_BOUND_SKILLS = 20;
const CUSTOM_MODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;

function sanitizeSingleLineText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim()
    .slice(0, maxLen);
}

function sanitizeMultilineText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .trim()
    .slice(0, maxLen);
}

function normalizeSkillIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const safeId = assertValidSafeSkillId(trimmed);
    if (!seen.has(safeId)) {
      seen.add(safeId);
      out.push(safeId);
      if (out.length >= MAX_BOUND_SKILLS) break;
    }
  }
  return out;
}

function normalizeStarterPrompts(prompts: unknown, fallback: readonly string[] = []): string[] {
  if (!Array.isArray(prompts)) return [...fallback];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of prompts) {
    const clean = sanitizeSingleLineText(raw, 160);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out;
}

function isValidCustomModeId(clean: string): boolean {
  return Boolean(
    clean && !BUILTIN_MODE_IDS.has(clean as BuiltinAssistantModeId) && CUSTOM_MODE_ID_RE.test(clean)
  );
}

function sanitizeCustomModeId(rawId: string | undefined): string {
  if (!rawId || !rawId.trim()) {
    return `custom-${randomUUID().slice(0, 8)}`;
  }
  const clean = rawId.trim();
  if (!isValidCustomModeId(clean)) {
    throw new Error(`创作模式标识无效或与内置模式冲突: ${rawId}`);
  }
  return clean;
}

function cloneModeSpec(spec: AssistantModeSpec): AssistantModeSpec {
  return {
    ...spec,
    boundSkillIds: [...spec.boundSkillIds],
    starterPrompts: [...spec.starterPrompts]
  };
}

/**
 * Persistence manager for built-in & custom assistant creation modes (`assistant-modes.json`).
 */
export class AssistantModeStore {
  readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = resolve(filePath);
  }

  private loadRaw(): ModesConfigFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, builtinOverrides: {}, customModes: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<ModesConfigFile>;
      if (parsed?.version !== 1) {
        return { version: 1, builtinOverrides: {}, customModes: [] };
      }
      const builtinOverrides =
        parsed.builtinOverrides && typeof parsed.builtinOverrides === "object" && !Array.isArray(parsed.builtinOverrides)
          ? parsed.builtinOverrides
          : {};
      const customModes: AssistantModeSpec[] = [];
      const seenCustomIds = new Set<string>();
      if (Array.isArray(parsed.customModes)) {
        for (const item of parsed.customModes) {
          if (!item || typeof item !== "object") continue;
          const id = typeof item.id === "string" ? item.id.trim() : "";
          const name = sanitizeSingleLineText(item.name, 40);
          const roleDirective = sanitizeMultilineText(item.roleDirective, 4000);
          if (!isValidCustomModeId(id) || seenCustomIds.has(id) || !name || !roleDirective) {
            continue;
          }
          seenCustomIds.add(id);
          customModes.push({
            id,
            name,
            icon: normalizeIcon(item.icon, "sliders"),
            description: sanitizeSingleLineText(item.description, 240),
            roleDirective,
            boundSkillIds: (() => {
              try {
                return normalizeSkillIds(item.boundSkillIds);
              } catch {
                return [];
              }
            })(),
            starterPrompts: normalizeStarterPrompts(item.starterPrompts),
            builtIn: false
          });
          if (customModes.length >= 40) break;
        }
      }
      return { version: 1, builtinOverrides, customModes };
    } catch {
      return { version: 1, builtinOverrides: {}, customModes: [] };
    }
  }

  private saveRaw(data: ModesConfigFile): void {
    atomicWriteJson(this.filePath, data);
  }

  listModes(): AssistantModeSpec[] {
    const raw = this.loadRaw();
    const mergedBuiltins = BUILTIN_ASSISTANT_MODES.map((base) => {
      const ov = raw.builtinOverrides[base.id];
      if (!ov || typeof ov !== "object") return cloneModeSpec(base);
      const ovName = sanitizeSingleLineText(ov.name, 40);
      const ovRole = sanitizeMultilineText(ov.roleDirective, 4000);
      return {
        id: base.id,
        name: ovName || base.name,
        icon: normalizeIcon(ov.icon, base.icon),
        description:
          typeof ov.description === "string"
            ? sanitizeSingleLineText(ov.description, 240)
            : base.description,
        roleDirective: ovRole || base.roleDirective,
        boundSkillIds: Array.isArray(ov.boundSkillIds)
          ? (() => {
              try {
                return normalizeSkillIds(ov.boundSkillIds);
              } catch {
                return [...base.boundSkillIds];
              }
            })()
          : [...base.boundSkillIds],
        starterPrompts: Array.isArray(ov.starterPrompts)
          ? normalizeStarterPrompts(ov.starterPrompts, base.starterPrompts)
          : [...base.starterPrompts],
        builtIn: true
      };
    });
    return [...mergedBuiltins, ...raw.customModes.map(cloneModeSpec)];
  }

  getMode(id: string): AssistantModeSpec | undefined {
    const clean = typeof id === "string" ? id.trim() : "";
    if (!clean) return undefined;
    return this.listModes().find((m) => m.id === clean);
  }

  getModeOrDefault(id?: string | null): AssistantModeSpec {
    if (typeof id === "string" && id.trim()) {
      const found = this.getMode(id);
      if (found) return found;
    }
    return this.getMode(DEFAULT_ASSISTANT_MODE_ID) ?? cloneModeSpec(BUILTIN_ASSISTANT_MODES[0]);
  }

  saveMode(payload: AssistantModeSavePayload): AssistantModeSpec {
    const name = sanitizeSingleLineText(payload?.name, 40);
    if (!name) {
      throw new Error("创作模式名称不能为空");
    }
    const roleDirective = sanitizeMultilineText(payload?.roleDirective, 4000);
    if (!roleDirective) {
      throw new Error("创作模式角色指令不能为空");
    }
    const description = sanitizeSingleLineText(payload?.description, 240);
    const boundSkillIds = normalizeSkillIds(payload?.boundSkillIds);
    const raw = this.loadRaw();
    const requestedId = typeof payload?.id === "string" ? payload.id.trim() : "";

    if (requestedId && BUILTIN_MODE_IDS.has(requestedId as BuiltinAssistantModeId)) {
      const base = BUILTIN_ASSISTANT_MODES.find((m) => m.id === requestedId)!;
      const existing = this.getMode(requestedId) ?? base;
      raw.builtinOverrides[requestedId] = {
        name,
        icon: normalizeIcon(payload.icon, existing.icon),
        description: payload.description !== undefined ? description : existing.description,
        roleDirective,
        boundSkillIds,
        starterPrompts:
          payload.starterPrompts !== undefined
            ? normalizeStarterPrompts(payload.starterPrompts)
            : [...existing.starterPrompts]
      };
      this.saveRaw(raw);
      return this.getMode(requestedId)!;
    }

    const customId = sanitizeCustomModeId(requestedId || undefined);
    const existingIdx = raw.customModes.findIndex((m) => m.id === customId);
    const spec: AssistantModeSpec = {
      id: customId,
      name,
      icon: normalizeIcon(payload.icon, "sliders"),
      description,
      roleDirective,
      boundSkillIds,
      starterPrompts: normalizeStarterPrompts(payload.starterPrompts),
      builtIn: false
    };
    if (existingIdx >= 0) {
      raw.customModes[existingIdx] = spec;
    } else {
      if (raw.customModes.length >= MAX_CUSTOM_MODES) {
        throw new Error(`自定义创作模式数量已达上限（${MAX_CUSTOM_MODES} 个），请先删除不再使用的模式`);
      }
      raw.customModes.push(spec);
    }
    this.saveRaw(raw);
    return cloneModeSpec(spec);
  }

  deleteCustomMode(id: string): boolean {
    const clean = typeof id === "string" ? id.trim() : "";
    if (!clean) return false;
    if (BUILTIN_MODE_IDS.has(clean as BuiltinAssistantModeId)) {
      throw new Error("内置创作模式不可删除，可使用「恢复默认」重置");
    }
    const raw = this.loadRaw();
    const before = raw.customModes.length;
    raw.customModes = raw.customModes.filter((m) => m.id !== clean);
    if (raw.customModes.length === before) return false;
    this.saveRaw(raw);
    return true;
  }

  resetBuiltinMode(id?: string): AssistantModeSpec[] {
    const raw = this.loadRaw();
    if (id !== undefined) {
      const clean = id.trim();
      if (!BUILTIN_MODE_IDS.has(clean as BuiltinAssistantModeId)) {
        throw new Error(`找不到内置创作模式: ${id}`);
      }
      delete raw.builtinOverrides[clean];
    } else {
      raw.builtinOverrides = {};
    }
    this.saveRaw(raw);
    return this.listModes();
  }
}
