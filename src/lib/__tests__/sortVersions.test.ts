import { describe, expect, it } from 'vitest';
import { seedAsSorted } from '../insertionSort';
import { versionImportsForSlot, type SlotImportEntry } from '../slotResultsImport';
import {
  appendVersionIfChanged,
  diffSortVersions,
  formatSortVersionDate,
  mergeImportedVersions,
  nameLatestVersionIfUnnamed,
  normalizeSortVersions,
  renameSortVersion,
  countSortVersionDiff,
  shouldAutoRecordVersion,
  snapshotSortVersion,
  sortVersionChangeTooltip,
  summarizeSortVersionDiff,
  undoCompletionVersion,
  upsertLiveVersion,
  versionsFromImportSource,
} from '../sortVersions';
import { sortVersionItem } from '../sortVersionShape';
import type { AutosaveBlob } from '../storage';
import type { Item, SortVersion } from '../types';

const A: Item = { id: 'AAAAAAAAAAAAAA', label: 'Alpha', url: 'https://a.example' };
const B: Item = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };
const C: Item = { id: 'QQQQQQQQQQQQQg', label: 'Gamma', imageUrl: 'https://c.example/c.png' };
const D: Item = { id: 'wwwwwwwwwwwwww', label: 'Delta' };

function doneBlob(order: Item[]): AutosaveBlob {
  const state = seedAsSorted(order);
  return { items: state.items, progress: state, undoRing: [] };
}

function inProgressBlob(order: Item[]): AutosaveBlob {
  const blob = doneBlob(order);
  return { ...blob, progress: { ...blob.progress, done: false } };
}

function version(order: Item[], createdAt: string, id = createdAt): SortVersion {
  return {
    id,
    createdAt,
    rankedIds: order.map((it) => it.id),
    items: Object.fromEntries(order.map((it) => [it.id, sortVersionItem(it)])),
  };
}

const T1 = '2026-10-01T10:00:00.000Z';
const T2 = '2026-10-10T10:00:00.000Z';
const T3 = '2026-10-20T10:00:00.000Z';

describe('undoCompletionVersion', () => {
  const prior = version([A], T1);
  const finish = version([A, B], T2);
  const manual = version([B, A], T3);

  it('keeps a later manual save and does not reopen an older live version beneath it', () => {
    expect(undoCompletionVersion([prior, finish, manual], {
      addedId: finish.id, frozenLiveId: prior.id,
    })).toEqual([prior, manual]);
  });

  it('does not guess which version to delete for old saves or replaced history', () => {
    const versions = [prior, manual];
    expect(undoCompletionVersion(versions, undefined)).toBe(versions);
    expect(undoCompletionVersion(versions, { addedId: finish.id })).toBe(versions);
  });
});

describe('renameSortVersion', () => {
  const versions = [version([A, B], T1), { ...version([B, A], T2), name: 'Old' }];

  it('sets a trimmed name on the matching version only', () => {
    const next = renameSortVersion(versions, T1, '  Winter  ');
    expect(next.map((v) => v.name)).toEqual(['Winter', 'Old']);
    expect(next[1]).toBe(versions[1]);
  });

  it('clears the name when blank', () => {
    const next = renameSortVersion(versions, T2, '   ');
    expect('name' in next[1]!).toBe(false);
  });

  it('returns the same array when nothing changes', () => {
    expect(renameSortVersion(versions, T2, ' Old ')).toBe(versions);
    expect(renameSortVersion(versions, T1, '')).toBe(versions);
    expect(renameSortVersion(versions, 'missing', 'x')).toBe(versions);
  });
});

