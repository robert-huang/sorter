import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveCloudSyncState } from '../cloudSync';
import type { AutosaveBlob, AutosaveError, AutosaveRecovery } from '../storage';
import {
  AUTOSAVE_DEBOUNCE_MS,
  MANIFEST_KEY,
  SLOT_CAP,
  _resetAvailabilityCache,
  _resetSorterStorageCacheForTesting,
  consumeManifestRepairNotice,
  buildLocalCloudSlotIndex,
  createSlot,
  deriveAdoptedCloudSlotTimestamps,
  deleteSlot,
  findSlotByCloudId,
  discardPendingAutosave,
  exportAllSlots,
  flushAutosave,
  flushStateStorageWrites,
  saveNow,
  getLastAutosaveError,
  importAllSlots,
  initializeSorterStorage,
  refreshSorterStorageFromIndexedDb,
  isAtCapAndAllPinned,
  loadSaveFromFile,
  migrateLegacyIfNeeded,
  peekEvictionTarget,
  pinSlot,
  primeActiveSlot,
  readActiveSlot,
  readManifest,
  readSlotBlob,
  renameSlot,
  replaceSlotBlob,
  repairManifestIfCorrupt,
  setCloudId,
  setCloudOptIn,
  setCloudPushed,
  scheduleAutosave,
  persistCanonicalBlobOnLoad,
  setActiveSlot,
  slotBlobKey,
  subscribeAutosaveError,
  autosaveBlobsEqual,
  parseSlotBlobRaw,
  isHarmlessCrossTabSlotBlobWrite,
  unlinkCloudSlot,
  updateSlotMeta,
} from '../storage';
import {
  ACTIVE_SORTER_SLOT_KEY,
  SORTER_MANIFEST_BACKUP_KEY,
  SORTER_SLOT_STORE,
  STATE_METADATA_STORE,
  STATE_REVISION_KEY,
  _resetStateStorageForTesting,
  _restartStateStorageForTesting,
  _setStateStorageCommitErrorsForTesting,
  commitStateChanges,
  readStateRecord,
  stateStorageRecordKeys,
} from '../stateStorageDb';
import type { MergeProgress, SaveFile, SlotMeta } from '../types';
import { seedAsSorted, snapshotProgress as insertionSnapshot } from '../insertionSort';
import { finalizeCompletedState, snapshotProgress } from '../engine';

/**
 * Tiny File-like polyfill for jsdom. jsdom does provide File globally
 * but the constructor signature is fussy across versions; building our
 * own keeps the test independent.
 */
function makeFakeFile(text: string, name = 'fake.json'): File {
  // Cast through `unknown` because we only implement the slice of File
  // that loadSaveFromFile actually uses (text()). loadSaveFromFile's
  // signature is `File`; ts is happy when we tell it that's what we have.
  return {
    name,
    text: async () => text,
  } as unknown as File;
}

const LEGACY_KEY = 'sorter:v1';

function makeProgress(comparisons = 0, done = false): MergeProgress {
  return {
    engine: 'merge',
    queue: [['a']],
    current: null,
    comparisons,
    done,
    hidden: [],
    totalComparisonsEverNeeded: 0,
    toBeInserted: [],
    pendingManualInserts: [],
    currentManualInsert: null,
    currentAutoInsert: null,
  };
}

function makeBlob(comparisons = 0, done = false): AutosaveBlob {
  return {
    items: { a: { id: 'a', label: 'Alpha' }, b: { id: 'b', label: 'Bravo' } },
    progress: makeProgress(comparisons, done),
    undoRing: [],
  };
}

function quotaError(): DOMException {
  return new DOMException('Storage full', 'QuotaExceededError');
}

/** Test helper: `createSlot` returns `{ meta, evicted } | null` (null on
 *  durable-write failure). Tests that only care about the new meta use
 *  `mintSlot` for brevity and assert success; tests that need to verify
 *  eviction call `createSlot` directly and destructure with a non-null
 *  check. */
function mintSlot(blob: AutosaveBlob, name: string): SlotMeta {
  const result = createSlot(blob, name);
  if (!result) throw new Error('mintSlot: createSlot returned null');
  return result.meta;
}

beforeEach(async () => {
  await flushStateStorageWrites();
  window.localStorage.clear();
  window.sessionStorage.clear();
  await _resetStateStorageForTesting();
  _resetSorterStorageCacheForTesting();
  _resetAvailabilityCache();
  // Re-prime the in-module active-slot pointer to null since storage was wiped.
  primeActiveSlot();
});

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('migrateLegacyIfNeeded', () => {
  it('converts a v1 legacy save into a single active slot', async () => {
    const legacy: SaveFile = {
      version: 1,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: { a: { id: 'a', label: 'Alpha' } },
      progress: makeProgress(7, false),
      undoRing: [],
    };
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(legacy));

    await initializeSorterStorage();
    const m = migrateLegacyIfNeeded();

    expect(m.activeId).not.toBeNull();
    expect(m.slots.length).toBe(1);
    expect(m.slots[0].comparisons).toBe(7);
    expect(window.localStorage.getItem(LEGACY_KEY)).toBeNull();
    // Blob copied under the new slot key.
    const blob = readSlotBlob(m.slots[0].id);
    expect(blob?.progress.comparisons).toBe(7);
  });

  it('is idempotent: a second call leaves the manifest unchanged', () => {
    const legacy: SaveFile = {
      version: 1,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: { a: { id: 'a', label: 'Alpha' } },
      progress: makeProgress(3),
      undoRing: [],
    };
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(legacy));

    const first = migrateLegacyIfNeeded();
    const second = migrateLegacyIfNeeded();

    expect(second).toEqual(first);
  });

  it('initializes an empty manifest when neither legacy nor manifest exists', async () => {
    await initializeSorterStorage();
    const m = migrateLegacyIfNeeded();
    expect(m.activeId).toBeNull();
    expect(m.slots).toEqual([]);
    expect(window.localStorage.getItem(MANIFEST_KEY)).toBeNull();
  });

  it('preserves corrupt legacy data instead of risking destructive cleanup', async () => {
    window.localStorage.setItem(LEGACY_KEY, 'not-json-at-all');
    await initializeSorterStorage();
    const m = migrateLegacyIfNeeded();
    expect(m.activeId).toBeNull();
    expect(window.localStorage.getItem(LEGACY_KEY)).toBe('not-json-at-all');
  });
});

describe('createSlot', () => {
  it('writes the blob, prepends a meta entry, and activates the new slot', () => {
    const result = createSlot(makeBlob(), 'My sort');
    expect(result).not.toBeNull();
    const { meta, evicted } = result!;

    const m = readManifest();
    expect(m.activeId).toBe(meta.id);
    expect(m.slots[0].id).toBe(meta.id);
    expect(m.slots[0].name).toBe('My sort');
    expect(readSlotBlob(meta.id)).not.toBeNull();
    // No eviction when we're well below the cap.
    expect(evicted).toEqual([]);
  });

  it('can create a background slot without changing the active autosave target', () => {
    const active = mintSlot(makeBlob(1), 'Active');
    const imported = createSlot(makeBlob(7), 'Background import', {
      activate: false,
    });
    expect(imported).not.toBeNull();

    expect(readManifest().activeId).toBe(active.id);
    expect(readSlotBlob(imported!.meta.id)?.progress.comparisons).toBe(7);

    scheduleAutosave(makeBlob(3));
    flushAutosave();
    expect(readSlotBlob(active.id)?.progress.comparisons).toBe(3);
    expect(readSlotBlob(imported!.meta.id)?.progress.comparisons).toBe(7);
  });

  it('uses UUID v4 ids for newly created slots', () => {
    const meta = mintSlot(makeBlob(), 'UUID slot');
    expect(meta.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('retries if the generated UUID already exists locally', () => {
    type RandomUuid = ReturnType<Crypto['randomUUID']>;
    const firstId =
      '00000000-0000-4000-8000-000000000001' as RandomUuid;
    const secondId =
      '00000000-0000-4000-8000-000000000002' as RandomUuid;
    const randomUuid = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce(firstId)
      .mockReturnValueOnce(firstId)
      .mockReturnValueOnce(secondId);

    try {
      const first = mintSlot(makeBlob(), 'First');
      const second = mintSlot(makeBlob(), 'Second');

      expect(first.id).toBe(firstId);
      expect(second.id).toBe(secondId);
      expect(readManifest().slots.map((slot) => slot.id)).toEqual([
        secondId,
        firstId,
      ]);
      expect(readSlotBlob(firstId)).not.toBeNull();
      expect(readSlotBlob(secondId)).not.toBeNull();
    } finally {
      randomUuid.mockRestore();
    }
  });

  it('totalItems counts ranking slots, not stale catalog-only items', () => {
    const blob: AutosaveBlob = {
      items: {
        a: { id: 'a', label: 'Alpha' },
        b: { id: 'b', label: 'Bravo' },
        c: { id: 'c', label: 'Charlie' },
      },
      progress: {
        ...makeProgress(),
        hidden: ['b', 'c'],
      },
      undoRing: [],
    };
    const meta = mintSlot(blob, 'With hidden');
    expect(meta.totalItems).toBe(1);
  });

  it('totalItems ignores orphan catalog entries after dismiss', () => {
    const blob: AutosaveBlob = {
      items: {
        a: { id: 'a', label: 'Alpha' },
        b: { id: 'b', label: 'Bravo' },
        orphan: { id: 'orphan', label: 'Orphan' },
      },
      progress: {
        engine: 'insertion',
        sorted: ['a', 'b'],
        pending: [],
        current: null,
        comparisons: 0,
        done: true,
        hidden: [],
        totalComparisonsEverNeeded: 0,
      },
      undoRing: [],
    };
    const meta = mintSlot(blob, 'With orphan');
    expect(meta.totalItems).toBe(2);
  });

  it('evicts the oldest-updatedAt slot when SLOT_CAP would be exceeded and reports it in `evicted`', () => {
    // Create SLOT_CAP slots, then create one more.
    const created: string[] = [];
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      created.push(meta.id);
      // Hand-roll the timestamps so we have a deterministic eviction order:
      // slot 0 = oldest, slot (CAP-1) = newest.
      updateSlotMeta(meta.id, {
        updatedAt: new Date(2026, 0, 1 + i).toISOString(),
      });
    }
    expect(readManifest().slots.length).toBe(SLOT_CAP);

    const result = createSlot(makeBlob(99), 'Newest');
    expect(result).not.toBeNull();
    const { meta: newest, evicted } = result!;

    const m = readManifest();
    expect(m.slots.length).toBe(SLOT_CAP);
    expect(m.activeId).toBe(newest.id);
    // The oldest created slot (id == created[0]) should be gone:
    expect(m.slots.some((s) => s.id === created[0])).toBe(false);
    expect(readSlotBlob(created[0])).toBeNull();
    // And reported via the return value so the UI can flash a toast.
    expect(evicted.map((e: SlotMeta) => e.id)).toEqual([created[0]]);
    expect(evicted[0].name).toBe('Slot 0');
  });

  it('does not write a large slot payload to localStorage', () => {
    const origSet = Storage.prototype.setItem;
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(
      function (this: Storage, k: string, v: string) {
        if (k.startsWith('sorter:slot:')) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        return origSet.call(this, k, v);
      },
    );
    try {
      const result = createSlot(makeBlob(), 'doomed');
      expect(result).not.toBeNull();
      const m = readManifest();
      expect(m.slots.some((s) => s.name === 'doomed')).toBe(true);
      expect(window.localStorage.getItem(slotBlobKey(result!.meta.id))).toBeNull();
    } finally {
      setSpy.mockRestore();
    }
  });

  it('skips pinned slots when evicting and reports the next-oldest unpinned slot instead', () => {
    // Fill to cap, then pin the would-be-evicted oldest. The next mint
    // should evict the second-oldest unpinned slot.
    const created: string[] = [];
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      created.push(meta.id);
      updateSlotMeta(meta.id, {
        updatedAt: new Date(2026, 0, 1 + i).toISOString(),
      });
    }
    pinSlot(created[0], true);
    const result = createSlot(makeBlob(99), 'After Pin');
    expect(result).not.toBeNull();
    const { evicted } = result!;
    expect(evicted.map((e: SlotMeta) => e.id)).toEqual([created[1]]);
    const m = readManifest();
    expect(m.slots.some((s) => s.id === created[0])).toBe(true); // pinned survives
    expect(m.slots.some((s) => s.id === created[1])).toBe(false); // unpinned evicted
  });

  it('does not evict the active slot for a background import', () => {
    const created: string[] = [];
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      created.push(meta.id);
      updateSlotMeta(meta.id, {
        updatedAt: new Date(2026, 0, 1 + i).toISOString(),
      });
    }
    setActiveSlot(created[0]);

    const result = createSlot(makeBlob(99), 'Background import', {
      activate: false,
    });
    expect(result).not.toBeNull();
    expect(result!.evicted.map((slot) => slot.id)).toEqual([created[1]]);
    expect(readManifest().activeId).toBe(created[0]);
    expect(readSlotBlob(created[0])).not.toBeNull();
  });
});

