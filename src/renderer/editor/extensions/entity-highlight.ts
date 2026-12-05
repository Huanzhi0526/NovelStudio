import { StateEffect, type ChangeDesc, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import {
  compileEntityMatcher,
  findEntityMatchesInText,
  findFirstEntityOccurrencesInText,
  type CompiledEntityMatcher,
  type EntityMatchOptions,
  type EntityTextMatch
} from "../../../shared/entity-matcher";
import type { EntityDictionaryItem, ExpansionSyntaxOptions } from "../../../shared/types";

export { compileEntityMatcher, findEntityMatchesInText, findFirstEntityOccurrencesInText };
export type { CompiledEntityMatcher, EntityMatchOptions, EntityTextMatch };

export const refreshEntityHighlightsEffect = StateEffect.define<void>();

const ENTITY_DEBOUNCE_THRESHOLD = 4000;
const ENTITY_DEBOUNCE_MS = 200;

function computeDocumentFirstMatches(
  view: EditorView,
  entities: ReadonlyArray<EntityDictionaryItem>,
  compiledMatcher: CompiledEntityMatcher,
  expansionOptions?: ExpansionSyntaxOptions,
  selfRelPath?: string
): EntityTextMatch[] {
  if (compiledMatcher.size === 0) return [];
  return findFirstEntityOccurrencesInText(view.state.doc.toString(), entities, {
    compiledMatcher,
    expansionOptions,
    selfRelPath,
    skipFrontmatter: true
  });
}

export function mapFirstMatchesAcrossChanges(
  firstMatches: ReadonlyArray<EntityTextMatch>,
  changes: ChangeDesc
): { matches: EntityTextMatch[]; invalidated: boolean } {
  if (firstMatches.length === 0) return { matches: [], invalidated: false };
  const changedOldRanges: Array<{ fromA: number; toA: number }> = [];
  changes.iterChangedRanges((fromA, toA) => {
    changedOldRanges.push({ fromA, toA });
  });
  const nextLen = changes.newLength;
  const mapped: EntityTextMatch[] = [];
  let invalidated = false;

  for (const m of firstMatches) {
    let touched = false;
    for (const r of changedOldRanges) {
      if (r.fromA === r.toA) {
        if (r.fromA > m.from && r.fromA < m.to) {
          touched = true;
          break;
        }
      } else if (r.fromA < m.to && r.toA > m.from) {
        touched = true;
        break;
      }
    }
    if (touched) {
      invalidated = true;
      continue;
    }
    const from = changes.mapPos(m.from, 1);
    const to = changes.mapPos(m.to, -1);
    if (from < 0 || to > nextLen || from >= to || to - from !== m.to - m.from) {
      invalidated = true;
      continue;
    }
    mapped.push(from === m.from && to === m.to ? m : { ...m, from, to });
  }
  return { matches: mapped, invalidated };
}

function buildVisibleDecorations(
  view: EditorView,
  firstMatches: ReadonlyArray<EntityTextMatch>
): DecorationSet {
  if (firstMatches.length === 0) return Decoration.none;
  const visibleRanges = view.visibleRanges;
  if (visibleRanges.length === 0) return Decoration.none;
  const docLen = view.state.doc.length;

  const decorations: Range<Decoration>[] = [];
  let rangeIdx = 0;

  for (const m of firstMatches) {
    if (m.from < 0 || m.to > docLen || m.from >= m.to) continue;
    while (rangeIdx < visibleRanges.length && visibleRanges[rangeIdx].to <= m.from) {
      rangeIdx++;
    }
    if (rangeIdx >= visibleRanges.length) break;
    if (m.to <= visibleRanges[rangeIdx].from) continue;

    decorations.push(
      Decoration.mark({
        class: "ns-entity-hint",
        attributes: {
          "data-entity-relpath": m.entity.relPath,
          "data-entity-term": m.entity.term
        }
      }).range(m.from, m.to)
    );
  }

  return Decoration.set(decorations, true);
}

/**
 * CodeMirror extension that highlights the first occurrence of each entity
 * across any document (manuscript, character, setting, or outline) without
 * modifying the underlying Markdown text.
 */
export function entityHighlightExtension(opts: {
  enabled: boolean;
  isManuscript?: boolean;
  selfRelPath?: string;
  getSelfRelPath?: () => string | undefined;
  getEntities: () => ReadonlyArray<EntityDictionaryItem>;
  expansionOptions?: ExpansionSyntaxOptions;
}): Extension {
  if (!opts.enabled) return [];

  const resolveSelfRelPath = (): string | undefined =>
    opts.getSelfRelPath ? opts.getSelfRelPath() : opts.selfRelPath;

  return ViewPlugin.fromClass(
    class {
      lastEntitiesRef: ReadonlyArray<EntityDictionaryItem>;
      compiledMatcher: CompiledEntityMatcher;
      firstMatches: EntityTextMatch[];
      decorations: DecorationSet;
      private debounceTimer: ReturnType<typeof setTimeout> | null = null;
      private destroyed = false;

      constructor(view: EditorView) {
        const entities = opts.getEntities();
        this.lastEntitiesRef = entities;
        this.compiledMatcher = compileEntityMatcher(entities);
        this.firstMatches = computeDocumentFirstMatches(
          view,
          entities,
          this.compiledMatcher,
          opts.expansionOptions,
          resolveSelfRelPath()
        );
        this.decorations = buildVisibleDecorations(view, this.firstMatches);
      }

      update(update: ViewUpdate): void {
        const entities = opts.getEntities();
        const entitiesChanged = entities !== this.lastEntitiesRef;
        if (entitiesChanged) {
          this.lastEntitiesRef = entities;
          this.compiledMatcher = compileEntityMatcher(entities);
        }
        const forcedRefresh = update.transactions.some((tr) =>
          tr.effects.some((ef) => ef.is(refreshEntityHighlightsEffect))
        );

        if (entitiesChanged || forcedRefresh) {
          if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
          }
          this.firstMatches = computeDocumentFirstMatches(
            update.view,
            entities,
            this.compiledMatcher,
            opts.expansionOptions,
            resolveSelfRelPath()
          );
          this.decorations = buildVisibleDecorations(update.view, this.firstMatches);
        } else if (update.docChanged) {
          if (update.state.doc.length <= ENTITY_DEBOUNCE_THRESHOLD) {
            if (this.debounceTimer) {
              clearTimeout(this.debounceTimer);
              this.debounceTimer = null;
            }
            this.firstMatches = computeDocumentFirstMatches(
              update.view,
              entities,
              this.compiledMatcher,
              opts.expansionOptions,
              resolveSelfRelPath()
            );
            this.decorations = buildVisibleDecorations(update.view, this.firstMatches);
          } else {
            const mapped = mapFirstMatchesAcrossChanges(this.firstMatches, update.changes);
            this.firstMatches = mapped.matches;
            this.decorations =
              update.viewportChanged || mapped.invalidated
                ? buildVisibleDecorations(update.view, this.firstMatches)
                : this.decorations.map(update.changes);
            if (this.debounceTimer) clearTimeout(this.debounceTimer);
            this.debounceTimer = setTimeout(() => {
              this.debounceTimer = null;
              if (this.destroyed) return;
              update.view.dispatch({ effects: refreshEntityHighlightsEffect.of(undefined) });
            }, ENTITY_DEBOUNCE_MS);
          }
        } else if (update.viewportChanged) {
          this.decorations = buildVisibleDecorations(update.view, this.firstMatches);
        }
      }

      destroy(): void {
        this.destroyed = true;
        if (this.debounceTimer) {
          clearTimeout(this.debounceTimer);
          this.debounceTimer = null;
        }
      }
    },
    {
      decorations: (v) => v.decorations
    }
  );
}
