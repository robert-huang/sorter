import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TierRankProvider, TierRankSetting } from '../TierRankSetting';
import { seedAsSorted } from '../../lib/insertionSort';
import { _resetStateStorageForTesting } from '../../lib/stateStorageDb';
import {
  _resetSorterStorageCacheForTesting,
  createSlot,
  flushStateStorageWrites,
} from '../../lib/storage';
import type { Item, SortVersion } from '../../lib/types';
import { SortHistoryPage } from '../SortHistoryPage';

const A: Item = { id: 'AAAAAAAAAAAAAQ', label: 'Alpha' };
const B: Item = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };
const C: Item = { id: 'QQQQQQQQQQQQQg', label: 'Gamma' };

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(async () => {
  await flushStateStorageWrites();
  localStorage.clear();
  await _resetStateStorageForTesting();
  _resetSorterStorageCacheForTesting();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  await flushStateStorageWrites();
  container.remove();
});

function doneBlob(order: Item[]) {
  const state = seedAsSorted(order);
  return { items: state.items, progress: state, undoRing: [] };
}

function saveFile(
  order: Item[],
  name: string,
  lastModified: number,
  done = true,
  createdAt = 'x',
): File {
  const blob = doneBlob(order);
  const text = JSON.stringify({
    version: 4,
    createdAt,
    ...blob,
    progress: { ...blob.progress, done },
  });
  return { name, lastModified, text: async () => text } as unknown as File;
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(document.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}

/** Opens a date field, types into its text box and presses Enter. */
async function typeDate(label: string, text: string): Promise<void> {
  await act(async () =>
    document.querySelector<HTMLButtonElement>(`[aria-label="Edit ${label}"]`)!.click(),
  );
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${label} text"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

async function upload(files: File[]): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    '[aria-label="Save files to import as versions"]',
  )!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('SortHistoryPage', () => {
  it('shows tier-only changes in the editor and hover text without counting rank moves', () => {
    const plain = { rankedIds: [A.id], items: { [A.id]: { label: A.label } } };
    const tier = { id: 's', label: 'S', count: 1 };
    const versions = [undefined, [tier], [tier, { id: 'a', label: 'A', count: 0 }], undefined]
      .map((tiers, i) => ({
        ...plain, tiers, id: String(i), createdAt: `2026-01-0${i + 1}T12:00:00.000Z`,
      }));
    act(() => {
      root.render(<SortHistoryPage versions={versions} onApply={vi.fn()} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    const toggles = Array.from(container.querySelectorAll('.sort-history-version-toggle'));
    const expected = ['Tiers removed', 'Tiers edited', 'Tiers added', 'First version'];
    expect(toggles.map(el => el.textContent?.replace(/^[▸▾]\s*/, ''))).toEqual(expected);
    expect(toggles.map(el => el.getAttribute('data-tooltip'))).toEqual(expected);
  });

  it('turns an uploaded save and a browser save into versions on the active save', async () => {
    const slot = createSlot(doneBlob([B, C, A]), 'Archived copy');
    expect(slot).not.toBeNull();
    const fileDate = Date.parse('2026-01-05T12:00:00');
    const existing: SortVersion = {
      id: 'current',
      createdAt: '2099-01-01T00:00:00.000Z',
      rankedIds: [A.id, B.id, C.id],
      items: { [A.id]: { label: 'Alpha' }, [B.id]: { label: 'Beta' }, [C.id]: { label: 'Gamma' } },
    };
    const onApply = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root.render(
        <SortHistoryPage versions={[existing]} onApply={onApply} onRename={vi.fn()} onClose={onClose} />,
      );
    });

    await upload([
      saveFile([C, B, A], 'january.json', fileDate),
      saveFile([A, C], 'unfinished.json', fileDate, false),
    ]);
    expect(document.body.textContent).toContain(
      'unfinished.json: in progress — only finished sorts can be imported',
    );

    await act(async () => button('Import sorter slot…').click());
    await act(async () => {
      document.querySelector<HTMLInputElement>('[aria-label="Select Archived copy"]')!.click();
    });
    await act(async () => button('Import 1 slot from browser').click());
    // The picker stays open with its selection cleared, ready for another import.
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Select Archived copy"]')?.checked,
    ).toBe(false);
    expect(button('Import from browser').disabled).toBe(true);

    const rows = Array.from(
      document.querySelectorAll(
        '[aria-label="Staged versions"] .sort-history-import-row .sort-history-import-name',
      ),
      (el) => el.textContent,
    );
    expect(rows).toEqual(['january', 'Archived copy']);
    expect(
      document.querySelector('[aria-label="Edit Date for january"]')?.textContent,
    ).toBe('2026-01-05 12:00');

    await act(async () => button('Save changes').click());
    expect(document.body.textContent).toContain('Adds 2 versions.');
    await act(async () => button('Confirm').click());

    const applied = onApply.mock.calls[0]![0] as SortVersion[];
    expect(applied.map((v) => v.rankedIds)).toEqual([
      [C.id, B.id, A.id],
      [B.id, C.id, A.id],
      [A.id, B.id, C.id],
    ]);
    expect(applied[0]!.createdAt).toBe(new Date(fileDate).toISOString());
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Saved · 3 versions');
  });

  it("dates a file by its saved time, not when it was downloaded", async () => {
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={[]} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    const downloaded = Date.parse('2026-11-02T09:59:00');
    await upload([
      saveFile([A, B], 'later.json', downloaded, true, '2026-10-24T02:04:00.000Z'),
      saveFile([B, A], 'earlier.json', downloaded, true, '2026-08-18T15:57:00.000Z'),
    ]);
    await act(async () => button('Save changes').click());
    await act(async () => button('Confirm').click());
    const applied = onApply.mock.calls[0]![0] as SortVersion[];
    expect(applied.map((v) => v.createdAt)).toEqual([
      '2026-08-18T15:57:00.000Z',
      '2026-10-24T02:04:00.000Z',
    ]);
  });

  it('applies an edited date and skips a ranking identical to its predecessor', async () => {
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={[]} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    await upload([
      saveFile([A, B], 'one.json', Date.parse('2026-02-01T08:00:00')),
      saveFile([A, B], 'two.json', Date.parse('2026-03-01T08:00:00')),
    ]);
    await typeDate('Date for one', '2025-12-24 18:30');
    const duplicateRows = Array.from(
      document.querySelectorAll('[aria-label="Staged versions"] li.is-duplicate'),
    ).map((row) => row.querySelector('.sort-history-import-name')?.textContent);
    expect(duplicateRows).toEqual(['two']);

    await act(async () => button('Save changes').click());
    expect(document.body.textContent).toContain('Adds 1 version; 1 identical ranking skipped.');
    await act(async () => button('Confirm').click());
    const applied = onApply.mock.calls[0]![0] as SortVersion[];
    expect(applied).toHaveLength(1);
    expect(applied[0]!.createdAt).toBe(new Date('2025-12-24T18:30').toISOString());
  });

  it("marks the staged copy, not the save's own, when a file repeats a version to the millisecond", async () => {
    const exact = '2026-11-09T18:18:43.154Z';
    const own: SortVersion = {
      id: 'vAAAAAAAAAAAAA',
      createdAt: exact,
      rankedIds: [A.id, B.id, C.id],
      items: { [A.id]: { label: A.label }, [B.id]: { label: B.label }, [C.id]: { label: C.label } },
    };
    const file = saveFile([A, B, C], 'copy.json', Date.parse('2026-11-10T23:26'), true, exact);
    act(() => {
      root.render(<SortHistoryPage versions={[own]} onApply={vi.fn()} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    await upload([file]);
    expect(document.querySelector('[aria-label="Recorded versions"] li.is-duplicate')).toBeNull();
    expect(
      document.querySelectorAll('[aria-label="Staged versions"] li.is-duplicate'),
    ).toHaveLength(1);
  });

  it("stages a file's current ranking once when it matches its newest version", async () => {
    const versionDate = new Date('2026-10-31T00:35').toISOString();
    const file = saveFile([A, B, C], 'matching.json', Date.parse('2026-10-31T00:37'));
    const text = JSON.parse(await file.text()) as Record<string, unknown>;
    text.versions = [
      {
        id: 'vAAAAAAAAAAAAA',
        createdAt: versionDate,
        rankedIds: [A.id, B.id, C.id],
        items: { [A.id]: { label: A.label }, [B.id]: { label: B.label }, [C.id]: { label: C.label } },
        live: true,
      },
    ];
    const withVersion = {
      name: 'matching.json',
      lastModified: Date.parse('2026-10-31T00:37'),
      text: async () => JSON.stringify(text),
    } as unknown as File;
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={[]} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    await upload([withVersion]);

    expect(document.querySelector('[aria-label="Staged versions"] li.is-duplicate')).toBeNull();
    expect(
      document.querySelector('[aria-label="Edit Date for matching"]')?.textContent,
    ).toBe('2026-10-31 00:35');
    await act(async () => button('Save changes').click());
    expect(document.body.textContent).toContain('Adds 1 version.');
    expect(document.body.textContent).not.toContain('identical ranking');
  });

  it('imports only the newest saved version after clearing all version checkboxes', async () => {
    const items = { [A.id]: { label: A.label }, [B.id]: { label: B.label } };
    const versions = [
      { id: 'old', name: 'Old', createdAt: '2026-01-01T00:00:00.000Z', rankedIds: [A.id], items },
      { id: 'new', name: 'Latest', createdAt: '2026-02-01T00:00:00.123Z', rankedIds: [B.id, A.id], items },
    ];
    createSlot({ ...doneBlob([A, B, C]), versions }, 'Archive');
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={[]} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    await act(async () => button('Import sorter slot…').click());
    await act(async () => document.querySelector<HTMLInputElement>('[aria-label="Select Archive"]')!.click());
    const boxes = document.querySelectorAll<HTMLInputElement>('.sort-results-import-versions input');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      if (!box.checked) await act(async () => box.click());
    }
    for (const box of boxes) await act(async () => box.click());
    expect(document.body.textContent).toContain('No versions selected — importing the newest version');
    await act(async () => button('Import 1 slot from browser').click());
    await act(async () => button('Save changes').click());
    await act(async () => button('Confirm').click());
    expect(onApply.mock.calls[0]![0]).toMatchObject([{
      name: 'Latest', createdAt: versions[1]!.createdAt, rankedIds: [B.id, A.id],
    }]);
  });

  it("keeps a browser slot's candidates when importing the newest version", async () => {
    const blob = doneBlob([A, B]);
    const versionDate = new Date('2026-10-31T00:35').toISOString();
    const slot = createSlot(
      {
        ...blob,
        items: { ...blob.items, [C.id]: C },
        progress: { ...blob.progress, unplacedIds: [C.id] },
        versions: [
          {
            id: 'vAAAAAAAAAAAAA',
            createdAt: versionDate,
            rankedIds: [A.id, B.id],
            unplacedIds: [C.id],
            items: { [A.id]: { label: A.label }, [B.id]: { label: B.label }, [C.id]: { label: C.label } },
            live: true,
          },
        ],
      },
      'With candidates',
    );
    expect(slot).not.toBeNull();
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={[]} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });

    await act(async () => button('Import sorter slot…').click());
    await act(async () => {
      document.querySelector<HTMLInputElement>('[aria-label="Select With candidates"]')!.click();
    });
    await act(async () => button('Import 1 slot from browser').click());
    await act(async () => button('Save changes').click());
    expect(document.body.textContent).toContain('Adds 1 version.');
    await act(async () => button('Confirm').click());

    const applied = onApply.mock.calls[0]![0] as SortVersion[];
    expect(applied.map((v) => [v.rankedIds, v.unplacedIds])).toEqual([[[A.id, B.id], [C.id]]]);
  });

  it('shows tier counts without editing controls on saved rankings', async () => {
    const version: SortVersion = {
      id: 'saved',
      createdAt: '2026-05-17T04:00:00Z',
      rankedIds: [A.id, B.id, C.id],
      items: { [A.id]: A, [B.id]: B, [C.id]: C },
      tiers: [
        { id: 'top', label: '10', count: 2 },
        { id: 'next', label: '9.5', count: 1 },
      ],
    };
    const renderHistory = (key: string) => act(() => {
      root.render(
        <TierRankProvider key={key}>
          <TierRankSetting />
          <SortHistoryPage versions={[version]} onApply={vi.fn()} onRename={vi.fn()} onClose={vi.fn()} />
        </TierRankProvider>,
      );
    });
    renderHistory('initial');
    await act(async () => container.querySelector<HTMLButtonElement>('.sort-history-version-toggle')!.click());
    expect(Array.from(container.querySelectorAll('.tier-divider'), (row) => row.textContent))
      .toEqual(['10 (2)', '9.5 (1)']);
    expect(container.textContent).not.toContain('Manage tiers');
    expect(container.querySelector('.tier-arrows')).toBeNull();
    const ranks = () => Array.from(container.querySelectorAll('.rank-num'), (row) => row.textContent);
    expect(ranks()).toEqual(['1', '2', '3']);
    await act(async () => container.querySelector<HTMLInputElement>('.settings-item input')!.click());
    expect(ranks()).toEqual(['1 (1)', '2 (2)', '1 (3)']);
    renderHistory('remounted');
    await act(async () => container.querySelector<HTMLButtonElement>('.sort-history-version-toggle')!.click());
    expect(ranks()).toEqual(['1 (1)', '2 (2)', '1 (3)']);
  });

  it('redates and deletes recorded versions, re-sorting on save', async () => {
    const snap = (id: string, createdAt: string, order: Item[]): SortVersion => ({
      id,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
    });
    const versions = [
      snap('one', new Date('2026-01-01T09:00').toISOString(), [A, B, C]),
      snap('two', new Date('2026-02-01T09:00').toISOString(), [B, A, C]),
      snap('three', new Date('2026-03-01T09:00').toISOString(), [C, B, A]),
      { ...snap('four', new Date('2026-04-01T09:00').toISOString(), [C, A, B]), live: true as const },
    ];
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={versions} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    const toggles = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.sort-history-version-toggle'),
    );
    expect(toggles.map((t) => t.textContent?.replace(/^[▸▾]\s*/, ''))).toEqual([
      // Swaps count both items; Gamma jumping to the top is one move.
      '↑1↓1',
      '↑1',
      '↑1↓1',
      'First version',
    ]);
    expect(
      Array.from(toggles[1]!.querySelectorAll('.sort-version-count'), (c) => c.getAttribute('aria-label')),
    ).toEqual(['1 up']);
    expect(toggles[1]!.getAttribute('data-tooltip')).toBe('Gamma ↑2 (#3 → #1)');
    await act(async () => toggles[1]!.click());
    // The count says only Gamma moved, but rows show every raw rank change.
    expect(
      Array.from(document.querySelectorAll('.sort-version-ranking-row'), (row) => row.textContent),
    ).toEqual(['1Gamma↑2', '2Beta↓1', '3Alpha↓1']);
    expect(
      Array.from(document.querySelectorAll('.sort-version-change.is-shift'), (c) => c.textContent),
    ).toEqual(['↓1', '↓1']);

    await typeDate('Date for version from 2026-01-01 09:00', '2026-02-15 09:00');
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Delete version from 2026-03-01 09:00"]')!
        .click(),
    );

    await act(async () => button('Save changes').click());
    expect(document.body.textContent).toContain('Deletes 1; redates 1.');
    await act(async () => button('Confirm').click());
    const applied = onApply.mock.calls[0]![0] as SortVersion[];
    expect(applied.map((v) => v.rankedIds)).toEqual([
      [B.id, A.id, C.id],
      [A.id, B.id, C.id],
      [C.id, A.id, B.id],
    ]);
    expect(applied.map((v) => v.live)).toEqual([undefined, undefined, true]);
  });

  it('scrolls an expanded version to the top of its row, not on collapse', async () => {
    const snap = (id: string, createdAt: string, order: Item[]): SortVersion => ({
      id,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
    });
    const versions = [
      snap('one', new Date('2026-01-01T09:00').toISOString(), [A, B, C]),
      snap('two', new Date('2026-02-01T09:00').toISOString(), [B, A, C]),
    ];
    const scrolled: Array<{ id: string | null; options: unknown }> = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
      scrolled.push({ id: this.getAttribute('data-version-id'), options });
    } as typeof Element.prototype.scrollIntoView;
    try {
      act(() => {
        root.render(<SortHistoryPage versions={versions} onApply={vi.fn()} onRename={vi.fn()} onClose={vi.fn()} />);
      });
      const toggles = document.querySelectorAll<HTMLButtonElement>('.sort-history-version-toggle');
      await act(async () => toggles[1]!.click());
      expect(scrolled).toEqual([{ id: 'one', options: { block: 'start', behavior: 'smooth' } }]);
      await act(async () => toggles[1]!.click());
      expect(scrolled).toHaveLength(1);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('saves a version name when the field loses focus, without Save changes', async () => {
    const snap = (id: string, createdAt: string, order: Item[], name?: string): SortVersion => ({
      id,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
      ...(name ? { name } : {}),
    });
    const versions = [
      snap('one', new Date('2026-01-01T09:00').toISOString(), [A, B, C]),
      snap('two', new Date('2026-02-01T09:00').toISOString(), [B, A, C], 'Old name'),
      snap('three', new Date('2026-03-01T09:00').toISOString(), [C, B, A], 'Clear me'),
    ];
    const onApply = vi.fn();
    const onRename = vi.fn();
    act(() => {
      root.render(
        <SortHistoryPage
          versions={versions}
          onApply={onApply}
          onRename={onRename}
          onClose={vi.fn()}
        />,
      );
    });
    const nameInput = (date: string) =>
      document.querySelector<HTMLInputElement>(`[aria-label="Name for version from ${date}"]`)!;
    expect(nameInput('2026-02-01 09:00').value).toBe('Old name');
    expect(button('Save changes').disabled).toBe(true);

    const setName = async (date: string, value: string) =>
      act(async () => {
        const input = nameInput(date);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.focus();
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const blur = async (date: string) => act(async () => nameInput(date).blur());

    await setName('2026-01-01 09:00', 'Winter');
    expect(onRename).not.toHaveBeenCalled();
    await blur('2026-01-01 09:00');
    expect(onRename).toHaveBeenLastCalledWith('one', 'Winter');

    await setName('2026-03-01 09:00', '');
    await blur('2026-03-01 09:00');
    expect(onRename).toHaveBeenLastCalledWith('three', '');

    // Unchanged (after trimming) or Escape-reverted names don't save.
    await setName('2026-02-01 09:00', ' Old name ');
    await blur('2026-02-01 09:00');
    await setName('2026-02-01 09:00', 'Discarded');
    await act(async () => {
      nameInput('2026-02-01 09:00').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(nameInput('2026-02-01 09:00').value).toBe('Old name');
    await blur('2026-02-01 09:00');

    expect(onRename).toHaveBeenCalledTimes(2);
    expect(button('Save changes').disabled).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('deleting the current version previews restoring the newest remaining ranking', async () => {
    const snap = (id: string, createdAt: string, order: Item[]): SortVersion => ({
      id,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
    });
    const versions = [
      snap('one', new Date('2026-01-01T09:00').toISOString(), [A, B, C]),
      { ...snap('two', new Date('2026-02-01T09:00').toISOString(), [C, B, A]), live: true as const },
    ];
    const onApply = vi.fn();
    act(() => {
      root.render(<SortHistoryPage versions={versions} onApply={onApply} onRename={vi.fn()} onClose={vi.fn()} />);
    });
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Delete version from 2026-02-01 09:00"]')!
        .click(),
    );
    await act(async () => button('Save changes').click());
    expect(document.body.textContent).toContain(
      'The ranking becomes the version from 2026-01-01 09:00; items it lacks are hidden.',
    );
    await act(async () => button('Confirm').click());
    const applied = onApply.mock.calls[0]![0] as SortVersion[];
    expect(applied.map((v) => v.rankedIds)).toEqual([[A.id, B.id, C.id]]);
  });

  it('shows Open in Bump Chart only while there are no unsaved changes', async () => {
    const existing: SortVersion = {
      id: 'current',
      createdAt: '2099-01-01T00:00:00.000Z',
      rankedIds: [A.id, B.id],
      items: { [A.id]: { label: 'Alpha' }, [B.id]: { label: 'Beta' } },
    };
    const onOpenInBumpChart = vi.fn();
    act(() => {
      root.render(
        <SortHistoryPage
          versions={[existing]}
          onApply={vi.fn()}
          onRename={vi.fn()}
          onClose={vi.fn()}
          onOpenInBumpChart={onOpenInBumpChart}
        />,
      );
    });

    await act(async () => button('Open in Bump Chart').click());
    expect(onOpenInBumpChart).toHaveBeenCalledTimes(1);

    await upload([saveFile([B, A], 'january.json', Date.parse('2026-01-05T12:00:00'))]);
    expect(() => button('Open in Bump Chart')).toThrow();
  });
});
