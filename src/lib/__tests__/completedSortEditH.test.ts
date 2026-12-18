import { describe, expect, it } from 'vitest';
import {
  applyCompletedSortEdit,
  type CompletedSortEditAction,
  applySlotImportBatches,
  cloneSortState,
  createConfirmationFromCompletedSort,
  derivedSlotName,
  resetBranchedSlotComparisonProgress,
  restoreSortFromVersion,
} from '../completedSortEditH';
import {
  comparisonsRemaining,
  finalizeCompletedState,
  getCompareProgress,
  getRanking,
  restoreProgress,
  snapshotProgress,
} from '../engine';
import { getPair, initSort as mergeInitSort, pickLeft, pickRight, seedAsDoneMerge } from '../queueMergeSort';
import { seedAsSorted } from '../insertionSort';
import type { Item, MergeState, SortVersion } from '../types';

const A: Item = { id: 'a', label: 'A' };
const B: Item = { id: 'b', label: 'B' };
const C: Item = { id: 'c', label: 'C' };
const X: Item = { id: 'x', label: 'X' };
const Y: Item = { id: 'y', label: 'Y' };

function completeMerge(items: Item[]): MergeState {
  const rank = new Map(items.map((it, i) => [it.id, i]));
  let s = mergeInitSort(items, { shuffleAtStart: false });
  let safety = 1000;
  while (!s.done && safety-- > 0) {
    const pair = getPair(s);
    if (!pair) break;
    const leftRank = rank.get(pair.leftId) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = rank.get(pair.rightId) ?? Number.MAX_SAFE_INTEGER;
    s = leftRank <= rightRank ? pickLeft(s) : pickRight(s);
  }
  return s;
}

describe('derivedSlotName', () => {
  it('appends (new) for branch', () => {
    expect(derivedSlotName('Favourites — 2026-05-30', 'branch')).toBe(
      'Favourites — 2026-05-30 (new)',
    );
  });

  it('appends (redo) for start over', () => {
    expect(derivedSlotName('Favourites — 2026-05-30', 'redo')).toBe(
      'Favourites — 2026-05-30 (redo)',
    );
  });

  it('appends (confirm) for confirm sort', () => {
    expect(derivedSlotName('Favourites — 2026-05-30', 'confirm')).toBe(
      'Favourites — 2026-05-30 (confirm)',
    );
  });

  it('replaces a prior derived suffix instead of stacking', () => {
    expect(derivedSlotName('Favourites (continued)', 'branch')).toBe(
      'Favourites (new)',
    );
    expect(derivedSlotName('Favourites (new)', 'redo')).toBe('Favourites (redo)');
  });

  it('truncates long stems to fit the 120-char cap', () => {
    const stem = 'x'.repeat(120);
    const out = derivedSlotName(stem, 'branch');
    expect(out.length).toBe(120);
    expect(out.endsWith(' (new)')).toBe(true);
  });
});

describe('createConfirmationFromCompletedSort', () => {
  it('preserves visible ranking order and excludes hidden items', () => {
    const completed = seedAsDoneMerge([A, B, C]);
    completed.hidden = ['b'];

    const confirmation = createConfirmationFromCompletedSort(completed);

    expect(confirmation?.engine).toBe('confirmation');
    expect(confirmation?.confirmed).toEqual(['a']);
    expect(confirmation?.candidate).toBe('c');
    expect(confirmation?.queue).toEqual([]);
    expect(confirmation?.items.b).toBeUndefined();
    expect(completed.hidden).toEqual(['b']);
  });

  it('rejects an unfinished sort', () => {
    expect(createConfirmationFromCompletedSort(mergeInitSort([A, B]))).toBeNull();
  });
});

describe('resetBranchedSlotComparisonProgress', () => {
  it('resets comparison counter after appendPreRanked on a branched merge slot', () => {
    const done = completeMerge([A, B, C]);
    expect(done.done).toBe(true);
    expect(done.comparisons).toBeGreaterThan(0);

    const cloned = cloneSortState(done);
    const { state: edited, resumed } = applyCompletedSortEdit(
      cloned,
      { kind: 'appendPreRanked', items: [X, Y] },
      { shuffleAtStart: false },
    );
    expect(resumed).toBe(true);
    expect(edited.comparisons).toBe(done.comparisons);

    const branched = resetBranchedSlotComparisonProgress(edited, {
      shuffleAtStart: false,
    });
    expect(branched.comparisons).toBe(0);
    expect(branched.totalComparisonsEverNeeded).toBeGreaterThan(0);
  });
});

