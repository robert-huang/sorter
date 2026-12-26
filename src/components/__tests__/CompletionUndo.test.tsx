import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../../App';
import { snapshotProgress } from '../../lib/engine';
import { initSort } from '../../lib/queueMergeSort';
import { snapshotFromRankedItems } from '../../lib/sortVersions';
import {
  _resetSorterStorageCacheForTesting, createSlot, flushAutosave,
  initializeSorterStorage, readSlotBlob,
} from '../../lib/storage';
import { _resetStateStorageForTesting } from '../../lib/stateStorageDb';

const scenarios = ['first', 'previous', 'live', 'duplicate'];
it.each(scenarios)('undoes a finish after resuming and records the replacement (%s)', async scenario => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  async function resume(key: string) {
    await act(async () => root.render(<App key={key} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.resume-cta button')!.click());
  }
  async function pick(key: string) {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    });
    await act(async () => flushAutosave());
  }
  try {
    await initializeSorterStorage();
    const a = { id: 'a', label: 'Alpha' };
    const b = { id: 'b', label: 'Beta' };
    const prior = snapshotFromRankedItems(
      scenario === 'duplicate' ? [a, b] : [a], '2026-01-01T00:00:00.000Z',
    )!;
    if (scenario === 'live') prior.live = true;
    const versions = scenario === 'first' ? [] : [prior];
    const state = initSort([a, b], { shuffleAtStart: false });
    const id = createSlot({
      items: state.items, progress: snapshotProgress(state), undoRing: [], versions,
    }, 'Ranking')!.meta.id;
    await resume('initial');
    await pick('ArrowLeft');
    const finished = readSlotBlob(id)!;
    expect(finished.progress.done).toBe(true);
    expect(finished.versions).toHaveLength(versions.length + (scenario === 'duplicate' ? 0 : 1));

    await resume('reloaded');
    await act(async () => container.querySelector<HTMLButtonElement>('.header-toolbar-left button')!.click());
    await act(async () => flushAutosave());
    const undone = readSlotBlob(id)!;
    expect(undone.progress.done).toBe(false);
    expect((undone.versions ?? []).map(v => v.id)).toEqual(versions.map(v => v.id));
    expect(undone.versions?.[0]?.live).toBe(versions[0]?.live);
    await pick('ArrowRight');
    const replacement = readSlotBlob(id)!;
    expect(replacement.versions).toHaveLength(versions.length + 1);
    const original = finished.versions![finished.versions!.length - 1]!;
    expect(replacement.versions![versions.length]!.rankedIds).toEqual([...original.rankedIds].reverse());
  } finally {
    await act(async () => root.unmount());
    container.remove();
    _resetSorterStorageCacheForTesting();
    await _resetStateStorageForTesting();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
