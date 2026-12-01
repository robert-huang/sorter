import { beforeEach, describe, expect, it } from 'vitest';
import {
  BUMP_CHART_HANDOFF_KEY,
  queueBumpChartHandoff,
  slotVersionImports,
  takeBumpChartHandoff,
} from '../bumpChartHandoff';
import { seedAsSorted } from '../insertionSort';
import { sortVersionItem } from '../sortVersionShape';
import { _resetStateStorageForTesting } from '../stateStorageDb';
import {
  _resetSorterStorageCacheForTesting,
  createSlot,
  flushStateStorageWrites,
} from '../storage';
import type { Item, SortVersion } from '../types';

const A: Item = { id: 'AAAAAAAAAAAAAQ', label: 'Alpha' };
const B: Item = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };

function version(order: Item[], createdAt: string, name?: string): SortVersion {
  return {
    id: createdAt,
    createdAt,
    rankedIds: order.map((it) => it.id),
    items: Object.fromEntries(order.map((it) => [it.id, sortVersionItem(it)])),
    ...(name ? { name } : {}),
  };
}

beforeEach(async () => {
  await flushStateStorageWrites();
  localStorage.clear();
  sessionStorage.clear();
  await _resetStateStorageForTesting();
  _resetSorterStorageCacheForTesting();
});

describe('bump chart handoff', () => {
  it('hands the slot id over once', () => {
    queueBumpChartHandoff('slot-1');
    expect(takeBumpChartHandoff()).toBe('slot-1');
    expect(takeBumpChartHandoff()).toBeNull();
  });

  it('drops a stale handoff', () => {
    queueBumpChartHandoff('slot-1');
    expect(takeBumpChartHandoff(Date.now() + 11 * 60 * 1000)).toBeNull();
    expect(sessionStorage.getItem(BUMP_CHART_HANDOFF_KEY)).toBeNull();
  });

  it('turns every saved version into an import, oldest first', () => {
    const state = seedAsSorted([A, B]);
    const created = createSlot(
      {
        items: state.items,
        progress: state,
        undoRing: [],
        versions: [
          version([A, B], '2026-10-05T09:00:00.000Z'),
          version([B, A], '2026-10-01T09:00:00.000Z', 'Autumn'),
        ],
      },
      'Top anime',
    );
    const handoff = slotVersionImports(created!.meta.id);
    expect(handoff?.slotName).toBe('Top anime');
    expect(handoff?.imports.map((entry) => entry.items.map(({ id }) => id))).toEqual([
      [B.id, A.id],
      [A.id, B.id],
    ]);
    expect(handoff?.imports[0]?.versionName).toBe('Autumn');
  });

  it('returns null for a slot without versions', () => {
    const state = seedAsSorted([A, B]);
    const created = createSlot({ items: state.items, progress: state, undoRing: [] }, 'Plain');
    expect(slotVersionImports(created!.meta.id)).toBeNull();
    expect(slotVersionImports('missing')).toBeNull();
  });
});
