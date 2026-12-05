import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantModeStore, BUILTIN_MODE_DIRECTIVE_VERSION } from "../src/main/agent/assistant-mode-store";
import { BUILTIN_PRESET_SKILLS, BUILTIN_SKILL_SEED_VERSION } from "../src/main/agent/builtin-skills";
import { SkillsManager } from "../src/main/agent/skills-manager";
import { BUILTIN_PRESET_SKILL_IDS } from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.9.0 M1: Built-in Skills v2 Seed Upgrade & Assistant Modes First-Turn Contracts", () => {
  it("overwrites v1 built-in preset skills to v2 while preserving custom skills, overrides, and subsequent edits", () => {
    expect(BUILTIN_SKILL_SEED_VERSION).toBe(2);

    const dir = makeTempDir("ns-v090-skills-upgrade-");
    const skillsDir = join(dir, "skills");
    mkdirSync(skillsDir, { recursive: true });

    // Simulate legacy v1 seeded presets (no builtinSeedVersion in skills-config.json)
    for (const id of BUILTIN_PRESET_SKILL_IDS) {
      const presetDir = join(skillsDir, id);
      mkdirSync(presetDir, { recursive: true });
      writeFileSync(
        join(presetDir, "SKILL.md"),
        `---\nname: old-${id}\ndescription: v1 legacy\n---\n# Old v1\n`,
        "utf8"
      );
    }

    // User custom skill + v1 config with disabledGlobal & bookOverrides
    const customDir = join(skillsDir, "my-custom-style");
    mkdirSync(customDir, { recursive: true });
    writeFileSync(
      join(customDir, "SKILL.md"),
      "---\nname: 我的自定义文风\ndescription: 自定义\n---\n# Custom Style\n保持冷峻克制。\n",
      "utf8"
    );

    const configPath = join(skillsDir, "skills-config.json");
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          version: 1,
          disabledGlobal: ["preset-story-outline"],
          bookOverrides: { "book-alpha": { "preset-topic-conception": false } },
          seededBuiltins: [...BUILTIN_PRESET_SKILL_IDS]
        },
        null,
        2
      ),
      "utf8"
    );

    const manager = new SkillsManager(skillsDir);
    manager.seedBuiltinPresets();

    // Config upgraded to v2 without disturbing disabledGlobal or bookOverrides
    const upgradedCfg = JSON.parse(readFileSync(configPath, "utf8")) as {
      builtinSeedVersion?: number;
      disabledGlobal: string[];
      bookOverrides: Record<string, Record<string, boolean>>;
      seededBuiltins: string[];
    };
    expect(upgradedCfg.builtinSeedVersion).toBe(2);
    expect(upgradedCfg.disabledGlobal).toEqual(["preset-story-outline"]);
    expect(upgradedCfg.bookOverrides).toEqual({ "book-alpha": { "preset-topic-conception": false } });
    expect(upgradedCfg.seededBuiltins.sort()).toEqual([...BUILTIN_PRESET_SKILL_IDS].sort());

    // All 4 presets refreshed cleanly & custom skill preserved
    const overview = manager.listSkills();
    for (const id of BUILTIN_PRESET_SKILL_IDS) {
      const found = overview.skills.find((s) => s.id === id);
      expect(found, `missing preset ${id}`).toBeDefined();
      expect(found?.customizedFromPreset).toBe(false);
    }
    const customSkill = overview.skills.find((s) => s.id === "my-custom-style");
    expect(customSkill?.name).toBe("我的自定义文风");
    expect(readFileSync(join(customDir, "SKILL.md"), "utf8")).toContain("保持冷峻克制");

    // Once at v2, subsequent edits and deletions are preserved across seedBuiltinPresets()
    writeFileSync(
      join(skillsDir, "preset-topic-conception", "SKILL.md"),
      "---\nname: 作者魔改选题\ndescription: v2 后自改\n---\n# Custom v2\n",
      "utf8"
    );
    expect(manager.deleteSkill("preset-plot-diagnosis")).toBe(true);

    manager.seedBuiltinPresets();
    const afterSecondSeed = manager.listSkills();
    expect(afterSecondSeed.skills.find((s) => s.id === "preset-topic-conception")?.name).toBe("作者魔改选题");
    expect(afterSecondSeed.skills.find((s) => s.id === "preset-topic-conception")?.customizedFromPreset).toBe(true);
    expect(afterSecondSeed.skills.some((s) => s.id === "preset-plot-diagnosis")).toBe(false);
  });

  it("rolls back / aborts v1->v2 upgrade cleanly if a preset target path is an abnormal symlink", () => {
    const dir = makeTempDir("ns-v090-skills-rollback-");
    const skillsDir = join(dir, "skills");
    mkdirSync(skillsDir, { recursive: true });
    mkdirSync(join(skillsDir, "preset-topic-conception"), { recursive: true });
    writeFileSync(join(skillsDir, "preset-topic-conception", "SKILL.md"), "# v1 topic\n", "utf8");

    const outsideDir = join(dir, "outside");
    mkdirSync(outsideDir, { recursive: true });
    symlinkSync(outsideDir, join(skillsDir, "preset-plot-diagnosis"));

    const manager = new SkillsManager(skillsDir);
    expect(() => manager.seedBuiltinPresets()).toThrow(/符号链接|异常/);
    expect(readFileSync(join(skillsDir, "preset-topic-conception", "SKILL.md"), "utf8")).toBe("# v1 topic\n");
    expect(existsSync(join(skillsDir, "skills-config.json"))).toBe(false);
  });

  it("exposes all v2 preset SKILL.md and new/enriched reference files via SkillsManager.readEnabledSkillFile", () => {
    const dir = makeTempDir("ns-v090-skills-read-");
    const manager = new SkillsManager(join(dir, "skills"));
    manager.seedBuiltinPresets();

    const enabled = [...BUILTIN_PRESET_SKILL_IDS];

    // 1. Topic skill + opening paradigms ref
    const topicMain = manager.readEnabledSkillFile(enabled, "preset-topic-conception", "SKILL.md");
    expect(topicMain.content).toContain("标题");
    expect(topicMain.content).toContain("简介");
    expect(topicMain.content).toContain("金手指");
    expect(topicMain.content).toContain("开局前几章");
    expect(topicMain.content).toContain("核心卖点");
    expect(topicMain.content).toContain("不要在第 1 行重复写与文件名同名的一级");

    const topicOpening = manager.readEnabledSkillFile(
      enabled,
      "preset-topic-conception",
      "references/opening-paradigms-and-hooks.md"
    );
    expect(topicOpening.content).toContain("500 字");
    expect(topicOpening.content).toContain("比试");
    expect(topicOpening.content).toContain("显圣舞台型");
    expect(topicOpening.content).toContain("冒险入局型");
    expect(topicOpening.content).toContain("开局小反派 ≠ 矛盾源");
    expect(topicOpening.content).toContain("以主角为中介");

    // 2. Outline skill + plot structure templates + hierarchy + unit payoff
    const outlineMain = manager.readEnabledSkillFile(enabled, "preset-story-outline", "SKILL.md");
    expect(outlineMain.content).toContain("常用剧情结构选型速览");
    expect(outlineMain.files).toContain("references/plot-structure-templates.md");

    const plotTemplates = manager.readEnabledSkillFile(
      enabled,
      "preset-story-outline",
      "references/plot-structure-templates.md"
    );
    expect(plotTemplates.content).toContain("目标—阻碍交替递进");
    expect(plotTemplates.content).toContain("ABCDEFG");
    expect(plotTemplates.content).toContain("跨单元过渡三件套");
    expect(plotTemplates.content).toContain("点式结构");
    expect(plotTemplates.content).toContain("流式结构");
    expect(plotTemplates.content).toContain("装逼小故事调剂 ≠ 装逼一级结构");

    const hierarchyRef = manager.readEnabledSkillFile(
      enabled,
      "preset-story-outline",
      "references/hierarchy-and-three-act.md"
    );
    expect(hierarchyRef.content).toContain("11 类二级节点");
    expect(hierarchyRef.content).toContain("活跃矛盾总量匀速接力");
    expect(hierarchyRef.content).toContain("1000 字");

    // 3. Character skill + romance rules
    const charMain = manager.readEnabledSkillFile(enabled, "preset-character-design", "SKILL.md");
    expect(charMain.content).toContain("姓名");
    expect(charMain.content).toContain("外貌形象");
    expect(charMain.content).toContain("性格特征");
    expect(charMain.content).toContain("身份背景");

    const romanceRef = manager.readEnabledSkillFile(
      enabled,
      "preset-character-design",
      "references/romance-stages-and-rules.md"
    );
    expect(romanceRef.content).toContain("主动攻略 vs 被动攻略");
    expect(romanceRef.content).toContain("禁写没嘴误解");
    expect(romanceRef.content).toContain("示爱（表白）四分支结果模型");

    // 4. Plot diagnosis skill + cards + dual-layer storyboard pipeline
    const plotMain = manager.readEnabledSkillFile(enabled, "preset-plot-diagnosis", "SKILL.md");
    expect(plotMain.content).toContain("锁定卡点归属");

    const cardsRef = manager.readEnabledSkillFile(
      enabled,
      "preset-plot-diagnosis",
      "references/story-and-technique-cards.md"
    );
    expect(cardsRef.content).toContain("小故事卡可向上兼容");
    expect(cardsRef.content).toContain("寻宝之旅");
    expect(cardsRef.content).toContain("冒险之旅");

    const storyboardRef = manager.readEnabledSkillFile(
      enabled,
      "preset-plot-diagnosis",
      "references/scene-clusters-and-storyboard.md"
    );
    expect(storyboardRef.content).toContain("设计故事层 → 具体落笔层");
    expect(BUILTIN_PRESET_SKILLS).toHaveLength(4);
  });

  it("upgrades AssistantModeStore v1 config to v2 directives while preserving customModes and v2 edits", () => {
    expect(BUILTIN_MODE_DIRECTIVE_VERSION).toBe(2);

    const dir = makeTempDir("ns-v090-modes-");
    const modesFile = join(dir, "assistant-modes.json");

    // Simulate legacy v1 assistant-modes.json with stale built-in directives + custom mode
    writeFileSync(
      modesFile,
      JSON.stringify(
        {
          version: 1,
          builtinOverrides: {
            topic: {
              name: "选题立项",
              icon: "compass",
              roleDirective: "旧版 v1 选题指令",
              boundSkillIds: ["preset-topic-conception"],
              starterPrompts: ["旧版开场词"]
            },
            character: {
              name: "人设关系",
              icon: "users",
              roleDirective: "旧版 v1 人设指令",
              boundSkillIds: ["preset-character-design", "my-custom-skill"],
              starterPrompts: ["旧版人设开场词"]
            }
          },
          customModes: [
            {
              id: "custom-mystery",
              name: "悬疑推敲",
              icon: "feather",
              description: "自定义悬疑模式",
              roleDirective: "核对伏笔时间线",
              boundSkillIds: ["preset-plot-diagnosis"],
              starterPrompts: ["排查密室漏洞"],
              builtIn: false
            }
          ]
        },
        null,
        2
      ),
      "utf8"
    );

    const store = new AssistantModeStore(modesFile);
    const modes = store.listModes();
    expect(modes.map((m) => m.id)).toEqual(["free", "topic", "outline", "character", "plot", "custom-mystery"]);

    // Verify v2 first-turn contracts & starterPrompts
    const topic = modes.find((m) => m.id === "topic")!;
    expect(topic.roleDirective).toContain("标题");
    expect(topic.roleDirective).toContain("简介");
    expect(topic.roleDirective).toContain("金手指");
    expect(topic.roleDirective).toContain("开局前几章");
    expect(topic.roleDirective).toContain("核心卖点");
    expect(topic.roleDirective).not.toContain("旧版 v1");

    const outline = modes.find((m) => m.id === "outline")!;
    expect(outline.roleDirective).toContain("常用剧情结构模型");
    expect(outline.starterPrompts[0]).toContain("用「目标与冲突交替」结构");
    expect(outline.starterPrompts[1]).toContain("用「起承转合」结构");
    expect(outline.starterPrompts[2]).toContain("用「三幕波浪折线」结构");

    const character = modes.find((m) => m.id === "character")!;
    expect(character.roleDirective).toContain("姓名");
    expect(character.roleDirective).toContain("外貌");
    expect(character.roleDirective).toContain("性格");
    expect(character.roleDirective).toContain("身份背景");
    expect(character.boundSkillIds).toEqual(["preset-character-design", "my-custom-skill"]);

    const plot = modes.find((m) => m.id === "plot")!;
    expect(plot.roleDirective).toContain("锁定当前进度的卡点");

    // Custom mode preserved intact & file migrated to builtinDirectiveVersion: 2
    const custom = modes.find((m) => m.id === "custom-mystery")!;
    expect(custom.name).toBe("悬疑推敲");
    expect(custom.roleDirective).toBe("核对伏笔时间线");

    const persisted = JSON.parse(readFileSync(modesFile, "utf8")) as { builtinDirectiveVersion?: number };
    expect(persisted.builtinDirectiveVersion).toBe(2);

    // Subsequent user edit at v2 is preserved on reload
    store.saveMode({
      id: "topic",
      name: "选题立项",
      roleDirective: "作者 v2 自定义选题微调",
      boundSkillIds: ["preset-topic-conception"]
    });
    const reloaded = new AssistantModeStore(modesFile);
    expect(reloaded.getMode("topic")?.roleDirective).toBe("作者 v2 自定义选题微调");
  });
});
