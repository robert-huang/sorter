import { describe, expect, it, vi } from 'vitest';
import { seedAsSorted } from '../insertionSort';
import { initSort } from '../queueMergeSort';
import type { AutosaveBlob } from '../storage';
import type { Item, MergeProgress, SlotMeta } from '../types';
import {
  applySlotImportEdits,
  classifyCloudSlotImport,
  classifySlotImport,
  effectiveSlotImportItems,
  extractCompletedRankingItems,
  filterItemsNotInSort,
  listSlotImportEntries,
  slotImportOverlayKey,
  slotImportSourceLabel,
  slotImportStatusLabel,
  versionImportsForSlot,
  versionSummaryLabel,
} from '../slotResultsImport';

const A: Item = { id: 'a', label: 'Alpha' };
const B: Item = { id: 'b', label: 'Beta' };
const C: Item = { id: 'c', label: 'Gamma' };

function meta(overrides: Partial<SlotMeta> = {}): SlotMeta {
  return {
    id: 'slot1',
    name: 'My sort',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    totalItems: 3,
    comparisons: 5,
    done: true,
    ...overrides,
  };
}

function insertionDoneBlob(): AutosaveBlob {
  const state = seedAsSorted([A, B, C]);
  return {
    items: state.items,
    progress: {
      engine: 'insertion',
      sorted: state.sorted,
      pending: state.pending,
      current: state.current,
      comparisons: state.comparisons,
      done: state.done,
      hidden: state.hidden,
      totalComparisonsEverNeeded: state.totalComparisonsEverNeeded,
      pendingRunIds: state.pendingRunIds,
      activeRunId: state.activeRunId,
      activeRunAnchor: state.activeRunAnchor,
    },
    undoRing: [],
  };
}

function mergeDoneBlob(hidden: string[] = [], toBeInserted: string[] = []): AutosaveBlob {
  const progress: MergeProgress = {
    engine: 'merge',
    queue: [['a', 'b', 'c']],
    current: null,
    comparisons: 3,
    done: true,
    hidden,
    totalComparisonsEverNeeded: 3,
    toBeInserted,
    pendingManualInserts: [],
    currentManualInsert: null,
    currentAutoInsert: null,
  };
  return {
    items: { a: A, b: B, c: C },
    progress,
    undoRing: [],
  };
}

describe('extractCompletedRankingItems', () => {
  it('returns insertion final ranking excluding hidden', () => {
    const blob = insertionDoneBlob();
    blob.progress.hidden = ['b'];
    expect(extractCompletedRankingItems(blob).map((it) => it.id)).toEqual([
      'a',
      'c',
    ]);
  });

  it('returns merge final ranking excluding hidden and toBeInserted', () => {
    const blob = mergeDoneBlob(['b'], ['c']);
    expect(extractCompletedRankingItems(blob).map((it) => it.id)).toEqual(['a']);
  });
});

