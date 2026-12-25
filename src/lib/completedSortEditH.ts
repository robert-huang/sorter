import {
  addItem as engineAddItem,
  addItems as engineAddItems,
  appendPreRanked as engineAppendPreRanked,
  finalizeCompletedState,
  getRanking,
  type EngineOptions,
} from './engine';
import { seedConfirmation } from './confirmationSort';
import { gapCard, gapFields, gapIndex, openTierGaps } from './tiers';
import {
  resetBranchedComparisonProgress as resetInsertionBranchedComparisonProgress,
} from './insertionSort';
import {
  initSort,
  seedFromSublists,
  resetBranchedComparisonProgress as resetMergeBranchedComparisonProgress,
} from './queueMergeSort';
import { itemAtVersion } from './sortVersionShape';
import { placeUnplaced } from './unplaced';
import { unplacedField, unplacedIdsOf } from './unplacedShape';
import type {
  ConfirmationState,
  Item,
  ItemId,
  SortState,
  SortVersion,
} from './types';

/** What the user is trying to do to a completed (`done`) sort. */
export type CompletedSortEditAction =
  | { kind: 'appendPreRanked'; items: Item[] }
  | { kind: 'addOne'; item: Item }
  | { kind: 'addMany'; items: Item[] }
  | { kind: 'slotImports'; batches: SlotResultsImportBatch[] }
  | { kind: 'placeUnplaced'; id: ItemId };

/** One slot's items plus how they should land in the sort. */
export type SlotResultsImportBatch = {
  items: Item[];
  asPreRanked: boolean;
};

export function completedSortEditItemCount(action: CompletedSortEditAction): number {
  switch (action.kind) {
    case 'addOne':
    case 'placeUnplaced':
      return 1;
    case 'slotImports':
      return action.batches.reduce((sum, b) => sum + b.items.length, 0);
    default:
      return action.items.length;
  }
}

/**
 * Makes a finished sort's visible ranking match `version`. Items the version lacks are
 * hidden (kept at the bottom so they can be reinserted); its items get back the names
 * and images they had then, and ones missing from the sort are recreated from the
 * version. Same state back when the sort isn't finished.
 */
export function restoreSortFromVersion(state: SortState, version: SortVersion): SortState {
  const done = finalizeCompletedState(state);
  if (!done.done || done.engine !== 'merge') return state;
  const unplaced = version.unplacedIds ?? [];
  const keep = new Set([...version.rankedIds, ...unplaced]);
  const extras = done.queue.flat().filter((id) => !keep.has(id));
  const items = { ...done.items };
  for (const id of [...version.rankedIds, ...unplaced]) {
    items[id] = itemAtVersion(items[id], id, version.items[id]!);
  }
  const hidden = [...new Set([...done.hidden, ...extras])].filter((id) => !keep.has(id));
  const { unplacedIds: _current, ...rest } = done;
  return {
    ...rest,
    tiers: version.tiers,
    queue: [[...version.rankedIds, ...extras]],
    hidden,
    ...unplacedField(unplaced),
    items,
  };
}

/** Deep-clone sort state for minting a new slot without touching the original. */
export function cloneSortState(state: SortState): SortState {
  return JSON.parse(JSON.stringify(state)) as SortState;
}

/** Seed a confirmation engine from a completed slot's visible final ranking. */
export function createConfirmationFromCompletedSort(
  state: SortState,
): ConfirmationState | null {
  if (!state.done) return null;
  const items = getRanking(state)
    .map((id) => state.items[id])
    .filter((item): item is Item => !!item);
  if (items.length === 0) return null;
  const seeded = seedConfirmation(items, state.tiers);
  const unplaced = unplacedIdsOf(state);
  if (unplaced.length === 0) return seeded;
  const unplacedItems = Object.fromEntries(unplaced.map((id) => [id, state.items[id]!]));
  return { ...seeded, unplacedIds: unplaced, items: { ...seeded.items, ...unplacedItems } };
}

