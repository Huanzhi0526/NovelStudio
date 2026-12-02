import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import JSZip from "jszip";
import { parseSimpleFrontmatter } from "../../shared/markdown-clean";
import type { SkillPackageInfo, SkillsOverviewState } from "../../shared/types";
import { readZipEntryWithBudget } from "../book/zip-budget";
import {
  isInsideCanonicalRoot,
  isSkillReadAutoApproved,
  isSkillToolCallAutoApproved,
  resolveCanonicalPath
} from "./skills-security";

export { isSkillReadAutoApproved, isSkillToolCallAutoApproved };

export const MAX_SKILL_ZIP_BYTES = 20 * 1024 * 1024;
export const MAX_SKILL_ZIP_ENTRIES = 500;
export const MAX_SKILL_ENTRY_BYTES = 5 * 1024 * 1024;
export const MAX_SKILL_TOTAL_BYTES = 50 * 1024 * 1024;

interface SkillsConfigFile {
  version: 1;
  disabledGlobal: string[];
  bookOverrides: Record<string, Record<string, boolean>>;
}

function syncDirectoryFast(srcDir: string, dstDir: string): boolean {
  if (!existsSync(srcDir)) return false;
  mkdirSync(dstDir, { recursive: true });
  const srcEntries = readdirSync(srcDir, { withFileTypes: true });
  const keepNames = new Set(srcEntries.map((entry) => entry.name));

  for (const existing of readdirSync(dstDir, { withFileTypes: true })) {
    if (!keepNames.has(existing.name)) {
      rmSync(join(dstDir, existing.name), { recursive: true, force: true });
    }
  }

  for (const entry of srcEntries) {
    if (entry.name.startsWith(".")) continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      syncDirectoryFast(srcPath, dstPath);
    } else if (entry.isFile()) {
      const srcStat = statSync(srcPath);
      let upToDate = false;
      if (existsSync(dstPath)) {
        try {
          const dstStat = statSync(dstPath);
          upToDate =
            dstStat.isFile() &&
            dstStat.size === srcStat.size &&
            Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 10;
        } catch {
          upToDate = false;
        }
      }
      if (!upToDate) {
        copyFileSync(srcPath, dstPath);
        try {
          utimesSync(dstPath, srcStat.atime, srcStat.mtime);
        } catch {
          // ignore
        }
      }
    }
  }
  return true;
}

function listRelativeFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRelativeFiles(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

const WINDOWS_RESERVED_SKILL_ID_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function sanitizeSkillId(rawName: string): string {
  const clean = rawName
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f\s]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  if (!clean || clean === "." || clean === ".." || /^\.+$/.test(clean) || WINDOWS_RESERVED_SKILL_ID_RE.test(clean)) {
    throw new Error(`技能包标识不合法: ${rawName}`);
  }
  return clean;
}

function assertValidSafeSkillId(skillId: string): string {
  const clean = typeof skillId === "string" ? skillId.trim() : "";
  if (
    !clean ||
    clean === "." ||
    clean === ".." ||
    clean.startsWith(".") ||
    clean.includes("/") ||
    clean.includes("\\") ||
    clean.includes("..") ||
    clean.includes("\0") ||
    WINDOWS_RESERVED_SKILL_ID_RE.test(clean)
  ) {
    throw new Error(`技能包标识不合法: ${skillId}`);
  }
  return clean;
}

function resolveStrictSkillDestDir(skillsDir: string, skillId: string): {
  realSkillsDir: string;
  destDir: string;
} {
  const cleanId = assertValidSafeSkillId(skillId);
  const rootLst = lstatSync(skillsDir);
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    throw new Error("技能目录路径异常（禁止符号链接）");
  }
  const realSkillsDir = realpathSync(skillsDir);
  const destDir = resolve(realSkillsDir, cleanId);
  if (dirname(destDir) !== realSkillsDir || destDir === realSkillsDir) {
    throw new Error(`检测到越界技能目标目录: ${skillId}`);
  }
  if (existsSync(destDir)) {
    const dstLst = lstatSync(destDir);
    if (dstLst.isSymbolicLink() || !dstLst.isDirectory()) {
      throw new Error(`目标技能路径存在符号链接或非目录条目，已中止覆盖: ${cleanId}`);
    }
    const realDest = realpathSync(destDir);
    if (!isInsideCanonicalRoot(realSkillsDir, realDest) || realDest === realSkillsDir) {
      throw new Error(`目标技能路径越界: ${cleanId}`);
    }
  }
  return { realSkillsDir, destDir };
}