describe('appendVersionIfChanged', () => {
  it('records the first finished ranking with copied display fields', () => {
    const next = appendVersionIfChanged([], doneBlob([A, B, C]), new Date(T1));
    expect(next).toHaveLength(1);
    expect(next[0]!.createdAt).toBe(T1);
    expect(next[0]!.rankedIds).toEqual([A.id, B.id, C.id]);
    expect(next[0]!.items[A.id]).toEqual({ label: 'Alpha', url: 'https://a.example' });
    expect(next[0]!.items[C.id]).toEqual({ label: 'Gamma', imageUrl: 'https://c.example/c.png' });
  });

  it('returns the same array when the ranking is unchanged or the sort is not done', () => {
    const first = appendVersionIfChanged([], doneBlob([A, B]), new Date(T1));
    expect(appendVersionIfChanged(first, doneBlob([A, B]), new Date(T2))).toBe(first);
    expect(appendVersionIfChanged(first, inProgressBlob([B, A]), new Date(T2))).toBe(first);
  });

  it('records a reopened sort only when it finishes in a different order', () => {
    // Finish, reopen (not done), finish again unchanged, then finish with a new order.
    let versions = appendVersionIfChanged([], doneBlob([A, B]), new Date(T1));
    versions = appendVersionIfChanged(versions, inProgressBlob([A, B, C]), new Date(T2));
    versions = appendVersionIfChanged(versions, doneBlob([A, B]), new Date(T2));
    expect(versions).toHaveLength(1);
    versions = appendVersionIfChanged(versions, doneBlob([A, C, B]), new Date(T3));
    expect(versions.map((v) => v.rankedIds)).toEqual([
      [A.id, B.id],
      [A.id, C.id, B.id],
    ]);
  });

  it('ignores a finished sort with nothing ranked', () => {
    expect(appendVersionIfChanged([], doneBlob([]), new Date(T1))).toEqual([]);
  });

  it('freezes a live newest version and appends the new ranking after it', () => {
    const live = { ...version([B, A], T2, 'live'), live: true as const };
    const next = appendVersionIfChanged([version([A, B], T1), live], doneBlob([C, B, A]), new Date(T3));
    expect(next.map((v) => [v.rankedIds, v.live])).toEqual([
      [[A.id, B.id], undefined],
      [[B.id, A.id], undefined],
      [[C.id, B.id, A.id], undefined],
    ]);
  });

  it('freezes a live version that already matches instead of duplicating it', () => {
    const live = { ...version([B, A], T2, 'live'), live: true as const };
    const next = appendVersionIfChanged([live], doneBlob([B, A]), new Date(T3));
    expect(next).toHaveLength(1);
    expect(next[0]!.live).toBeUndefined();
    expect(next[0]!.createdAt).toBe(T2);
  });
});

describe('upsertLiveVersion', () => {
  it('starts a live version after a frozen one when the ranking moved', () => {
    const frozen = [version([A, B], T1)];
    const next = upsertLiveVersion(frozen, doneBlob([B, A]), new Date(T2));
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ rankedIds: [B.id, A.id], createdAt: T2, live: true });
  });

  it('updates the live version in place, keeping its id', () => {
    const live = { ...version([B, A], T2, 'live'), live: true as const };
    const next = upsertLiveVersion([version([A, B], T1), live], doneBlob([C, A, B]), new Date(T3));
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ id: 'live', rankedIds: [C.id, A.id, B.id], createdAt: T3, live: true });
  });

  it('keeps the live version name when its ranking updates in place', () => {
    const live = { ...version([B, A], T2, 'live'), live: true as const, name: 'Winter' };
    const next = upsertLiveVersion([live], doneBlob([C, A, B]), new Date(T3));
    expect(next[0]).toMatchObject({ id: 'live', name: 'Winter', rankedIds: [C.id, A.id, B.id] });
  });

  it('returns the same array when the newest version already matches or the sort is open', () => {
    const versions = [version([A, B], T1)];
    expect(upsertLiveVersion(versions, doneBlob([A, B]), new Date(T2))).toBe(versions);
    expect(upsertLiveVersion(versions, inProgressBlob([B, A]), new Date(T2))).toBe(versions);
  });
});

