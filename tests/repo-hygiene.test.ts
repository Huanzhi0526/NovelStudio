import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");

const SCAN_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".json",
  ".yml",
  ".yaml"
]);

const ROOT_CONFIG_FILES = [
  "package.json",
  "electron-builder.yml",
  "electron.vite.config.ts",
  "tsconfig.json",
  "tsconfig.node.json",
  "tsconfig.web.json",
  "vitest.config.ts",
  ".gitignore",
  ".github/workflows/ci.yml",
  ".github/workflows/release.yml"
];

// Construct forbidden tokens via concatenation so this test file never self-matches if scanned.
const FORBIDDEN_PRIVATE_TOKENS = [
  "凝" + "墨",
  "宝" + "剑",
  "webnovel-" + "architect",
  "D:" + "\\Obsidian",
  "788" + "28"
];

const FORBIDDEN_WINDOWS_ONLY = [
  "powershell" + ".exe",
  "reg" + ".exe"
];

function collectFilesRecursively(dirPath: string, out: string[]): void {
  if (!existsSync(dirPath)) return;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(full, out);
    } else if (entry.isFile() && SCAN_EXTS.has(extname(entry.name))) {
      out.push(full);
    }
  }
}

function getRepoFilesToAudit(): string[] {
  const files: string[] = [];
  collectFilesRecursively(join(ROOT, "src"), files);
  collectFilesRecursively(join(ROOT, "scripts"), files);
  for (const rel of ROOT_CONFIG_FILES) {
    const full = join(ROOT, rel);
    if (existsSync(full) && statSync(full).isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe("repo-hygiene", () => {
  it("contains zero private methodology leftovers or personal paths", () => {
    const files = getRepoFilesToAudit();
    expect(files.length).toBeGreaterThan(10);

    const hits: string[] = [];
    for (const filePath of files) {
      const content = readFileSync(filePath, "utf8");
      for (const token of FORBIDDEN_PRIVATE_TOKENS) {
        if (content.includes(token)) {
          hits.push(`${filePath} -> ${token}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("contains zero Windows-only hardcoded invocations", () => {
    const files = getRepoFilesToAudit();
    const hits: string[] = [];
    for (const filePath of files) {
      const content = readFileSync(filePath, "utf8");
      for (const token of FORBIDDEN_WINDOWS_ONLY) {
        if (content.toLowerCase().includes(token)) {
          hits.push(`${filePath} -> ${token}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("ships required open-source packaging, CI/CD, and valid 512x512 icon assets", () => {
    const requiredFiles = [
      "LICENSE",
      "electron-builder.yml",
      ".github/workflows/ci.yml",
      ".github/workflows/release.yml",
      "build/icon.svg",
      "build/icon.png"
    ];
    for (const rel of requiredFiles) {
      expect(existsSync(join(ROOT, rel)), `Missing required file: ${rel}`).toBe(true);
    }

    const licenseText = readFileSync(join(ROOT, "LICENSE"), "utf8");
    expect(licenseText).toContain("MIT License");

    const builderYml = readFileSync(join(ROOT, "electron-builder.yml"), "utf8");
    expect(builderYml).toContain("appId: com.novelstudio.app");
    expect(builderYml).not.toContain("resources/bin");
    expect(builderYml).toContain("provider: github");
    expect(builderYml).toContain("owner: Huanzhi0526");
    expect(builderYml).toContain("repo: NovelStudio");
    expect(builderYml).toContain("verifyUpdateCodeSignature: false");

    const ciYml = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciYml).toContain("ubuntu-latest");
    expect(ciYml).toContain("windows-latest");
    expect(ciYml).toContain("macos-latest");
    expect(ciYml).not.toContain("fetch-opencode.mjs");

    const releaseYml = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
    expect(releaseYml).toContain("softprops/action-gh-release@v2");
    expect(releaseYml).not.toContain("fetch-opencode.mjs");
    expect(releaseYml).toContain("release/latest.yml");
    expect(releaseYml).toContain("release/latest-linux.yml");

    const iconSvg = readFileSync(join(ROOT, "build/icon.svg"), "utf8");
    expect(iconSvg).toContain("<svg");
    expect(iconSvg).toContain('viewBox="0 0 512 512"');

    const pngBuf = readFileSync(join(ROOT, "build/icon.png"));
    expect(pngBuf.length).toBeGreaterThan(1024);
    // Validate 8-byte PNG signature
    expect(Array.from(pngBuf.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Validate IHDR chunk type & 512x512 RGBA dimensions
    expect(pngBuf.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(pngBuf.readUInt32BE(16)).toBe(512);
    expect(pngBuf.readUInt32BE(20)).toBe(512);
    expect(pngBuf[24]).toBe(8);
    expect(pngBuf[25]).toBe(6);
  });

  it("enforces assertTrustedIpcSender on every ipcMain.handle registration across all src/main modules (F10)", () => {
    const ipcFiles: string[] = [];
    collectFilesRecursively(join(ROOT, "src", "main"), ipcFiles);
    const tsFiles = ipcFiles.filter((f) => f.endsWith(".ts"));

    const extractCallBlock = (src: string, openParenIdx: number): string => {
      let depth = 0;
      let inSingle = false;
      let inDouble = false;
      let inTemplate = false;
      let escaped = false;
      for (let i = openParenIdx; i < src.length; i++) {
        const ch = src[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === "\\" && (inSingle || inDouble || inTemplate)) {
          escaped = true;
          continue;
        }
        if (inSingle) {
          if (ch === "'") inSingle = false;
          continue;
        }
        if (inDouble) {
          if (ch === '"') inDouble = false;
          continue;
        }
        if (inTemplate) {
          if (ch === "`") inTemplate = false;
          continue;
        }
        if (ch === "'") inSingle = true;
        else if (ch === '"') inDouble = true;
        else if (ch === "`") inTemplate = true;
        else if (ch === "(") depth += 1;
        else if (ch === ")") {
          depth -= 1;
          if (depth === 0) return src.slice(openParenIdx, i + 1);
        }
      }
      return src.slice(openParenIdx);
    };

    let totalHandlers = 0;
    const missingGuard: string[] = [];

    for (const filePath of tsFiles) {
      const content = readFileSync(filePath, "utf8");
      const re = /ipcMain\.handle\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(content)) !== null) {
        totalHandlers += 1;
        const openIdx = content.indexOf("(", m.index);
        const block = extractCallBlock(content, openIdx);
        if (!block.includes("assertTrustedIpcSender(")) {
          const channelMatch = /["'`]([^"'`]+)["'`]/.exec(block);
          missingGuard.push(`${filePath} -> ${channelMatch?.[1] ?? "(unknown)"}`);
        }
      }
    }

    expect(totalHandlers).toBeGreaterThan(30);
    expect(missingGuard).toEqual([]);
  });

  it("keeps core editor decoupled from pluggable features and prevents cross-feature imports", () => {
    const coreFiles = [
      join(ROOT, "src", "renderer", "editor", "cm6-setup.ts"),
      join(ROOT, "src", "renderer", "editor", "SelectionFloatingBar.tsx"),
      join(ROOT, "src", "renderer", "editor", "EditorCursorContextMenu.tsx"),
      join(ROOT, "src", "renderer", "editor", "plugin-types.ts")
    ];
    for (const filePath of coreFiles) {
      const content = readFileSync(filePath, "utf8");
      expect(content).not.toMatch(/\.\.\/features\//);
    }

    const featureDirs = ["expansion", "foreshadow", "entity-links"] as const;
    for (const dir of featureDirs) {
      const dirPath = join(ROOT, "src", "renderer", "features", dir);
      const files: string[] = [];
      collectFilesRecursively(dirPath, files);
      for (const filePath of files) {
        const content = readFileSync(filePath, "utf8");
        for (const other of featureDirs) {
          if (other === dir) continue;
          expect(content).not.toContain(`features/${other}`);
          expect(content).not.toContain(`../${other}/`);
        }
      }
    }
  });

  it("keeps package.json dependency boundary slim (no dead libs or renderer-only runtime externals)", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = pkg.dependencies ?? {};
    const allDeps = { ...deps, ...(pkg.devDependencies ?? {}) };

    // Dead / replaced packages must not creep back in
    expect(allDeps["lucide-react"]).toBeUndefined();
    expect(allDeps["@dnd-kit/core"]).toBeUndefined();
    expect(allDeps["@lezer/markdown"]).toBeUndefined();

    // Renderer-bundled libraries and tree-shaken docx must stay out of production runtime dependencies
    for (const forbiddenRuntimeDep of [
      "react",
      "react-dom",
      "zustand",
      "dockview-react",
      "@xyflow/react",
      "@phosphor-icons/react",
      "react-arborist",
      "force-graph",
      "docx"
    ]) {
      expect(
        deps[forbiddenRuntimeDep],
        `Renderer/bundled package "${forbiddenRuntimeDep}" should live in devDependencies, not dependencies`
      ).toBeUndefined();
    }
  });

  it("keeps every source TS/TSX/CSS file within modular line ceiling (<= 460 lines)", () => {
    const srcFiles: string[] = [];
    collectFilesRecursively(join(ROOT, "src"), srcFiles);
    const oversized: string[] = [];
    for (const filePath of srcFiles) {
      const ext = extname(filePath);
      if (ext !== ".ts" && ext !== ".tsx" && ext !== ".css") continue;
      if (
        filePath.endsWith(".woff2.css") ||
        filePath.endsWith(`${join("styles", "tokens.css")}`) ||
        filePath.endsWith("t2cn.mjs")
      ) {
        continue;
      }
      const lineCount = readFileSync(filePath, "utf8").split("\n").length;
      if (lineCount > 460) {
        oversized.push(`${filePath} (${lineCount} lines)`);
      }
    }
    expect(oversized).toEqual([]);
  });

  it("enforces core documentation presence, zero private tokens in docs, and root doc budgets", () => {
    const requiredDocs = [
      "README.md",
      "AGENTS.md",
      "HANDOFF.md",
      "docs/README.md",
      "docs/ARCHITECTURE.md",
      "docs/SECURITY.md"
    ];
    for (const rel of requiredDocs) {
      expect(existsSync(join(ROOT, rel)), `Missing required doc: ${rel}`).toBe(true);
    }

    const budgets: Array<{ rel: string; maxLines: number; maxBytes?: number }> = [
      { rel: "HANDOFF.md", maxLines: 220, maxBytes: 24 * 1024 },
      { rel: "AGENTS.md", maxLines: 160 },
      { rel: "README.md", maxLines: 180 }
    ];
    for (const { rel, maxLines, maxBytes } of budgets) {
      const full = join(ROOT, rel);
      const raw = readFileSync(full, "utf8");
      const lines = raw.split("\n").length;
      expect(lines, `${rel} exceeded line budget (${lines} > ${maxLines})`).toBeLessThanOrEqual(maxLines);
      if (maxBytes !== undefined) {
        const bytes = Buffer.byteLength(raw, "utf8");
        expect(bytes, `${rel} exceeded byte budget (${bytes} > ${maxBytes})`).toBeLessThanOrEqual(maxBytes);
      }
    }

    const mdFiles: string[] = requiredDocs.map((rel) => join(ROOT, rel));
    const walkMd = (dirPath: string): void => {
      if (!existsSync(dirPath)) return;
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const full = join(dirPath, entry.name);
        if (entry.isDirectory()) walkMd(full);
        else if (entry.isFile() && entry.name.endsWith(".md")) mdFiles.push(full);
      }
    };
    walkMd(join(ROOT, "docs"));

    const hits: string[] = [];
    for (const filePath of new Set(mdFiles)) {
      const content = readFileSync(filePath, "utf8");
      for (const token of FORBIDDEN_PRIVATE_TOKENS) {
        if (content.includes(token)) {
          hits.push(`${filePath} -> ${token}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
