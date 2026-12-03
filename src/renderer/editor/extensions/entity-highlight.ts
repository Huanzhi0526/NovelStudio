import type { Extension, Range } from "@codemirror/state";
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

function buildVisibleDecorations(
  view: EditorView,
  firstMatches: ReadonlyArray<EntityTextMatch>
): DecorationSet {
  if (firstMatches.length === 0) return Decoration.none;
  const visibleRanges = view.visibleRanges;
  if (visibleRanges.length === 0) return Decoration.none;

  const decorations: Range<Decoration>[] = [];
  let rangeIdx = 0;

  for (const m of firstMatches) {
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
        if (update.docChanged || entitiesChanged) {
          this.firstMatches = computeDocumentFirstMatches(
            update.view,
            entities,
            this.compiledMatcher,
            opts.expansionOptions,
            resolveSelfRelPath()
          );
          this.decorations = buildVisibleDecorations(update.view, this.firstMatches);
        } else if (update.viewportChanged) {
          this.decorations = buildVisibleDecorations(update.view, this.firstMatches);
        }
      }
    },
    {
      decorations: (v) => v.decorations
    }
  );
}
