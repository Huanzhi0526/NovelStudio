import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { BOOK_CONFIG_DIR, MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { atomicWriteInsideRoot, isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
import { detectWorkspaceMode, scaffoldBookFolder } from "../book/workspace-scope";
import type { AppSettingsStore } from "./app-settings-store";

export const DEFAULT_VAULT_FOLDER_NAME = "矢车菊书库";

export interface ResolveDefaultVaultPathOptions {
  documentsDir?: string;
  homeDir?: string;
}

function tryResolveElectronDocumentsDir(): string | null {
  if (!process.versions?.electron) return null;
  try {
    const req = createRequire(import.meta.url);
    const electronMod = req("electron") as
      | { app?: { getPath?: (name: string) => string } }
      | undefined;
    const docsPath = electronMod?.app?.getPath?.("documents");
    if (typeof docsPath === "string" && docsPath.trim()) {
      return resolve(docsPath.trim());
    }
  } catch {
    // Fallback to Node OS resolution outside Electron runtime
  }
  return null;
}

function isExistingDirectory(targetPath: string): boolean {
  try {
    return existsSync(targetPath) && statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolves the cross-platform default primary vault path (`<Documents>/矢车菊书库` or `<home>/矢车菊书库`)
 * without touching the filesystem.
 */
export function resolveDefaultVaultPath(options?: ResolveDefaultVaultPathOptions): string {
  const injectedDocs = options?.documentsDir?.trim();
  if (injectedDocs) {
    return join(resolve(injectedDocs), DEFAULT_VAULT_FOLDER_NAME);
  }

  const injectedHome = options?.homeDir?.trim();
  if (!injectedHome) {
    const electronDocs = tryResolveElectronDocumentsDir();
    if (electronDocs && isExistingDirectory(electronDocs)) {
      return join(electronDocs, DEFAULT_VAULT_FOLDER_NAME);
    }
  }

  const baseHome = resolve(injectedHome || homedir());
  const docsCandidate = join(baseHome, "Documents");
  const parentDir = isExistingDirectory(docsCandidate) ? docsCandidate : baseHome;
  return join(parentDir, DEFAULT_VAULT_FOLDER_NAME);
}

/**
 * Ensures neither the target parent directory nor any ancestor is inside a book's
 * protected folders or a single-book workspace.
 */
export function assertNotInsideProtectedBookTree(realTargetParent: string): void {
  let cursor = realTargetParent;
  for (let depth = 0; depth < 64; depth++) {
    const seg = basename(cursor);
    if (
      seg.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase() ||
      seg.toLowerCase() === BOOK_CONFIG_DIR.toLowerCase()
    ) {
      throw new SandboxError(
        "FORBIDDEN_BOOK_PARENT",
        "不能在正文目录或作品内部配置目录中新建作品"
      );
    }
    if (detectWorkspaceMode(cursor) === "single-book") {
      throw new SandboxError(
        "SINGLE_BOOK_MODE",
        "目标目录位于已有作品内部，无法在单部作品内部嵌套新建作品"
      );
    }
    const parent = dirname(cursor);
    if (!parent || parent === cursor) break;
    cursor = parent;
  }
}

/**
 * Ensures the default vault directory exists on disk and passes protected-tree validation,
 * WITHOUT persisting `primaryVaultPath` until the caller's creation transaction succeeds.
 */
export function prepareDefaultPrimaryVaultDir(
  options?: ResolveDefaultVaultPathOptions
): string {
  const candidatePath = resolveDefaultVaultPath(options);
  if (existsSync(candidatePath) && !statSync(candidatePath).isDirectory()) {
    throw new SandboxError("NOT_A_DIRECTORY", `默认书库路径不是目录: ${candidatePath}`);
  }
  let probe = candidatePath;
  while (probe && !existsSync(probe)) {
    const parent = dirname(probe);
    if (!parent || parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    assertNotInsideProtectedBookTree(realpathSync(probe));
  }
  mkdirSync(candidatePath, { recursive: true });
  const realVault = realpathSync(candidatePath);
  assertNotInsideProtectedBookTree(realVault);
  if (detectWorkspaceMode(realVault) === "single-book") {
    throw new SandboxError(
      "SINGLE_BOOK_MODE",
      "默认书库目录已是单部作品目录，请在设置或弹窗中选择其他主书库目录"
    );
  }
  return realVault;
}

export function commitDefaultPrimaryVaultBinding(
  settingsStore: AppSettingsStore,
  realVault: string
): void {
  settingsStore.update({ primaryVaultPath: realVault });
  settingsStore.recordRecentWorkspace({
    path: realVault,
    name: basename(realVault) || DEFAULT_VAULT_FOLDER_NAME,
    mode: "vault"
  });
}

/**
 * Lazily creates the default primary vault on disk and persists `primaryVaultPath`
 * plus a recent workspace record.
 */
export function ensureDefaultPrimaryVault(
  settingsStore: AppSettingsStore,
  options?: ResolveDefaultVaultPathOptions
): string {
  const realVault = prepareDefaultPrimaryVaultDir(options);
  commitDefaultPrimaryVaultBinding(settingsStore, realVault);
  return realVault;
}

/**
 * Seeds the starter demo book atomically inside an unbound user's default primary vault
 * using exclusive directory creation (`mkdirSync(..., { recursive: false })`), and commits
 * `primaryVaultPath` ONLY after seeding succeeds.
 */
export function seedDemoBookInDefaultPrimaryVault(
  settingsStore: AppSettingsStore,
  options?: ResolveDefaultVaultPathOptions
): string {
  const realVault = prepareDefaultPrimaryVaultDir(options);
  const baseTitle = "青萍风起";
  let bookDir = "";
  let claimed = false;
  for (let suffix = 0; suffix < 100; suffix++) {
    const candidate = join(realVault, suffix === 0 ? baseTitle : `${baseTitle}_${suffix}`);
    try {
      mkdirSync(candidate, { recursive: false });
      bookDir = candidate;
      claimed = true;
      break;
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "EEXIST") {
        continue;
      }
      throw err;
    }
  }
  if (!claimed || !bookDir) {
    throw new SandboxError("BOOK_ALREADY_EXISTS", "默认书库中已有过多同名示例作品，请手动选择目录");
  }

  try {
    const realBook = realpathSync(bookDir);
    if (!isStrictlyInside(realVault, realBook)) {
      throw new SandboxError("PATH_TRAVERSAL", "新建示例作品目录越界");
    }
    const finalTitle = basename(realBook);
    scaffoldBookFolder(realBook, finalTitle);
    mkdirSync(join(realBook, "正文", "第一卷_风起青萍"), { recursive: true });
    mkdirSync(join(realBook, "白板"), { recursive: true });
    atomicWriteInsideRoot(
      realBook,
      join(realBook, "正文", "第一卷_风起青萍", "第01章_雨夜破庙.md"),
      "# 第一章 雨夜破庙\n\n秋雨连绵，青瓦檐角滴水成线。\n\n[[人物/林晚|林晚]]收剑入鞘，抬眼望向山门之外的残灯。\n"
    );
    atomicWriteInsideRoot(
      realBook,
      join(realBook, "大纲", "卷纲1_风起青萍.md"),
      "# 第一卷 卷纲\n\n- 开篇：雨夜破庙初遇。\n- 转折：残剑秘闻浮出水面。\n"
    );
    atomicWriteInsideRoot(
      realBook,
      join(realBook, "人物", "林晚.md"),
      "---\naliases: [师妹, 晚儿]\nkind: character\n---\n# 林晚\n\n青云宗外门弟子，性格沉静坚韧，佩一柄缺口青霜剑。\n"
    );
    atomicWriteInsideRoot(
      realBook,
      join(realBook, "设定", "青云宗.md"),
      "---\nkind: setting\n---\n# 青云宗\n\n立于东海崖畔的百年剑宗。\n"
    );
    atomicWriteInsideRoot(
      realBook,
      join(realBook, "白板", "剧情关系草图.canvas"),
      '{\n  "nodes": [],\n  "edges": []\n}\n'
    );
  } catch (err) {
    try {
      rmSync(bookDir, { recursive: true, force: true });
    } catch {
      // ignore rollback failure
    }
    throw err;
  }

  commitDefaultPrimaryVaultBinding(settingsStore, realVault);
  return realVault;
}