export type SectionResortMethod = 'merge' | 'confirm';

/**
 * Starts re-sorting visible ranks `startIndex..endIndex` (0-based, inclusive)
 * of a finished sort in place. Merge always shuffles; confirm walks the range
 * in its current order. The rest of the ranking is frozen in `section` and
 * spliced back by `finalizeCompletedState` when the range finishes.
 *
 * Example: ranking A B C D E, range 1..3 → engine sorts B C D, frozen
 * before = [A], after = [E].
 *
 * Returns null unless the sort is finished and the range covers 2+ visible items.
 */
export function seedSectionResort(
  state: SortState,
  startIndex: number,
  endIndex: number,
  method: SectionResortMethod,
  options: EngineOptions,
): SortState | null {
  const done = finalizeCompletedState(state);
  if (!done.done || done.engine !== 'merge' || done.section) return null;
  const visible = getRanking(done);
  if (startIndex < 0 || endIndex >= visible.length || endIndex - startIndex < 1) {
    return null;
  }
  const expanded = openTierGaps(done);
  const order = expanded.queue[0] ?? [];
  const first = order.indexOf(visible[startIndex]!);
  const last = order.indexOf(visible[endIndex]!);
  const hidden = new Set(done.hidden);
  const inside = order.slice(first, last + 1);
  const sectionItems = inside
    .filter((id) => !hidden.has(id))
    .map((id) => done.items[id] ?? gapCard(expanded, id))
    .filter((item): item is Item => !!item);

  // Only boundaries strictly between selected titles take part. Keep them
  // together as one ordered run so a merge can't reverse two dividers.
  const gaps = sectionItems.filter(item => gapIndex(expanded, item.id));
  const inner: SortState = method === 'confirm'
    ? seedConfirmation(sectionItems)
    : gaps.length
      ? seedFromSublists({
          sublists: [gaps],
          extras: sectionItems.filter(item => !gapIndex(expanded, item.id)),
        }, { ...options, shuffleAtStart: true })
      : initSort(sectionItems, { ...options, shuffleAtStart: true });
  return {
    ...inner,
    ...gapFields(expanded),
    hidden: done.hidden.slice(),
    ...unplacedField(done.unplacedIds),
    items: done.items,
    section: {
      before: order.slice(0, first),
      after: order.slice(last + 1),
      tailPlaceholders: inside.filter((id) => hidden.has(id)),
      originalOrder: (done.queue[0] ?? []).slice(),
      originalHidden: done.hidden.slice(),
      originalToBeInserted: done.toBeInserted.slice(),
      priorComparisons: done.comparisons,
      priorTotalComparisonsEverNeeded: done.totalComparisonsEverNeeded,
      startRank: startIndex + 1,
      endRank: endIndex + 1,
    },
  } as SortState;
}

/** Suffixes we recognize when branching again from an already-derived slot. */
const DERIVED_SLOT_SUFFIXES = [
  ' (new)',
  ' (continued)',
  ' (redo)',
  ' (confirm)',
] as const;

/**
 * - `branch` — add items / continue a completed ranking in a new slot
 * - `redo`   — Start over: fresh merge from the same item set
 * - `confirm` — verify a completed ranking from top to bottom
 */
export type DerivedSlotNameKind = 'branch' | 'redo' | 'confirm';

const DERIVED_SLOT_SUFFIX: Record<DerivedSlotNameKind, string> = {
  branch: ' (new)',
  redo: ' (redo)',
  confirm: ' (confirm)',
};

/**
 * Name for a slot minted from an existing one. Strips a prior derived suffix
 * so "My list (new)" + branch → "My list (new)", not "My list (new) (new)".
 */
