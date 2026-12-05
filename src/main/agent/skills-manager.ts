import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";
import { parseSimpleFrontmatter } from "../../shared/markdown-clean";
import type { SkillPackageInfo, SkillsOverviewState } from "../../shared/types";
import { BUILTIN_PRESET_SKILLS, getBuiltinPresetSkill } from "./builtin-skills";
import {
  assertValidSafeSkillId,
  importSkillFolderArchive,
  importSkillZipArchive,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MAX_SKILL_ZIP_BYTES,
  MAX_SKILL_ZIP_ENTRIES,
  resolveStrictSkillDestDir
} from "./skills-archive-importer";
import {
  assertNoSymlinkPath,
  copySkillTreeStrict,
  stagePresetSkillDir,
  swapStagedDirSafe,
  writePresetSkillAtomic
} from "./skills-fs-ops";
import {
  computeSkillDirectoryHash,
  isSkillReadAutoApproved,
  isSkillToolCallAutoApproved,
  listSkillRelativeFiles,
  MAX_SKILL_FILE_READ_BYTES,
  readBoundedUtf8File,
  readStrictSkillRelativeFile
} from "./skills-security";

export {
  isSkillReadAutoApproved,
  isSkillToolCallAutoApproved,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MAX_SKILL_ZIP_BYTES,
  MAX_SKILL_ZIP_ENTRIES
};

interface SkillsConfigFile {
  version: 1;
  disabledGlobal: string[];
  bookOverrides: Record<string, Record<string, boolean>>;
  seededBuiltins: string[];
}