describe('peekEvictionTarget', () => {
  it('returns null while we are below the cap', () => {
    mintSlot(makeBlob(), 'A');
    mintSlot(makeBlob(), 'B');
    expect(peekEvictionTarget()).toBeNull();
  });

  it('returns the oldest-updatedAt slot once we are at the cap', () => {
    let oldestId = '';
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      if (i === 0) oldestId = meta.id;
      updateSlotMeta(meta.id, {
        updatedAt: new Date(2026, 0, 1 + i).toISOString(),
      });
    }
    expect(readManifest().slots.length).toBe(SLOT_CAP);
    const target = peekEvictionTarget();
    expect(target).not.toBeNull();
    expect(target?.id).toBe(oldestId);
    expect(target?.name).toBe('Slot 0');
  });

  it('skips pinned slots and points at the next-oldest unpinned slot', () => {
    const ids: string[] = [];
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      ids.push(meta.id);
      updateSlotMeta(meta.id, {
        updatedAt: new Date(2026, 0, 1 + i).toISOString(),
      });
    }
    pinSlot(ids[0], true);
    const target = peekEvictionTarget();
    expect(target?.id).toBe(ids[1]);
  });

  it('skips the active slot when previewing a background import eviction', () => {
    const ids: string[] = [];
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      ids.push(meta.id);
      updateSlotMeta(meta.id, {
        updatedAt: new Date(2026, 0, 1 + i).toISOString(),
      });
    }
    setActiveSlot(ids[0]);

    expect(peekEvictionTarget({ activate: false })?.id).toBe(ids[1]);
  });

  it('returns null when every slot at cap is pinned', () => {
    const ids: string[] = [];
    for (let i = 0; i < SLOT_CAP; i++) {
      const meta = mintSlot(makeBlob(i), `Slot ${i}`);
      ids.push(meta.id);
    }
    for (const id of ids) pinSlot(id, true);
    expect(peekEvictionTarget()).toBeNull();
    expect(isAtCapAndAllPinned()).toBe(true);
  });
});

describe('pinSlot', () => {
  it('toggles the pinned flag without bumping updatedAt (pins are not synced)', () => {
    const meta = mintSlot(makeBlob(), 'P');
    updateSlotMeta(meta.id, {
      updatedAt: '2026-01-01T00:00:00.000Z',
      cloudOptIn: true,
      cloudId: 'drive-id',
      cloudPushedAt: '2026-01-01T00:00:00.000Z',
    });
    const m = pinSlot(meta.id, true);
    expect(m.slots[0].pinned).toBe(true);
    expect(m.slots[0].updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(deriveCloudSyncState(m.slots[0])).toBe('synced');
    const m2 = pinSlot(meta.id, false);
    expect(m2.slots[0].pinned).toBe(false);
  });

  it('is a no-op for unknown ids', () => {
    mintSlot(makeBlob(), 'A');
    const before = readManifest();
    const after = pinSlot('does-not-exist', true);
    expect(after).toEqual(before);
  });

  it('appends each pin to the end and sends a re-pinned slot to the end again', () => {
    const [a, b, c] = ['A', 'B', 'C'].map((name) => mintSlot(makeBlob(), name).id);
    pinSlot(a!, true);
    pinSlot(b!, true);
    pinSlot(c!, true);
    const order = (): string[] =>
      readManifest()
        .slots.filter((slot) => slot.pinned)
        .sort((x, y) => x.pinOrder! - y.pinOrder!)
        .map((slot) => slot.name);
    expect(order()).toEqual(['A', 'B', 'C']);
    pinSlot(b!, false);
    expect(readManifest().slots.find((slot) => slot.id === b)?.pinOrder).toBeUndefined();
    pinSlot(b!, true);
    expect(order()).toEqual(['A', 'C', 'B']);
    // Renumbered on every toggle, so repeated cycling never grows the numbers.
    for (let i = 0; i < 5; i += 1) {
      pinSlot(a!, false);
      pinSlot(a!, true);
    }
    expect(order()).toEqual(['C', 'B', 'A']);
    expect(readManifest().slots.map((slot) => slot.pinOrder).sort()).toEqual([0, 1, 2]);
  });
});

describe('setActiveSlot', () => {
  it('switches the active pointer and flushes any pending autosave first', async () => {
    const slotA = mintSlot(makeBlob(0), 'A');
    const slotB = mintSlot(makeBlob(0), 'B');
    // After two creates, B is active.
    expect(readManifest().activeId).toBe(slotB.id);

    // Schedule an autosave for B (won't fire immediately due to debounce).
    scheduleAutosave(makeBlob(5));
    // No write has happened yet; B's blob is still the initial one.
    expect(readSlotBlob(slotB.id)?.progress.comparisons).toBe(0);

    setActiveSlot(slotA.id);

    // The flush inside setActiveSlot must have written the pending blob
    // under B's key BEFORE the pointer moved.
    expect(readSlotBlob(slotB.id)?.progress.comparisons).toBe(5);
    expect(readManifest().activeId).toBe(slotA.id);
  });

  it('no-ops when given an unknown id', () => {
    const slot = mintSlot(makeBlob(), 'A');
    setActiveSlot('this-id-does-not-exist');
    expect(readManifest().activeId).toBe(slot.id);
  });
});

describe('scheduleAutosave', () => {
  it('writes under the active slot key after the debounce', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    scheduleAutosave(makeBlob(3));
    // Pre-flush, blob is still the initial.
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(0);

    await new Promise((r) => setTimeout(r, AUTOSAVE_DEBOUNCE_MS + 50));

    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(3);
  });

  it('flushes immediately on flushAutosave', () => {
    const slot = mintSlot(makeBlob(0), 'A');
    scheduleAutosave(makeBlob(7));
    flushAutosave();
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(7);
  });

  it('also patches the slot meta (comparisons / done / updatedAt)', () => {
    const slot = mintSlot(makeBlob(0), 'A');
    const beforeUpdatedAt = readManifest().slots[0].updatedAt;
    scheduleAutosave(makeBlob(5, true));
    flushAutosave();

    const after = readManifest().slots.find((s) => s.id === slot.id)!;
    expect(after.comparisons).toBe(5);
    expect(after.done).toBe(true);
    expect(after.updatedAt >= beforeUpdatedAt).toBe(true);
  });

  it('does NOT bump updatedAt when the scheduled blob is identical to on-disk content', async () => {
    // Reproduces the bug where clicking a slot to activate it (which
    // re-binds the same state/undoRing into App's autosave-on-change
    // effect) caused a no-op write that bumped updatedAt and pushed the
    // cloud-sync indicator into "pending" — even though the user made
    // no edits. performWrite now compares the in-memory blob against
    // the on-disk content and skips the setItem + meta bump when they
    // match.
    const slot = mintSlot(makeBlob(3), 'A');
    const beforeUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    // Wait long enough that an actual setItem would produce a strictly
    // greater ISO timestamp (Date.now() resolution is 1ms, but ISO
    // strings can collide within the same ms). Anything >=2ms is safe.
    await new Promise((r) => setTimeout(r, 5));
    scheduleAutosave(makeBlob(3));
    flushAutosave();
    const afterUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    expect(afterUpdatedAt).toBe(beforeUpdatedAt);
  });

  it('still bumps updatedAt when even a single field of the blob differs', async () => {
    // Sanity check: the no-op skip must NOT swallow real changes —
    // a one-comparison delta is still a write.
    const slot = mintSlot(makeBlob(3), 'A');
    const beforeUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    scheduleAutosave(makeBlob(4));
    flushAutosave();
    const afterUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    expect(afterUpdatedAt > beforeUpdatedAt).toBe(true);
  });

  it('keeps a pulled replacement authoritative over an older queued autosave', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    await flushStateStorageWrites();

    // A 20-comparison delta queues an immediate autosave. Replace the slot
    // before that asynchronous IndexedDB write completes, matching a cloud
    // Pull that resolves while a large local autosave is still in flight.
    scheduleAutosave(makeBlob(20));
    const pulledBlob = makeBlob(7);
    expect(await replaceSlotBlob(slot.id, pulledBlob)).toBe(true);
    expect(readSlotBlob(slot.id)).toEqual(pulledBlob);

    await flushStateStorageWrites();
    expect(readSlotBlob(slot.id)).toEqual(pulledBlob);

    // Rebinding the pulled bytes into React must remain a no-op. If the old
    // autosave restored stale cache bytes, this would write again and bump
    // updatedAt, making a freshly pulled cloud slot appear yellow/pending.
    const pulledUpdatedAt = readManifest().slots.find(
      (entry) => entry.id === slot.id,
    )!.updatedAt;
    scheduleAutosave(pulledBlob);
    await flushAutosave();
    expect(
      readManifest().slots.find((entry) => entry.id === slot.id)!.updatedAt,
    ).toBe(pulledUpdatedAt);
  });

  it('saveNow bumps updatedAt even when blob is unchanged', async () => {
    const slot = mintSlot(makeBlob(3), 'A');
    const beforeUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    saveNow(makeBlob(3));
    const afterUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    expect(afterUpdatedAt > beforeUpdatedAt).toBe(true);
  });

  it('is a no-op when there is no active slot', () => {
    // No slot created → activeId is null.
    scheduleAutosave(makeBlob(1));
    flushAutosave();
    // Nothing under any slot key.
    expect(readManifest().slots.length).toBe(0);
  });
});

