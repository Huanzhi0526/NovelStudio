import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { compareNaturalZhNames } from "../../shared/natural-zh-sort";
import type {
  BookContextInfo,
  WorkspaceSearchCategory,
  WorkspaceSearchMatch
} from "../../shared/types";
import { atomicWriteInsideRoot, isSameOrInside } from "./book-sandbox-fs";
import { listWorkspaceBooks, resolveExistingDir, scaffoldBookFolder } from "./workspace-scope";

const FORBIDDEN_SYSTEM_SEGMENTS = new Set([".git", ".obsidian", ".trash", ".novel-studio", "node_modules"]);
const LORE_FOLDER_NAMES = new Set(["人物", "人设", "角色", "设定", "世界观", "资料"]);
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_MATCHES = 300;
const MAX_LINE_PREVIEW_CHARS = 240;

function classifySearchCategory(bookRelPath: string): WorkspaceSearchCategory {
  const top = bookRelPath.split("/")[0] ?? "";
  if (top === MANUSCRIPT_DIR_NAME) return "manuscript";
  if (top === "大纲") return "outline";
  if (LORE_FOLDER_NAMES.has(top)) return "lore";
  return "other";
}

function clipMatchedLine(
  line: string,
  matchStart: number,
  matchEnd: number
): { lineText: string; matchStart: number; matchEnd: number } {
  if (line.length <= MAX_LINE_PREVIEW_CHARS) {
    return { lineText: line, matchStart, matchEnd };
  }
  const half = Math.floor((MAX_LINE_PREVIEW_CHARS - (matchEnd - matchStart)) / 2);
  const start = Math.max(0, matchStart - Math.max(20, half));
  const end = Math.min(line.length, start + MAX_LINE_PREVIEW_CHARS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < line.length ? "…" : "";
  return {
    lineText: `${prefix}${line.slice(start, end)}${suffix}`,
    matchStart: matchStart - start + prefix.length,
    matchEnd: matchEnd - start + prefix.length
  };
}

export function searchWorkspaceFiles(
  workspaceRoot: string,
  query: string,
  bookId?: string
): WorkspaceSearchMatch[] {
  const needle = String(query ?? "").trim();
  if (!needle) return [];
  const needleLower = needle.toLowerCase();

  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const { mode, books } = listWorkspaceBooks(realRoot);
  const targetBooks: BookContextInfo[] = bookId
    ? books.filter((b) => b.id === bookId || b.title === bookId)
    : books;

  const results: WorkspaceSearchMatch[] = [];

  const searchDir = (dirAbs: string, book: BookContextInfo, bookRelPrefix: string): void => {
    if (results.length >= MAX_SEARCH_MATCHES) return;
    const entries = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
      compareNaturalZhNames(a.name, b.name)
    );

    for (const entry of entries) {
      if (results.length >= MAX_SEARCH_MATCHES) return;
      if (entry.name.startsWith(".") || FORBIDDEN_SYSTEM_SEGMENTS.has(entry.name)) continue;
      const fullPath = join(dirAbs, entry.name);
      let realEntry: string;
      let st;
      try {
        realEntry = realpathSync(fullPath);
        st = statSync(realEntry);
      } catch {
        continue;
      }
      if (!isSameOrInside(book.bookRoot, realEntry)) continue;

      const bookRel = bookRelPrefix ? `${bookRelPrefix}/${entry.name}` : entry.name;
      if (st.isDirectory()) {
        searchDir(realEntry, book, bookRel);
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md") && st.size <= MAX_READ_BYTES) {
        const wsRel = mode === "single-book" ? bookRel : `${book.id}/${bookRel}`;
        const category = classifySearchCategory(bookRel);
        const content = readFileSync(realEntry, "utf8");
        const lines = content.replace(/\r\n?/g, "\n").split("\n");
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx];
          const matchStart = line.toLowerCase().indexOf(needleLower);
          if (matchStart < 0) continue;
          const clipped = clipMatchedLine(line, matchStart, matchStart + needle.length);
          results.push({
            relPath: wsRel,
            bookId: book.id,
            category,
            lineNumber: idx + 1,
            ...clipped
          });
          if (results.length >= MAX_SEARCH_MATCHES) return;
        }
      }
    }
  };

  for (const book of targetBooks) {
    if (results.length >= MAX_SEARCH_MATCHES) break;
    searchDir(book.bookRoot, book, "");
  }

  return results;
}

export function createDemoVaultWorkspace(parentDir: string, vaultName = "NovelStudio示例书库"): string {
  const realParent = resolveExistingDir(parentDir, "目标父目录");
  const cleanVaultName = vaultName.trim() || "NovelStudio示例书库";
  let vaultPath = join(realParent, cleanVaultName);
  let suffix = 1;
  while (true) {
    try {
      statSync(vaultPath);
      vaultPath = join(realParent, `${cleanVaultName}_${suffix++}`);
    } catch {
      break;
    }
  }
  mkdirSync(vaultPath, { recursive: true });
  const realVault = realpathSync(vaultPath);
  const bookDir = join(realVault, "青萍风起");
  scaffoldBookFolder(bookDir, "青萍风起");

  mkdirSync(join(bookDir, "正文", "第一卷_风起青萍"), { recursive: true });
  mkdirSync(join(bookDir, "白板"), { recursive: true });
  atomicWriteInsideRoot(
    bookDir,
    join(bookDir, "正文", "第一卷_风起青萍", "第01章_雨夜破庙.md"),
    "# 第一章 雨夜破庙\n\n秋雨连绵，青瓦檐角滴水成线。\n\n[[人物/林晚|林晚]]收剑入鞘，抬眼望向山门之外的残灯。\n"
  );
  atomicWriteInsideRoot(
    bookDir,
    join(bookDir, "大纲", "卷纲1_风起青萍.md"),
    "# 第一卷 卷纲\n\n- 开篇：雨夜破庙初遇。\n- 转折：残剑秘闻浮出水面。\n"
  );
  atomicWriteInsideRoot(
    bookDir,
    join(bookDir, "人物", "林晚.md"),
    "---\naliases: [师妹, 晚儿]\nkind: character\n---\n# 林晚\n\n青云宗外门弟子，性格沉静坚韧，佩一柄缺口青霜剑。\n"
  );
  atomicWriteInsideRoot(
    bookDir,
    join(bookDir, "设定", "青云宗.md"),
    "---\nkind: setting\n---\n# 青云宗\n\n立于东海崖畔的百年剑宗。\n"
  );
  atomicWriteInsideRoot(
    bookDir,
    join(bookDir, "白板", "剧情关系草图.canvas"),
    '{\n  "nodes": [],\n  "edges": []\n}\n'
  );

  return realVault;
}