/**
 * Open SKILL.md container manager: ships 4 sanitized built-in preset skills & supports user folder / .zip import.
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
      return { version: 1, disabledGlobal: [], bookOverrides: {}, seededBuiltins: [] };
    }
    try {
      const raw = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<SkillsConfigFile>;
      return {
        version: 1,
        disabledGlobal: Array.isArray(raw.disabledGlobal)
          ? raw.disabledGlobal.filter((x): x is string => typeof x === "string")
          : [],
        bookOverrides:
          raw.bookOverrides && typeof raw.bookOverrides === "object" ? raw.bookOverrides : {},
        seededBuiltins: Array.isArray(raw.seededBuiltins)
          ? raw.seededBuiltins.filter((x): x is string => typeof x === "string")
          : []
      };
    } catch {
      return { version: 1, disabledGlobal: [], bookOverrides: {}, seededBuiltins: [] };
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

  /**
   * Seeds built-in preset skills ONLY if never seeded before; never overwrites user edits or deletions.
   */
  seedBuiltinPresets(): void {
    this.ensureDir();
    const cfg = this.loadConfig();
    const seededSet = new Set(cfg.seededBuiltins);
    let changed = false;

    for (const preset of BUILTIN_PRESET_SKILLS) {
      if (seededSet.has(preset.id)) continue;
      const { realSkillsDir, destDir } = resolveStrictSkillDestDir(this.skillsDir, preset.id);
      if (!existsSync(destDir)) {
        writePresetSkillAtomic(realSkillsDir, destDir, preset.id, preset.files);
      }
      seededSet.add(preset.id);
      changed = true;
    }

    if (changed) {
      cfg.seededBuiltins = Array.from(seededSet);
      this.saveConfig(cfg);
    }
  }

  /**
   * Restores one or all built-in preset skills to factory defaults and ensures global availability.
   */
  resetBuiltinPresets(skillId?: string): void {
    this.ensureDir();
    const targets = skillId
      ? (() => {
          const found = getBuiltinPresetSkill(assertValidSafeSkillId(skillId));
          if (!found) {
            throw new Error(`找不到指定的内置预设技能: ${skillId}`);
          }
          return [found];
        })()
      : [...BUILTIN_PRESET_SKILLS];

    // Phase 1: validate every target path & stage all presets before mutating any destination
    const planned = targets.map((preset) => {
      const { realSkillsDir, destDir } = resolveStrictSkillDestDir(this.skillsDir, preset.id);
      if (existsSync(destDir)) {
        const lst = lstatSync(destDir);
        if (lst.isSymbolicLink() || !lst.isDirectory()) {
          throw new Error(`目标内置技能路径异常: ${preset.id}`);
        }
      }
      return { preset, realSkillsDir, destDir, stagingDir: "" };
    });

    try {
      for (const item of planned) {
        item.stagingDir = stagePresetSkillDir(item.realSkillsDir, item.preset.id, item.preset.files);
      }
    } catch (err) {
      for (const item of planned) {
        if (item.stagingDir) rmSync(item.stagingDir, { recursive: true, force: true });
      }
      throw err;
    }

    // Phase 2: swap all staged targets with transactional rollback on partial failure
    const swapped: Array<{ destDir: string; backupDir: string | null }> = [];
    try {
      for (const item of planned) {
        const { backupDir } = swapStagedDirSafe(
          item.realSkillsDir,
          item.stagingDir,
          item.destDir,
          item.preset.id
        );
        swapped.push({ destDir: item.destDir, backupDir });
      }

      const cfg = this.loadConfig();
      const seededSet = new Set(cfg.seededBuiltins);
      const disabledSet = new Set(cfg.disabledGlobal);
      for (const preset of targets) {
        seededSet.add(preset.id);
        disabledSet.delete(preset.id);
      }
      cfg.seededBuiltins = Array.from(seededSet);
      cfg.disabledGlobal = Array.from(disabledSet);
      this.saveConfig(cfg);
    } catch (err) {
      for (const item of swapped.reverse()) {
        if (item.backupDir && existsSync(item.backupDir)) {
          try {
            rmSync(item.destDir, { recursive: true, force: true });
            renameSync(item.backupDir, item.destDir);
          } catch {
            // Keep backupDir intact if rollback fails
          }
        } else if (!item.backupDir && existsSync(item.destDir)) {
          try {
            rmSync(item.destDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup error for newly created target
          }
        }
      }
      for (const item of planned) {
        if (item.stagingDir && existsSync(item.stagingDir)) {
          rmSync(item.stagingDir, { recursive: true, force: true });
        }
      }
      throw err;
    }

    for (const item of swapped) {
      if (item.backupDir && existsSync(item.backupDir)) {
        rmSync(item.backupDir, { recursive: true, force: true });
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
      if (lstatSync(skillRoot).isSymbolicLink()) continue;
      const skillMdPath = join(skillRoot, "SKILL.md");
      if (!existsSync(skillMdPath)) continue;
      const mdStat = lstatSync(skillMdPath);
      if (mdStat.isSymbolicLink() || !mdStat.isFile()) continue;

      const rawMd = readBoundedUtf8File(skillMdPath, MAX_SKILL_FILE_READ_BYTES);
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
      const preset = getBuiltinPresetSkill(entry.name);

      skills.push({
        id: entry.name,
        name,
        description,
        path: skillRoot,
        files: listSkillRelativeFiles(skillRoot),
        enabledGlobally,
        enabledForBook,
        effectiveEnabled,
        ...(preset
          ? {
              builtInPreset: true,
              presetModeId: preset.presetModeId,
              customizedFromPreset: computeSkillDirectoryHash(skillRoot) !== preset.contentHash
            }
          : {})
      });
    }

    skills.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    return { skillsDir: this.skillsDir, skills };
  }

  readEnabledSkillFile(
    enabledSkillIds: readonly string[],
    skillId: string,
    relFilePath = "SKILL.md"
  ): { skillId: string; filePath: string; files: string[]; content: string } {
    this.ensureDir();
    const cleanId = assertValidSafeSkillId(skillId);
    if (!enabledSkillIds.includes(cleanId)) {
      throw new Error(`技能「${cleanId}」未在当前模式或会话中启用，禁止读取`);
    }
    const { destDir } = resolveStrictSkillDestDir(this.skillsDir, cleanId);
    return readStrictSkillRelativeFile(destDir, cleanId, relFilePath);
  }

  getEnabledSkillIds(bookKey?: string): string[] {
    return this.listSkills(bookKey)
      .skills.filter((s) => s.effectiveEnabled)
      .map((s) => s.id);
  }

  importFolder(srcDir: string): SkillPackageInfo {
    this.ensureDir();
    const id = importSkillFolderArchive(this.skillsDir, srcDir);
    const skill = this.listSkills().skills.find((s) => s.id === id);
    if (!skill) {
      throw new Error("导入技能后无法读取 SKILL.md");
    }
    return skill;
  }

  async importZip(zipPath: string): Promise<SkillPackageInfo> {
    this.ensureDir();
    const id = await importSkillZipArchive(this.skillsDir, zipPath);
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
    const resolvedCwd = resolve(sessionCwd);
    assertNoSymlinkPath(resolvedCwd, [".agents", "skills"]);
    const agentsDir = join(resolvedCwd, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    assertNoSymlinkPath(resolvedCwd, [".agents"]);

    const targetRoot = join(agentsDir, "skills");
    const stagingRoot = join(agentsDir, `.skills-staging-${randomUUID()}`);
    mkdirSync(stagingRoot, { recursive: true });
    const syncedIds: string[] = [];

    try {
      for (const rawId of new Set(enabledSkillIds)) {
        let safeId: string;
        try {
          safeId = assertValidSafeSkillId(rawId);
        } catch {
          continue;
        }
        const { destDir: srcDir } = resolveStrictSkillDestDir(this.skillsDir, safeId);
        const skillMd = join(srcDir, "SKILL.md");
        if (!existsSync(skillMd) || lstatSync(skillMd).isSymbolicLink()) continue;
        copySkillTreeStrict(srcDir, join(stagingRoot, safeId));
        syncedIds.push(safeId);
      }

      const { backupDir } = swapStagedDirSafe(agentsDir, stagingRoot, targetRoot, "skills");
      if (backupDir && existsSync(backupDir)) {
        rmSync(backupDir, { recursive: true, force: true });
      }
      return syncedIds.map((id) => join(targetRoot, id));
    } catch (err) {
      rmSync(stagingRoot, { recursive: true, force: true });
      throw err;
    }
  }
}