describe('persistCanonicalBlobOnLoad', () => {
  it('migrates legacy insertion-done blobs without bumping updatedAt', async () => {
    const items = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
    ];
    const ins = seedAsSorted(items);
    const legacyBlob: AutosaveBlob = {
      items: ins.items,
      progress: insertionSnapshot(ins),
      undoRing: [],
    };
    const canonicalBlob: AutosaveBlob = {
      items: ins.items,
      progress: snapshotProgress(finalizeCompletedState(ins)),
      undoRing: [],
    };
    expect(JSON.stringify(legacyBlob)).not.toBe(JSON.stringify(canonicalBlob));

    const slot = mintSlot(legacyBlob, 'Legacy done');
    const beforeUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;
    expect(readSlotBlob(slot.id)?.progress.engine).toBe('insertion');

    await new Promise((r) => setTimeout(r, 5));
    persistCanonicalBlobOnLoad(slot.id, canonicalBlob);

    expect(readManifest().slots.find((s) => s.id === slot.id)!.updatedAt).toBe(
      beforeUpdatedAt,
    );
    expect(readSlotBlob(slot.id)?.progress.engine).toBe('merge');

    // Simulates sitting on RESULT: autosave fires but disk already matches.
    scheduleAutosave(canonicalBlob);
    flushAutosave();
    expect(readManifest().slots.find((s) => s.id === slot.id)!.updatedAt).toBe(
      beforeUpdatedAt,
    );
  });

  it('rewrites legacy versions in the saved format without bumping updatedAt', async () => {
    const blob = makeBlob(1, true);
    const slot = mintSlot(blob, 'Versioned');
    await flushStateStorageWrites();
    const legacyVersions = [
      {
        id: 'v1',
        createdAt: '2026-10-01T10:00:00.000Z',
        rankedIds: ['anilist-staff:95053', 'a'],
        items: { 'anilist-staff:95053': { label: 'Minori Chihara' }, a: { label: 'Alpha' } },
      },
    ];
    await commitStateChanges([
      {
        type: 'put',
        store: SORTER_SLOT_STORE,
        key: slot.id,
        value: { version: 4, createdAt: 'x', ...blob, versions: legacyVersions },
      },
    ]);
    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();
    const beforeUpdatedAt = readManifest().slots.find((s) => s.id === slot.id)!.updatedAt;

    const loaded = readSlotBlob(slot.id)!;
    persistCanonicalBlobOnLoad(slot.id, loaded);
    await flushStateStorageWrites();

    const onDisk = (await readStateRecord<SaveFile>(SORTER_SLOT_STORE, slot.id))!;
    expect(onDisk.versions).toEqual([
      {
        id: 'v1',
        createdAt: '2026-10-01T10:00:00.000Z',
        rankedIds: ['anilist-staff:95053', 'a'],
        overrides: { a: { label: 'Alpha' } },
      },
    ]);
    expect(onDisk.versionItems?.['anilist-staff:95053']?.source).toEqual({
      kind: 'anilist-staff',
      externalId: 95053,
    });
    expect(readManifest().slots.find((s) => s.id === slot.id)!.updatedAt).toBe(
      beforeUpdatedAt,
    );
  });
});

describe('discardPendingAutosave', () => {
  // Keep the scheduled blob's comparison delta below AUTOSAVE_MAX_COMPARISONS
  // (20) so we stay on the debounced path. Anything >= 20 since the last
  // flush forces a synchronous write inside scheduleAutosave itself,
  // leaving nothing for discardPendingAutosave to cancel.
  it('drops the pending blob so a subsequent flush is a no-op', () => {
    const slot = mintSlot(makeBlob(0), 'A');
    scheduleAutosave(makeBlob(3));
    // Before discard, flush would write 3; after, the on-disk blob
    // must still be the original (0). This is the multi-tab reload
    // contract: we MUST NOT clobber the other tab's writes by flushing.
    discardPendingAutosave();
    flushAutosave();
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(0);
  });

  it('also cancels the pending debounce timer so a later tick does not fire', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    scheduleAutosave(makeBlob(5));
    discardPendingAutosave();
    await new Promise((r) => setTimeout(r, AUTOSAVE_DEBOUNCE_MS + 50));
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(0);
  });
});

describe('scheduleAutosave quota recovery', () => {
  /** Reject oversized sorter payload writes at the IndexedDB boundary. */
  function installQuotaLimit(byteLimit: number): () => void {
    const originalPut = IDBObjectStore.prototype.put;
    const spy = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        if (
          this.name === 'sorterSlots' &&
          JSON.stringify(value).length > byteLimit
        ) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalPut.call(this, value, key);
      });
    return () => spy.mockRestore();
  }

  async function withSilencedWarn(
    fn: () => void | Promise<void>,
  ): Promise<void> {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await fn();
    } finally {
      warnSpy.mockRestore();
    }
  }

  function makeFatBlob(undoLen: number): AutosaveBlob {
    // Build an undoRing of progress snapshots with a "comparisons"
    // counter we can verify post-trim. Each entry is small but cumulative
    // length grows linearly with undoLen.
    const ring: MergeProgress[] = [];
    for (let i = 0; i < undoLen; i++) ring.push(makeProgress(i));
    return {
      items: {
        a: { id: 'a', label: 'Alpha' },
        b: { id: 'b', label: 'Bravo' },
      },
      progress: makeProgress(undoLen),
      undoRing: ring,
    };
  }

  type Notification = { err: AutosaveError | null; recovery?: AutosaveRecovery };
  // Collect notifications into an array and read the last one — this
  // sidesteps the TS quirk where `let x: Notification | null = null`
  // gets narrowed to `never` after a closure assignment from inside the
  // callback (which TS can't see during flow analysis).
  function last(events: Notification[]): Notification | undefined {
    return events[events.length - 1];
  }

  it('purges disposable tool caches before trimming or evicting user data', async () => {
    const active = mintSlot(makeBlob(0), 'Active');
    await flushStateStorageWrites();
    window.localStorage.setItem(
      'tools-cache:relations:1',
      JSON.stringify({ value: 'cached', expiresAt: Date.now() + 60_000 }),
    );
    const originalPut = IDBObjectStore.prototype.put;
    const putSpy = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        if (
          this.name === 'sorterSlots' &&
          window.localStorage.getItem('tools-cache:relations:1')
        ) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalPut.call(this, value, key);
      });

    try {
      scheduleAutosave(makeBlob(7));
      await flushAutosave();

      expect(window.localStorage.getItem('tools-cache:relations:1')).toBeNull();
      expect(readSlotBlob(active.id)?.progress.comparisons).toBe(7);
      expect(readManifest().slots).toHaveLength(1);
    } finally {
      putSpy.mockRestore();
    }
  });

  it('trims the on-disk undoRing on quota error and notifies the listener with newUndoRingLen', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    await flushStateStorageWrites();
    const events: Notification[] = [];
    const unsub = subscribeAutosaveError((err, recovery) => {
      events.push({ err, recovery });
    });
    // Empirical sizes (from /tmp/dbg.mjs): blob20 = ~4548 bytes,
    // trimmed-to-5 = ~1408 bytes, plain blob0 = ~358 bytes. Pick a
    // limit that the fat blob clearly exceeds but the trimmed-to-5
    // blob fits under comfortably.
    const restore = installQuotaLimit(2000);
    try {
      await withSilencedWarn(async () => {
        scheduleAutosave(makeFatBlob(20));
        await flushAutosave();
      });
      expect(last(events)?.err).toBeNull();
      expect(last(events)?.recovery?.kind).toBe('trimmed-undo');
      expect(last(events)?.recovery?.newUndoRingLen).toBe(5);
      const onDisk = readSlotBlob(slot.id);
      expect(onDisk?.undoRing.length).toBe(5);
      // The TRIMMED entries are the most recent ones (tail of the ring).
      expect(onDisk?.undoRing[0].comparisons).toBe(15);
      expect(onDisk?.undoRing[4].comparisons).toBe(19);
    } finally {
      restore();
      unsub();
    }
  });

  it('evicts the oldest non-pinned non-active slot when trim alone is insufficient', async () => {
    // Empirical sizes: each makeBlob(0) lands at ~358 bytes on disk
    // (3 × 358 = ~1074 baseline). The full 20-entry blob is ~4548
    // bytes; the trimmed-to-5 version is ~1408 bytes. We size the
    // cap so trim alone fails (existing 1074 + delta 1050 = 2124 >
    // 1900) but trim AFTER evicting one ~358-byte slot succeeds
    // (716 + 1050 = 1766 < 1900). That forces both recovery stages
    // to run and lets us verify exactly one eviction happened.
    const oldA = mintSlot(makeBlob(0), 'OldA');
    updateSlotMeta(oldA.id, { updatedAt: new Date(2020, 0, 1).toISOString() });
    const oldB = mintSlot(makeBlob(0), 'OldB');
    updateSlotMeta(oldB.id, { updatedAt: new Date(2021, 0, 1).toISOString() });
    const active = mintSlot(makeBlob(0), 'Active');
    await flushStateStorageWrites();
    const events: Notification[] = [];
    const unsub = subscribeAutosaveError((err, recovery) => {
      events.push({ err, recovery });
    });
    const originalPut = IDBObjectStore.prototype.put;
    let sorterPutAttempts = 0;
    const putSpy = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        if (this.name === 'sorterSlots' && sorterPutAttempts < 3) {
          sorterPutAttempts += 1;
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalPut.call(this, value, key);
      });
    try {
      await withSilencedWarn(async () => {
        scheduleAutosave(makeFatBlob(20));
        await flushAutosave();
      });
      const m = readManifest();
      expect(m.slots.some((s) => s.id === oldA.id)).toBe(false);
      expect(m.slots.some((s) => s.id === oldB.id)).toBe(true);
      expect(m.slots.some((s) => s.id === active.id)).toBe(true);
      expect(last(events)?.err).toBeNull();
      expect(last(events)?.recovery?.kind).toBe('evicted-slot');
      expect(last(events)?.recovery?.evicted?.id).toBe(oldA.id);
      // The on-disk blob for active is the trimmed-to-5 variant since
      // the trim happened in concert with the eviction.
      expect(readSlotBlob(active.id)?.undoRing.length).toBe(5);
    } finally {
      putSpy.mockRestore();
      unsub();
    }
  });

  it('surfaces a terminal quota error when all recovery is exhausted', async () => {
    // Pin every other slot so eviction can't free anything.
    const active = mintSlot(makeBlob(0), 'Active');
    await flushStateStorageWrites();
    const events: Notification[] = [];
    const unsub = subscribeAutosaveError((err, recovery) => {
      events.push({ err, recovery });
    });
    // Refuse every slot-blob write regardless of size.
    const restore = installQuotaLimit(0);
    try {
      await withSilencedWarn(async () => {
        scheduleAutosave(makeFatBlob(20));
        await flushAutosave();
      });
      expect(last(events)?.err).not.toBeNull();
      expect(last(events)?.err?.reason).toBe('quota');
      expect(typeof last(events)?.err?.slotCount).toBe('number');
      expect(getLastAutosaveError()?.reason).toBe('quota');
    } finally {
      restore();
      unsub();
    }
    // Current work remains available in this tab even though persistence failed.
    expect(readSlotBlob(active.id)?.progress.comparisons).toBe(20);
  });

  it('clears the error on the next successful write', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    await flushStateStorageWrites();
    const events: Notification[] = [];
    const unsub = subscribeAutosaveError((err, recovery) => {
      events.push({ err, recovery });
    });
    // Fail once …
    const restore = installQuotaLimit(0);
    await withSilencedWarn(async () => {
      scheduleAutosave(makeFatBlob(20));
      await flushAutosave();
    });
    expect(last(events)?.err?.reason).toBe('quota');
    // … then unblock and write normally.
    restore();
    scheduleAutosave(makeBlob(99));
    await flushAutosave();
    expect(last(events)?.err).toBeNull();
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(99);
    unsub();
  });
});