export function derivedSlotName(
  baseName: string,
  kind: DerivedSlotNameKind,
): string {
  let stem = baseName.trim();
  for (const existing of DERIVED_SLOT_SUFFIXES) {
    if (stem.endsWith(existing)) {
      stem = stem.slice(0, -existing.length);
      break;
    }
  }
  const suffix = DERIVED_SLOT_SUFFIX[kind];
  const max = 120;
  if (stem.length + suffix.length <= max) {
    return `${stem}${suffix}`;
  }
  return `${stem.slice(0, max - suffix.length)}${suffix}`;
}

/** @deprecated Use derivedSlotName(base, 'branch') */
export function continuedSlotName(baseName: string): string {
  return derivedSlotName(baseName, 'branch');
}

export interface ApplyCompletedSortEditResult {
  state: SortState;
  skipped: ItemId[];
  restored: ItemId[];
  /** True when the sort was done before and is in-progress after the edit. */
  resumed: boolean;
}

/**
 * Apply one or more slot-import batches to in-progress state. Pre-ranked
 * batches use merge sublist append; flat batches use engine addItems.
 */
export function applySlotImportBatches(
  base: SortState,
  batches: SlotResultsImportBatch[],
  options: EngineOptions,
): { state: SortState; skipped: ItemId[]; restored: ItemId[] } {
  let cur = finalizeCompletedState(base);
  const skipped: ItemId[] = [];
  const restored: ItemId[] = [];
  for (const batch of batches) {
    if (batch.items.length === 0) continue;
    if (batch.asPreRanked && cur.engine === 'merge') {
      const result = engineAppendPreRanked(cur, batch.items, options);
      cur = result.state;
      skipped.push(...result.skipped);
      restored.push(...result.restored);
    } else {
      const result = engineAddItems(cur, batch.items, options);
      cur = result.state;
      skipped.push(...result.skipped);
      restored.push(...result.restored);
    }
  }
  return { state: cur, skipped, restored };
}

/**
 * Apply an edit to a sort snapshot. Caller owns undo / slot minting.
 */
export function applyCompletedSortEdit(
  base: SortState,
  action: CompletedSortEditAction,
  options: EngineOptions,
): ApplyCompletedSortEditResult {
  const normalized = finalizeCompletedState(base);
  const wasDone = normalized.done;
  let skipped: ItemId[] = [];
  let restored: ItemId[] = [];
  let next: SortState = normalized;

  switch (action.kind) {
    case 'appendPreRanked': {
      if (normalized.engine !== 'merge') {
        return { state: normalized, skipped: [], restored: [], resumed: false };
      }
      const result = engineAppendPreRanked(normalized, action.items, options);
      next = result.state;
      skipped = result.skipped;
      restored = result.restored;
      break;
    }
    case 'addOne': {
      const wasHidden = normalized.hidden.includes(action.item.id);
      const added = engineAddItem(normalized, action.item, options);
      if (added === null) {
        return {
          state: normalized,
          skipped: [action.item.id],
          restored: [],
          resumed: false,
        };
      }
      next = added;
      if (wasHidden) restored = [action.item.id];
      break;
    }
    case 'addMany': {
      const result = engineAddItems(normalized, action.items, options);
      next = result.state;
      skipped = result.skipped;
      restored = result.restored;
      break;
    }
    case 'slotImports': {
      const result = applySlotImportBatches(normalized, action.batches, options);
      next = result.state;
      skipped = result.skipped;
      restored = result.restored;
      break;
    }
    case 'placeUnplaced': {
      next = placeUnplaced(normalized, action.id, options) ?? normalized;
      break;
    }
  }

  const resumed = wasDone && !next.done;
  return { state: next, skipped, restored, resumed };
}

/**
 * Reset comparison counter / budget for a slot minted from a completed sort.
 * In-place edits on the same slot must not call this.
 */
export function resetBranchedSlotComparisonProgress(
  state: SortState,
  options: EngineOptions,
): SortState {
  if (state.engine === 'merge') {
    return resetMergeBranchedComparisonProgress(state, options);
  }
  if (state.engine === 'insertion') {
    return resetInsertionBranchedComparisonProgress(state);
  }
  return state;
}
