import { MANUSCRIPT_DIR_NAME } from "./brand";
import type { WorkspaceMode } from "./types";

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
    description: "归入 人物/ 目录，用于记录角色资料、别名与人物关系"
  },
  {
    id: "setting",
    label: "世界设定",
    folderName: "设定",
    extension: ".md",
    defaultBaseName: "新设定",
    description: "归入 设定/ 目录，用于整理世界观规则与背景词条"
  },
  {
    id: "outline",
    label: "分卷提纲",
    folderName: "大纲",
    extension: ".md",
    defaultBaseName: "新提纲",
    description: "归入 大纲/ 目录，自动汇总进故事看板卷纲视图"
  },
  {
    id: "canvas",
    label: "自由白板",
    folderName: "白板",
    extension: ".canvas",
    defaultBaseName: "白板",
    description: "归入 白板/ 目录，用于线索连线与故事脑暴画布"
  }
];

export function getDocCategorySpec(category: DocCreateCategory): DocCategorySpec {
  return DOC_CREATE_CATEGORIES.find((c) => c.id === category) ?? DOC_CREATE_CATEGORIES[0];
}

/**
 * Returns true only when `relPath` belongs to a book's manuscript prose (`正文/`) directory.
 * Non-manuscript documents (`大纲/`, `人物/`, `设定/`, `资料/`, `AGENTS.md`, `创作日志.md`, etc.) return false.
 */
export function isManuscriptProsePath(relPath: string, workspaceMode: WorkspaceMode): boolean {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const parts = normalized.split("/").filter(Boolean);
  if (workspaceMode === "vault") {
    return parts.length >= 2 && parts[1] === MANUSCRIPT_DIR_NAME;
  }
  return parts.length >= 1 && parts[0] === MANUSCRIPT_DIR_NAME;
}

/**
 * Strips trailing `.md` or `.canvas` extension (case-insensitive) for writer-facing display.
 */
export function stripDocExtension(name: string): string {
  return name.replace(/\.(?:md|canvas)$/i, "");
}

/**
 * Returns blank initial file content for newly created documents.
 */
export function getDefaultDocContent(category: DocCreateCategory): string {
  return category === "canvas" ? '{\n  "nodes": [],\n  "edges": []\n}\n' : "";
}

const INVALID_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;
const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

/**
 * Suggests the next non-colliding document stem (without extension) for a target directory.
 */
export function suggestNextDocStem(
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
        const stem = `第${String(next).padStart(zhPadWidth, "0")}章 ${spec.defaultBaseName}`;
        if (!existingLower.has(`${stem}${ext}`.toLowerCase())) return stem;
        next += 1;
      }
    }

    if (maxPrefixNum > 0) {
      let next = maxPrefixNum + 1;
      while (next < 10000) {
        const stem = `${String(next).padStart(prefixPadWidth, "0")} ${spec.defaultBaseName}`;
        if (!existingLower.has(`${stem}${ext}`.toLowerCase())) return stem;
        next += 1;
      }
    }
  }

  const firstStem = spec.defaultBaseName;
  if (!existingLower.has(`${firstStem}${ext}`.toLowerCase())) {
    return firstStem;
  }
  for (let idx = 2; idx < 10000; idx++) {
    const stem = `${spec.defaultBaseName} ${idx}`;
    if (!existingLower.has(`${stem}${ext}`.toLowerCase())) {
      return stem;
    }
  }
  return `${spec.defaultBaseName} ${Date.now()}`;
}

/**
 * Suggests the next non-colliding filename (including extension) for a target directory.
 */
export function suggestNextDocName(
  category: DocCreateCategory,
  existingNames: readonly string[]
): string {
  const spec = getDocCategorySpec(category);
  return `${suggestNextDocStem(category, existingNames)}${spec.extension}`;
}

export function validateDocFilename(
  rawName: string,
  expectedExt: ".md" | ".canvas",
  existingNames: readonly string[]
): { valid: boolean; finalName: string; error?: string } {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { valid: false, finalName: "", error: "名称不能为空" };
  }
  if (trimmed === "." || trimmed === "..") {
    return { valid: false, finalName: "", error: "名称不能为 . 或 .." };
  }
  if (trimmed.startsWith(".")) {
    return { valid: false, finalName: "", error: "名称不能以点号开头" };
  }
  if (INVALID_FILENAME_RE.test(trimmed)) {
    return {
      valid: false,
      finalName: "",
      error: "名称包含非法字符（如 / \\ : * ? \" < > |）"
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
    return { valid: false, finalName, error: "请输入有效的名称" };
  }
  if (WINDOWS_RESERVED_NAME_RE.test(stem) || stem.endsWith(".")) {
    return {
      valid: false,
      finalName,
      error: "名称包含系统保留词或末尾点号，请更换其他名称"
    };
  }

  const existingLower = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (existingLower.has(finalName.toLowerCase())) {
    return {
      valid: false,
      finalName,
      error: `当前目录下已存在「${stripDocExtension(finalName)}」，请更换名称`
    };
  }

  return { valid: true, finalName };
}
