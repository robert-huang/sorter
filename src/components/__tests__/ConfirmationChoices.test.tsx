import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { removeCloudSlot } from '../../lib/cloud';
import { seedAsSorted } from '../../lib/insertionSort';
import { _resetStateStorageForTesting } from '../../lib/stateStorageDb';
import {
  _resetSorterStorageCacheForTesting, createSlot, flushAutosave, flushStateStorageWrites,
  initializeSorterStorage, readManifest, readSettings, readSlotBlob, setCloudId, updateSettings,
} from '../../lib/storage';

vi.mock('../../lib/cloud', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/cloud')>(),
  removeCloudSlot: vi.fn(),
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await initializeSorterStorage();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  await flushStateStorageWrites();
  _resetSorterStorageCacheForTesting();
  await _resetStateStorageForTesting();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function slot(name: string) {
  const progress = seedAsSorted([{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }]);
  return createSlot({ progress, items: progress.items, undoRing: [] }, name)!.meta.id;
}

async function click(selector: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Missing ${selector}`);
  await act(async () => el.click());
}

async function button(text: string) {
  const el = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === text);
  if (!el) throw new Error(`Missing button ${text}`);
  await act(async () => el.click());
}

async function add(name: string) {
  await act(async () => root.render(<App key={name} />));
  await click('.resume-cta button');
  await button('+ Add items');
  const input = document.querySelector<HTMLInputElement>('#add-label')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('form:has(#add-label) button[type="submit"]');
}

it('remembers in-place edits for a second finished slot across mounts', async () => {
  slot('First');
  await add('Gamma');
  await click('#dont-ask-completed-edit');
  await button('Modify this slot');
  expect(readSettings().suppressCompletedSortEditConfirm).toBe('current');
  await act(async () => flushAutosave());
  const id = slot('Second');
  await add('Delta');
  await act(async () => flushAutosave());
  expect(readSlotBlob(id)!.progress.done).toBe(false);
  expect(readManifest().slots).toHaveLength(2);
});

it('honours the existing new-slot preference', async () => {
  updateSettings({ suppressCompletedSortEditConfirm: true });
  const id = slot('First');
  await add('Gamma');
  expect(readSlotBlob(id)!.progress.done).toBe(true);
  expect(readManifest().slots).toHaveLength(2);
});

it('does not remember a cancelled edit', async () => {
  slot('First');
  await add('Gamma');
  await click('#dont-ask-completed-edit');
  await button('Cancel');
  expect(readSettings().suppressCompletedSortEditConfirm).toBeUndefined();
});

it('keeps the local copy and asks again after a failed cloud deletion', async () => {
  vi.mocked(removeCloudSlot).mockRejectedValueOnce(new Error('Offline'));
  const id = slot('First');
  setCloudId(id, 'cloud1');
  await act(async () => root.render(<App />));
  await click('[aria-label="Settings"]');
  await click('[aria-label="Delete First"]');
  await click('#dont-ask-delete-slot');
  await button('Delete everywhere');
  expect(readSettings().cloudSlotDeleteChoice).toBeUndefined();
  expect(readSlotBlob(id)).not.toBeNull();
  await click('[aria-label="Delete First"]');
  expect(document.querySelector('#dont-ask-delete-slot')).not.toBeNull();
});

it('remembers start over as a new version independently and resets only confirmations', async () => {
  slot('First');
  updateSettings({ binarySearchJitter: true, suppressResetConfirm: true, confirmSortChoice: 'slot',
    suppressCompletedSortEditConfirm: true, cloudSlotDeleteChoice: 'device' });
  await act(async () => root.render(<App />));
  await click('.resume-cta button');
  await button('Start over');
  await click('#dont-ask-start-over');
  await button('New version');
  expect(readSettings().suppressStartOverConfirm).toBe('version');
  await click('[aria-label="Settings"]');
  await button('Databases');
  const details = document.querySelector<HTMLDetailsElement>('.storage-diagnostics details')!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  await button('Clear saved confirmation choices');
  expect(readSettings()).toEqual({ binarySearchJitter: true });
  expect(readManifest().slots).toHaveLength(1);
});

it('confirms the whole ranking in place, retaining the original and the changed result', async () => {
  const id = slot('First');
  await act(async () => root.render(<App />));
  await click('.resume-cta button');
  await button('Confirm sort');
  await click('[aria-label="Confirm sort confirmation"] input[type="checkbox"]');
  await button('New version');
  await act(async () => flushAutosave());
  expect(readSettings().confirmSortChoice).toBe('version');
  expect(readSlotBlob(id)!.progress.section).toMatchObject({ startRank: 1, endRank: 2 });
  expect(readSlotBlob(id)!.versions?.map(v => v.rankedIds)).toEqual([['a', 'b']]);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
  });
  await act(async () => flushAutosave());
  expect(readSlotBlob(id)!.versions?.map(v => v.rankedIds)).toEqual([['a', 'b'], ['b', 'a']]);
  expect(readManifest().slots).toHaveLength(1);
  await button('Confirm sort');
  await act(async () => flushAutosave());
  expect(readSlotBlob(id)!.progress.done).toBe(false);
});

it.each(['Remove from device', 'Delete everywhere'])('remembers %s separately from local deletion', async choice => {
  updateSettings({ suppressResetConfirm: true });
  setCloudId(slot('First'), 'cloud1');
  setCloudId(slot('Second'), 'cloud2');
  await act(async () => root.render(<App />));
  await click('[aria-label="Settings"]');
  await click('[aria-label="Delete First"]');
  await click('#dont-ask-delete-slot');
  await button(choice);
  await click('[aria-label="Delete Second"]');
  expect(readManifest().slots).toHaveLength(0);
  expect(vi.mocked(removeCloudSlot).mock.calls).toEqual(
    choice === 'Delete everywhere' ? [['cloud1'], ['cloud2']] : [],
  );
});