describe('start over as a new version', () => {
  it('freezes the finished ranking once, then records the re-sort as the next version', () => {
    // Edited finished sort: newest version is live.
    const live = { ...version([B, A, C], T2, 'live'), live: true as const };
    const before = [version([A, B, C], T1), live];
    // Start over: freeze the finished ranking, then the reopen hook catches up.
    let versions = appendVersionIfChanged(before, doneBlob([B, A, C]), new Date(T2));
    versions = upsertLiveVersion(versions, doneBlob([B, A, C]), new Date(T2));
    expect(versions.map((v) => [v.rankedIds, v.live])).toEqual([
      [[A.id, B.id, C.id], undefined],
      [[B.id, A.id, C.id], undefined],
    ]);
    // The restarted sort finishes in a new order.
    versions = appendVersionIfChanged(versions, doneBlob([C, B, A]), new Date(T3));
    expect(versions.map((v) => v.rankedIds)).toEqual([
      [A.id, B.id, C.id],
      [B.id, A.id, C.id],
      [C.id, B.id, A.id],
    ]);
  });
});

describe('diffSortVersions / summarizeSortVersionDiff', () => {
  it('reports added, removed and the biggest moves first', () => {
    const prev = version([A, B, C, D], T1);
    const next = version([D, A, B, { id: 'gggggggggggggg', label: 'Epsilon' }], T2);
    const diff = diffSortVersions(prev, next, 'raw');
    expect(diff.added).toEqual(['gggggggggggggg']);
    expect(diff.removed).toEqual([C.id]);
    expect(diff.moved[0]).toEqual({ id: D.id, from: 4, to: 1, delta: 3 });
    expect(summarizeSortVersionDiff(prev, next, 'raw')).toBe(
      '1 new, 1 removed · Delta ↑3, Alpha ↓1, Beta ↓1',
    );
  });

  it('by default only counts items whose order changed, measured among kept items', () => {
    const prev = version([A, B, C, D], T1);
    const next = version([D, A, B, { id: 'gggggggggggggg', label: 'Epsilon' }], T2);
    // Alpha and Beta only slid down to make room; Delta passed both of them (Gamma was removed).
    expect(diffSortVersions(prev, next).moved).toEqual([{ id: D.id, from: 4, to: 1, delta: 2 }]);
    expect(summarizeSortVersionDiff(prev, next)).toBe('1 new, 1 removed · Delta ↑2');
  });

  it('counts both sides of a swap that could be told either way', () => {
    const prev = version([A, B], T1);
    expect(summarizeSortVersionDiff(prev, version([B, A], T2))).toBe('Beta ↑1, Alpha ↓1');
  });

  it('keeps items that only slid aside, but counts both items of a swap', () => {
    const ids = 'ABQgwBQgwA'.split('');
    const items = ids.map((c, i) => ({ id: c.repeat(13) + String(i), label: `I${i}` }));
    const [u, at, ch, so, ao, na, io, ka, yu] = items;
    const prev = version([u!, at!, ch!, so!, ao!, na!, io!, ka!, yu!], T1);
    const next = version([at!, ch!, yu!, ao!, so!, na!, u!, io!, ka!], T2);
    expect(diffSortVersions(prev, next).moved.map((m) => m.id).sort()).toEqual(
      [u!.id, so!.id, ao!.id, yu!.id].sort(),
    );
  });

  it('counts one long move as one move, not every item it passed', () => {
    const order = [A, B, C, D, { id: 'gggggggggggggg', label: 'Epsilon' }];
    const prev = version(order, T1);
    const next = version([order[4]!, ...order.slice(0, 4)], T2);
    expect(diffSortVersions(prev, next).moved).toEqual([
      { id: 'gggggggggggggg', from: 5, to: 1, delta: 4 },
    ]);
    expect(diffSortVersions(prev, next, 'raw').moved).toHaveLength(5);
  });

  it('labels the oldest version and an unchanged one', () => {
    const v = version([A, B], T1);
    expect(summarizeSortVersionDiff(null, v)).toBe('First version');
    expect(summarizeSortVersionDiff(v, version([A, B], T2))).toBe('No changes');
  });

  it('collapses moves beyond the limit', () => {
    const prev = version([A, B, C, D], T1);
    const next = version([D, C, B, A], T2);
    // Equal moves are listed by their new rank.
    expect(summarizeSortVersionDiff(prev, next, 'raw', 2)).toBe(
      'Delta ↑3, Alpha ↓3, +2 more moved',
    );
    // In a reversal any one item could be the one kept, so every item counts.
    expect(summarizeSortVersionDiff(prev, next, 'ordering', 2)).toBe(
      'Delta ↑3, Alpha ↓3, +2 more moved',
    );
  });
});

