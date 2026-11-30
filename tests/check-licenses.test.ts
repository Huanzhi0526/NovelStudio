import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isLicenseCompliant, scanNodeModulesLicenses } from "../scripts/check-licenses.mjs";

describe("check-licenses", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("evaluates SPDX OR/AND expressions and rejects GPL/AGPL/LGPL/FCL/SSPL/BUSL", () => {
    expect(isLicenseCompliant("MIT")).toBe(true);
    expect(isLicenseCompliant("(MIT OR GPL-3.0)")).toBe(true);
    expect(isLicenseCompliant("(Apache-2.0 OR AGPL-3.0-only)")).toBe(true);
    expect(isLicenseCompliant("MIT AND BSD-3-Clause")).toBe(true);
    expect(isLicenseCompliant("Apache-2.0 WITH LLVM-exception")).toBe(true);

    expect(isLicenseCompliant("GPL-3.0")).toBe(false);
    expect(isLicenseCompliant("GPL-3.0-only")).toBe(false);
    expect(isLicenseCompliant("AGPL-3.0")).toBe(false);
    expect(isLicenseCompliant("LGPL-2.1")).toBe(false);
    expect(isLicenseCompliant("FCL-1.0-MIT")).toBe(false);
    expect(isLicenseCompliant("SSPL-1.0")).toBe(false);
    expect(isLicenseCompliant("BUSL-1.1")).toBe(false);
    expect(isLicenseCompliant("(MIT AND GPL-2.0)")).toBe(false);
    expect(isLicenseCompliant("UNLICENSED")).toBe(false);
    expect(isLicenseCompliant("UNKNOWN")).toBe(false);
    expect(isLicenseCompliant("")).toBe(false);
    expect(isLicenseCompliant("(MIT AND UNLICENSED)")).toBe(false);
    expect(isLicenseCompliant("(MIT OR UNLICENSED)")).toBe(true);
  });

  it("scans scoped and nested node_modules packages", () => {
    const root = join(tmpdir(), `ns-lic-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    tempDirs.push(root);

    mkdirSync(join(root, "node_modules", "@scope", "good-pkg", "node_modules", "nested-bad"), {
      recursive: true
    });
    mkdirSync(join(root, "node_modules", "dual-ok"), { recursive: true });

    writeFileSync(
      join(root, "node_modules", "@scope", "good-pkg", "package.json"),
      JSON.stringify({ name: "@scope/good-pkg", version: "1.0.0", license: "MIT" })
    );
    writeFileSync(
      join(root, "node_modules", "@scope", "good-pkg", "node_modules", "nested-bad", "package.json"),
      JSON.stringify({ name: "nested-bad", version: "0.1.0", license: "GPL-3.0" })
    );
    writeFileSync(
      join(root, "node_modules", "dual-ok", "package.json"),
      JSON.stringify({ name: "dual-ok", version: "2.0.0", license: "(MIT OR GPL-3.0)" })
    );

    const report = scanNodeModulesLicenses(root);
    expect(report.totalScanned).toBe(3);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0].name).toBe("nested-bad");
  });
});