describe('deleteSlot', () => {
  it('removes the blob + meta and clears activeId when deleting the active slot', () => {
    const slot = mintSlot(makeBlob(), 'A');
    expect(readManifest().activeId).toBe(slot.id);

    const m = deleteSlot(slot.id);

    expect(m.activeId).toBeNull();
    expect(m.slots).toEqual([]);
    expect(window.localStorage.getItem(slotBlobKey(slot.id))).toBeNull();
  });

  it('preserves activeId when deleting a non-active slot', () => {
    const slotA = mintSlot(makeBlob(), 'A');
    const slotB = mintSlot(makeBlob(), 'B'); // B becomes active

    const m = deleteSlot(slotA.id);

    expect(m.activeId).toBe(slotB.id);
    expect(m.slots.length).toBe(1);
    expect(m.slots[0].id).toBe(slotB.id);
  });

  it('drops any pending autosave bound to the active slot before deleting', () => {
    const slot = mintSlot(makeBlob(0), 'A');
    scheduleAutosave(makeBlob(99));
    deleteSlot(slot.id);
    // After deletion, the pending blob must NOT have been written to a
    // ghost / re-created key.
    expect(window.localStorage.getItem(slotBlobKey(slot.id))).toBeNull();
  });
});

describe('repairManifestIfCorrupt', () => {
  async function restartWithManifest(value: unknown): Promise<void> {
    await flushAutosave();
    await flushStateStorageWrites();
    await commitStateChanges([
      {
        type: 'put',
        store: STATE_METADATA_STORE,
        key: stateStorageRecordKeys.sorterManifest,
        value,
      },
    ]);
    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();
  }

  it('is a no-op when the manifest is valid', () => {
    const slot = mintSlot(makeBlob(3), 'Valid');
    const before = window.localStorage.getItem(MANIFEST_KEY);
    repairManifestIfCorrupt();
    const after = window.localStorage.getItem(MANIFEST_KEY);
    expect(after).toBe(before);
    expect(consumeManifestRepairNotice()).toBeNull();
    expect(readManifest().slots[0].id).toBe(slot.id);
  });

  it('is a no-op when the manifest is missing (fresh install)', () => {
    expect(window.localStorage.getItem(MANIFEST_KEY)).toBeNull();
    repairManifestIfCorrupt();
    expect(consumeManifestRepairNotice()).toBeNull();
  });

  it('rebuilds the manifest from orphaned slot blobs when the manifest is unparseable', async () => {
    // Mint two slots through the normal path so their blobs exist on disk.
    const s1 = mintSlot(makeBlob(5), 'First');
    const s2 = mintSlot(makeBlob(8, true), 'Second');
    // Corrupt the manifest blob (simulating a partially-written save or
    // an unrelated localStorage corruption).
    await restartWithManifest('{not-valid-json');

    const repairedCount = consumeManifestRepairNotice();
    expect(repairedCount).toBe(2);
    const m = readManifest();
    // The small active-id pointer remains valid independently of the manifest.
    expect(m.activeId).toBe(s2.id);
    expect(m.slots.length).toBe(2);
    const idsRecovered = m.slots.map((s) => s.id).sort();
    expect(idsRecovered).toEqual([s1.id, s2.id].sort());
    // Per-slot metadata is rebuilt from the blob contents, including
    // comparisons + done flags so the LIST tab shows accurate info.
    const meta1 = m.slots.find((s) => s.id === s1.id)!;
    const meta2 = m.slots.find((s) => s.id === s2.id)!;
    expect(meta1.comparisons).toBe(5);
    expect(meta1.done).toBe(false);
    expect(meta2.comparisons).toBe(8);
    expect(meta2.done).toBe(true);
  });

  it('preserves exact slot and cloud metadata when both manifests are corrupt', async () => {
    const slot = mintSlot(makeBlob(12, true), 'Original name');
    pinSlot(slot.id, true);
    setCloudOptIn(slot.id, true);
    setCloudPushed(slot.id, {
      cloudId: 'drive-file-id',
      cloudEtag: 'etag-1',
      cloudPushedAt: '2026-08-09T18:20:31.846Z',
      cloudUpdatedAt: '2026-08-09T18:20:30.835Z',
    });
    const expected = readManifest().slots[0];
    await flushStateStorageWrites();
    localStorage.removeItem(SORTER_MANIFEST_BACKUP_KEY);
    await commitStateChanges([
      {
        type: 'put',
        store: STATE_METADATA_STORE,
        key: stateStorageRecordKeys.sorterManifest,
        value: 'corrupt-current',
      },
      {
        type: 'put',
        store: STATE_METADATA_STORE,
        key: stateStorageRecordKeys.sorterPreviousManifest,
        value: 'corrupt-previous',
      },
    ]);

    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();

    expect(consumeManifestRepairNotice()).toBe(1);
    expect(readManifest().slots).toEqual([expected]);
    expect(
      await readStateRecord(
        STATE_METADATA_STORE,
        stateStorageRecordKeys.sorterCorruptManifest,
      ),
    ).toMatchObject({ value: 'corrupt-current' });
  });

  it('falls back to the previous manifest when per-slot metadata is unavailable', async () => {
    const slot = mintSlot(makeBlob(6), 'Previous manifest slot');
    pinSlot(slot.id, true);
    const expected = readManifest().slots[0];
    setActiveSlot(null);
    await flushStateStorageWrites();
    localStorage.removeItem(SORTER_MANIFEST_BACKUP_KEY);
    await commitStateChanges([
      {
        type: 'put',
        store: STATE_METADATA_STORE,
        key: stateStorageRecordKeys.sorterManifest,
        value: 'corrupt-current',
      },
      {
        type: 'delete',
        store: STATE_METADATA_STORE,
        key: stateStorageRecordKeys.sorterSlotMeta(slot.id),
      },
    ]);

    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();

    expect(readManifest().slots).toEqual([expected]);
  });

  it('recovers exact metadata from localStorage when IndexedDB metadata is cleared', async () => {
    const slot = mintSlot(makeBlob(7), 'Cross-storage backup');
    pinSlot(slot.id, true);
    setCloudOptIn(slot.id, true);
    const expected = readManifest().slots[0];
    await flushStateStorageWrites();
    expect(localStorage.getItem(SORTER_MANIFEST_BACKUP_KEY)).not.toBeNull();
    await commitStateChanges([
      { type: 'clear', store: STATE_METADATA_STORE },
    ]);

    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();

    expect(readManifest().slots).toEqual([expected]);
  });

  it('backfills per-slot metadata for legacy bare slot records', async () => {
    const meta: SlotMeta = {
      id: 'AAAAAAAAAAAAAA',
      name: 'Legacy named slot',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-02T00:00:00.000Z',
      totalItems: 2,
      comparisons: 4,
      done: false,
      pinned: true,
      cloudOptIn: true,
      cloudId: 'legacy-drive-id',
    };
    const blob = makeBlob(4);
    await commitStateChanges([
      {
        type: 'put',
        store: SORTER_SLOT_STORE,
        key: meta.id,
        value: {
          version: 4,
          createdAt: meta.createdAt,
          ...blob,
        },
      },
      {
        type: 'put',
        store: STATE_METADATA_STORE,
        key: stateStorageRecordKeys.sorterManifest,
        value: { version: 1, slots: [meta] },
      },
    ]);

    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();

    // Pinned before pin order existed, so startup backfills its position.
    expect(readManifest().slots).toEqual([{ ...meta, pinOrder: 0, versionCount: 0 }]);
    expect(
      await readStateRecord(
        STATE_METADATA_STORE,
        stateStorageRecordKeys.sorterSlotMeta(meta.id),
      ),
    ).toEqual({ ...meta, pinOrder: 0 });
  });

  it('rebuilds when the manifest has the wrong shape (e.g. wrong version)', async () => {
    const s1 = mintSlot(makeBlob(1), 'A');
    await restartWithManifest({ version: 99, slots: 'not-an-array' });
    expect(consumeManifestRepairNotice()).toBe(1);
    expect(readManifest().slots[0].id).toBe(s1.id);
  });

  it('reports 0 when the manifest is corrupt and no slot blobs exist on disk', async () => {
    await restartWithManifest('garbage');
    expect(consumeManifestRepairNotice()).toBe(0);
    expect(readManifest().slots).toEqual([]);
  });

  it('consumeManifestRepairNotice returns null on subsequent reads after the first consume', async () => {
    await restartWithManifest('still-broken');
    expect(consumeManifestRepairNotice()).toBe(0);
    expect(consumeManifestRepairNotice()).toBeNull();
  });
});