describe('mergeImportedVersions', () => {
  it('orders by date, keeps existing versions and assigns fresh ids', () => {
    const existing = [version([A, B, C], T3, 'existing')];
    const result = mergeImportedVersions(existing, [
      version([C, B, A], T2, 'imp2'),
      version([B, A, C], T1, 'imp1'),
    ]);
    expect(result.versions.map((v) => v.createdAt)).toEqual([T1, T2, T3]);
    expect(result.versions[2]!.rankedIds).toEqual([A.id, B.id, C.id]);
    expect(result.versions.map((v) => v.id)).not.toContain('existing');
    expect(result).toMatchObject({ added: 2, skipped: 0 });
  });

  it("keeps the save's copy when an identical import lands in the same second", () => {
    const own = version([A, B], '2026-11-09T18:18:43.154Z', 'mine');
    const retyped = version([A, B], '2026-11-09T18:18:43.000Z');
    const result = mergeImportedVersions([own], [retyped]);
    expect(result.versions.map((v) => v.createdAt)).toEqual(['2026-11-09T18:18:43.154Z']);
    expect(result.skippedExisting.size).toBe(0);
    expect([...result.skippedImported]).toEqual([0]);
  });

  it('drops a version identical to its direct predecessor', () => {
    const result = mergeImportedVersions(
      [version([A, B], T3)],
      [version([B, A], T1), version([B, A], T2)],
    );
    expect(result.versions.map((v) => v.createdAt)).toEqual([T1, T3]);
    expect(result).toMatchObject({ added: 1, skipped: 1 });
  });

  it("keeps a dropped duplicate's name on the unnamed copy that survives", () => {
    const result = mergeImportedVersions(
      [version([B, A], T1)],
      [{ ...version([B, A], T2), name: 'Winter' }],
    );
    expect(result.versions.map((v) => [v.createdAt, v.name])).toEqual([[T1, 'Winter']]);
  });

  it("imports a source's nested versions along with its current ranking", () => {
    const source = { ...doneBlob([A, C, B]), versions: [version([A, B, C], T1)] };
    const imported = versionsFromImportSource(source, T2);
    expect(imported.map((v) => [v.createdAt, v.rankedIds])).toEqual([
      [T1, [A.id, B.id, C.id]],
      [T2, [A.id, C.id, B.id]],
    ]);
    const result = mergeImportedVersions([version([A, C, B], T3)], imported);
    // The T3 existing version matches the imported T2 ranking, so it is the one dropped.
    expect(result.versions.map((v) => v.createdAt)).toEqual([T1, T2]);
    expect(result).toMatchObject({ added: 2, skipped: 1 });
  });

  it('keeps live only on the newest version and freezes imported live versions', () => {
    const existingLive = { ...version([A, B], T2, 'mine'), live: true as const };
    const importedLive = { ...version([B, A], T3, 'theirs'), live: true as const };
    const result = mergeImportedVersions([existingLive], [importedLive]);
    expect(result.versions.map((v) => v.live)).toEqual([undefined, undefined]);
    const kept = mergeImportedVersions([existingLive], [version([B, A], T1)]);
    expect(kept.versions.map((v) => v.live)).toEqual([undefined, true]);
  });
});

