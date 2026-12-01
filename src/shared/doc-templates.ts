import { MANUSCRIPT_DIR_NAME } from "./brand";
import type { WorkspaceTemplateItem } from "./types";

export type DocCreateCategory = "chapter" | "character" | "setting" | "outline" | "canvas";

export interface DocCategorySpec {
  id: DocCreateCategory;
  label: string;
  folderName: string;
  extension: ".md" | ".canvas";
  defaultBaseName: string;
  description: string;
}

export const DOC_CREATE_CATEGORIES: readonly DocCategorySpec[] = [
  {
    id: "chapter",
    label: "正文章节",
    folderName: MANUSCRIPT_DIR_NAME,
    extension: ".md",
    defaultBaseName: "新章节",
    description: "归入 正文/ 目录，参与字数统计、历史快照与导出排序"
  },
  {
    id: "character",
    label: "人物卡",
    folderName: "人物",
    extension: ".md",
    defaultBaseName: "新人物",
    description: "归入 人物/ 目录，支持 aliases 与 relations 自动识别防吃书"
  },
  {
    id: "setting",
    label: "世界设定",
    folderName: "设定",
    extension: ".md",
    defaultBaseName: "新设定",
    description: "归入 设定/ 目录，供编辑器高亮与 AI 创作助手检索"
  },
  {
    id: "outline",
    label: "分卷提纲",
    folderName: "大纲",
    extension: ".md",
    defaultBaseName: "新提纲",
    description: "归入 大纲/ 目录，自动聚合进树状卷纲看板"
  },
  {
    id: "canvas",
    label: "自由白板",
    folderName: "白板",
    extension: ".canvas",
    defaultBaseName: "白板",
    description: "归入 白板/ 目录，标准 JSON Canvas 1.0 可视化脑暴画布"
  }
];

export function getDocCategorySpec(category: DocCreateCategory): DocCategorySpec {
  return DOC_CREATE_CATEGORIES.find((c) => c.id === category) ?? DOC_CREATE_CATEGORIES[0];
}

export const BUILTIN_DOC_TEMPLATES: readonly WorkspaceTemplateItem[] = [
  {
    id: "builtin:blank-md",
    name: "空白文档",
    source: "builtin",
    category: "all",
    content: ""
  },
  {
    id: "builtin:chapter-scaffold",
    name: "章节写作骨架（含注释提示）",
    source: "builtin",
    category: "chapter",
    content: [
      "# 第一章 标题待定",
      "",
      "%%",
      "本章目标：",
      "出场人物：",
      "核心冲突 / 钩子：",
      "%%",
      "",
      ""
    ].join("\n")
  },
  {
    id: "builtin:character-card",
    name: "人物卡骨架（YAML 别名与关系）",
    source: "builtin",
    category: "character",
    content: [
      "---",
      "kind: character",
      "aliases: []",
      "relations: []",
      "---",
      "",
      "# 人物姓名",
      "",
      "## 基本信息",
      "- 身份 / 年龄：",
      "- 外貌特征：",
      "",
      "## 性格与习惯",
      "",
      "## 核心诉求与秘密",
      "",
      "## 人物关系与弧光",
      ""
    ].join("\n")
  },
  {
    id: "builtin:setting-card",
    name: "世界设定卡骨架（YAML 别名）",
    source: "builtin",
    category: "setting",
    content: [
      "---",
      "kind: setting",
      "aliases: []",
      "---",
      "",
      "# 设定名称",
      "",
      "## 核心概念",
      "",
      "## 规则与边界条件",
      "",
      "## 对剧情与人物的影响",
      ""
    ].join("\n")
  },
  {
    id: "builtin:outline-volume",
    name: "分卷提纲骨架",
    source: "builtin",
    category: "outline",
    content: [
      "---",
      "kind: outline",
      "---",
      "",
      "# 分卷 / 阶段提纲",
      "",
      "## 本卷主线目标",
      "",
      "## 关键转折节点",
      "- 起因：",
      "- 发展：",
      "- 高潮：",
      "- 收束与伏笔：",
      ""
    ].join("\n")
  },
  {
    id: "builtin:canvas-blank",
    name: "空白自由白板 (.canvas)",
    source: "builtin",
    category: "canvas",
    content: '{\n  "nodes": [],\n  "edges": []\n}\n'
  }
];

export function getTemplatesForCategory(
  category: DocCreateCategory,
  customTemplates: readonly WorkspaceTemplateItem[]
): WorkspaceTemplateItem[] {
  if (category === "canvas") {
    return BUILTIN_DOC_TEMPLATES.filter((t) => t.category === "canvas");
  }
  const builtins = BUILTIN_DOC_TEMPLATES.filter(
    (t) => t.category === category || t.category === "all"
  );
  // Put category-specific default template first if available, followed by blank and custom templates
  const specific = builtins.filter((t) => t.category === category);
  const generic = builtins.filter((t) => t.category === "all");
  return [...specific, ...generic, ...customTemplates];
}