describe('classifySlotImport', () => {
  it('marks completed slots with items as importable', () => {
    const entry = classifySlotImport(meta(), insertionDoneBlob());
    expect(entry.status).toBe('importable');
    expect(entry.itemCount).toBe(3);
    expect(entry.items?.map((it) => it.label)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('carries the current candidates and each version candidates separately', () => {
    const state = seedAsSorted([A, B]);
    const blob: AutosaveBlob = {
      ...insertionDoneBlob(),
      items: { ...state.items, c: C },
      progress: { ...insertionDoneBlob().progress, sorted: state.sorted, unplacedIds: ['c'] },
      versions: [
        {
          id: 'v1',
          createdAt: '2026-01-01T00:00:00.000Z',
          rankedIds: ['b'],
          unplacedIds: ['a'],
          items: { a: A, b: B },
        },
      ],
    } as AutosaveBlob;
    const entry = classifySlotImport(meta(), blob);
    expect(entry.items?.map((it) => it.id)).toEqual(['a', 'b']);
    expect(entry.unplacedItems?.map((it) => it.id)).toEqual(['c']);

    const [version] = versionImportsForSlot(entry, new Set(['v1']), 'src', 'My sort');
    expect(version!.items.map((it) => it.id)).toEqual(['b']);
    expect(version!.unplacedItems?.map((it) => it.id)).toEqual(['a']);
  });

  it('marks in-progress slots', () => {
    const inProgress = initSort([A, B, C], { shuffleAtStart: false });
    const blob: AutosaveBlob = {
      items: inProgress.items,
      progress: {
        engine: 'merge',
        queue: inProgress.queue,
        current: inProgress.current,
        comparisons: inProgress.comparisons,
        done: false,
        hidden: [],
        totalComparisonsEverNeeded: inProgress.totalComparisonsEverNeeded,
        toBeInserted: [],
        pendingManualInserts: [],
        currentManualInsert: null,
        currentAutoInsert: null,
      },
      undoRing: [],
    };
    const entry = classifySlotImport(meta({ done: false }), blob);
    expect(entry.status).toBe('in_progress');
  });

  it('excludes the active slot id', () => {
    const entry = classifySlotImport(
      meta({ id: 'active' }),
      insertionDoneBlob(),
      { excludeSlotId: 'active' },
    );
    expect(entry.status).toBe('excluded');
  });

  it('marks missing blobs unreadable', () => {
    expect(classifySlotImport(meta(), null).status).toBe('unreadable');
  });

  it('marks done slots with no visible ranking as empty', () => {
    const blob = mergeDoneBlob(['a', 'b', 'c']);
    expect(classifySlotImport(meta(), blob).status).toBe('empty');
  });
});

describe('classifyCloudSlotImport', () => {
  const cloudMeta = {
    cloudId: 'DRIVE-ID',
    displayName: 'Drive sort',
    filename: 'Drive_sort.sorter.json',
    sizeBytes: 100,
    updatedAt: '2026-01-02T00:00:00.000Z',
    etag: '1',
    done: true,
  };

  it('treats the downloaded body as authoritative over listing metadata', () => {
    const blob = mergeDoneBlob();
    blob.progress.done = false;
    const entry = classifyCloudSlotImport(cloudMeta, blob);
    expect(entry.status).toBe('in_progress');
    expect(entry.items).toBeNull();
  });

  it('classifies a completed legacy body without writing a local slot', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const entry = classifyCloudSlotImport(
      { ...cloudMeta, done: undefined },
      mergeDoneBlob(),
    );
    expect(entry.status).toBe('importable');
    expect(entry.meta.id).toBe('cloud:DRIVE-ID');
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
});

describe('listSlotImportEntries', () => {
  it('sorts by updatedAt descending', () => {
    const entries = listSlotImportEntries({
      version: 1,
      activeId: 'old',
      slots: [
        meta({ id: 'old', updatedAt: '2026-01-01T00:00:00.000Z' }),
        meta({ id: 'new', updatedAt: '2026-02-01T00:00:00.000Z' }),
      ],
    });
    expect(entries.map((e) => e.meta.id)).toEqual(['new', 'old']);
  });
});

describe('filterItemsNotInSort', () => {
  it('drops ids already in the active sort', () => {
    const out = filterItemsNotInSort([A, B, C], new Set(['b']));
    expect(out.map((it) => it.id)).toEqual(['a', 'c']);
  });
});

describe('slotImportSourceLabel', () => {
  it('prefixes with Sort:', () => {
    expect(slotImportSourceLabel(meta({ name: 'Favourites' }))).toBe(
      'Sort: Favourites',
    );
  });
});

describe('slotImportStatusLabel', () => {
  it('formats in-progress slots', () => {
    const label = slotImportStatusLabel({
      meta: meta({ done: false, totalItems: 12, comparisons: 5 }),
      status: 'in_progress',
      itemCount: 0,
      items: null,
    });
    expect(label).toBe('12 items · in progress (5 comparisons in)');
  });

  it('adds the version count and newest date to completed slots', () => {
    const version = (id: string, createdAt: string) => ({
      id,
      createdAt,
      rankedIds: ['a'],
      items: { a: { label: 'A' } },
    });
    const label = slotImportStatusLabel({
      meta: meta({ done: true, totalItems: 1 }),
      status: 'importable',
      itemCount: 1,
      items: [A],
      versions: [
        version('v1', '2026-10-30T12:00:00.000Z'),
        version('v2', '2026-01-05T12:00:00.000Z'),
      ],
    });
    expect(label).toBe('1 item · done · 2 versions · latest 2026-10-30');
  });
});

describe('versionSummaryLabel', () => {
  it('is empty without versions and omits a missing date', () => {
    expect(versionSummaryLabel({ count: 0 })).toBe('');
    expect(versionSummaryLabel({ count: 1 })).toBe('1 version');
  });
});

describe('applySlotImportEdits', () => {
  it('applies label/id overrides and drops excluded rows', () => {
    const overrides = new Map([
      [slotImportOverlayKey('slot1', 1), { label: 'Renamed Beta', id: 'b2' }],
    ]);
    const excluded = new Set([slotImportOverlayKey('slot1', 2)]);
    const out = applySlotImportEdits('slot1', [A, B, C], overrides, excluded);
    expect(out.map((it) => it.id)).toEqual(['a', 'b2']);
    expect(out[1]?.label).toBe('Renamed Beta');
  });

  it('clears url when override is empty string', () => {
    const withUrl: Item = { ...B, url: 'https://example.com' };
    const overrides = new Map([
      [slotImportOverlayKey('slot1', 0), { url: '' }],
    ]);
    const out = applySlotImportEdits(
      'slot1',
      [withUrl],
      overrides,
      new Set(),
    );
    expect(out[0]?.url).toBeUndefined();
  });

  it('uses a hydrated replacement while preserving explicit overrides', () => {
    const replacement: Item = {
      id: 'anilist:2',
      label: 'Cached Beta',
      url: 'cached-url',
      source: { kind: 'anilist', externalId: 2 },
    };
    const overrides = new Map([
      [
        slotImportOverlayKey('slot1', 0),
        { replacement, label: 'Custom Beta' },
      ],
    ]);
    const [item] = applySlotImportEdits(
      'slot1',
      [B],
      overrides,
      new Set(),
    );
    expect(item).toMatchObject({
      id: 'anilist:2',
      label: 'Custom Beta',
      url: 'cached-url',
      source: { kind: 'anilist', externalId: 2 },
    });
  });
});

describe('effectiveSlotImportItems', () => {
  it('chains edits then filters existing sort ids', () => {
    const overrides = new Map([
      [slotImportOverlayKey('slot1', 0), { id: 'b' }],
    ]);
    const out = effectiveSlotImportItems(
      'slot1',
      [A, B, C],
      overrides,
      new Set(),
      new Set(['b']),
    );
    expect(out.map((it) => it.id)).toEqual(['c']);
  });
});