describe('renameSlot', () => {
  it('updates the name and bumps updatedAt', () => {
    const slot = mintSlot(makeBlob(), 'Old');
    const before = readManifest().slots[0].updatedAt;
    renameSlot(slot.id, '  New name  ');
    const after = readManifest().slots[0];
    expect(after.name).toBe('New name');
    expect(after.updatedAt >= before).toBe(true);
  });

  it('falls back to a stub name when given empty/whitespace input', () => {
    const slot = mintSlot(makeBlob(), 'Old');
    renameSlot(slot.id, '   ');
    expect(readManifest().slots[0].name).toMatch(/^Untitled — \d{4}-\d{2}-\d{2}$/);
  });
});

describe('readActiveSlot', () => {
  it('returns the active slot blob, or null when none', () => {
    expect(readActiveSlot()).toBeNull();
    const slot = mintSlot(makeBlob(2), 'A');
    const blob = readActiveSlot();
    expect(blob?.progress.comparisons).toBe(2);
    expect(blob?.items.a.label).toBe('Alpha');
    // After deleting the active slot, readActiveSlot is null again.
    deleteSlot(slot.id);
    expect(readActiveSlot()).toBeNull();
  });
});

// ============================================================================
// v1 → v2 → v3 migration: upgradeProgress (covered indirectly via the loaders)
// ============================================================================

describe('upgradeProgress (via loaders)', () => {
  it('legacy v1 blob with no engine field is upgraded to engine=merge with current defaults', async () => {
    // Write a v1-shaped legacy save (no engine, no exile/Insert fields).
    const legacyV1 = {
      version: 1 as const,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: { a: { id: 'a', label: 'Alpha' } },
      progress: {
        queue: [['a']],
        current: null,
        comparisons: 5,
        done: false,
        hidden: [],
        totalComparisonsEverNeeded: 7,
        // No engine, no toBeInserted, no Place/Insert fields.
      },
      undoRing: [],
    };
    window.localStorage.setItem('sorter:v1', JSON.stringify(legacyV1));

    await initializeSorterStorage();
    const m = migrateLegacyIfNeeded();
    const blob = readSlotBlob(m.slots[0].id)!;

    expect(blob.progress.engine).toBe('merge');
    if (blob.progress.engine === 'merge') {
      expect(blob.progress.toBeInserted).toEqual([]);
      expect(blob.progress.pendingManualInserts).toEqual([]);
      expect(blob.progress.currentManualInsert).toBeNull();
      expect(blob.progress.currentAutoInsert).toBeNull();
      expect(blob.progress.comparisons).toBe(5);
      expect(blob.progress.totalComparisonsEverNeeded).toBe(7);
    }
  });

  it('current merge blob round-trips through readSlotBlob unchanged', () => {
    const v3Merge: AutosaveBlob = {
      items: { a: { id: 'a', label: 'Alpha' }, b: { id: 'b', label: 'Bravo' } },
      progress: {
        engine: 'merge',
        queue: [['a', 'b']],
        current: null,
        comparisons: 1,
        done: true,
        hidden: ['b'],
        totalComparisonsEverNeeded: 1,
        toBeInserted: ['b'],
        pendingManualInserts: [],
        currentManualInsert: null,
        currentAutoInsert: null,
      },
      undoRing: [],
    };
    const meta = mintSlot(v3Merge, 'V3 merge');
    const read = readSlotBlob(meta.id)!;
    expect(read.progress.engine).toBe('merge');
    if (read.progress.engine === 'merge') {
      expect(read.progress.toBeInserted).toEqual(['b']);
      expect(read.progress.hidden).toEqual(['b']);
      expect(read.progress.currentAutoInsert).toBeNull();
    }
  });

  it('insertion blob round-trips and preserves all fields', () => {
    const insBlob: AutosaveBlob = {
      items: {
        a: { id: 'a', label: 'Alpha' },
        b: { id: 'b', label: 'Bravo' },
        x: { id: 'x', label: 'X' },
      },
      progress: {
        engine: 'insertion',
        sorted: ['a', 'b'],
        pending: [],
        current: { insertingId: 'x', lo: 0, hi: 1, probe: 0 },
        comparisons: 0,
        done: false,
        hidden: [],
        totalComparisonsEverNeeded: 2,
      },
      undoRing: [],
    };
    const meta = mintSlot(insBlob, 'Insertion');
    const read = readSlotBlob(meta.id)!;
    expect(read.progress.engine).toBe('insertion');
    if (read.progress.engine === 'insertion') {
      expect(read.progress.sorted).toEqual(['a', 'b']);
      expect(read.progress.current?.insertingId).toBe('x');
    }
  });

  // Phase D: Item.source is optional + additive, so we keep readSlotBlob /
  // writeSlotBlob blind to its presence (forward+backward compat). These
  // tests pin the contract that an AniList-tagged item flows through the
  // autosave blob untouched and an absent .source stays absent (defaults
  // to manual at the helper layer, not at the persistence layer).
  it('preserves an Item.source = anilist tag through the autosave blob', () => {
    const blob: AutosaveBlob = {
      items: {
        a: {
          id: 'a',
          label: 'Cowboy Bebop',
          imageUrl: 'https://cdn.example/c.jpg',
          source: { kind: 'anilist', externalId: 12345 },
        },
        b: { id: 'b', label: 'Manual entry' },
      },
      progress: makeProgress(),
      undoRing: [],
    };
    const meta = mintSlot(blob, 'AniList round-trip');
    const read = readSlotBlob(meta.id)!;
    expect(read.items.a.source).toEqual({ kind: 'anilist', externalId: 12345 });
    // Manual items round-trip with `.source` undefined (not added at write).
    expect(read.items.b.source).toBeUndefined();
  });
});

// ============================================================================
// loadSaveFromFile — version handling + upgrade through the public entry point
// ============================================================================

describe('loadSaveFromFile', () => {
  it('accepts a v1 file and upgrades progress to engine=merge with current defaults', async () => {
    const v1: SaveFile = {
      version: 1,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: {
        a: { id: 'a', label: 'Alpha' },
        b: { id: 'b', label: 'Bravo' },
      },
      // intentionally typed loose — v1 didn't have engine/toBeInserted/etc.
      // The cast goes through `unknown` to mirror a real on-disk read.
      progress: {
        queue: [['a'], ['b']],
        current: null,
        comparisons: 0,
        done: false,
        hidden: [],
        totalComparisonsEverNeeded: 1,
      } as unknown as MergeProgress,
      undoRing: [],
    };

    const file = makeFakeFile(JSON.stringify(v1));
    const blob = await loadSaveFromFile(file);

    expect(blob.progress.engine).toBe('merge');
    if (blob.progress.engine === 'merge') {
      expect(blob.progress.toBeInserted).toEqual([]);
      expect(blob.progress.pendingManualInserts).toEqual([]);
      expect(blob.progress.currentManualInsert).toBeNull();
      expect(blob.progress.currentAutoInsert).toBeNull();
      expect(blob.progress.queue).toEqual([['a'], ['b']]);
    }
  });

  it('accepts a v3 insertion file and preserves the engine + frame', async () => {
    const v3: SaveFile = {
      version: 3,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: {
        a: { id: 'a', label: 'Alpha' },
        x: { id: 'x', label: 'X' },
      },
      progress: {
        engine: 'insertion',
        sorted: ['a'],
        pending: [],
        current: { insertingId: 'x', lo: 0, hi: 0, probe: 0 },
        comparisons: 0,
        done: false,
        hidden: [],
        totalComparisonsEverNeeded: 1,
      },
      undoRing: [],
    };
    const blob = await loadSaveFromFile(makeFakeFile(JSON.stringify(v3)));
    expect(blob.progress.engine).toBe('insertion');
    if (blob.progress.engine === 'insertion') {
      expect(blob.progress.sorted).toEqual(['a']);
      expect(blob.progress.current?.insertingId).toBe('x');
    }
  });

  it('upgrades each undoRing entry to current shape too', async () => {
    const v1: SaveFile = {
      version: 1,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: { a: { id: 'a', label: 'Alpha' } },
      progress: {
        queue: [['a']],
        current: null,
        comparisons: 1,
        done: false,
        hidden: [],
        totalComparisonsEverNeeded: 1,
      } as unknown as MergeProgress,
      // Two legacy undo entries with no engine field — both should be
      // upgraded to engine='merge' with default insert/auto-insert fields.
      undoRing: [
        {
          queue: [['a']],
          current: null,
          comparisons: 0,
          done: false,
          hidden: [],
          totalComparisonsEverNeeded: 1,
        } as unknown as MergeProgress,
        {
          queue: [['a']],
          current: null,
          comparisons: 0,
          done: false,
          hidden: ['a'],
          totalComparisonsEverNeeded: 1,
        } as unknown as MergeProgress,
      ],
    };
    const blob = await loadSaveFromFile(makeFakeFile(JSON.stringify(v1)));
    expect(blob.undoRing.length).toBe(2);
    for (const u of blob.undoRing) {
      expect(u.engine).toBe('merge');
      if (u.engine === 'merge') {
        expect(u.toBeInserted).toEqual([]);
        expect(u.pendingManualInserts).toEqual([]);
        expect(u.currentManualInsert).toBeNull();
        expect(u.currentAutoInsert).toBeNull();
      }
    }
  });

  it('rejects a version from a newer build with an update message', async () => {
    const bad = JSON.stringify({
      version: 99,
      createdAt: '2026-05-19T00:00:00.000Z',
      items: {},
      progress: { queue: [], current: null, comparisons: 0, done: true, hidden: [], totalComparisonsEverNeeded: 0 },
      undoRing: [],
    });
    await expect(loadSaveFromFile(makeFakeFile(bad))).rejects.toThrow(
      /format v99, which is newer than this version of the sorter supports \(up to v6\)/,
    );
  });

  it('rejects non-numeric versions as unsupported', async () => {
    const bad = JSON.stringify({ version: 'x', createdAt: 't', items: {}, progress: {}, undoRing: [] });
    await expect(loadSaveFromFile(makeFakeFile(bad))).rejects.toThrow(
      /Unsupported save file version: x/,
    );
  });

  it('rejects truncated files (missing required fields)', async () => {
    const bad = JSON.stringify({ version: 3, createdAt: 't' });
    await expect(loadSaveFromFile(makeFakeFile(bad))).rejects.toThrow(
      /missing required fields/,
    );
  });
});