describe('normalizeSortVersions', () => {
  it('keeps the live flag only on the newest version', () => {
    const raw = [
      { ...version([A, B], T1, 'one'), live: true },
      { ...version([B, A], T2, 'two'), live: true },
    ];
    expect(normalizeSortVersions(raw)!.map((v) => v.live)).toEqual([undefined, true]);
  });

  it('drops malformed entries and unknown ranked ids', () => {
    const raw = [
      version([A, B], T1, 'ok'),
      { id: 'bad-date', createdAt: 'nope', rankedIds: [A.id], items: { [A.id]: { label: 'x' } } },
      { createdAt: T2, rankedIds: [A.id, 'missing'], items: { [A.id]: { label: 7 } } },
      'junk',
    ];
    const out = normalizeSortVersions(raw)!;
    expect(out).toHaveLength(2);
    expect(out[0]!.id).toBe('ok');
    expect(out[1]!.rankedIds).toEqual([A.id]);
    expect(out[1]!.items[A.id]).toEqual({ label: A.id });
    expect(out[1]!.id).toMatch(/^v/);
  });

  it('keeps a trimmed name and drops blank or non-string names', () => {
    const raw = [
      { ...version([A, B], T1, 'named'), name: '  Winter 2026 ' },
      { ...version([B, A], T2, 'blank'), name: '   ' },
      { ...version([A, B], T3, 'number'), name: 7 },
    ];
    const out = normalizeSortVersions(raw)!;
    expect(out.map((v) => v.name)).toEqual(['Winter 2026', undefined, undefined]);
    expect(out.slice(1).every((v) => !('name' in v))).toBe(true);
  });

  it('returns undefined when nothing valid remains', () => {
    expect(normalizeSortVersions(undefined)).toBeUndefined();
    expect(normalizeSortVersions([{ nope: true }])).toBeUndefined();
  });
});

describe('versionImportsForSlot', () => {
  const entry = (versions: SortVersion[]): SlotImportEntry => ({
    meta: {
      id: 'slot',
      name: 'Top anime',
      createdAt: T1,
      updatedAt: T3,
      totalItems: 3,
      comparisons: 3,
      done: true,
    },
    status: 'importable',
    itemCount: 3,
    items: [
      { ...A, source: { kind: 'anilist', externalId: 1 } },
      B,
      C,
    ],
    versions,
  });

  it('emits picked versions oldest first named by date, keeping live item metadata', () => {
    const v1 = version([B, A], '2026-10-01T09:00:00');
    const v2 = version([A, B, C], '2026-10-05T09:00:00');
    const v3 = version([C, B, A], '2026-10-09T09:00:00');
    const imports = versionImportsForSlot(entry([v1, v2, v3]), new Set([v3.id, v1.id]), 'Sort: Top anime', 'Top anime');
    expect(imports.map((imp) => imp.slotName)).toEqual([
      'Top anime · 2026-10-01',
      'Top anime · 2026-10-09',
    ]);
    expect(imports[0]!.items.map((it) => it.id)).toEqual([B.id, A.id]);
    expect(imports[0]!.items[1]).toEqual({
      id: A.id,
      label: 'Alpha',
      url: 'https://a.example',
      source: { kind: 'anilist', externalId: 1 },
    });
    expect(imports[0]).toMatchObject({ source: 'Sort: Top anime', versionId: v1.id });
  });

  it('adds the time when two picked versions share a date', () => {
    const morning = version([A, B], '2026-10-28T09:05:00');
    const evening = version([B, A], '2026-10-28T14:05:00');
    const imports = versionImportsForSlot(entry([morning, evening]), new Set([morning.id, evening.id]), 's', 'Top anime');
    expect(imports.map((imp) => imp.slotName)).toEqual([
      `Top anime · ${formatSortVersionDate(morning.createdAt, true)}`,
      `Top anime · ${formatSortVersionDate(evening.createdAt, true)}`,
    ]);
    expect(imports[0]!.slotName).toBe('Top anime · 2026-10-28 09:05');
  });

  it('names a version by its custom name instead of the date and passes it on', () => {
    const named = { ...version([A, B], '2026-10-01T09:00:00'), name: 'Winter' };
    const unnamed = version([B, A], '2026-10-05T09:00:00');
    const imports = versionImportsForSlot(entry([named, unnamed]), new Set([named.id, unnamed.id]), 's', 'Top anime');
    expect(imports.map((imp) => [imp.slotName, imp.versionName])).toEqual([
      ['Top anime · Winter', 'Winter'],
      ['Top anime · 2026-10-05', undefined],
    ]);
  });
});

describe('snapshotSortVersion', () => {
  it('returns null for an unfinished sort', () => {
    expect(snapshotSortVersion(inProgressBlob([A, B]), T1)).toBeNull();
  });
});

