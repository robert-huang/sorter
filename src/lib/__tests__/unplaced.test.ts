import { describe, expect, it } from 'vitest';
import {
  getPair,
  getRanking,
  hideItem,
  hideItemUnranked,
  pickLeft,
  restoreProgress,
  snapshotProgress,
} from '../engine';
import {
  applyCompletedSortEdit,
  createConfirmationFromCompletedSort,
  seedSectionResort,
} from '../completedSortEditH';
import { seedAsDoneMerge } from '../queueMergeSort';
import { normalizeSortVersions, storedSortVersions } from '../sortVersionShape';
import {
  countSortVersionDiff,
  diffSortVersions,
  sameVersionContent,
  snapshotSortVersion,
  sortVersionChangeTooltip,
  summarizeSortVersionDiff,
} from '../sortVersions';
import {
  addAsUnplaced,
  hasRankableStartItems,
  moveToUnplaced,
  placeUnplaced,
  hideUnplaced,
  withStartUnplaced,
} from '../unplaced';
import { unplacedIdsOf } from '../unplacedShape';
import { loadDatedSaveFromFile, saveFileVersion } from '../storage';
import type { Item, SortState, SortVersion } from '../types';

const OPTS = { shuffleAtStart: false };

function item(id: string): Item {
  return { id, label: id.toUpperCase() };
}

function done(ids: string[]): SortState {
  return seedAsDoneMerge(ids.map(item));
}

describe('unplaced in versions', () => {
  const blob = (state: SortState) => ({ items: state.items, progress: snapshotProgress(state) });

  it('records unplaced ids and counts a move as unplaced, not removed', () => {
    const before = done(['a', 'b', 'c']);
    const after = moveToUnplaced(before, 'b', OPTS)!;
    const prev = snapshotSortVersion(blob(before), '2026-01-01T00:00:00.000Z')!;
    const next = snapshotSortVersion(blob(after), '2026-01-02T00:00:00.000Z')!;
    expect(next.rankedIds).toEqual(['a', 'c']);
    expect(next.unplacedIds).toEqual(['b']);
    expect(next.items.b).toBeDefined();
    expect(sameVersionContent(prev, next)).toBe(false);
    expect(countSortVersionDiff(prev, next)).toBe('1 candidate');
    expect(sortVersionChangeTooltip(prev, next)).toBe('B · moved to candidates (was #2)');
  });

  it('counts a placed candidate as placed and a dropped candidate as removed', () => {
    const v = (rankedIds: string[], unplacedIds: string[], createdAt: string): SortVersion => ({
      id: createdAt,
      createdAt,
      rankedIds,
      ...(unplacedIds.length ? { unplacedIds } : {}),
      items: Object.fromEntries([...rankedIds, ...unplacedIds].map((id) => [id, { label: id.toUpperCase() }])),
    });
    const prev = v(['a', 'b'], ['c', 'd'], '2026-01-01T00:00:00.000Z');
    const next = v(['a', 'c', 'b'], [], '2026-01-02T00:00:00.000Z');
    const diff = diffSortVersions(prev, next);
    expect(diff.added).toEqual([]);
    expect(diff.placed).toEqual(['c']);
    expect(diff.removed).toEqual([]);
    expect(diff.unplacedRemoved).toEqual(['d']);
    expect(countSortVersionDiff(prev, next)).toBe('1 removed · 1 placed');
    expect(summarizeSortVersionDiff(prev, next)).toBe('1 removed, 1 placed');
    expect(sortVersionChangeTooltip(prev, next)).toBe(
      'C · placed from candidates (#2)\nD · removed (was a candidate)',
    );
  });

  it('writes v5 only when there are candidates, and loads v5 files', async () => {
    const plain = done(['a', 'b']);
    const withCands = moveToUnplaced(plain, 'b', OPTS)!;
    const plainBlob = { ...blob(plain), undoRing: [] };
    const candBlob = { ...blob(withCands), undoRing: [] };
    expect(saveFileVersion(plainBlob)).toBe(4);
    expect(saveFileVersion(candBlob)).toBe(5);
    const v = snapshotSortVersion(blob(withCands), '2026-01-01T00:00:00.000Z')!;
    expect(saveFileVersion({ ...plainBlob, versions: [v] })).toBe(5);
    const text = JSON.stringify({ version: 5, createdAt: '2026-01-01T00:00:00.000Z', ...candBlob });
    const { blob: back } = await loadDatedSaveFromFile({ text: async () => text } as unknown as File);
    expect(unplacedIdsOf({ ...back.progress, items: back.items })).toEqual(['b']);
  });

  it('round-trips unplaced ids through storage, including an all-unplaced version', () => {
    const state = moveToUnplaced(done(['a']), 'a', OPTS)!;
    const version = snapshotSortVersion(blob(state), '2026-01-01T00:00:00.000Z')!;
    expect(version.rankedIds).toEqual([]);
    const { versions, versionItems } = storedSortVersions([version], {});
    const [back] = normalizeSortVersions(versions, versionItems, {})!;
    expect(back!.unplacedIds).toEqual(['a']);
    expect(sameVersionContent(back!, version)).toBe(true);
  });
});

