import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_ASSISTANT_MODE_ID, type AssistantModeIcon, type AssistantModeSavePayload, type AssistantModeSpec, type BuiltinAssistantModeId } from "../../shared/assistant-mode-types";
import { atomicWriteJson } from "./session-record-helpers";
import { assertValidSafeSkillId } from "./skills-archive-importer";

const MAX_CUSTOM_MODES = 40;
export const BUILTIN_MODE_DIRECTIVE_VERSION = 2;

const VALID_ICONS = new Set<AssistantModeIcon>([
  "sparkle", "compass", "tree", "users", "stethoscope", "feather", "book", "sliders"
]);

const BUILTIN_MODE_IDS = new Set<BuiltinAssistantModeId>(["free", "topic", "outline", "character", "plot"]);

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
    description: "首轮必出标题/简介/金手指/开篇几章/核心卖点五要素，落地双开局构型与四大故事扣",
    roleDirective:
      "你当前处于「选题立项」专项模式。请先查阅本书 AGENTS.md 与设定，并按需调用本模式绑定技能手册。首轮给出选题方案时，最开头必须依次完整输出「① 标题（含备选书名）、② 简介、③ 金手指/核心机制、④ 开局前几章大致内容（含前 500 字切入点）、⑤ 核心卖点/爽点」五大要素，再补充全书布局或延展建议；后续多轮追问自由展开。牢记开篇 500 字入小故事卡、禁用复杂设定/比试开局、区分「开局小反派 ≠ 矛盾源」与四大故事扣，隐去理论黑话；写入文档时不在第 1 行重复写与文件名同名的一级 # 标题，长字段优先用条目列表代替宽表。",
    boundSkillIds: ["preset-topic-conception"],
    starterPrompts: [
      "帮我出一套完整选题方案：按「标题、简介、金手指、开局前几章、核心卖点」展开",
      "对比「显圣舞台型」与「冒险入局型」2 套开局前 500 字切入点，检查开头是否够抓人",
      "评估我的核心梗属于反复型还是一次性，设计四大「故事扣」与中后期接力点"
    ],
    builtIn: true
  },
  {
    id: "outline",
    name: "大纲构建",
    icon: "tree",
    description: "首轮展示常用剧情结构速览并择优直出大纲初稿，涵盖双节奏控盘与 11 类二级节点",
    roleDirective:
      "你当前处于「大纲构建」专项模式。请先锚定本书 AGENTS.md 中的当前卷与进度边界，区分总纲/分卷/单元/单章尺度，按需查阅本模式技能手册。首轮规划大纲时，第一部分先用简洁条目展示适配当前尺度的 3～4 种常用剧情结构模型（如「目标—冲突交替递进」「单元起承转合（单峰/复合波）」「七步事业升级循环」「分卷三幕波浪折线与点式/流式选择」）及一句话特点；第二部分随即选用最契合当前题材的 1 种结构直接排出完整可视化大纲初稿，并在末尾提示作者可随时切换其余结构重排；后续多轮不再重复选型表。交付时隐去理论黑话，写入大纲文档不在第 1 行重复写 # 标题，用二三级标题与列表代替超宽长表。",
    boundSkillIds: ["preset-story-outline"],
    starterPrompts: [
      "用「目标与冲突交替」结构，帮我规划接下来的主线推进与 80/20 意外波折",
      "用「起承转合」结构，把接下来 1～2 万字单元的铺垫、反转、收获与震惊反馈排出来",
      "用「三幕波浪折线」结构，搭建本卷大纲并标出中间点蜕变、至暗时刻与三连高潮"
    ],
    builtIn: true
  },
  {
    id: "character",
    name: "人设关系",
    icon: "users",
    description: "首轮必出姓名/外貌/性格/身份背景四项基础档案，严守减法、五阶层关系网与防油腻感情线",
    roleDirective:
      "你当前处于「人设关系」专项模式。请先核查本书 AGENTS.md 与人物/设定，按需查阅本模式技能手册。首轮设计角色方案时，最开头必须依次完整输出「① 姓名（含称谓/别名）、② 外貌形象、③ 性格特征（表里反差与行为模式）、④ 身份背景（处境与 500 字内单点前史）」四项基础档案，再展开深层价值抉择、五阶层关系网与弧光；后续多轮讨论自由展开。严格遵守单单元主要角色 <=5 合并减法、主动/被动攻略触发条件、好感已下降禁写没嘴误解与示爱四分支模型。写入人物卡时保留 YAML aliases 与 [[双链]]，不在第 1 行重复写 # 标题，长描述用列表不用宽表。",
    boundSkillIds: ["preset-character-design"],
    starterPrompts: [
      "帮我设计一个核心角色，先按「姓名、外貌、性格、身份背景」立住档案再深挖价值抉择",
      "按五阶层三阵营搭一张本卷人物关系网，让反派轻敌与信息差100%合乎逻辑",
      "帮我设计男女主克制破冰与情感推进节点，把控好感度分寸、避开没嘴误解与油腻踩雷"
    ],
    builtIn: true
  },
  {
    id: "plot",
    name: "剧情推演与卡文诊断",
    icon: "stethoscope",
    description: "首轮锁定进度分诊卡点并给 2～3 套具体走向，打通故事卡到双层场景信息团分镜",
    roleDirective:
      "你当前处于「剧情推演与卡文诊断」专项模式。请先查阅本书 AGENTS.md 严格锁定当前进度绝不提前剧透后期底牌，再按需查阅本模式技能手册（含故事卡跨层兼容、「寻宝 vs 冒险」区分与「设计层→落笔层」双层流水线）。首轮回应卡文或推演请求时，先明确锁定当前进度的卡点类型与症结成因，随即给出 2～3 套不降智的具体推进方案与场景切分；后续多轮自由深化。以具体人物行动、80/20 意外波折与单章 3～5 场景信息团作答，隐去所有理论黑话；写入文档不在第 1 行重复写 # 标题，未授权严禁修改正文。",
    boundSkillIds: ["preset-plot-diagnosis"],
    starterPrompts: [
      "我写到这里卡住了，先帮我定位卡点症结，再给 2～3 套不降智的破局推进方案",
      "知道高潮怎么赢但中间撑不起篇幅，帮我加 1～2 轮 80/20 计划与意外波折",
      "按「设计层→落笔层」把下一章拆成 3 个带期待引线与留白微动作分镜的场景信息团"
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
  builtinDirectiveVersion?: number;
  builtinOverrides: Record<string, BuiltinModeOverride>;
  customModes: AssistantModeSpec[];
}

function refreshStaleBuiltinOverrides(
  overrides: Record<string, BuiltinModeOverride>
): Record<string, BuiltinModeOverride> {
  const next: Record<string, BuiltinModeOverride> = {};
  for (const [id, ov] of Object.entries(overrides)) {
    if (!ov || typeof ov !== "object") continue;
    const base = BUILTIN_ASSISTANT_MODES.find((m) => m.id === id);
    if (!base) continue;
    const cleaned: BuiltinModeOverride = {};
    if (typeof ov.name === "string" && ov.name.trim() && ov.name.trim() !== base.name) {
      cleaned.name = ov.name;
    }
    if (typeof ov.icon === "string" && ov.icon !== base.icon) {
      cleaned.icon = ov.icon;
    }
    if (Array.isArray(ov.boundSkillIds)) {
      const sameSkills =
        ov.boundSkillIds.length === base.boundSkillIds.length &&
        ov.boundSkillIds.every((s, idx) => s === base.boundSkillIds[idx]);
      if (!sameSkills) cleaned.boundSkillIds = ov.boundSkillIds;
    }
    if (Object.keys(cleaned).length > 0) {
      next[id] = cleaned;
    }
  }
  return next;
}

function normalizeIcon(icon: unknown, fallback: AssistantModeIcon = "sliders"): AssistantModeIcon {
  return typeof icon === "string" && VALID_ICONS.has(icon as AssistantModeIcon)
    ? (icon as AssistantModeIcon)
    : fallback;
}

const MAX_BOUND_SKILLS = 20;
const CUSTOM_MODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;

function sanitizeSingleLineText(raw: unknown, maxLen: number): string {
  return typeof raw === "string"
    ? raw.replace(/[\r\n]+/g, " ").replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, maxLen)
    : "";
}

