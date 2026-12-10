import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { compareNaturalZhNames } from "../../shared/natural-zh-sort";
import type { WorkspaceTemplateItem } from "../../shared/types";
import { isStrictlyInside } from "./book-sandbox-fs";

const TEMPLATE_DIR_CANDIDATES = ["模板", "templates"] as const;
const MAX_TEMPLATE_BYTES = 256 * 1024;
const MAX_TEMPLATE_FILES = 200;
const MAX_TEMPLATE_DEPTH = 4;
const MAX_TEMPLATE_TOTAL_BYTES = 2 * 1024 * 1024;

interface ScanBudget {
  totalBytes: number;
}

function scanTemplateDir(
  baseRoot: string,
  source: "workspace" | "book",
  out: WorkspaceTemplateItem[],
  budget: ScanBudget
): void {
  let realBase: string;
  try {
    const abs = resolve(baseRoot);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return;
    realBase = realpathSync(abs);
  } catch {
    return;
  }

  for (const dirName of TEMPLATE_DIR_CANDIDATES) {
    if (out.length >= MAX_TEMPLATE_FILES || budget.totalBytes >= MAX_TEMPLATE_TOTAL_BYTES) break;
    const tplDir = join(realBase, dirName);
    if (!existsSync(tplDir)) continue;
    let realTplDir: string;
    try {
      if (lstatSync(tplDir).isSymbolicLink() || !statSync(tplDir).isDirectory()) continue;
      realTplDir = realpathSync(tplDir);
      if (!isStrictlyInside(realBase, realTplDir)) continue;
    } catch {
      continue;
    }

    const walk = (curAbs: string, relPrefix: string, depth: number) => {
      if (
        depth > MAX_TEMPLATE_DEPTH ||
        out.length >= MAX_TEMPLATE_FILES ||
        budget.totalBytes >= MAX_TEMPLATE_TOTAL_BYTES
      ) {
        return;
      }
      let entries;
      try {
        entries = readdirSync(curAbs, { withFileTypes: true }).sort((a, b) =>
          compareNaturalZhNames(a.name, b.name)
        );
      } catch {
        return;
      }

      for (const entry of entries) {
        if (out.length >= MAX_TEMPLATE_FILES || budget.totalBytes >= MAX_TEMPLATE_TOTAL_BYTES) {
          return;
        }
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const full = join(curAbs, entry.name);
        let realEntry: string;
        let st;
        try {
          if (lstatSync(full).isSymbolicLink()) continue;
          realEntry = realpathSync(full);
          if (!isStrictlyInside(realTplDir, realEntry)) continue;
          st = statSync(realEntry);
        } catch {
          continue;
        }
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (st.isDirectory()) {
          walk(realEntry, rel, depth + 1);
        } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
          if (st.size > MAX_TEMPLATE_BYTES) continue;
          if (budget.totalBytes + st.size > MAX_TEMPLATE_TOTAL_BYTES) continue;
          try {
            const content = readFileSync(realEntry, "utf8");
            budget.totalBytes += Buffer.byteLength(content, "utf8");
            const label = rel.replace(/\.md$/i, "");
            out.push({
              id: `${source}:${dirName}/${rel}`,
              name: `${basename(label)} (${source === "book" ? "本书模板" : "书库模板"})`,
              source,
              category: "all",
              content,
              relPath: `${dirName}/${rel}`
            });
          } catch {
            // skip unreadable template
          }
        }
      }
    };

    walk(realTplDir, "", 0);
  }
}

/**
 * Safely scans `<workspaceRoot>/模板/` and `<bookRoot>/模板/` for custom `.md` templates.
 */
export function listCustomTemplates(
  workspaceRoot: string,
  bookRoot?: string | null
): WorkspaceTemplateItem[] {
  const results: WorkspaceTemplateItem[] = [];
  const budget: ScanBudget = { totalBytes: 0 };
  const realWs = (() => {
    try {
      return realpathSync(resolve(workspaceRoot));
    } catch {
      return resolve(workspaceRoot);
    }
  })();

  if (bookRoot) {
    const realBook = (() => {
      try {
        return realpathSync(resolve(bookRoot));
      } catch {
        return resolve(bookRoot);
      }
    })();
    scanTemplateDir(realBook, "book", results, budget);
    if (realBook !== realWs) {
      scanTemplateDir(realWs, "workspace", results, budget);
    }
  } else {
    scanTemplateDir(realWs, "workspace", results, budget);
  }

  return results;
}