function copyFolderStrictToStaging(srcDir: string, stagingDir: string): void {
  const copyDir = (curSrc: string, curDst: string) => {
    mkdirSync(curDst, { recursive: true });
    for (const entryName of readdirSync(curSrc)) {
      if (entryName.startsWith(".")) continue;
      const srcPath = join(curSrc, entryName);
      const dstPath = join(curDst, entryName);
      const st = lstatSync(srcPath);
      if (st.isSymbolicLink()) {
        throw new Error(`技能文件夹禁止包含符号链接: ${srcPath}`);
      }
      if (st.isDirectory()) {
        copyDir(srcPath, dstPath);
      } else if (st.isFile()) {
        copyFileSync(srcPath, dstPath);
      }
    }
  };
  copyDir(srcDir, stagingDir);
}

function swapStagedSkillDir(realSkillsDir: string, stagingDir: string, destDir: string, id: string): void {
  const backupDir = join(realSkillsDir, `.backup-${id}-${randomUUID()}`);
  let movedExisting = false;
  try {
    if (existsSync(destDir)) {
      const dstLst = lstatSync(destDir);
      if (dstLst.isSymbolicLink() || !dstLst.isDirectory()) {
        throw new Error(`目标技能路径异常（符号链接或非目录）: ${id}`);
      }
      renameSync(destDir, backupDir);
      movedExisting = true;
    }
    renameSync(stagingDir, destDir);
  } catch (err) {
    if (movedExisting && !existsSync(destDir) && existsSync(backupDir)) {
      try {
        renameSync(backupDir, destDir);
      } catch {
        // best-effort rollback
      }
    }
    throw err;
  } finally {
    if (movedExisting && existsSync(backupDir)) {
      try {
        rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // ignore backup cleanup failure
      }
    }
  }
}