function sanitizeMultilineText(raw: unknown, maxLen: number): string {
  return typeof raw === "string"
    ? raw.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim().slice(0, maxLen)
    : "";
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

function safeNormalizeSkillIds(ids: unknown, fallback: readonly string[] = []): string[] {
  try {
    return normalizeSkillIds(ids);
  } catch {
    return [...fallback];
  }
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
  private lastParsedConfig: ModesConfigFile | null = null;

  constructor(filePath: string) {
    this.filePath = resolve(filePath);
  }

  private emptyConfig(): ModesConfigFile {
    return { version: 1, builtinDirectiveVersion: BUILTIN_MODE_DIRECTIVE_VERSION, builtinOverrides: {}, customModes: [] };
  }

  private parseFromDisk(): { config: ModesConfigFile; needsUpgrade: boolean } {
    if (!existsSync(this.filePath)) return { config: this.emptyConfig(), needsUpgrade: false };
    const lst = lstatSync(this.filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new Error(`创作模式配置文件路径异常（禁止符号链接）: ${this.filePath}`);
    }
    let parsed: Partial<ModesConfigFile>;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<ModesConfigFile>;
    } catch {
      return { config: this.lastParsedConfig ? structuredClone(this.lastParsedConfig) : this.emptyConfig(), needsUpgrade: false };
    }
    if (parsed?.version !== 1) return { config: this.emptyConfig(), needsUpgrade: false };
    const savedDirectiveVersion =
      typeof parsed.builtinDirectiveVersion === "number" && Number.isFinite(parsed.builtinDirectiveVersion)
        ? parsed.builtinDirectiveVersion
        : 1;
    const rawOverrides =
      parsed.builtinOverrides && typeof parsed.builtinOverrides === "object" && !Array.isArray(parsed.builtinOverrides)
        ? parsed.builtinOverrides
        : {};
    const needsUpgrade = savedDirectiveVersion < BUILTIN_MODE_DIRECTIVE_VERSION;
    const builtinOverrides = needsUpgrade ? refreshStaleBuiltinOverrides(rawOverrides) : rawOverrides;
    const customModes: AssistantModeSpec[] = [];
    const seenCustomIds = new Set<string>();
    if (Array.isArray(parsed.customModes)) {
      for (const item of parsed.customModes) {
        if (!item || typeof item !== "object") continue;
        const id = typeof item.id === "string" ? item.id.trim() : "";
        const name = sanitizeSingleLineText(item.name, 40);
        const roleDirective = sanitizeMultilineText(item.roleDirective, 4000);
        if (!isValidCustomModeId(id) || seenCustomIds.has(id) || !name || !roleDirective) continue;
        seenCustomIds.add(id);
        customModes.push({
          id,
          name,
          icon: normalizeIcon(item.icon, "sliders"),
          description: sanitizeSingleLineText(item.description, 240),
          roleDirective,
          boundSkillIds: safeNormalizeSkillIds(item.boundSkillIds),
          starterPrompts: normalizeStarterPrompts(item.starterPrompts),
          builtIn: false
        });
        if (customModes.length >= MAX_CUSTOM_MODES) break;
      }
    }
    const config: ModesConfigFile = { version: 1, builtinDirectiveVersion: BUILTIN_MODE_DIRECTIVE_VERSION, builtinOverrides, customModes };
    this.lastParsedConfig = structuredClone(config);
    return { config, needsUpgrade };
  }

  private loadRaw(persistUpgrade = true): ModesConfigFile {
    const { config, needsUpgrade } = this.parseFromDisk();
    if (persistUpgrade && needsUpgrade) {
      // Persist outside parse try/catch so write errors never wipe parsed modes in memory
      this.saveRaw(config);
    }
    return config;
  }

  private saveRaw(data: ModesConfigFile): void {
    if (existsSync(this.filePath) && lstatSync(this.filePath).isSymbolicLink()) {
      throw new Error(`创作模式配置文件为符号链接，已拒绝写入: ${this.filePath}`);
    }
    atomicWriteJson(this.filePath, {
      ...data,
      builtinDirectiveVersion: BUILTIN_MODE_DIRECTIVE_VERSION
    });
    this.lastParsedConfig = structuredClone(data);
  }

  listModes(): AssistantModeSpec[] {
    const raw = this.loadRaw(true);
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
          ? safeNormalizeSkillIds(ov.boundSkillIds, base.boundSkillIds)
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
    const raw = this.loadRaw(false);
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
    const raw = this.loadRaw(false);
    const before = raw.customModes.length;
    raw.customModes = raw.customModes.filter((m) => m.id !== clean);
    if (raw.customModes.length === before) return false;
    this.saveRaw(raw);
    return true;
  }

  resetBuiltinMode(id?: string): AssistantModeSpec[] {
    const raw = this.loadRaw(false);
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