const INVALID_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;
const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

/**
 * Suggests the next non-colliding filename for a target directory.
 * For chapters, respects existing numeric prefixes (`01 xxx.md` -> `02 新章节.md`
 * or `第01章 xxx.md` -> `第02章 新章节.md`) or increments (`新章节 2.md`).
 */
export function suggestNextDocName(
  category: DocCreateCategory,
  existingNames: readonly string[]
): string {
  const spec = getDocCategorySpec(category);
  const ext = spec.extension;
  const existingLower = new Set(existingNames.map((n) => n.trim().toLowerCase()));

  if (category === "chapter") {
    let maxZhNum = 0;
    let zhPadWidth = 2;
    let maxPrefixNum = 0;
    let prefixPadWidth = 2;

    for (const rawName of existingNames) {
      const name = rawName.trim();
      if (!name.toLowerCase().endsWith(".md")) continue;
      const stem = name.slice(0, -3).trim();

      const zhMatch = /^第(\d+)章(?:\s|_|$)/.exec(stem);
      if (zhMatch) {
        const num = Number.parseInt(zhMatch[1], 10);
        if (Number.isFinite(num) && num >= maxZhNum) {
          maxZhNum = num;
          zhPadWidth = Math.max(zhPadWidth, zhMatch[1].length);
        }
        continue;
      }

      const numMatch = /^(\d+)(?:[\s._-]|$)/.exec(stem);
      if (numMatch) {
        const num = Number.parseInt(numMatch[1], 10);
        if (Number.isFinite(num) && num >= maxPrefixNum) {
          maxPrefixNum = num;
          prefixPadWidth = Math.max(prefixPadWidth, numMatch[1].length);
        }
      }
    }

    if (maxZhNum > 0) {
      let next = maxZhNum + 1;
      while (next < 10000) {
        const candidate = `第${String(next).padStart(zhPadWidth, "0")}章 ${spec.defaultBaseName}${ext}`;
        if (!existingLower.has(candidate.toLowerCase())) return candidate;
        next += 1;
      }
    }

    if (maxPrefixNum > 0) {
      let next = maxPrefixNum + 1;
      while (next < 10000) {
        const candidate = `${String(next).padStart(prefixPadWidth, "0")} ${spec.defaultBaseName}${ext}`;
        if (!existingLower.has(candidate.toLowerCase())) return candidate;
        next += 1;
      }
    }
  }

  const first = `${spec.defaultBaseName}${ext}`;
  if (!existingLower.has(first.toLowerCase())) {
    return first;
  }
  for (let idx = 2; idx < 10000; idx++) {
    const candidate = `${spec.defaultBaseName} ${idx}${ext}`;
    if (!existingLower.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${spec.defaultBaseName} ${Date.now()}${ext}`;
}

export function validateDocFilename(
  rawName: string,
  expectedExt: ".md" | ".canvas",
  existingNames: readonly string[]
): { valid: boolean; finalName: string; error?: string } {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { valid: false, finalName: "", error: "文件名不能为空" };
  }
  if (trimmed === "." || trimmed === "..") {
    return { valid: false, finalName: "", error: "文件名不能为 . 或 .." };
  }
  if (trimmed.startsWith(".")) {
    return { valid: false, finalName: "", error: "文件名不能以点号开头（隐藏文件受限）" };
  }
  if (INVALID_FILENAME_RE.test(trimmed)) {
    return {
      valid: false,
      finalName: "",
      error: "文件名包含非法字符（如 / \\ : * ? \" < > |）"
    };
  }

  const lower = trimmed.toLowerCase();
  const finalName =
    lower.endsWith(".md") || lower.endsWith(".canvas") ? trimmed : `${trimmed}${expectedExt}`;

  if (!finalName.toLowerCase().endsWith(expectedExt)) {
    return {
      valid: false,
      finalName,
      error: `当前分类仅支持 ${expectedExt} 扩展名`
    };
  }

  const stem = finalName.slice(0, -expectedExt.length).trim();
  if (!stem) {
    return { valid: false, finalName, error: "请输入有效的文件名主体" };
  }
  if (WINDOWS_RESERVED_NAME_RE.test(stem) || stem.endsWith(".")) {
    return {
      valid: false,
      finalName,
      error: "文件名包含系统保留名或末尾点号，请更换其他名称"
    };
  }

  const existingLower = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (existingLower.has(finalName.toLowerCase())) {
    return {
      valid: false,
      finalName,
      error: `当前目录下已存在「${finalName}」，请更换名称`
    };
  }

  return { valid: true, finalName };
}