function preflightSkillFolder(rootDir: string): void {
  const rootLst = lstatSync(rootDir);
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    throw new Error(`技能文件夹必须为常规目录（禁止符号链接）: ${rootDir}`);
  }
  let entryCount = 0;
  let totalBytes = 0;

  const walk = (dir: string) => {
    for (const entryName of readdirSync(dir)) {
      entryCount += 1;
      if (entryCount > MAX_SKILL_ZIP_ENTRIES) {
        throw new Error(`技能文件夹内条目数超过 ${MAX_SKILL_ZIP_ENTRIES} 上限`);
      }
      const full = join(dir, entryName);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`技能文件夹禁止包含符号链接: ${full}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        if (st.size > MAX_SKILL_ENTRY_BYTES) {
          throw new Error(`技能文件夹单文件大小超过 5MB 上限: ${full}`);
        }
        totalBytes += st.size;
        if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
          throw new Error("技能文件夹累计大小超过 50MB 安全上限");
        }
      }
    }
  };

  walk(rootDir);
}

/**
 * Open SKILL.md container manager: zero bundled private skills; supports user folder & .zip import.
 */
export class SkillsManager {
  readonly skillsDir: string;
  private readonly configPath: string;

  constructor(skillsDir: string) {
    this.skillsDir = resolve(skillsDir);
    this.configPath = join(this.skillsDir, "skills-config.json");
  }

  private ensureDir(): void {
    mkdirSync(this.skillsDir, { recursive: true });
  }

  private loadConfig(): SkillsConfigFile {
    if (!existsSync(this.configPath)) {
      return { version: 1, disabledGlobal: [], bookOverrides: {} };
    }
    try {
      const raw = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<SkillsConfigFile>;
      return {
        version: 1,
        disabledGlobal: Array.isArray(raw.disabledGlobal)
          ? raw.disabledGlobal.filter((x): x is string => typeof x === "string")
          : [],
        bookOverrides:
          raw.bookOverrides && typeof raw.bookOverrides === "object" ? raw.bookOverrides : {}
      };
    } catch {
      return { version: 1, disabledGlobal: [], bookOverrides: {} };
    }
  }

  private saveConfig(cfg: SkillsConfigFile): void {
    this.ensureDir();
    const tmp = `${this.configPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      renameSync(tmp, this.configPath);
    } finally {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // ignore
      }
    }
  }

  listSkills(bookKey?: string): SkillsOverviewState {
    this.ensureDir();
    const cfg = this.loadConfig();
    const disabledSet = new Set(cfg.disabledGlobal);
    const bookMap = bookKey ? (cfg.bookOverrides[bookKey] ?? {}) : {};
    const skills: SkillPackageInfo[] = [];

    for (const entry of readdirSync(this.skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const skillRoot = join(this.skillsDir, entry.name);
      const skillMdPath = join(skillRoot, "SKILL.md");
      if (!existsSync(skillMdPath)) continue;

      const rawMd = readFileSync(skillMdPath, "utf8");
      const { frontmatter, body } = parseSimpleFrontmatter(rawMd);
      const name =
        typeof frontmatter.name === "string" && frontmatter.name.trim()
          ? frontmatter.name.trim()
          : entry.name;
      const description =
        typeof frontmatter.description === "string" && frontmatter.description.trim()
          ? frontmatter.description.trim()
          : body.split(/\r?\n/).find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 140) ||
            "自定义 SKILL.md 技能包";

      const enabledGlobally = !disabledSet.has(entry.name);
      const hasOverride = Object.hasOwn(bookMap, entry.name);
      const enabledForBook = hasOverride ? Boolean(bookMap[entry.name]) : null;
      const effectiveEnabled = enabledForBook !== null ? enabledForBook : enabledGlobally;

      skills.push({
        id: entry.name,
        name,
        description,
        path: skillRoot,
        files: listRelativeFiles(skillRoot),
        enabledGlobally,
        enabledForBook,
        effectiveEnabled
      });
    }

    skills.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    return { skillsDir: this.skillsDir, skills };
  }

  getEnabledSkillIds(bookKey?: string): string[] {
    return this.listSkills(bookKey)
      .skills.filter((s) => s.effectiveEnabled)
      .map((s) => s.id);
  }

  importFolder(srcDir: string): SkillPackageInfo {
    const resolvedSrc = resolve(srcDir);
    if (!existsSync(resolvedSrc) || !statSync(resolvedSrc).isDirectory()) {
      throw new Error(`技能文件夹不存在: ${srcDir}`);
    }
    preflightSkillFolder(resolvedSrc);
    if (!existsSync(join(resolvedSrc, "SKILL.md"))) {
      throw new Error("所选文件夹根目录下未找到 SKILL.md");
    }

    const id = sanitizeSkillId(basename(resolvedSrc));
    this.ensureDir();
    const { realSkillsDir, destDir } = resolveStrictSkillDestDir(this.skillsDir, id);
    const stagingDir = join(realSkillsDir, `.staging-${id}-${randomUUID()}`);
    try {
      copyFolderStrictToStaging(resolvedSrc, stagingDir);
      if (!existsSync(join(stagingDir, "SKILL.md"))) {
        throw new Error("所选文件夹根目录下未找到 SKILL.md");
      }
      swapStagedSkillDir(realSkillsDir, stagingDir, destDir, id);
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }

    const skill = this.listSkills().skills.find((s) => s.id === id);
    if (!skill) {
      throw new Error("导入技能后无法读取 SKILL.md");
    }
    return skill;
  }

  async importZip(zipPath: string): Promise<SkillPackageInfo> {
    const resolvedZip = resolve(zipPath);
    if (!existsSync(resolvedZip)) {
      throw new Error(`技能压缩包不存在: ${zipPath}`);
    }
    const lst = lstatSync(resolvedZip);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new Error(`技能压缩包必须为常规文件（禁止符号链接）: ${zipPath}`);
    }
    if (lst.size > MAX_SKILL_ZIP_BYTES) {
      throw new Error("技能压缩包体积超过 20MB 安全上限");
    }

    const zip = await JSZip.loadAsync(readFileSync(resolvedZip));
    const totalArchiveEntries = Object.keys(zip.files).length;
    if (totalArchiveEntries > MAX_SKILL_ZIP_ENTRIES) {
      throw new Error(`技能压缩包内条目数超过 ${MAX_SKILL_ZIP_ENTRIES} 上限`);
    }
    const fileEntries = Object.entries(zip.files).filter(([, f]) => !f.dir);
    for (const [entryKey, file] of Object.entries(zip.files)) {
      const unsafeRaw = (file as unknown as { unsafeOriginalName?: string }).unsafeOriginalName;
      const candidate = (unsafeRaw ?? entryKey).replace(/\\/g, "/");
      const segs = candidate.split("/").filter(Boolean);
      if (
        candidate.startsWith("/") ||
        /^[a-zA-Z]:/.test(candidate) ||
        segs.some((s) => s === "..")
      ) {
        throw new Error(`检测到不安全的压缩包路径: ${candidate}`);
      }
    }
    const skillMdEntries = fileEntries
      .map(([p]) => p.replace(/\\/g, "/"))
      .filter((p) => /(?:^|\/)SKILL\.md$/i.test(p))
      .filter((p) => {
        const segs = p.split("/").filter(Boolean);
        return !segs.some((s) => s === "." || s === ".." || s.startsWith("."));
      });

    if (skillMdEntries.length === 0) {
      throw new Error("压缩包中未找到合法路径下的 SKILL.md");
    }

    skillMdEntries.sort((a, b) => a.split("/").length - b.split("/").length);
    const skillMdRel = skillMdEntries[0];
    const rootPrefix = skillMdRel.includes("/")
      ? skillMdRel.slice(0, skillMdRel.lastIndexOf("/") + 1)
      : "";

    const rawId = rootPrefix
      ? rootPrefix.replace(/\/$/, "").split("/").pop() || basename(resolvedZip, ".zip")
      : basename(resolvedZip, ".zip");
    const id = sanitizeSkillId(rawId);

    this.ensureDir();
    const { realSkillsDir, destDir } = resolveStrictSkillDestDir(this.skillsDir, id);
    const stagingDir = join(realSkillsDir, `.staging-${id}-${randomUUID()}`);
    mkdirSync(stagingDir, { recursive: true });

    let totalExtractedBytes = 0;
    try {
      for (const [rawEntryPath, file] of fileEntries) {
        const entryPath = rawEntryPath.replace(/\\/g, "/");
        if (rootPrefix && !entryPath.startsWith(rootPrefix)) continue;
        const relPath = rootPrefix ? entryPath.slice(rootPrefix.length) : entryPath;
        if (!relPath || relPath.includes("\0")) continue;
        const segments = relPath.split("/").filter(Boolean);
        if (segments.length === 0 || segments.some((s) => s === "." || s === ".." || s.startsWith("."))) {
          continue;
        }
        const targetAbs = resolve(stagingDir, ...segments);
        const realStaging = realpathSync(stagingDir);
        if (!isInsideCanonicalRoot(realStaging, resolveCanonicalPath(targetAbs))) {
          throw new Error(`检测到不安全的压缩包路径: ${entryPath}`);
        }
        const entryBuf = await readZipEntryWithBudget(file, {
          maxEntryBytes: MAX_SKILL_ENTRY_BYTES,
          remainingTotalBytes: MAX_SKILL_TOTAL_BYTES - totalExtractedBytes,
          label: "技能包"
        });
        totalExtractedBytes += entryBuf.length;
        mkdirSync(dirname(targetAbs), { recursive: true });
        writeFileSync(targetAbs, entryBuf);
      }

      if (!existsSync(join(stagingDir, "SKILL.md"))) {
        throw new Error("压缩包根目录或顶层文件夹中缺少 SKILL.md");
      }

      swapStagedSkillDir(realSkillsDir, stagingDir, destDir, id);
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }

    const skill = this.listSkills().skills.find((s) => s.id === id);
    if (!skill) {
      throw new Error("导入压缩包后无法解析 SKILL.md");
    }
    return skill;
  }

  async importFromPath(
    targetPath: string,
    bookKey?: string
  ): Promise<{ imported: SkillPackageInfo; overview: SkillsOverviewState }> {
    const raw = typeof targetPath === "string" ? targetPath.trim() : "";
    if (!raw || raw.includes("\0")) {
      throw new Error("技能包路径无效");
    }
    const resolved = resolve(raw);
    if (!existsSync(resolved)) {
      throw new Error(`找不到指定的技能包路径: ${targetPath}`);
    }
    const lst = lstatSync(resolved);
    if (lst.isSymbolicLink()) {
      throw new Error(`禁止导入符号链接技能路径: ${targetPath}`);
    }
    if (lst.isDirectory()) {
      const imported = this.importFolder(resolved);
      return { imported, overview: this.listSkills(bookKey) };
    }
    if (lst.isFile() && resolved.toLowerCase().endsWith(".zip")) {
      const imported = await this.importZip(resolved);
      return { imported, overview: this.listSkills(bookKey) };
    }
    throw new Error("仅支持拖入或选择包含 SKILL.md 的技能文件夹或 .zip 压缩包");
  }

  deleteSkill(skillId: string): boolean {
    let cleanId: string;
    try {
      cleanId = assertValidSafeSkillId(skillId);
    } catch {
      return false;
    }
    if (!existsSync(this.skillsDir)) return false;
    const { destDir } = resolveStrictSkillDestDir(this.skillsDir, cleanId);
    if (!existsSync(destDir)) return false;
    rmSync(destDir, { recursive: true, force: true });

    const cfg = this.loadConfig();
    cfg.disabledGlobal = cfg.disabledGlobal.filter((id) => id !== cleanId);
    for (const map of Object.values(cfg.bookOverrides)) {
      delete map[cleanId];
    }
    this.saveConfig(cfg);
    return true;
  }

  setGlobalEnabled(skillId: string, enabled: boolean): void {
    const cfg = this.loadConfig();
    const set = new Set(cfg.disabledGlobal);
    if (enabled) set.delete(skillId);
    else set.add(skillId);
    cfg.disabledGlobal = Array.from(set);
    this.saveConfig(cfg);
  }

  setBookEnabled(bookKey: string, skillId: string, enabled: boolean | null): void {
    const cfg = this.loadConfig();
    const map = { ...(cfg.bookOverrides[bookKey] ?? {}) };
    if (enabled === null) delete map[skillId];
    else map[skillId] = enabled;

    if (Object.keys(map).length === 0) delete cfg.bookOverrides[bookKey];
    else cfg.bookOverrides[bookKey] = map;
    this.saveConfig(cfg);
  }

  syncWorkspaceSkills(sessionCwd: string, enabledSkillIds: readonly string[]): string[] {
    const targetRoot = join(resolve(sessionCwd), ".agents", "skills");
    mkdirSync(targetRoot, { recursive: true });
    const keep = new Set(enabledSkillIds);

    for (const existing of readdirSync(targetRoot, { withFileTypes: true })) {
      if (!keep.has(existing.name)) {
        rmSync(join(targetRoot, existing.name), { recursive: true, force: true });
      }
    }

    const syncedPaths: string[] = [];
    for (const skillId of keep) {
      const srcDir = join(this.skillsDir, skillId);
      if (!existsSync(join(srcDir, "SKILL.md"))) continue;
      const dstDir = join(targetRoot, skillId);
      syncDirectoryFast(srcDir, dstDir);
      syncedPaths.push(dstDir);
    }
    return syncedPaths;
  }
}