describe('unplaced section', () => {
  it('moves a ranked item to unplaced without hiding it', () => {
    const next = moveToUnplaced(done(['a', 'b', 'c']), 'b', OPTS)!;
    expect(getRanking(next)).toEqual(['a', 'c']);
    expect(next.hidden).toEqual([]);
    expect(unplacedIdsOf(next)).toEqual(['b']);
    expect(next.items.b).toBeDefined();
    expect(next.done).toBe(true);
  });

  it('moves a hidden item to unplaced, whether it kept its rank or not', () => {
    for (const hide of [hideItem, hideItemUnranked]) {
      const hidden = hide(done(['a', 'b', 'c']), 'b', OPTS);
      expect(hidden.hidden).toEqual(['b']);
      const next = moveToUnplaced(hidden, 'b', OPTS)!;
      expect(next.hidden).toEqual([]);
      expect(getRanking(next)).toEqual(['a', 'c']);
      expect(unplacedIdsOf(next)).toEqual(['b']);
      expect(next.done).toBe(true);
    }
  });

  it('places an unplaced item through insert comparisons', () => {
    let state = placeUnplaced(moveToUnplaced(done(['a', 'b', 'c']), 'b', OPTS)!, 'b', OPTS)!;
    expect(unplacedIdsOf(state)).toEqual([]);
    expect(state.done).toBe(false);
    for (let i = 0; i < 10 && !state.done; i++) {
      expect(getPair(state)).not.toBeNull();
      state = pickLeft(state, OPTS);
    }
    expect(state.done).toBe(true);
    expect(getRanking(state).sort()).toEqual(['a', 'b', 'c']);
  });

  it('hides an unplaced item, keeping its entry', () => {
    const next = hideUnplaced(moveToUnplaced(done(['a', 'b']), 'a', OPTS)!, 'a')!;
    expect(unplacedIdsOf(next)).toEqual([]);
    expect(next.unplacedIds).toBeUndefined();
    expect(next.hidden).toEqual(['a']);
    expect(next.items.a).toBeDefined();
    expect(getRanking(next)).toEqual(['b']);
  });

  it('adds new items as unplaced and skips ranked or duplicate ids', () => {
    const next = addAsUnplaced(done(['a', 'b']), [item('a'), item('x'), item('x'), item('y')])!;
    expect(unplacedIdsOf(next)).toEqual(['x', 'y']);
    expect(getRanking(next)).toEqual(['a', 'b']);
    expect(addAsUnplaced(next, [item('x')])).toBeNull();
  });

  it('survives snapshot and undo', () => {
    const state = addAsUnplaced(done(['a', 'b']), [item('x')])!;
    const snap = snapshotProgress(state);
    expect(snap.unplacedIds).toEqual(['x']);
    const restored = restoreProgress(moveToUnplaced(state, 'a', OPTS)!, snap);
    expect(unplacedIdsOf(restored)).toEqual(['x']);
    expect(getRanking(restored)).toEqual(['a', 'b']);
  });

  it('ignores a listed id once it is ranked again', () => {
    const state = { ...done(['a', 'b']), unplacedIds: ['a'] } as SortState;
    expect(unplacedIdsOf(state)).toEqual([]);
  });

  it('starts an all-unplaced draft as a finished, empty ranking', () => {
    const args = { sublists: [], extras: [], unplaced: [item('a'), item('b')] };
    expect(hasRankableStartItems(args)).toBe(false);
    const state = withStartUnplaced(seedAsDoneMerge([]), args.unplaced);
    expect(state.done).toBe(true);
    expect(getRanking(state)).toEqual([]);
    expect(unplacedIdsOf(state)).toEqual(['a', 'b']);
  });

  it('places through the completed-sort edit path', () => {
    const state = addAsUnplaced(done(['a', 'b']), [item('x')])!;
    const { state: next, resumed } = applyCompletedSortEdit(
      state,
      { kind: 'placeUnplaced', id: 'x' },
      OPTS,
    );
    expect(resumed).toBe(true);
    expect(unplacedIdsOf(next)).toEqual([]);
  });

  it('carries unplaced through a section resort and a confirmation copy', () => {
    const state = addAsUnplaced(done(['a', 'b', 'c', 'd']), [item('x')])!;
    const resort = seedSectionResort(state, 1, 3, 'merge', OPTS);
    expect(resort && unplacedIdsOf(resort)).toEqual(['x']);
    const copy = createConfirmationFromCompletedSort(state)!;
    expect(unplacedIdsOf(copy)).toEqual(['x']);
    expect(copy.items.x).toEqual(item('x'));
  });
});
