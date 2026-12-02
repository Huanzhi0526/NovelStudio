import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { foldable, foldEffect, foldedRanges } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  computeCursorContextMenuPosition,
  computeFloatingBarPosition
} from "../src/renderer/editor/floating-bar-position";
import { colorMarkExtension } from "../src/renderer/editor/extensions/color-mark";
import { headingFoldExtension } from "../src/renderer/editor/extensions/heading-fold";
import {
  collectLivePreviewDecorations,
  frontmatterHideField,
  getFrontmatterBlockRange,
  livePreviewExtension
} from "../src/renderer/editor/extensions/live-preview";
import { findExplicitBracketTargetInView } from "../src/renderer/editor/extensions/expansion-targets";
import {
  applyHeadingLevelInView,
  getHeadingPrefixInfo,
  getSelectionHeadingLevel,
  handleHeadingBackspace,
  handleHeadingEnter,
  writerKeymapExtension
} from "../src/renderer/editor/extensions/writer-keymap";
import { findForeshadowAnchorOffset } from "../src/renderer/features/foreshadow/foreshadow-decoration";

describe("writer-first CM6 extensions (no-source mode, StateField frontmatter, heading fold, keymap)", () => {
  it("hides leading YAML frontmatter via StateField without throwing and protects its boundaries", () => {
    const doc = [
      "---",
      "kind: character",
      "aliases: [师妹, 晚儿]",
      "---",
      "# 林晚",
      "性格坚韧。"
    ].join("\n");

    const state = EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreviewExtension(true),
        writerKeymapExtension(true)
      ]
    });

    const fmRange = getFrontmatterBlockRange(state.doc);
    expect(fmRange).not.toBeNull();
    expect(fmRange!.closeLineNumber).toBe(4);
    expect(fmRange!.endOffset).toBe(doc.indexOf("# 林晚"));

    const fmDecos = state.field(frontmatterHideField);
    expect(fmDecos.size).toBe(1);
    let decoFrom = -1;
    let decoTo = -1;
    fmDecos.between(0, state.doc.length, (from, to) => {
      decoFrom = from;
      decoTo = to;
    });
    expect(decoFrom).toBe(0);
    expect(decoTo).toBe(fmRange!.to);

    // Input filter shifts accidental typing inside hidden frontmatter past endOffset
    const guardedTr = state.update({
      changes: { from: 4, to: 4, insert: "新" },
      userEvent: "input.type"
    });
    expect(guardedTr.state.doc.toString().startsWith("---\nkind: character")).toBe(true);
    expect(guardedTr.state.doc.toString()).toContain("---\n新# 林晚");

    // Heading "# " mark remains hidden and atomic even when cursor is inside the heading line
    const headingLine = state.doc.line(5); // "# 林晚"
    const stateInsideHeading = state.update({
      selection: { anchor: headingLine.from + 3 }
    }).state;
    const { atomicHeaderMarks } = collectLivePreviewDecorations(stateInsideHeading, [
      { from: 0, to: stateInsideHeading.doc.length }
    ]);
    let hiddenMarkFrom = -1;
    let hiddenMarkTo = -1;
    atomicHeaderMarks.between(0, stateInsideHeading.doc.length, (from, to) => {
      hiddenMarkFrom = from;
      hiddenMarkTo = to;
    });
    expect(hiddenMarkFrom).toBe(headingLine.from);
    expect(hiddenMarkTo).toBe(headingLine.from + 2);
  });

  it("folds headings by heading level priority using @codemirror/language foldService", () => {
    const doc = [
      "# 第一卷 雾起",
      "卷首语。",
      "## 第一章 雨夜",
      "段落一。",
      "### 细纲",
      "细节。",
      "## 第二章 天明",
      "段落二。",
      "# 第二卷 山海",
      "新卷内容。"
    ].join("\n");

    let state = EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), headingFoldExtension()]
    });

    // H1 at line 1 folds down to line 8 (right before H1 at line 9)
    const line1 = state.doc.line(1);
    const fold1 = foldable(state, line1.from, line1.to);
    expect(fold1).not.toBeNull();
    expect(state.doc.lineAt(fold1!.from).number).toBe(1);
    expect(state.doc.lineAt(fold1!.to).number).toBe(8);

    // H2 at line 3 folds down to line 6 (right before H2 at line 7)
    const line3 = state.doc.line(3);
    const fold3 = foldable(state, line3.from, line3.to);
    expect(fold3).not.toBeNull();
    expect(state.doc.lineAt(fold3!.to).number).toBe(6);

    // Applying foldEffect stores fold in foldedRanges
    state = state.update({
      effects: foldEffect.of(fold3!)
    }).state;
    expect(foldedRanges(state).size).toBe(1);
  });

  it("supports heading level switching, visual-start Backspace demotion, and colorMarkExtension setup", () => {
    const initial = "## 雨夜古寺\n窗外雨声淅沥。";
    const state = EditorState.create({
      doc: initial,
      selection: { anchor: 3 }, // right after "## "
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreviewExtension(true),
        writerKeymapExtension(true),
        colorMarkExtension()
      ]
    });

    expect(getSelectionHeadingLevel(state)).toBe(2);
    const info = getHeadingPrefixInfo(state.doc.line(1).text);
    expect(info).toEqual({ level: 2, prefixLength: 3 });

    // Input guard prevents inserting characters before hidden "## "
    const typedAtZero = state.update({
      changes: { from: 0, to: 0, insert: "新" },
      userEvent: "input.type"
    });
    expect(typedAtZero.state.doc.line(1).text).toBe("## 新雨夜古寺");

    // applyHeadingLevelInView switches line 1 to H1 and back to body (0)
    let curState = state;
    const fakeView = {
      get state() {
        return curState;
      },
      dispatch: (spec: Parameters<typeof curState.update>[0]) => {
        curState = curState.update(spec).state;
      }
    };

    applyHeadingLevelInView(fakeView as unknown as Parameters<typeof applyHeadingLevelInView>[0], 1);
    expect(curState.doc.line(1).text).toBe("# 雨夜古寺");
    expect(getSelectionHeadingLevel(curState)).toBe(1);

    // Backspace at visual start of "# 雨夜古寺" (pos 2) demotes heading to plain body
    curState = curState.update({ selection: { anchor: 2 } }).state;
    const bsHandled = handleHeadingBackspace(
      fakeView as unknown as Parameters<typeof handleHeadingBackspace>[0]
    );
    expect(bsHandled).toBe(true);
    expect(curState.doc.line(1).text).toBe("雨夜古寺");
    expect(curState.selection.main.head).toBe(0);

    // Re-promote to H2 and press Enter at line end -> creates plain body line
    applyHeadingLevelInView(fakeView as unknown as Parameters<typeof applyHeadingLevelInView>[0], 2);
    const line1End = curState.doc.line(1).to;
    curState = curState.update({ selection: { anchor: line1End } }).state;
    const enterHandled = handleHeadingEnter(
      fakeView as unknown as Parameters<typeof handleHeadingEnter>[0]
    );
    expect(enterHandled).toBe(true);
    expect(curState.doc.line(2).text).toBe("");
    expect(getSelectionHeadingLevel(curState)).toBe(0);

    // Explicit bracketed expansion target works without AI: prefix
    const bracketDoc = "抬头看去，（写一段天台吹风的描写）风很大。";
    const bracketFrom = bracketDoc.indexOf("（");
    const bracketTo = bracketDoc.indexOf("）") + 1;
    const bracketState = EditorState.create({ doc: bracketDoc });
    const target = findExplicitBracketTargetInView(
      { state: bracketState } as unknown as Parameters<typeof findExplicitBracketTargetInView>[0],
      bracketFrom,
      bracketTo,
      { syntax: "double", prefix: "AI" }
    );
    expect(target?.prompt).toBe("写一段天台吹风的描写");
    expect(target?.from).toBe(bracketFrom);
    expect(target?.to).toBe(bracketTo);
  });

  it("disambiguates foreshadow anchors with context and across inline color tags, and clamps floating bar", () => {
    const doc = [
      '她拿起<span data-ns-color="red">铜钥匙</span>放入口袋。',
      "另一把铜钥匙还留在桌上。"
    ].join("\n");

    const hit1 = findForeshadowAnchorOffset(doc, {
      anchorText: "铜钥匙",
      contextBefore: "她拿起",
      contextAfter: "放入口袋"
    });
    expect(hit1).not.toBeNull();
    expect(doc.slice(hit1!.from, hit1!.to)).toBe("铜钥匙");

    const hit2 = findForeshadowAnchorOffset(doc, {
      anchorText: "铜钥匙",
      contextBefore: "另一把",
      contextAfter: "还留在桌上"
    });
    expect(hit2).not.toBeNull();
    expect(hit2!.from).toBeGreaterThan(hit1!.to);

    // Floating bar flips below when selection is near top edge and clamps horizontally
    const nearTop = computeFloatingBarPosition({
      selectionRect: { left: 10, right: 60, top: 20, bottom: 44 },
      barWidth: 300,
      barHeight: 110,
      viewportWidth: 1200,
      viewportHeight: 800
    });
    expect(nearTop.placedBelow).toBe(true);
    expect(nearTop.left).toBe(12);
    expect(nearTop.top).toBe(54);

    // Right-click pointer positioning avoids occluding single-line selection and clamps near cursor
    const rightClickCompact = computeFloatingBarPosition({
      selectionRect: { left: 200, right: 380, top: 300, bottom: 324 },
      barWidth: 300,
      barHeight: 110,
      viewportWidth: 1200,
      viewportHeight: 800,
      pointerPoint: { x: 340, y: 312 }
    });
    expect(rightClickCompact.placedBelow).toBe(true);
    expect(rightClickCompact.top).toBe(332);
    expect(rightClickCompact.left).toBe(190);

    // Cursor context menu clamps cleanly to viewport edges
    expect(
      computeCursorContextMenuPosition({
        x: 1150,
        y: 760,
        menuWidth: 228,
        menuHeight: 132,
        viewportWidth: 1200,
        viewportHeight: 800
      })
    ).toEqual({ left: 960, top: 656 });
  });
});