describe('exportAllSlots / importAllSlots', () => {
  it('round-trips an empty store into another empty store', () => {
    const archive = exportAllSlots();

    // Wipe + re-import. Re-prime so the in-module activeId is null.
    window.localStorage.clear();
    _resetSorterStorageCacheForTesting();

    const result = importAllSlots(archive, 'merge');
    expect(result.error).toBeUndefined();
    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.renamedIds).toEqual([]);
    expect(readManifest().slots).toEqual([]);
  });

  it('round-trips a populated store via merge into an empty store', () => {
    const blobA = makeBlob(3, false);
    const blobB = makeBlob(8, true);
    const metaA = mintSlot(blobA, 'Slot A');
    const metaB = mintSlot(blobB, 'Slot B');
    const originalManifest = readManifest();

    const archive = exportAllSlots();

    // Wipe everything and re-import into a fresh store.
    window.localStorage.clear();
    _resetSorterStorageCacheForTesting();

    const result = importAllSlots(archive, 'merge');
    expect(result.error).toBeUndefined();
    expect(result.imported).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.renamedIds).toEqual([]);

    const restored = readManifest();
    // Round-trip preserves both metas (id, name, timestamps); pins are dropped.
    const restoredById = new Map(restored.slots.map((s) => [s.id, s]));
    expect(restoredById.get(metaA.id)?.name).toBe('Slot A');
    expect(restoredById.get(metaB.id)?.name).toBe('Slot B');
    // Compare modulo activeId — merge mode does not adopt the archive's
    // active slot. The original was active, the restored is not (merge
    // keeps the user's current null active).
    expect(restored.slots.length).toBe(originalManifest.slots.length);

    // Blobs round-trip with progress / undo intact.
    const restoredA = readSlotBlob(metaA.id);
    const restoredB = readSlotBlob(metaB.id);
    expect(restoredA?.progress.comparisons).toBe(3);
    expect(restoredA?.progress.done).toBe(false);
    expect(restoredB?.progress.comparisons).toBe(8);
    expect(restoredB?.progress.done).toBe(true);
  });

  it('merges archive slots in unpinned, leaving existing pins alone', () => {
    const archived = mintSlot(makeBlob(1), 'Archived pinned');
    pinSlot(archived.id, true);
    const archive = exportAllSlots();
    window.localStorage.clear();
    _resetSorterStorageCacheForTesting();
    const mine = mintSlot(makeBlob(2), 'Mine');
    pinSlot(mine.id, true);

    expect(importAllSlots(archive, 'merge').error).toBeUndefined();

    const byName = new Map(readManifest().slots.map((s) => [s.name, s]));
    expect(byName.get('Archived pinned')?.pinned).toBeUndefined();
    expect(byName.get('Archived pinned')?.pinOrder).toBeUndefined();
    expect(byName.get('Mine')).toMatchObject({ pinned: true, pinOrder: 0 });
  });

  it('merge with collisions mints fresh ids and reports the renames', () => {
    const blobA = makeBlob(1, false);
    const metaA = mintSlot(blobA, 'Slot A');

    const archive = exportAllSlots();

    // Don't wipe — re-import on top of the same store so id collides.
    const result = importAllSlots(archive, 'merge');
    expect(result.error).toBeUndefined();
    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.renamedIds.length).toBe(1);
    expect(result.renamedIds[0].from).toBe(metaA.id);
    expect(result.renamedIds[0].to).not.toBe(metaA.id);

    const m = readManifest();
    // Original slot is still there; the imported copy got a fresh id.
    expect(m.slots.length).toBe(2);
    expect(m.slots.some((s) => s.id === metaA.id)).toBe(true);
    expect(
      m.slots.some((s) => s.id === result.renamedIds[0].to),
    ).toBe(true);
    // Both blobs are readable (no clobber).
    expect(readSlotBlob(metaA.id)?.progress.comparisons).toBe(1);
    expect(readSlotBlob(result.renamedIds[0].to)?.progress.comparisons).toBe(1);
  });

  it('replace wipes existing slots that are not in the archive', () => {
    const metaA = mintSlot(makeBlob(1, false), 'Slot A');
    const archive = exportAllSlots();

    // Add more slots that the archive doesn't know about.
    const metaB = mintSlot(makeBlob(2, false), 'Slot B');
    const metaC = mintSlot(makeBlob(3, false), 'Slot C');
    expect(readManifest().slots.length).toBe(3);

    const result = importAllSlots(archive, 'replace');
    expect(result.error).toBeUndefined();
    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(0);

    const m = readManifest();
    expect(m.slots.length).toBe(1);
    expect(m.slots[0].id).toBe(metaA.id);
    // B and C blobs were wiped from disk.
    expect(readSlotBlob(metaB.id)).toBeNull();
    expect(readSlotBlob(metaC.id)).toBeNull();
  });

  it('replace adopts the archive activeId when its blob survived', () => {
    mintSlot(makeBlob(1, false), 'Slot A');
    const metaB = mintSlot(makeBlob(2, false), 'Slot B');
    // metaB is active because it was the most recent mint.
    expect(readManifest().activeId).toBe(metaB.id);

    const archive = exportAllSlots();

    // Wipe and replace from the archive.
    window.localStorage.clear();
    _resetSorterStorageCacheForTesting();
    const result = importAllSlots(archive, 'replace');
    expect(result.error).toBeUndefined();

    const m = readManifest();
    expect(m.activeId).toBe(metaB.id);
  });

  it('returns an error for invalid JSON without touching disk', () => {
    mintSlot(makeBlob(1, false), 'Slot A');
    const before = window.localStorage.getItem(MANIFEST_KEY);

    const result = importAllSlots('not json {{{', 'merge');
    expect(result.error).toMatch(/not valid JSON/);
    expect(result.imported).toBe(0);

    // Manifest unchanged.
    expect(window.localStorage.getItem(MANIFEST_KEY)).toBe(before);
  });

  it('returns an error for wrong archiveVersion without touching disk', () => {
    mintSlot(makeBlob(1, false), 'Slot A');
    const before = window.localStorage.getItem(MANIFEST_KEY);

    const result = importAllSlots(
      JSON.stringify({ archiveVersion: 99, manifest: {}, blobs: {} }),
      'merge',
    );
    expect(result.error).toMatch(/Unsupported archive version/);
    expect(result.imported).toBe(0);

    expect(window.localStorage.getItem(MANIFEST_KEY)).toBe(before);
  });

  it('returns an error in merge mode when total would exceed SLOT_CAP', () => {
    // Fill store to (SLOT_CAP - 1) so merging anything > 1 overflows.
    for (let i = 0; i < SLOT_CAP - 1; i++) {
      mintSlot(makeBlob(i, false), `Slot ${i}`);
    }
    expect(readManifest().slots.length).toBe(SLOT_CAP - 1);

    // Build an archive with 5 slots in a separate, isolated store.
    const sideStore: SlotMeta[] = [];
    // Temporarily wipe, build the archive, then restore. We use a
    // detour through localStorage because exportAllSlots reads live
    // store state.
    const snapshot: Record<string, string> = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k) snapshot[k] = window.localStorage.getItem(k) ?? '';
    }
    window.localStorage.clear();
    primeActiveSlot();
    for (let i = 0; i < 5; i++) {
      sideStore.push(mintSlot(makeBlob(i, false), `Archive ${i}`));
    }
    const archive = exportAllSlots();

    // Restore original store contents.
    window.localStorage.clear();
    for (const [k, v] of Object.entries(snapshot)) {
      window.localStorage.setItem(k, v);
    }
    primeActiveSlot();
    const before = window.localStorage.getItem(MANIFEST_KEY);

    const result = importAllSlots(archive, 'merge');
    expect(result.error).toMatch(/exceed the/);
    expect(result.error).toContain('slot cap');
    expect(result.imported).toBe(0);
    // Disk unchanged.
    expect(window.localStorage.getItem(MANIFEST_KEY)).toBe(before);
    // Side-store metas reference: nothing else asserted, but typing
    // requires the local to be used somewhere.
    expect(sideStore.length).toBe(5);
  });

  it('replace mode hard-caps at SLOT_CAP and reports the overflow as skipped', () => {
    // Build an oversized archive by directly synthesizing the envelope
    // — we don't need to actually persist (SLOT_CAP + 5) slots first.
    const blobs: Record<string, AutosaveBlob> = {};
    const slots: SlotMeta[] = [];
    const overage = 5;
    for (let i = 0; i < SLOT_CAP + overage; i++) {
      const id = `archive${i.toString().padStart(2, '0')}`;
      blobs[id] = makeBlob(i, false);
      slots.push({
        id,
        name: `Archive ${i}`,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        totalItems: 2,
        comparisons: i,
        done: false,
      });
    }
    const archive = JSON.stringify({
      archiveVersion: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      manifest: { version: 1, activeId: null, slots },
      blobs,
    });

    const result = importAllSlots(archive, 'replace');
    expect(result.error).toBeUndefined();
    expect(result.imported).toBe(SLOT_CAP);
    expect(result.skipped).toBe(overage);
    expect(readManifest().slots.length).toBe(SLOT_CAP);
  });

  it('preserves the pinned flag through round-trip', () => {
    const metaA = mintSlot(makeBlob(1, false), 'Slot A');
    pinSlot(metaA.id, true);
    expect(readManifest().slots.find((s) => s.id === metaA.id)?.pinned).toBe(
      true,
    );

    const archive = exportAllSlots();

    window.localStorage.clear();
    primeActiveSlot();
    const result = importAllSlots(archive, 'merge');
    expect(result.error).toBeUndefined();

    const restored = readManifest().slots.find((s) => s.id === metaA.id);
    expect(restored?.pinned).toBe(true);
  });

  it('skips blobs whose meta has no matching entry in archive.blobs', () => {
    // Construct an envelope where the manifest references two slots
    // but only one has a blob attached. The orphan meta should be
    // counted as skipped, not imported.
    const goodBlob = makeBlob(2, false);
    const archive = JSON.stringify({
      archiveVersion: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      manifest: {
        version: 1,
        activeId: null,
        slots: [
          {
            id: 'orphan',
            name: 'Orphan',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            totalItems: 2,
            comparisons: 0,
            done: false,
          },
          {
            id: 'real',
            name: 'Real',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            totalItems: 2,
            comparisons: 2,
            done: false,
          },
        ],
      },
      blobs: { real: goodBlob },
    });

    const result = importAllSlots(archive, 'merge');
    expect(result.error).toBeUndefined();
    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(1);
    expect(readManifest().slots.find((s) => s.id === 'real')).toBeDefined();
    expect(readManifest().slots.find((s) => s.id === 'orphan')).toBeUndefined();
  });
});