describe('countSortVersionDiff', () => {
  it('includes tier setup alongside item changes exactly once, even in short previews', () => {
    const prev = version([A], T1);
    const next = { ...version([A, B, C], T2), tiers: [{ id: 's', label: 'S', count: 3 }] };
    expect(summarizeSortVersionDiff(prev, next)).toBe('Tiers added, 2 new');
    expect(sortVersionChangeTooltip(prev, next)).toBe('Tiers added\nBeta · new (#2)\nGamma · new (#3)');
    expect(sortVersionChangeTooltip(prev, next, 'raw', 1)).toBe(
      'Tiers added · 2 new\n\nBeta · new (#2)\n+1 more',
    );
  });

  it('counts moves up and down, additions and removals', () => {
    const prev = version([A, B, C, D], T1);
    const next = version([C, A, B], T2);
    expect(countSortVersionDiff(prev, next, 'raw')).toBe('1 up · 2 down · 1 removed');
    expect(countSortVersionDiff(prev, next)).toBe('1 up · 1 removed');
    expect(countSortVersionDiff(next, version([C, A, B, D], T3))).toBe('1 new');
  });

  it('reports the first and unchanged versions', () => {
    const only = version([A, B], T1);
    expect(countSortVersionDiff(null, only)).toBe('First version');
    expect(countSortVersionDiff(only, version([A, B], T2))).toBe('No changes');
  });
});

describe('shouldAutoRecordVersion', () => {
  const base = { wasDone: false, isDone: true, isLoad: false, hasVersions: true };

  it('records when a sort goes from in-progress to done', () => {
    expect(shouldAutoRecordVersion(base)).toBe(true);
  });

  it('does not record a reorder inside a finished sort', () => {
    expect(shouldAutoRecordVersion({ ...base, wasDone: true })).toBe(false);
  });

  it('does not record while in progress', () => {
    expect(shouldAutoRecordVersion({ ...base, isDone: false })).toBe(false);
  });

  it('treats loading a finished save as a baseline only when it has no history', () => {
    expect(shouldAutoRecordVersion({ ...base, isLoad: true })).toBe(false);
    expect(shouldAutoRecordVersion({ ...base, isLoad: true, hasVersions: false })).toBe(true);
  });
});

describe('nameLatestVersionIfUnnamed', () => {
  it('names only the newest version, and only when it has no name', () => {
    const older = version([A, B], '2026-01-01T00:00:00.000Z', 'older');
    const newest = version([B, A], '2026-02-01T00:00:00.000Z', 'newest');
    const named = nameLatestVersionIfUnnamed([older, newest], 'My sort');
    expect(named.map((v) => v.name)).toEqual([undefined, 'My sort']);
    const kept = [older, { ...newest, name: 'Spring' }];
    expect(nameLatestVersionIfUnnamed(kept, 'My sort')).toBe(kept);
    expect(nameLatestVersionIfUnnamed([], 'My sort')).toEqual([]);
  });
});

describe('sortVersionChangeTooltip', () => {
  it('lists each change, biggest move first, with no counts line when they all fit', () => {
    const prev = version([A, B, C], '2026-01-01T00:00:00.000Z');
    const next = version([C, A, D], '2026-02-01T00:00:00.000Z');
    expect(sortVersionChangeTooltip(prev, next)).toBe(
      [
        'Gamma ↑1 (#3 → #1)',
        'Alpha ↓1 (#1 → #2)',
        'Delta · new (#3)',
        'Beta · removed (was #2)',
      ].join('\n'),
    );
  });

  it('caps the change lines under a counts line and counts the rest', () => {
    const prev = version([A, B, C, D], '2026-01-01T00:00:00.000Z');
    const next = version([D, C, B, A], '2026-02-01T00:00:00.000Z');
    expect(sortVersionChangeTooltip(prev, next, 'raw', 2).split('\n')).toEqual([
      '2 up · 2 down',
      '',
      'Delta ↑3 (#4 → #1)',
      'Alpha ↓3 (#1 → #4)',
      '+2 more',
    ]);
  });

  it('is just the summary for a first or unchanged version', () => {
    const only = version([A, B], '2026-01-01T00:00:00.000Z');
    expect(sortVersionChangeTooltip(null, only)).toBe('First version');
    expect(sortVersionChangeTooltip(only, { ...only, id: 'again' })).toBe('No changes');
  });
});
