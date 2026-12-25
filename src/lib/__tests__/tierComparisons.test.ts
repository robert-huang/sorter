import { describe, expect, it } from 'vitest';
import { createConfirmationFromCompletedSort, seedSectionResort } from '../completedSortEditH';
import { seedConfirmation } from '../confirmationSort';
import {
  addItem, cancelSectionResort, getPair, getRanking, hideItem, normalizeLoadedState,
  pickLeft, pickRight, restoreProgress, returnToPending, snapshotProgress,
} from '../engine';
import { seedAsDoneMerge } from '../queueMergeSort';
import { activeSortItemCount } from '../sortPopulation';
import { buildSaveFile, parseSaveFile } from '../storage';
import type { SortState } from '../types';

const items = 'abcdef'.split('').map(id => ({ id, label: id }));
const tiers = ['10', '9.5', '9'].map(label => ({ id: label, label, count: 2 }));
const original = { ...seedAsDoneMerge(items), tiers };

function reload(state: SortState) {
  const file = buildSaveFile({ items: state.items, progress: snapshotProgress(state), undoRing: [] });
  expect(file.version).toBe(7);
  const blob = parseSaveFile(JSON.parse(JSON.stringify(file)));
  return normalizeLoadedState({ ...blob.progress, items: blob.items });
}

// Resolve comparisons according to a known order, including the two boundaries.
function finish(state: SortState, order: string[]) {
  const size = order.length - 2;
  for (let n = 0; !state.done && n < 100; n++) {
    expect(activeSortItemCount(state)).toBe(size);
    const { leftId, rightId } = getPair(state)!;
    expect(order).toContain(leftId);
    expect(order).toContain(rightId);
    expect([leftId, rightId].every(id => state.tierGaps?.includes(id))).toBe(false);
    const reversed = state.engine === 'confirmation' && state.phase === 'insert';
    const before = snapshotProgress(state);
    state = (order.indexOf(leftId) < order.indexOf(rightId)) !== reversed
      ? pickLeft(state) : pickRight(state);
    if (state.done) {
      const undo = restoreProgress(state, before);
      expect(getPair(undo)).toEqual({ leftId, rightId });
      expect(buildSaveFile({ items: state.items, progress: snapshotProgress(state), undoRing: [before] }).version).toBe(7);
    }
  }
  expect(state.done).toBe(true);
  expect(state.tierGaps).toBeUndefined();
  expect(getRanking(state)).toEqual(order.filter(id => !id.startsWith('tier-gap:')));
  expect(Object.keys(state.items)).not.toContain('tier-gap:9');
  return state.tiers?.map(t => t.count);
}

describe('live tier boundaries', () => {
  it('confirms both imported and completed rankings, including moving a divider above a title', () => {
    for (const state of [seedConfirmation(items, tiers), createConfirmationFromCompletedSort(original)!]) {
      const [x, y] = state.tierGaps!;
      expect(finish(reload(state), ['a', x, 'b', 'c', 'd', 'e', y, 'f'])).toEqual([1, 4, 1]);
    }
  });

  it.each(['confirm', 'merge'] as const)('re-sorts just the internal gap using %s', method => {
    const state = reload(seedSectionResort(original, 2, 4, method, {})!);
    const [x, y] = state.tierGaps!;
    expect(state.section?.before).toEqual(['a', 'b', x]);
    expect(cancelSectionResort(state)).toMatchObject({ queue: [items.map(i => i.id)], tiers });
    expect(finish(state, ['a', 'b', x, 'd', y, 'e', 'c', 'f'])).toEqual([2, 1, 3]);
  });

  it('lets the same insertion rank land on either side of the boundary', () => {
    const state = reload(addItem(original, { id: 'g', label: 'g' })!);
    const [x, y] = state.tierGaps!;
    expect(finish(state, ['a', 'b', 'g', x, 'c', 'd', y, 'e', 'f'])).toEqual([3, 2, 2]);
    expect(finish(state, ['a', 'b', x, 'g', 'c', 'd', y, 'e', 'f'])).toEqual([2, 3, 2]);
  });

  it('re-inserts across tiers without ranking or hiding the divider itself', () => {
    const state = reload(returnToPending(original, 'b'));
    const [x, y] = state.tierGaps!;
    expect(hideItem(state, x)).toBe(state);
    expect(finish(state, ['a', x, 'c', 'd', y, 'b', 'e', 'f'])).toEqual([1, 2, 3]);
  });

  it('skips adjacent boundaries and keeps empty tiers in order', () => {
    const state = seedConfirmation(items, tiers.map((t, i) => ({ ...t, count: i === 2 ? 6 : 0 })));
    const [x, y] = state.tierGaps!;
    expect(finish(state, [x, y, 'a', 'b', 'c', 'd', 'e', 'f'])).toEqual([0, 0, 6]);
  });
});