describe('cloud slot index', () => {
  it('findSlotByCloudId returns the bound slot', () => {
    const meta = mintSlot(makeBlob(), 'Cloud sort');
    setCloudId(meta.id, 'drive-file-AAA');
    const found = findSlotByCloudId('drive-file-AAA');
    expect(found?.id).toBe(meta.id);
    expect(findSlotByCloudId('missing')).toBeUndefined();
  });

  it('buildLocalCloudSlotIndex keeps one entry per cloudId (manifest order wins)', () => {
    const a = mintSlot(makeBlob(), 'A');
    const b = mintSlot(makeBlob(), 'B');
    setCloudId(a.id, 'shared-drive-id');
    setCloudId(b.id, 'shared-drive-id');
    const index = buildLocalCloudSlotIndex();
    expect(index.size).toBe(1);
    const winner = findSlotByCloudId('shared-drive-id')?.id;
    expect(index.get('shared-drive-id')).toBe(winner);
    expect(winner).toBe(b.id);
  });
});

describe('unlinkCloudSlot', () => {
  it('rekeys the slot, clears cloud identity, and preserves local data', async () => {
    const sibling = mintSlot(makeBlob(2), 'Sibling');
    const originalBlob = makeBlob(7, true);
    const original = mintSlot(originalBlob, 'Cloud sort');
    updateSlotMeta(original.id, {
      pinned: true,
      cloudOptIn: true,
      cloudId: 'drive-file-old',
      cloudEtag: 'etag-old',
      cloudPushedAt: '2026-01-02T00:00:00.000Z',
      cloudUpdatedAt: '2026-01-02T00:00:00.000Z',
    });
    const siblingBefore = readManifest().slots.find((slot) => slot.id === sibling.id);
    const originalBefore = readManifest().slots.find((slot) => slot.id === original.id);

    const result = unlinkCloudSlot(original.id);

    expect(result).not.toBeNull();
    expect(result!.newId).not.toBe(original.id);
    expect(result!.manifest.activeId).toBe(result!.newId);
    expect(result!.manifest.slots.some((slot) => slot.id === original.id)).toBe(false);
    expect(result!.manifest.slots.find((slot) => slot.id === sibling.id)).toEqual(
      siblingBefore,
    );
    expect(result!.manifest.slots.find((slot) => slot.id === result!.newId)).toEqual({
      ...originalBefore,
      id: result!.newId,
      cloudOptIn: false,
      cloudId: undefined,
      cloudEtag: undefined,
      cloudPushedAt: undefined,
      cloudUpdatedAt: undefined,
    });
    expect(readSlotBlob(original.id)).toBeNull();
    expect(readSlotBlob(result!.newId)).toEqual(originalBlob);
    expect(readActiveSlot()).toEqual(originalBlob);
    expect(findSlotByCloudId('drive-file-old')).toBeUndefined();

    await flushStateStorageWrites();
    await _restartStateStorageForTesting();
    _resetSorterStorageCacheForTesting();
    await initializeSorterStorage();

    expect(readManifest().activeId).toBe(result!.newId);
    expect(readSlotBlob(original.id)).toBeNull();
    expect(readSlotBlob(result!.newId)).toEqual(originalBlob);
  });

  it('uses the new logical id when the detached slot is backed up again', () => {
    const original = mintSlot(makeBlob(), 'Cloud sort');
    setCloudPushed(original.id, {
      cloudId: 'drive-file-old',
      cloudEtag: 'etag-old',
      cloudPushedAt: '2026-01-02T00:00:00.000Z',
      cloudUpdatedAt: '2026-01-02T00:00:00.000Z',
    });

    const result = unlinkCloudSlot(original.id);
    expect(result).not.toBeNull();
    setCloudPushed(result!.newId, {
      cloudId: 'drive-file-new',
      cloudEtag: 'etag-new',
      cloudPushedAt: '2026-01-03T00:00:00.000Z',
      cloudUpdatedAt: '2026-01-03T00:00:00.000Z',
    });

    expect(findSlotByCloudId('drive-file-old')).toBeUndefined();
    expect(findSlotByCloudId('drive-file-new')?.id).toBe(result!.newId);
    expect(findSlotByCloudId('drive-file-new')?.id).not.toBe(original.id);
  });
});

describe('deriveAdoptedCloudSlotTimestamps', () => {
  const drivePast = '2026-01-02T03:04:05.000Z';

  it('uses the cloud file date for updatedAt (not the mint moment)', () => {
    const now = '2026-06-05T12:00:00.000Z';
    const ts = deriveAdoptedCloudSlotTimestamps(drivePast, now);
    expect(ts.updatedAt).toBe(drivePast);
    expect(ts.cloudUpdatedAt).toBe(drivePast);
    // "now" is later, so the local↔cloud sync stamp is now.
    expect(ts.cloudPushedAt).toBe(now);
  });

  it('keeps updatedAt <= cloudPushedAt so a fresh pull reads as synced', () => {
    const now = '2026-06-05T12:00:00.000Z';
    const ts = deriveAdoptedCloudSlotTimestamps(drivePast, now);
    // deriveSyncState flags "pending" when updatedAt > cloudPushedAt; the
    // adopted slot must NOT trip that.
    expect(ts.updatedAt > ts.cloudPushedAt).toBe(false);
  });

  it('clamps cloudPushedAt up to the cloud date under clock skew', () => {
    // Drive timestamp ahead of the local clock (skew / a device that
    // pushed from a faster clock). cloudPushedAt must still be >= the
    // cloud date so the synced invariant holds.
    const driveFuture = '2026-06-05T12:00:00.000Z';
    const now = '2026-06-05T11:59:59.000Z';
    const ts = deriveAdoptedCloudSlotTimestamps(driveFuture, now);
    expect(ts.cloudPushedAt).toBe(driveFuture);
    expect(ts.updatedAt > ts.cloudPushedAt).toBe(false);
  });

  it('produces an adopted slot that is recency-correct and synced end-to-end', () => {
    // Replicate the performSlotMint cloud-binding sequence: mint a slot,
    // stamp the cloud fields + opt-in, then re-stamp updatedAt from the
    // cloud date. The resulting meta must reflect the Drive date (so it
    // sorts by real recency, not "just now") and satisfy the synced
    // invariant (updatedAt <= cloudPushedAt).
    const meta = mintSlot(makeBlob(3, false), 'Pulled from cloud');
    const ts = deriveAdoptedCloudSlotTimestamps(drivePast, new Date().toISOString());
    setCloudPushed(meta.id, {
      cloudId: 'drive-file-AAAA',
      cloudEtag: 'etag-1',
      cloudPushedAt: ts.cloudPushedAt,
      cloudUpdatedAt: ts.cloudUpdatedAt,
    });
    setCloudOptIn(meta.id, true);
    updateSlotMeta(meta.id, { updatedAt: ts.updatedAt });

    const adopted = readManifest().slots.find((s) => s.id === meta.id);
    expect(adopted).toBeDefined();
    expect(adopted?.updatedAt).toBe(drivePast);
    expect(adopted?.cloudOptIn).toBe(true);
    expect(adopted?.cloudId).toBe('drive-file-AAAA');
    // Synced, not "local changes pending".
    expect((adopted?.updatedAt ?? '') > (adopted?.cloudPushedAt ?? '')).toBe(false);
  });
});

describe('per-slot cloud Pull metadata', () => {
  it('canonical hydration writes keep a cloud-pulled slot synced', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    const drivePast = '2026-01-02T03:04:05.000Z';
    const ts = deriveAdoptedCloudSlotTimestamps(
      drivePast,
      '2026-06-05T12:00:00.000Z',
    );
    setCloudPushed(slot.id, {
      cloudId: 'drive-1',
      cloudEtag: '1',
      cloudPushedAt: ts.cloudPushedAt,
      cloudUpdatedAt: ts.cloudUpdatedAt,
    });
    setCloudOptIn(slot.id, true);
    updateSlotMeta(slot.id, { updatedAt: ts.updatedAt });

    const base = makeBlob(0);
    const hydrated: AutosaveBlob = {
      ...base,
      items: {
        ...base.items,
        a: { ...base.items.a, label: 'Hydrated title' },
      },
    };
    persistCanonicalBlobOnLoad(slot.id, hydrated);
    scheduleAutosave(hydrated);
    await flushAutosave();

    const adopted = readManifest().slots.find((s) => s.id === slot.id);
    expect(deriveCloudSyncState(adopted!)).toBe('synced');
  });

  it('commits a pulled blob and sync metadata together (incl. Drive clock skew)', async () => {
    const slot = mintSlot(makeBlob(0), 'A');
    setCloudOptIn(slot.id, true);
    setCloudPushed(slot.id, {
      cloudId: 'drive-1',
      cloudEtag: '1',
      cloudPushedAt: '2026-01-01T00:00:00.000Z',
      cloudUpdatedAt: '2026-01-01T00:00:00.000Z',
    });

    const driveFuture = '2099-06-01T12:00:00.000Z';
    expect(await replaceSlotBlob(slot.id, makeBlob(9), {
      cloudId: 'drive-1',
      cloudEtag: '2',
      cloudUpdatedAt: driveFuture,
      displayName: 'Remote name',
    })).toBe(true);
    await refreshSorterStorageFromIndexedDb();

    const adopted = readManifest().slots.find((s) => s.id === slot.id);
    expect(adopted?.updatedAt).toBe(driveFuture);
    expect(adopted?.cloudPushedAt).toBe(driveFuture);
    expect(deriveCloudSyncState(adopted!)).toBe('synced');
  });
});

