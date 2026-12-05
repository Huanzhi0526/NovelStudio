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
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readZipEntryWithBudget } from "../book/zip-budget";
import { isInsideCanonicalRoot, resolveCanonicalPath } from "./skills-security";

export const MAX_SKILL_ZIP_BYTES = 20 * 1024 * 1024;
export const MAX_SKILL_ZIP_ENTRIES = 500;
export const MAX_SKILL_ENTRY_BYTES = 5 * 1024 * 1024;
export const MAX_SKILL_TOTAL_BYTES = 50 * 1024 * 1024;

const WINDOWS_RESERVED_SKILL_ID_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeSkillId(rawName: string): string {
  const clean = rawName
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f\s]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  if (!clean || clean === "." || clean === ".." || /^\.+$/.test(clean) || WINDOWS_RESERVED_SKILL_ID_RE.test(clean)) {
    throw new Error(`技能包标识不合法: ${rawName}`);
  }
  return clean;
}

export function assertValidSafeSkillId(skillId: string): string {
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

export function resolveStrictSkillDestDir(skillsDir: string, skillId: string): {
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

export function importSkillFolderArchive(skillsDir: string, srcDir: string): string {
  const resolvedSrc = resolve(srcDir);
  if (!existsSync(resolvedSrc) || !statSync(resolvedSrc).isDirectory()) {
    throw new Error(`技能文件夹不存在: ${srcDir}`);
  }
  preflightSkillFolder(resolvedSrc);
  if (!existsSync(join(resolvedSrc, "SKILL.md"))) {
    throw new Error("所选文件夹根目录下未找到 SKILL.md");
  }

  const id = sanitizeSkillId(basename(resolvedSrc));
  mkdirSync(skillsDir, { recursive: true });
  const { realSkillsDir, destDir } = resolveStrictSkillDestDir(skillsDir, id);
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
  return id;
}

export async function importSkillZipArchive(skillsDir: string, zipPath: string): Promise<string> {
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

  // Keep jszip lazy-loaded so startup avoids eager parser bundle cost
  const { default: JSZipCtor } = await import("jszip");
  const zip = await JSZipCtor.loadAsync(readFileSync(resolvedZip));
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

  mkdirSync(skillsDir, { recursive: true });
  const { realSkillsDir, destDir } = resolveStrictSkillDestDir(skillsDir, id);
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

  return id;
}