describe('applyCompletedSortEdit', () => {
  const additions: CompletedSortEditAction[] = [
    { kind: 'addOne', item: X },
    { kind: 'addMany', items: [X, Y] },
    { kind: 'appendPreRanked', items: [X, Y] },
    { kind: 'slotImports', batches: [
      { items: [X], asPreRanked: true },
      { items: [Y], asPreRanked: false },
    ] },
    { kind: 'placeUnplaced', id: X.id },
  ];
  it.each(additions)('starts $kind at zero while preserving lifetime comparisons', (action) => {
    const done = completeMerge(Array.from({ length: 32 }, (_, i) => ({ id: String(i), label: String(i) })));
    if (action.kind === 'placeUnplaced') {
      done.items[X.id] = X;
      done.unplacedIds = [X.id];
    }
    const before = snapshotProgress(done);
    const { state, resumed } = applyCompletedSortEdit(done, action, {});
    expect(resumed).toBe(true);
    const budget = comparisonsRemaining(state);
    expect(budget).toBeGreaterThan(1);
    expect(budget).toBeLessThan(before.totalComparisonsEverNeeded);
    expect(getCompareProgress(state)).toEqual({ completed: 0, total: budget, pct: 0 });
    expect(state.comparisons).toBe(before.comparisons);
    if (state.engine !== 'merge') throw new Error('Expected a resumed merge');
    const first = pickLeft(state);
    expect(first.comparisons).toBe(before.comparisons + 1);
    expect(getCompareProgress(first).pct).toBeGreaterThan(0);
    expect(getCompareProgress(restoreProgress(first, snapshotProgress(first)))).toEqual(getCompareProgress(first));
    expect(getCompareProgress(restoreProgress(first, before))).toEqual(getCompareProgress(done));
  });

  it('keeps comparison counter when editing the same merge slot in place', () => {
    const done = completeMerge([A, B, C]);
    const priorComparisons = done.comparisons;
    const { state: edited, resumed } = applyCompletedSortEdit(
      done,
      { kind: 'appendPreRanked', items: [X, Y] },
      { shuffleAtStart: false },
    );
    expect(resumed).toBe(true);
    expect(edited.comparisons).toBe(priorComparisons);
  });

  it('reports duplicate id on addOne for a legacy completed insertion sort', () => {
    const raw = seedAsSorted([A, B]);
    expect(raw.done).toBe(true);
    const { state, skipped, resumed } = applyCompletedSortEdit(
      raw,
      { kind: 'addOne', item: A },
      {},
    );
    expect(state.engine).toBe('merge');
    expect(skipped).toEqual(['a']);
    expect(resumed).toBe(false);
  });
});

/** Simulates App.tsx `pushUndo(state)` + edit + single `doUndo`. */
describe('completed sort edit undo (single frame)', () => {
  it('one undo restores merge-done after addMany resumes sorting', () => {
    const done = seedAsDoneMerge([A, B, C]);
    const undoSnap = snapshotProgress(done);
    const { state: edited, resumed } = applyCompletedSortEdit(
      done,
      { kind: 'addMany', items: [X, Y] },
      { shuffleAtStart: false },
    );
    expect(resumed).toBe(true);
    expect(edited.done).toBe(false);
    expect(edited.engine).toBe('merge');

    const restored = restoreProgress(edited, undoSnap);
    expect(restored.done).toBe(true);
    expect(restored.engine).toBe('merge');
    if (restored.engine === 'merge') {
      expect(restored.queue).toEqual([['a', 'b', 'c']]);
    }
  });

  it('one undo restores merge-done after appendPreRanked', () => {
    const done = seedAsDoneMerge([A, B]);
    const undoSnap = snapshotProgress(done);
    const { state: edited, resumed } = applyCompletedSortEdit(
      done,
      { kind: 'appendPreRanked', items: [X, Y] },
      { shuffleAtStart: false },
    );
    expect(resumed).toBe(true);
    const restored = restoreProgress(edited, undoSnap);
    expect(restored.done).toBe(true);
    expect(restored.engine).toBe('merge');
  });

  it('legacy insertion-done input normalizes without needing a second undo frame', () => {
    const legacyDone = seedAsSorted([A, B, C]);
    const undoSnap = snapshotProgress(finalizeCompletedState(legacyDone));
    const { state: edited, resumed } = applyCompletedSortEdit(
      legacyDone,
      { kind: 'addOne', item: X },
      { shuffleAtStart: false },
    );
    expect(resumed).toBe(true);
    expect(edited.engine).toBe('merge');

    const restored = restoreProgress(edited, undoSnap);
    expect(restored.done).toBe(true);
    expect(restored.engine).toBe('merge');
  });
});

describe('applySlotImportBatches', () => {
  it('appends multiple pre-ranked sublists in one pass', () => {
    const done = completeMerge([A, B]);
    const batchA = [C];
    const batchB = [X, Y];
    const { state, skipped } = applySlotImportBatches(
      done,
      [
        { items: batchA, asPreRanked: true },
        { items: batchB, asPreRanked: true },
      ],
      { shuffleAtStart: false },
    );
    expect(skipped).toEqual([]);
    expect(state.done).toBe(false);
    expect(state.engine).toBe('merge');
    expect(state.items).toMatchObject({
      a: A,
      b: B,
      c: C,
      x: X,
      y: Y,
    });
  });
});

describe('restoreSortFromVersion', () => {
  it('ranks by the version, hiding extras and recreating missing items', () => {
    const state = seedAsDoneMerge([A, B, X]);
    const version: SortVersion = {
      id: 'v1',
      createdAt: '2026-01-01T00:00:00.000Z',
      rankedIds: ['b', 'y', 'a'],
      items: { a: { label: 'A' }, b: { label: 'B' }, y: { label: 'Y' } },
    };
    const restored = restoreSortFromVersion(state, version) as MergeState;
    expect(restored.done).toBe(true);
    expect(restored.queue).toEqual([['b', 'y', 'a', 'x']]);
    expect(restored.hidden).toEqual(['x']);
    expect(restored.items.y).toEqual({ id: 'y', label: 'Y' });
    expect(getRanking(restored).filter((id) => !restored.hidden.includes(id))).toEqual([
      'b',
      'y',
      'a',
    ]);
  });

  it('unhides version items and leaves unfinished sorts alone', () => {
    const state = { ...seedAsDoneMerge([A, B]), hidden: ['b'] };
    const version: SortVersion = {
      id: 'v1',
      createdAt: '2026-01-01T00:00:00.000Z',
      rankedIds: ['b', 'a'],
      items: { a: { label: 'A' }, b: { label: 'B' } },
    };
    expect((restoreSortFromVersion(state, version) as MergeState).hidden).toEqual([]);
    const unfinished = mergeInitSort([A, B], { shuffleAtStart: false });
    expect(restoreSortFromVersion(unfinished, version)).toBe(unfinished);
  });
});