describe('multitab slot blob helpers', () => {
  it('rejects stale save callbacks without replacing the loaded slot’s pending edit', async () => {
    const a = mintSlot(makeBlob(1), 'A');
    const b = mintSlot(makeBlob(2), 'B');
    scheduleAutosave(makeBlob(3), b.id);
    scheduleAutosave(makeBlob(99), a.id);
    saveNow(makeBlob(100), a.id);
    scheduleAutosave(makeBlob(101), null);
    saveNow(makeBlob(102), null);
    await flushAutosave();
    await refreshSorterStorageFromIndexedDb();
    expect(readSlotBlob(a.id)?.progress.comparisons).toBe(1);
    expect(readSlotBlob(b.id)?.progress.comparisons).toBe(3);
  });

  it('keeps the loaded slot when boot effects replay after another tab resumes a slot', async () => {
    const a = mintSlot(makeBlob(1043), 'November');
    const b = mintSlot(makeBlob(1294), 'Full list');
    setActiveSlot(a.id);
    await flushStateStorageWrites();
    localStorage.setItem(ACTIVE_SORTER_SLOT_KEY, b.id);
    await refreshSorterStorageFromIndexedDb();
    expect(readManifest().activeId).toBe(b.id);
    scheduleAutosave(makeBlob(1044));
    await initializeSorterStorage();
    primeActiveSlot();
    await flushAutosave();
    await refreshSorterStorageFromIndexedDb();
    expect(readSlotBlob(b.id)?.progress.comparisons).toBe(1294);
    expect(readSlotBlob(a.id)?.progress.comparisons).toBe(1044);
    saveNow(makeBlob(1045));
    await flushAutosave();
    await refreshSorterStorageFromIndexedDb();
    expect(readSlotBlob(b.id)?.progress.comparisons).toBe(1294);
    expect(readSlotBlob(a.id)?.progress.comparisons).toBe(1045);
  });

  it('does not redirect pending or subsequent saves to another tab’s active slot', async () => {
    const a = mintSlot(makeBlob(1), 'A');
    const b = mintSlot(makeBlob(2), 'B');
    setActiveSlot(a.id);
    await flushStateStorageWrites();
    scheduleAutosave(makeBlob(3));
    localStorage.setItem(ACTIVE_SORTER_SLOT_KEY, b.id);
    await refreshSorterStorageFromIndexedDb();
    await flushAutosave();
    expect(readSlotBlob(a.id)?.progress.comparisons).toBe(3);
    saveNow(makeBlob(4));
    await flushAutosave();
    await refreshSorterStorageFromIndexedDb();
    expect(readSlotBlob(a.id)?.progress.comparisons).toBe(4);
    expect(readSlotBlob(b.id)?.progress.comparisons).toBe(2);
  });

  it('keeps both old slot bytes and metadata after a failed pull transaction', async () => {
    const slot = mintSlot(makeBlob(2), 'Original');
    setCloudId(slot.id, 'drive');
    await flushStateStorageWrites();
    _setStateStorageCommitErrorsForTesting([quotaError()]);
    expect(await replaceSlotBlob(slot.id, makeBlob(9), {
      cloudId: 'drive', cloudEtag: 'new', cloudUpdatedAt: slot.updatedAt, displayName: 'Remote',
    })).toBe(false);
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(2);
    await refreshSorterStorageFromIndexedDb();
    expect(readSlotBlob(slot.id)?.progress.comparisons).toBe(2);
    expect(readManifest().slots[0].name).toBe('Original');
    expect(readManifest().slots[0].cloudEtag).toBeUndefined();
  });

  it('keeps edits after an upload snapshot pending even within the same millisecond', async () => {
    const slot = mintSlot(makeBlob(1), 'A');
    setCloudOptIn(slot.id, true);
    saveNow(makeBlob(2));
    setCloudPushed(slot.id, {
      cloudId: 'drive', cloudEtag: '1', cloudUpdatedAt: slot.updatedAt, cloudPushedAt: slot.updatedAt,
    });
    await flushAutosave();
    expect(deriveCloudSyncState(readManifest().slots[0])).toBe('pending');
  });

  it('saveNow publishes a sorter revision after the durable write', async () => {
    const meta = mintSlot(makeBlob(0), 'writer test');
    setActiveSlot(meta.id);
    saveNow(makeBlob(2));
    await flushAutosave();
    expect(
      JSON.parse(localStorage.getItem(STATE_REVISION_KEY) ?? ''),
    ).toMatchObject({ scope: 'sorter', id: meta.id });
  });

  it('does not create legacy per-slot writer stamps', async () => {
    const meta = mintSlot(makeBlob(0), 'writer cleanup');
    setActiveSlot(meta.id);
    saveNow(makeBlob(3));
    await flushAutosave();
    const legacyWriterKey = `sorter:slot:${meta.id}:writer:v1`;
    expect(localStorage.getItem(legacyWriterKey)).toBeNull();
    deleteSlot(meta.id);
    expect(localStorage.getItem(legacyWriterKey)).toBeNull();
  });

  it('autosaveBlobsEqual ignores SaveFile createdAt wrapper', () => {
    const blob = makeBlob(4);
    const raw = JSON.stringify({
      version: 4,
      createdAt: '2026-01-01T00:00:00.000Z',
      ...blob,
    });
    const parsed = parseSlotBlobRaw(raw);
    expect(parsed).not.toBeNull();
    expect(autosaveBlobsEqual(blob, parsed!)).toBe(true);
  });

  it('isHarmlessCrossTabSlotBlobWrite is true for identical payloads', () => {
    const blob = makeBlob(9);
    const raw = JSON.stringify({
      version: 4,
      createdAt: '2026-07-12T00:00:00.000Z',
      ...blob,
    });
    expect(isHarmlessCrossTabSlotBlobWrite(blob, raw)).toBe(true);
  });

  it('isHarmlessCrossTabSlotBlobWrite is false when comparisons differ', () => {
    const memory = makeBlob(3);
    const disk = makeBlob(4);
    const raw = JSON.stringify({
      version: 4,
      createdAt: '2026-07-12T00:00:00.000Z',
      ...disk,
    });
    expect(isHarmlessCrossTabSlotBlobWrite(memory, raw)).toBe(false);
  });
});

describe('sorter quota recovery ordering', () => {
  it('clears disposable caches and retries before trimming undo history', async () => {
    const initial = makeBlob(0);
    const meta = mintSlot(initial, 'quota retry');
    setActiveSlot(meta.id);
    await flushStateStorageWrites();
    localStorage.setItem('tools-cache:legacy', 'refetchable');
    const updated: AutosaveBlob = {
      ...makeBlob(1),
      undoRing: Array.from({ length: 8 }, (_, index) => makeProgress(index)),
    };
    _setStateStorageCommitErrorsForTesting([quotaError()]);

    saveNow(updated);
    await flushAutosave();

    expect(localStorage.getItem('tools-cache:legacy')).toBeNull();
    expect(readSlotBlob(meta.id)?.undoRing).toHaveLength(8);
    expect(getLastAutosaveError()).toBeNull();
  });

  it('retains the existing undo trim fallback after the cache retry', async () => {
    const meta = mintSlot(makeBlob(0), 'undo fallback');
    setActiveSlot(meta.id);
    await flushStateStorageWrites();
    const updated: AutosaveBlob = {
      ...makeBlob(1),
      undoRing: Array.from({ length: 8 }, (_, index) => makeProgress(index)),
    };
    const recoveries: AutosaveRecovery[] = [];
    const unsubscribe = subscribeAutosaveError((_error, recovery) => {
      if (recovery) recoveries.push(recovery);
    });
    _setStateStorageCommitErrorsForTesting([quotaError(), quotaError()]);

    saveNow(updated);
    await flushAutosave();
    unsubscribe();

    expect(readSlotBlob(meta.id)?.undoRing).toHaveLength(5);
    expect(recoveries).toContainEqual({
      kind: 'trimmed-undo',
      newUndoRingLen: 5,
    });
  });

  it('retains oldest-unpinned-slot eviction after cache and undo recovery', async () => {
    const evicted = mintSlot(makeBlob(0), 'old unpinned');
    updateSlotMeta(evicted.id, {
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const active = mintSlot(makeBlob(0), 'active');
    setActiveSlot(active.id);
    await flushStateStorageWrites();
    const recoveries: AutosaveRecovery[] = [];
    const unsubscribe = subscribeAutosaveError((_error, recovery) => {
      if (recovery) recoveries.push(recovery);
    });
    _setStateStorageCommitErrorsForTesting([quotaError(), quotaError()]);

    saveNow(makeBlob(2));
    await flushAutosave();
    unsubscribe();

    expect(readManifest().slots.some((slot) => slot.id === evicted.id)).toBe(
      false,
    );
    expect(recoveries).toContainEqual({
      kind: 'evicted-slot',
      evicted: expect.objectContaining({ id: evicted.id }),
    });
  });
});

describe('sort versions persistence', () => {
  const versions = [
    {
      id: 'v1',
      createdAt: '2026-10-01T10:00:00.000Z',
      rankedIds: ['b', 'a'],
      items: { a: { label: 'Alpha' }, b: { label: 'Bravo' } },
    },
  ];

  it('round-trips versions through a save file and a slot blob', async () => {
    const blob = { ...makeBlob(1, true), versions };
    const raw = JSON.stringify({ version: 4, createdAt: 'x', ...blob });
    expect((await loadSaveFromFile(makeFakeFile(raw))).versions).toEqual(versions);
    const parsed = parseSlotBlobRaw(raw)!;
    expect(parsed.versions).toEqual(versions);
    expect(autosaveBlobsEqual(parsed, blob)).toBe(true);
  });

  it('carries versions through export all and restore', () => {
    mintSlot({ ...makeBlob(1, true), versions }, 'Versioned');
    const result = importAllSlots(exportAllSlots(), 'replace');
    expect(result.error).toBeUndefined();
    const [meta] = readManifest().slots;
    expect(readSlotBlob(meta!.id)?.versions).toEqual(versions);
  });

  it('loads saves without versions and omits the key', async () => {
    const raw = JSON.stringify({ version: 4, createdAt: 'x', ...makeBlob(1, true) });
    const blob = await loadSaveFromFile(makeFakeFile(raw));
    expect('versions' in blob).toBe(false);
    expect(autosaveBlobsEqual(blob, makeBlob(1, true))).toBe(true);
  });

  it('drops malformed versions instead of rejecting the save', async () => {
    const raw = JSON.stringify({
      version: 4,
      createdAt: 'x',
      ...makeBlob(1, true),
      versions: [{ createdAt: 'not a date', rankedIds: ['a'], items: { a: { label: 'A' } } }],
    });
    const blob = await loadSaveFromFile(makeFakeFile(raw));
    expect(blob.items.a?.label).toBe('Alpha');
    expect('versions' in blob).toBe(false);
  });
});
