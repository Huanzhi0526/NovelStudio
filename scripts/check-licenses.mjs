import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const FORBIDDEN_PATTERNS = [
  /^(?:A|L)?GPL(?:[-.\d+a-zA-Z]*)$/i,
  /\b(?:A|L)?GPL\b/i,
  /^FCL(?:[-.\d+a-zA-Z]*)$/i,
  /\bFair\s+Source\b/i,
  /^SSPL(?:[-.\d+a-zA-Z]*)$/i,
  /^BUSL(?:[-.\d+a-zA-Z]*)$/i,
  /^UNLICENSED$/i,
  /^UNKNOWN$/i
];

function isForbiddenLicenseId(rawId) {
  const id = rawId.trim();
  if (!id) return false;
  const baseId = id.replace(/\s+WITH\s+.+$/i, "").trim();
  return FORBIDDEN_PATTERNS.some((re) => re.test(baseId));
}

function tokenizeSpdx(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: ch, value: ch });
      i++;
      continue;
    }
    let j = i;
    while (j < expr.length && !/[\s()]/.test(expr[j])) {
      j++;
    }
    const word = expr.slice(i, j);
    if (word === "OR" || word === "AND" || word === "WITH") {
      tokens.push({ type: word, value: word });
    } else if (word === "/") {
      tokens.push({ type: "OR", value: "OR" });
    } else {
      tokens.push({ type: "ID", value: word });
    }
    i = j;
  }
  return tokens;
}

function parseSpdxExpression(expr) {
  const tokens = tokenizeSpdx(expr);
  let pos = 0;

  function parseOr() {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos].type === "OR") {
      pos++;
      const right = parseAnd();
      left = { kind: "OR", left, right };
    }
    return left;
  }

  function parseAnd() {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos].type === "AND") {
      pos++;
      const right = parsePrimary();
      left = { kind: "AND", left, right };
    }
    return left;
  }

  function parsePrimary() {
    if (pos >= tokens.length) {
      return { kind: "LEAF", id: "UNKNOWN" };
    }
    const tok = tokens[pos];
    if (tok.type === "(") {
      pos++;
      const inner = parseOr();
      if (pos < tokens.length && tokens[pos].type === ")") {
        pos++;
      }
      return inner;
    }
    const parts = [];
    while (
      pos < tokens.length &&
      tokens[pos].type !== ")" &&
      tokens[pos].type !== "OR" &&
      tokens[pos].type !== "AND"
    ) {
      parts.push(tokens[pos].value);
      pos++;
    }
    return { kind: "LEAF", id: parts.join(" ") || "UNKNOWN" };
  }

  return parseOr();
}

function evaluateAst(node) {
  if (node.kind === "LEAF") {
    return !isForbiddenLicenseId(node.id);
  }
  if (node.kind === "OR") {
    return evaluateAst(node.left) || evaluateAst(node.right);
  }
  if (node.kind === "AND") {
    return evaluateAst(node.left) && evaluateAst(node.right);
  }
  return false;
}

export function isLicenseCompliant(rawLicense) {
  const trimmed = String(rawLicense ?? "").trim();
  if (!trimmed || trimmed.toUpperCase() === "UNLICENSED" || trimmed.toUpperCase() === "UNKNOWN") {
    return false;
  }
  // Support legacy slash-separated expressions like "MIT/X11" or "MIT / GPL-3.0"
  const normalized = trimmed.replace(/\s*\/\s*/g, " OR ");
  const ast = parseSpdxExpression(normalized);
  return evaluateAst(ast);
}

function extractLicenseString(pkgJson) {
  if (typeof pkgJson.license === "string" && pkgJson.license.trim()) {
    return pkgJson.license.trim();
  }
  if (pkgJson.license && typeof pkgJson.license === "object" && typeof pkgJson.license.type === "string") {
    return pkgJson.license.type.trim();
  }
  if (Array.isArray(pkgJson.licenses) && pkgJson.licenses.length > 0) {
    const types = pkgJson.licenses
      .map((entry) => {
        if (typeof entry === "string") return entry.trim();
        if (entry && typeof entry === "object" && typeof entry.type === "string") return entry.type.trim();
        return "";
      })
      .filter(Boolean);
    if (types.length > 0) {
      return types.length === 1 ? types[0] : `(${types.join(" OR ")})`;
    }
  }
  return "UNKNOWN";
}

function collectPackages(nodeModulesDir, visitedRealDirs, results) {
  if (!existsSync(nodeModulesDir)) return;
  let realDir;
  try {
    realDir = realpathSync(nodeModulesDir);
  } catch {
    return;
  }
  if (visitedRealDirs.has(realDir)) return;
  visitedRealDirs.add(realDir);

  const entries = readdirSync(nodeModulesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".")) continue;

    const fullPath = join(nodeModulesDir, entry.name);
    if (entry.name.startsWith("@")) {
      let scopeEntries = [];
      try {
        scopeEntries = readdirSync(fullPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const scoped of scopeEntries) {
        if (!scoped.isDirectory() && !scoped.isSymbolicLink()) continue;
        inspectPackageDir(join(fullPath, scoped.name), visitedRealDirs, results);
      }
    } else {
      inspectPackageDir(fullPath, visitedRealDirs, results);
    }
  }
}

function inspectPackageDir(pkgDir, visitedRealDirs, results) {
  const pkgJsonPath = join(pkgDir, "package.json");
  if (existsSync(pkgJsonPath)) {
    try {
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
      const name = typeof pkgJson.name === "string" ? pkgJson.name : pkgDir;
      const version = typeof pkgJson.version === "string" ? pkgJson.version : "0.0.0";
      const license = extractLicenseString(pkgJson);
      results.push({ name, version, license, path: pkgDir });
    } catch {
      results.push({ name: pkgDir, version: "0.0.0", license: "UNKNOWN", path: pkgDir });
    }
  }

  const nestedNodeModules = join(pkgDir, "node_modules");
  if (existsSync(nestedNodeModules)) {
    collectPackages(nestedNodeModules, visitedRealDirs, results);
  }
}

export function scanNodeModulesLicenses(projectRoot = resolve(".")) {
  const nodeModulesDir = join(projectRoot, "node_modules");
  const packages = [];
  collectPackages(nodeModulesDir, new Set(), packages);

  const distribution = new Map();
  const violations = [];

  for (const pkg of packages) {
    distribution.set(pkg.license, (distribution.get(pkg.license) ?? 0) + 1);
    if (!isLicenseCompliant(pkg.license)) {
      violations.push(pkg);
    }
  }

  return {
    totalScanned: packages.length,
    distribution: Array.from(distribution.entries()).sort((a, b) => b[1] - a[1]),
    violations
  };
}

function main() {
  const root = resolve(".");
  const report = scanNodeModulesLicenses(root);

  console.log(`[check-licenses] Scanned ${report.totalScanned} installed packages.`);
  console.log("[check-licenses] License distribution:");
  for (const [license, count] of report.distribution) {
    console.log(`  - ${license}: ${count}`);
  }

  if (report.violations.length > 0) {
    console.error(`[check-licenses] FAILED: Found ${report.violations.length} forbidden license(s):`);
    for (const v of report.violations) {
      console.error(`  * ${v.name}@${v.version} (${v.license}) -> ${v.path}`);
    }
    process.exit(1);
  }

  console.log("[check-licenses] PASSED: All packages comply with permissive MIT-compatible policy.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main();
}
