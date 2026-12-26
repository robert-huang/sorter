import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  BumpChartPanel,
  applyBumpChartItemEdit,
  bumpChangePathEndpoints,
  bumpChartExportCanvasLayout,
  floatingRunBadgeX,
  focusGuidePath,
  bumpTimelineColumnAnchorX,
  bumpTimelinePathEndpoints,
  bumpTimelinePathMidpoint,
  exportChartPng,
  inferredMatchMarkerPosition,
} from '../panels/BumpChartPanel';
import {
  _clearToolsPreferencesForTesting,
  loadToolsPreferences,
  saveToolsPreferences,
} from '../toolsPreferences';
import {
  STATE_REVISION_KEY,
  _resetStateStorageForTesting,
} from '../../lib/stateStorageDb';
import { seedAsSorted } from '../../lib/insertionSort';
import type { Item } from '../../lib/types';
import {
  _resetSorterStorageCacheForTesting,
  createSlot,
  flushStateStorageWrites,
} from '../../lib/storage';
import {
  _resetBumpChartStorageCacheForTesting,
  flushBumpChartStorageWrites,
  saveActiveBumpChartWorkspace,
  saveNamedBumpChart,
  type BumpChartColumnSnapshot,
} from '../panels/bumpChartStorage';
import { _resetBumpChartImageMemoryCacheForTesting } from '../panels/bumpChartImageCache';
import * as bumpChartMalExportImages from '../panels/bumpChartMalExportImages';
import { BUMP_CHART_ZOOM_DEBOUNCE_MS } from '../panels/bumpChartZoom';
import { queueBumpChartHandoff } from '../../lib/bumpChartHandoff';

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
});

beforeEach(async () => {
  await flushBumpChartStorageWrites();
  await flushStateStorageWrites();
  localStorage.clear();
  await _resetStateStorageForTesting();
  _resetSorterStorageCacheForTesting();
  _resetBumpChartStorageCacheForTesting();
  _resetBumpChartImageMemoryCacheForTesting();
  bumpChartMalExportImages._resetBumpMalExportImagesForTesting();
  _clearToolsPreferencesForTesting();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  act(() => root.unmount());
  await flushBumpChartStorageWrites();
  await flushStateStorageWrites();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string, index = 0): HTMLButtonElement {
  const matches = Array.from(document.querySelectorAll('button')).filter(
    (candidate) => candidate.textContent?.trim() === label,
  );
  const match = matches[index];
  if (!(match instanceof HTMLButtonElement)) {
    throw new Error(`Missing button ${label} at index ${index}`);
  }
  return match;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const valueSetter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  valueSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function renameOrder(label: string, name: string): Promise<void> {
  await act(async () => {
    document
      .querySelector<HTMLButtonElement>(`[aria-label="Rename ${label}"]`)
      ?.click();
  });
  const input = document.querySelector<HTMLInputElement>(
    `[aria-label="Name ${label}"]`,
  );
  if (!input) {
    throw new Error(`Missing order name input for ${label}`);
  }
  await act(async () => {
    setInputValue(input, name);
  });
  await act(async () => {
    input.blur();
  });
}

function domRect(
  width: number,
  height: number,
  left = 0,
  top = 0,
): DOMRect {
  return {
    x: left,
    y: top,
    top,
    right: left + width,
    bottom: top + height,
    left,
    width,
    height,
    toJSON: () => ({}),
  };
}

function dispatchPointer(
  type: string,
  target: EventTarget,
  clientX: number,
  clientY = 0,
  pointerId = 1,
): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    clientX: { value: clientX },
    clientY: { value: clientY },
    pointerId: { value: pointerId },
  });
  target.dispatchEvent(event);
}

/** Lineage focused by hover or pin; the chart styles it with a stylesheet keyed on this attribute. */
function focusedLineage(): string | undefined {
  return document.querySelector<HTMLElement>('.bump-chart-grid--timeline')?.dataset
    .bumpFocusedLineage;
}

function lineageOf(element: Element | null | undefined): string | null {
  return (
    element?.getAttribute('data-bump-lineage') ??
    element?.getAttribute('data-bump-hover-lineage') ??
    null
  );
}

function isFocusActive(element: Element | null | undefined): boolean {
  const key = lineageOf(element);
  return key != null && key === focusedLineage();
}

function isFocusDimmed(element: Element | null | undefined): boolean {
  const focused = focusedLineage();
  return focused != null && lineageOf(element) !== focused;
}

async function renderSeededChart(columnIds: readonly string[][]): Promise<void> {
  await saveActiveBumpChartWorkspace({
    version: 2,
    view: 'chart',
    columns: columnIds.map((ids, index) => ({
      id: index === columnIds.length - 1 ? 'current' : `previous-${index + 1}`,
      kind: index === columnIds.length - 1 ? 'current' : 'previous',
      items: ids.map((id) => ({ item: { id, label: `Item ${id[0]}` }, logicalId: id })),
      hiddenItemIds: [],
      preserveCustomLabels: false,
    })),
    bestMatchByTitle: true,
    lastImportTab: 'single',
  });
  await act(async () => {
    root.render(
      <BumpChartPanel
        dbSyncRevision={0}
        onOpenMedia={vi.fn()}
        onOpenStaff={vi.fn()}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    button('Generate chart').click();
  });
}

function emptyWorkspaceColumn(
  id: string,
  kind: 'previous' | 'current',
): BumpChartColumnSnapshot {
  return {
    id,
    kind,
    items: [],
    hiddenItemIds: [],
    preserveCustomLabels: false,
  };
}

async function importSingle(sideIndex: number, label: string): Promise<void> {
  await act(async () => {
    button('Import ranked items', sideIndex).click();
  });
  expect(
    Array.from(document.querySelectorAll('[role="tab"]')).map((tab) =>
      tab.textContent?.trim(),
    ),
  ).toEqual(['Single', 'Multiple', 'AniList', 'Results']);
  const input = document.querySelector<HTMLInputElement>('#add-label');
  if (!input) {
    throw new Error('Single item label input was not rendered');
  }
  await act(async () => {
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    valueSetter?.call(input, label);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    button('Add').click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function createCompletedSlot(
  name: string,
  itemPrefix: string,
  items?: Item[],
): void {
  const state = seedAsSorted(
    items ?? [
      { id: `${itemPrefix}-a`, label: `${name} A` },
      { id: `${itemPrefix}-b`, label: `${name} B` },
    ],
  );
  const created = createSlot(
    {
      items: state.items,
      progress: state,
      undoRing: [],
    },
    name,
  );
  if (!created) {
    throw new Error(`Could not create completed slot ${name}`);
  }
}

async function importCompletedSlot(
  sideIndex: number,
  slotName: string,
  asNewOrder = false,
): Promise<void> {
  await act(async () => {
    button('Import ranked items', sideIndex).click();
  });
  const resultsTab = button('Results');
  if (resultsTab.getAttribute('aria-selected') !== 'true') {
    await act(async () => {
      resultsTab.click();
    });
  }
  const selector = document.querySelector<HTMLInputElement>(
    `[aria-label="Select ${slotName}"]`,
  );
  if (!selector) {
    throw new Error(`Missing completed slot ${slotName}`);
  }
  await act(async () => {
    selector.click();
  });
  await act(async () => {
    const importButton = button('Import ranked items (2)');
    if (asNewOrder) {
      const contextMenu = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
      });
      expect(importButton.dispatchEvent(contextMenu)).toBe(false);
      expect(contextMenu.defaultPrevented).toBe(true);
    } else {
      importButton.click();
    }
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('BumpChartPanel staging flow', () => {
  it('shows tier counts in staging and ends chart dividers before a rank-only order', async () => {
    const items = ['Steins;Gate', 'Toradora!', 'Chihayafuru'].map((label, i) => ({
      item: { id: `item-${i}`, label }, logicalId: `item-${i}`,
    }));
    await saveActiveBumpChartWorkspace({
      version: 2, view: 'staging', bestMatchByTitle: true, lastImportTab: 'sortresults',
      columns: [
        {
          ...emptyWorkspaceColumn('previous-1', 'previous'),
          items: items.map((entry, i) => ({
            ...entry, tier: { id: i ? 'b' : 'a', label: i ? '9.5' : '10' },
          })),
        },
        { ...emptyWorkspaceColumn('current', 'current'), name: 'Original', items },
      ],
    });
    await act(async () => {
      root.render(<BumpChartPanel dbSyncRevision={0} onOpenMedia={vi.fn()} onOpenStaff={vi.fn()} />);
    });
    await act(async () => {
      container.querySelectorAll<HTMLButtonElement>('.staged-panel-group-row').forEach(b => b.click());
    });
    const groups = container.querySelectorAll('.staged-panel-items');
    expect(Array.from(groups[0]!.querySelectorAll('.tier-divider'), el => el.textContent))
      .toEqual(['10 (1)', '9.5 (2)']);
    expect(groups[1]!.querySelector('.tier-divider')).toBeNull();
    expect(Array.from(groups[0]!.querySelectorAll('.staged-panel-item-rank'), el => el.textContent))
      .toEqual(['1', '2', '3']);
    await act(async () => button('Generate chart').click());
    expect(container.textContent).toContain('Rank only · Original');
    const dividers = container.querySelectorAll<HTMLElement>('.bump-chart-tier-name');
    expect(Array.from(dividers, el => el.style.gridColumn)).toEqual(['1 / 2', '1 / 2']);
    expect(container.querySelector('.bump-chart-tier-break--left')).toBeNull();
    const breaks = container.querySelectorAll<HTMLElement>('.bump-chart-tier-break--right');
    expect(breaks).toHaveLength(2);
    expect(breaks[0]!.dataset.bumpTooltip).toBe('Original has no tier data. Only ranks are shown.');
  });

  it('hydrates a canonical id and keeps the Bump logical id synchronized', () => {
    const hydrated = {
      id: 'anilist:123',
      label: 'Cached title',
      url: 'https://anilist.co/anime/123',
      imageUrl: 'https://example.com/123.jpg',
      source: { kind: 'anilist' as const, externalId: 123 },
      searchTokens: ['Cached title', 'English title'],
    };

    expect(
      applyBumpChartItemEdit(
        {
          item: { id: 'manual', label: 'Manual title' },
          logicalId: 'manual',
        },
        {
          id: hydrated.id,
          hydratedItem: hydrated,
          label: 'Explicit title',
        },
      ),
    ).toEqual({
      item: {
        ...hydrated,
        label: 'Explicit title',
        anilistLabelMode: 'custom',
      },
      logicalId: hydrated.id,
    });
  });

  it('places import actions in the order headings and counts in the staging headings', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const cards = container.querySelectorAll('.bump-chart-import-card');
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(
        card.querySelector('.bump-chart-import-heading > .btn')?.textContent,
      ).toContain('Import ranked items');
      expect(
        card.querySelector('.bump-chart-staging-heading')?.textContent,
      ).toContain('Staging area0 staged');
    }

    await importSingle(0, 'Before item');
    expect(
      cards[0]?.querySelector('.bump-chart-staging-heading')?.textContent,
    ).toContain('Staging area1 staged');
    const summary = cards[0]?.querySelector('.staged-panel-summary');
    expect(summary?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '1 unique item ready across 1 source',
    );
    expect(summary?.querySelector('.staged-panel-marked-count')).toBeNull();
    expect(summary?.querySelector('.staged-panel-marked-line')).toBeNull();
    expect(summary?.textContent).not.toContain('pre-ranked sublist');
    expect(summary?.textContent).not.toContain('marked for removal');

    await act(async () => {
      cards[0]
        ?.querySelector<HTMLButtonElement>('[aria-label="Hide Single item"]')
        ?.click();
    });
    expect(summary?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '0 unique items ready across 1 source · 1 hidden',
    );
    expect(
      cards[0]?.querySelector('[aria-label="Unhide Single item"]'),
    ).not.toBeNull();
    expect(
      cards[0]?.querySelector<HTMLButtonElement>(
        '[title="Remove every staged group"]',
      )?.textContent,
    ).toBe('Clear');
  });

  it('shows browser-save sort and search controls only in its results importer', async () => {
    createCompletedSlot('Zulu rankings', 'zulu');
    createCompletedSlot('Alpha rankings', 'alpha');
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      button('Import ranked items', 0).click();
    });
    await act(async () => {
      button('Results').click();
    });

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(
      dialog?.querySelector('[aria-label="Browser save sorting"]'),
    ).not.toBeNull();
    const search = dialog?.querySelector<HTMLInputElement>(
      '[aria-label="Search browser saves by name"]',
    );
    expect(search).not.toBeNull();
    expect(dialog?.textContent).not.toContain('2 importable · 0 selected');
    expect(
      Array.from(dialog?.querySelectorAll('button') ?? []).some(
        (candidate) => candidate.textContent?.trim() === 'Select all completed',
      ),
    ).toBe(false);

    await act(async () => {
      button('Title').click();
    });
    expect(
      Array.from(
        dialog?.querySelectorAll('.sort-results-import-row-title') ?? [],
      ).map((row) => row.textContent),
    ).toEqual(['Alpha rankings', 'Zulu rankings']);

    await act(async () => {
      setInputValue(search!, 'Zulu');
    });
    expect(
      Array.from(
        dialog?.querySelectorAll('.sort-results-import-row-title') ?? [],
      ).map((row) => row.textContent),
    ).toEqual(['Zulu rankings']);
  });

  it('names an empty panel from its first completed sorter slot', async () => {
    createCompletedSlot('Winter rankings', 'winter');
    createCompletedSlot('Spring rankings', 'spring');
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await importCompletedSlot(0, 'Winter rankings');
    let previousName = container.querySelector<HTMLButtonElement>(
      '[aria-label="Rename Previous order"]',
    );
    expect(previousName?.textContent).toBe('1. Winter rankings');

    await importCompletedSlot(0, 'Spring rankings');
    expect(previousName?.textContent).toBe('1. Winter rankings');

    const previousCard = container.querySelectorAll(
      '.bump-chart-import-card',
    )[0];
    await act(async () => {
      previousCard
        ?.querySelector<HTMLButtonElement>(
          '[title="Remove every staged group"]',
        )
        ?.click();
    });
    await renameOrder('Previous order', 'My snapshot');
    await importCompletedSlot(0, 'Spring rankings');
    previousName = container.querySelector<HTMLButtonElement>(
      '[aria-label="Rename Previous order"]',
    );
    expect(previousName?.textContent).toBe('1. My snapshot');
    await act(async () => {
      previousName?.click();
    });
    const previousNameInput = container.querySelector<HTMLInputElement>(
      '[aria-label="Name Previous order"]',
    );
    expect(previousNameInput?.value).toBe('My snapshot');
    await act(async () => {
      previousNameInput?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });

    await act(async () => {
      previousCard
        ?.querySelector<HTMLButtonElement>(
          '[title="Remove every staged group"]',
        )
        ?.click();
    });
    await importCompletedSlot(0, 'Spring rankings');
    previousName = container.querySelector<HTMLButtonElement>(
      '[aria-label="Rename Previous order"]',
    );
    expect(previousName?.textContent).toBe('1. Spring rankings');
  });

  it('imports two picked sort versions as columns, oldest first', async () => {
    const alpha = { id: 'AAAAAAAAAAAAAQ', label: 'Alpha' };
    const beta = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };
    const state = seedAsSorted([alpha, beta]);
    const version = (createdAt: string, order: Item[]) => ({
      id: `v-${createdAt}`,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
    });
    const created = createSlot(
      {
        items: state.items,
        progress: state,
        undoRing: [],
        versions: [
          version('2026-10-01T09:00:00', [beta, alpha]),
          version('2026-10-09T09:00:00', [alpha, beta]),
        ],
      },
      'Versioned',
    );
    expect(created).not.toBeNull();
    await act(async () => {
      root.render(
        <BumpChartPanel dbSyncRevision={0} onOpenMedia={vi.fn()} onOpenStaff={vi.fn()} />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      button('Import ranked items', 1).click();
    });
    const resultsTab = button('Results');
    if (resultsTab.getAttribute('aria-selected') !== 'true') {
      await act(async () => resultsTab.click());
    }
    await act(async () => {
      document.querySelector<HTMLInputElement>('[aria-label="Select Versioned"]')!.click();
    });
    const versionBoxes = Array.from(
      document.querySelectorAll<HTMLInputElement>('.sort-results-import-versions input'),
    );
    // Newest first in the checklist.
    expect(
      Array.from(document.querySelectorAll('.sort-results-import-versions label'), (l) =>
        l.textContent?.replace(/\s+/g, ' '),
      ),
    ).toEqual(['2026-10-09 09:00 · 2 items', '2026-10-01 09:00 · 2 items']);
    // Selecting the save checks every version.
    expect(versionBoxes.map((box) => box.checked)).toEqual([true, true]);
    await act(async () => {
      button('Import ranked items (4)').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const names = Array.from(
      container.querySelectorAll<HTMLElement>('.bump-chart-import-card'),
      (card) => card.querySelector('.bump-chart-order-name-button')?.textContent,
    );
    expect(names.slice(1)).toEqual(['2. Versioned · 2026-10-01', '3. Versioned · 2026-10-09']);
    const cardText = (index: number): string =>
      container.querySelectorAll<HTMLElement>('.bump-chart-import-card')[index]?.textContent ?? '';
    expect(cardText(0)).toContain('0 staged');
    expect(cardText(1)).toContain('2 staged');
    expect(cardText(2)).toContain('2 staged');
  });

  describe('version history handoff', () => {
    const alpha = { id: 'AAAAAAAAAAAAAQ', label: 'Alpha' };
    const beta = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };
    const version = (createdAt: string, order: Item[]) => ({
      id: `v-${createdAt}`,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
    });
    const queueVersionedSlot = (): void => {
      const state = seedAsSorted([alpha, beta]);
      const created = createSlot(
        {
          items: state.items,
          progress: state,
          undoRing: [],
          versions: [
            version('2026-10-01T09:00:00', [beta, alpha]),
            version('2026-10-09T09:00:00', [alpha, beta]),
          ],
        },
        'Versioned',
      );
      queueBumpChartHandoff(created!.meta.id);
    };
    const orderNames = (): (string | null | undefined)[] =>
      Array.from(
        container.querySelectorAll<HTMLElement>('.bump-chart-import-card'),
        (card) => card.querySelector('.bump-chart-order-name-button')?.textContent,
      );
    const renderPanel = async (): Promise<void> => {
      await act(async () => {
        root.render(
          <BumpChartPanel dbSyncRevision={0} onOpenMedia={vi.fn()} onOpenStaff={vi.fn()} />,
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      for (let i = 0; i < 5; i += 1) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
    };
    const seedOneOrder = async (): Promise<void> => {
      await saveActiveBumpChartWorkspace({
        version: 2,
        view: 'staging',
        columns: [
          emptyWorkspaceColumn('previous-1', 'previous'),
          {
            ...emptyWorkspaceColumn('current', 'current'),
            name: 'Existing',
            items: [{ item: alpha, logicalId: alpha.id }],
          },
        ],
        bestMatchByTitle: true,
        lastImportTab: 'single',
      });
      await flushBumpChartStorageWrites();
      _resetBumpChartStorageCacheForTesting();
    };

    afterEach(() => sessionStorage.clear());

    it('fills a blank chart with every version without asking', async () => {
      queueVersionedSlot();
      await renderPanel();
      expect(document.body.textContent).not.toContain('already has orders');
      expect(orderNames()).toEqual(['1. Versioned · 2026-10-01', '2. Versioned · 2026-10-09']);
    });

    it('asks before replacing a chart that has orders', async () => {
      await seedOneOrder();
      queueVersionedSlot();
      await renderPanel();
      expect(document.body.textContent).toContain('already has orders');
      await act(async () => {
        button('Replace').click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(orderNames()).toEqual(['1. Versioned · 2026-10-01', '2. Versioned · 2026-10-09']);
    });

    it('adds the versions after existing orders', async () => {
      await seedOneOrder();
      queueVersionedSlot();
      await renderPanel();
      await act(async () => {
        button('Add after').click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(orderNames().slice(1)).toEqual([
        '2. Existing',
        '3. Versioned · 2026-10-01',
        '4. Versioned · 2026-10-09',
      ]);
    });

    it('leaves the chart alone on cancel', async () => {
      await seedOneOrder();
      queueVersionedSlot();
      await renderPanel();
      await act(async () => button('Cancel').click());
      expect(orderNames().slice(1)).toEqual(['2. Existing']);
    });
  });

  it('inserts picked sort versions at the clicked column instead of the end', async () => {
    const alpha = { id: 'AAAAAAAAAAAAAQ', label: 'Alpha' };
    const beta = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };
    const state = seedAsSorted([alpha, beta]);
    const version = (createdAt: string, order: Item[]) => ({
      id: `v-${createdAt}`,
      createdAt,
      rankedIds: order.map((it) => it.id),
      items: Object.fromEntries(order.map((it) => [it.id, { label: it.label }])),
    });
    createSlot(
      {
        items: state.items,
        progress: state,
        undoRing: [],
        versions: [
          version('2026-10-01T09:00:00', [beta, alpha]),
          version('2026-10-09T09:00:00', [alpha, beta]),
        ],
      },
      'Versioned',
    );
    await act(async () => {
      root.render(
        <BumpChartPanel dbSyncRevision={0} onOpenMedia={vi.fn()} onOpenStaff={vi.fn()} />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      button('Import ranked items', 0).click();
    });
    const resultsTab = button('Results');
    if (resultsTab.getAttribute('aria-selected') !== 'true') {
      await act(async () => resultsTab.click());
    }
    await act(async () => {
      document.querySelector<HTMLInputElement>('[aria-label="Select Versioned"]')!.click();
    });
    await act(async () => {
      button('Import ranked items (4)').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const cards = Array.from(
      container.querySelectorAll<HTMLElement>('.bump-chart-import-card'),
    );
    const names = cards.map(
      (card) => card.querySelector('.bump-chart-order-name-button')?.textContent,
    );
    expect(names.slice(0, 2)).toEqual(['1. Versioned · 2026-10-01', '2. Versioned · 2026-10-09']);
    // The empty current order left after the versions is dropped.
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain('2 staged');
    expect(cards[1]!.textContent).toContain('2 staged');
  });

  it('imports a single picked sort version into the clicked column', async () => {
    const alpha = { id: 'AAAAAAAAAAAAAQ', label: 'Alpha' };
    const beta = { id: 'BBBBBBBBBBBBBQ', label: 'Beta' };
    const state = seedAsSorted([alpha, beta]);
    createSlot(
      {
        items: state.items,
        progress: state,
        undoRing: [],
        versions: [
          {
            id: 'v-1',
            createdAt: '2026-10-01T09:00:00',
            rankedIds: [beta.id, alpha.id],
            items: { [alpha.id]: { label: 'Alpha' }, [beta.id]: { label: 'Beta' } },
          },
        ],
      },
      'Versioned',
    );
    await act(async () => {
      root.render(
        <BumpChartPanel dbSyncRevision={0} onOpenMedia={vi.fn()} onOpenStaff={vi.fn()} />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await act(async () => {
      button('Import ranked items', 0).click();
    });
    const resultsTab = button('Results');
    if (resultsTab.getAttribute('aria-selected') !== 'true') {
      await act(async () => resultsTab.click());
    }
    await act(async () => {
      document.querySelector<HTMLInputElement>('[aria-label="Select Versioned"]')!.click();
    });
    await act(async () => {
      button('Import ranked items (2)').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const cards = Array.from(
      container.querySelectorAll<HTMLElement>('.bump-chart-import-card'),
    );
    expect(cards).toHaveLength(2);
    expect(cards[0]!.textContent).toContain('2 staged');
    expect(cards[1]!.textContent).toContain('0 staged');
  });

  it('right-click imports a sorter slot as a new trailing order without changing existing orders', async () => {
    createCompletedSlot('Imported rankings', 'imported', [
      {
        id: 'AAAAAAAAAAAAAQ',
        label: 'Imported rankings A',
        source: { kind: 'anilist', externalId: 1 },
        anilistLabelMode: 'custom',
        anilistLabelSource: {
          kind: 'media',
          titleFields: {
            id: 1,
            title_romaji: 'Canonical imported title',
            title_english: null,
            title_native: null,
          },
          format: 'TV',
        },
      },
      { id: 'BBBBBBBBBBBBBQ', label: 'Imported rankings B' },
    ]);
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await importSingle(0, 'Existing previous item');
    await renameOrder('Previous order', 'Existing previous');
    await importSingle(1, 'Existing current item');
    await renameOrder('Current order', 'Existing current');

    await importCompletedSlot(0, 'Imported rankings', true);
    const clearedImportButton = button('Import ranked items (0)');
    expect(clearedImportButton.disabled).toBe(true);
    expect(clearedImportButton.getAttribute('data-tooltip')).toBe(
      'Left-click to import into the selected order. Right-click to append as a new order, keep this dialog open, and clear the selection.',
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const importedCard = container.querySelectorAll<HTMLElement>(
      '.bump-chart-import-card',
    )[2];
    expect(
      importedCard?.querySelector<HTMLInputElement>(
        '.bump-chart-preserve-labels input',
      )?.checked,
    ).toBe(true);
    await act(async () => {
      dialog!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await Promise.resolve();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const cards = Array.from(
      container.querySelectorAll<HTMLElement>('.bump-chart-import-card'),
    );
    expect(cards).toHaveLength(3);
    expect(
      cards.map(
        (card) =>
          card.querySelector('.bump-chart-order-name-button')?.textContent,
      ),
    ).toEqual([
      '1. Existing previous',
      '2. Existing current',
      '3. Imported rankings',
    ]);
    await act(async () => {
      button('Generate chart').click();
    });
    const columnText = (columnIndex: number): string =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          `[data-bump-column-cell="${columnIndex}"]`,
        ),
        (cell) => cell.textContent ?? '',
      ).join(' ');
    expect(columnText(0)).toContain('Existing previous item');
    expect(columnText(0)).not.toContain('Existing current item');
    expect(columnText(1)).toContain('Existing current item');
    expect(columnText(1)).not.toContain('Imported rankings A');
    expect(columnText(2)).toContain('Imported rankings A');
    expect(columnText(2)).toContain('Imported rankings B');
  });

  it('edits order names in Bump staging and renders them in a chart header row', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const previousName =
      'Winter rankings with a deliberately long wrapped heading';
    await renameOrder('Previous order', previousName);
    await renameOrder('Current order', 'Spring rankings');

    const cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[0]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe(`1. ${previousName}`);
    expect(
      cards[1]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('2. Spring rankings');
    expect(
      cards[0]
        ?.querySelector('.bump-chart-order-name-button')
        ?.closest('.staged-panel'),
    ).toBeNull();

    await importSingle(0, 'Before item');
    await importSingle(1, 'Current item');
    await act(async () => {
      button('Generate chart').click();
    });

    const header = container.querySelector('.bump-chart-order-name-row');
    const names = Array.from(
      header?.querySelectorAll('.bump-chart-order-name') ?? [],
      (name) => name.textContent,
    );
    expect(names).toEqual([previousName, 'Spring rankings']);
    expect(
      Array.from(
        header?.querySelectorAll('.bump-chart-order-name-cell') ?? [],
        (cell) => cell.getAttribute('title'),
      ),
    ).toEqual([previousName, 'Spring rankings']);
    expect(
      header?.querySelectorAll('.bump-chart-order-name-corridor'),
    ).toHaveLength(1);
  });

  it('clears custom names with per-panel and global staged clears', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });

    await importSingle(0, 'Previous item');
    await renameOrder('Previous order', 'Named previous');
    let cards = container.querySelectorAll('.bump-chart-import-card');
    await act(async () => {
      cards[0]
        ?.querySelector<HTMLButtonElement>(
          '[title="Remove every staged group"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[0]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('1. Previous order');
    expect(cards[0]?.textContent).toContain('0 staged');

    await renameOrder('Previous order', 'Renamed previous');
    await renameOrder('Current order', 'Renamed current');
    await act(async () => {
      button('Clear all staged').click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      Array.from(
        cards,
        (card) =>
          card.querySelector('.bump-chart-order-name-button')?.textContent,
      ),
    ).toEqual(['1. Previous order', '2. Current order']);
  });

  it('keeps names attached while orders are promoted, moved, and removed', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });

    await importSingle(0, 'Previous item');
    await importSingle(1, 'Current item');
    await renameOrder('Current order', 'Named snapshot');
    let cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Move Current order up"]',
      )?.disabled,
    ).toBe(false);
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Move Current order down"]',
      )?.disabled,
    ).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Move Previous order 1 down"]',
      )?.disabled,
    ).toBe(false);
    await act(async () => {
      cards[0]
        ?.querySelector<HTMLButtonElement>('[aria-label="Hide Single item"]')
        ?.click();
    });
    expect(cards[0]?.textContent).toContain('1 hidden');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Move Current order up"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[0]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('1. Named snapshot');
    expect(cards[0]?.textContent).not.toContain('1 hidden');
    expect(
      cards[1]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('2. Current order');
    expect(cards[1]?.textContent).toContain('1 hidden');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Move Previous order 1 down"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[1]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('2. Named snapshot');
    expect(cards[0]?.textContent).toContain('1 hidden');
    expect(cards[1]?.textContent).not.toContain('1 hidden');

    await act(async () => {
      button('+').click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[1]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('2. Named snapshot');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Move Previous order 2 up"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[0]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('1. Named snapshot');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove Current order"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(
      cards[1]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('2. Current order');
    expect(
      cards[0]?.querySelector('.bump-chart-order-name-button')?.textContent,
    ).toBe('1. Named snapshot');
  });

  it('promotes the current order, reorders and removes it, and clears columns', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    const generateRow = container.querySelector('.bump-chart-generate-row');
    expect(
      Array.from(generateRow?.querySelectorAll('button') ?? []).map((element) =>
        element.textContent?.trim(),
      ),
    ).toEqual(['Clear all staged', 'Generate chart']);

    await importSingle(1, 'Promoted current');
    await act(async () => {
      button('+').click();
    });
    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(3);
    let cards = container.querySelectorAll('.bump-chart-import-card');
    expect(cards[1]?.textContent).toContain('1 staged');
    expect(cards[2]?.textContent).toContain('Current order');
    expect(cards[2]?.textContent).toContain('0 staged');
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Remove Previous order 2"]',
      )?.disabled,
    ).toBe(false);
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Remove Current order"]',
      )?.disabled,
    ).toBe(false);

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove Current order"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain('0 staged');
    expect(cards[1]?.textContent).toContain('Current order');
    expect(cards[1]?.textContent).toContain('1 staged');
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Remove Current order"]',
      )?.disabled,
    ).toBe(true);

    await act(async () => {
      button('+').click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(cards).toHaveLength(3);
    expect(cards[1]?.textContent).toContain('1 staged');
    expect(cards[2]?.textContent).toContain('0 staged');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Move Previous order 2 up"]',
        )
        ?.click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(cards[0]?.textContent).toContain('1 staged');
    expect(cards[1]?.textContent).toContain('0 staged');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove Previous order 1"]',
        )
        ?.click();
    });
    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(2);
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Remove Previous order 1"]',
      )?.disabled,
    ).toBe(true);

    await act(async () => {
      button('+').click();
      button('+').click();
    });
    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(4);
    await act(async () => {
      button('Clear all staged').click();
    });
    cards = container.querySelectorAll('.bump-chart-import-card');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain('Previous order');
    expect(cards[0]?.textContent).not.toContain('Previous order 1');
    expect(cards[1]?.textContent).toContain('Current order');
    expect(
      Array.from(cards).every((card) => card.textContent?.includes('0 staged')),
    ).toBe(true);
  });

  it('keeps a local add made before IndexedDB hydration completes', async () => {
    await saveActiveBumpChartWorkspace({
      version: 2,
      view: 'staging',
      columns: [
        emptyWorkspaceColumn('previous-1', 'previous'),
        emptyWorkspaceColumn('previous-2', 'previous'),
        emptyWorkspaceColumn('previous-3', 'previous'),
        emptyWorkspaceColumn('current', 'current'),
      ],
      bestMatchByTitle: true,
      lastImportTab: 'single',
    });
    await flushBumpChartStorageWrites();
    _resetBumpChartStorageCacheForTesting();

    act(() => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    act(() => {
      button('+').click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(3);
  });

  it('renders intermediate events and a pinned bridge across a lineage gap', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await act(async () => {
      button('+').click();
    });
    await importSingle(0, 'A');
    await importSingle(1, 'B');
    await importSingle(2, 'A');
    await act(async () => {
      button('Generate chart').click();
    });

    expect(container.querySelectorAll('.bump-chart-center-cell')).toHaveLength(2);
    const event = container.querySelector<HTMLElement>(
      '.bump-chart-event-label',
    );
    expect(event?.textContent).not.toContain('(+)-');
    expect(event?.textContent).not.toContain('-(x)');
    const eventNode = event?.querySelector('.bump-chart-event-node');
    expect(eventNode?.textContent).toContain('#1');
    expect(eventNode?.textContent).toContain('B');
    expect(
      eventNode?.querySelector('.bump-chart-rank')?.nextElementSibling,
    ).toBe(eventNode?.querySelector('.bump-chart-item-link'));
    expect(event?.getAttribute('title')).toBeNull();
    expect(
      event?.querySelector('.bump-chart-item-link')?.getAttribute('title'),
    ).toContain('B');
    expect(container.querySelectorAll('.bump-chart-node')).toHaveLength(2);

    const firstPath = container.querySelector<SVGPathElement>(
      '.bump-chart-path-hit',
    );
    const bridge = container.querySelector<SVGPathElement>(
      '.bump-chart-lineage-bridge',
    );
    expect(bridge?.classList.contains('is-active')).toBe(false);
    await act(async () => {
      firstPath?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 210));
    });
    expect(bridge?.classList.contains('is-active')).toBe(true);
    act(() => {
      firstPath?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(bridge?.classList.contains('is-active')).toBe(false);
    await act(async () => {
      firstPath?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(bridge?.classList.contains('is-active')).toBe(true);
    const bridgeSvg = bridge?.ownerSVGElement;
    expect(bridgeSvg?.classList.contains('bump-chart-bridge-svg')).toBe(true);
    expect(
      bridgeSvg?.previousElementSibling?.classList.contains('bump-chart-svg'),
    ).toBe(true);
    expect(bridgeSvg?.querySelector('.bump-chart-connection')).toBeNull();
    expect(
      isFocusDimmed(event),
    ).toBe(true);
    expect(event?.querySelector('.bump-chart-event-node')).not.toBeNull();

    await act(async () => {
      event?.querySelector<HTMLButtonElement>('.bump-chart-rank')?.click();
    });
    expect(document.querySelector('.modal-backdrop')).not.toBeNull();
    expect(isFocusDimmed(event)).toBe(true);
  });

  it('renders one separated inferred marker for every inferred lineage segment', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await act(async () => {
      button('+').click();
      button('+').click();
    });
    for (let columnIndex = 0; columnIndex < 4; columnIndex += 1) {
      await importSingle(columnIndex, 'Repeated title');
    }
    await act(async () => {
      button('Generate chart').click();
    });

    const markers = container.querySelectorAll<SVGGElement>(
      '.bump-chart-inferred-marker',
    );
    const connections = container.querySelectorAll<SVGGElement>(
      '.bump-chart-connection',
    );
    expect(connections).toHaveLength(3);
    expect(markers).toHaveLength(3);
    connections.forEach((connection) => {
      const marker = connection.querySelector('.bump-chart-inferred-marker');
      const icon = marker?.querySelector('.bump-chart-inferred-icon');
      expect(marker?.querySelector('title')?.textContent).toBe(
        'Inferred match from a normalized label',
      );
      expect(icon?.querySelectorAll('circle')).toHaveLength(1);
      expect(icon?.querySelectorAll('line')).toHaveLength(2);
    });
    expect(
      new Set(
        Array.from(markers, (marker) =>
          marker.closest('.bump-chart-connection'),
        ),
      ).size,
    ).toBe(3);
    expect(
      new Set(
        Array.from(
          connections,
          (connection) => connection.dataset.bumpLineage,
        ),
      ).size,
    ).toBe(1);
    expect(container.querySelectorAll('.bump-chart-node')).toHaveLength(2);
  });

  it('opens intermediate media labels without pinning their lineage', async () => {
    await saveNamedBumpChart(
      'Intermediate chart',
      {
        version: 2,
        view: 'chart',
        columns: [
          emptyWorkspaceColumn('previous-1', 'previous'),
          {
            id: 'previous-2',
            kind: 'previous',
            items: [
              {
                item: {
                  id: 'anilist:1',
                  label: 'Intermediate media',
                  imageUrl: 'https://example.invalid/cover.jpg',
                  url: 'https://anilist.co/anime/1',
                  source: { kind: 'anilist', externalId: 1 },
                },
                logicalId: 'AAAAAAAAAAAAAA',
              },
            ],
            hiddenItemIds: [],
            preserveCustomLabels: false,
          },
          emptyWorkspaceColumn('current', 'current'),
        ],
        bestMatchByTitle: true,
        lastImportTab: 'single',
      },
    );
    const onOpenMedia = vi.fn();
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={onOpenMedia}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      button('Load').click();
    });

    const eventNode = container.querySelector<HTMLElement>(
      '.bump-chart-event-node',
    );
    await act(async () => {
      eventNode?.querySelector<HTMLElement>('.bump-chart-label')?.click();
      eventNode?.querySelector<HTMLImageElement>('img')?.click();
    });
    expect(onOpenMedia).toHaveBeenCalledTimes(2);
    expect(onOpenMedia).toHaveBeenCalledWith(1, 'Intermediate media');
    expect(container.querySelector('.bump-chart-connection.is-active')).toBeNull();
    expect(document.querySelector('.modal-backdrop')).toBeNull();
  });

  it('stages a saved chart on right-click without rendering it', async () => {
    await saveNamedBumpChart(
      'Chart to stage',
      {
        version: 2,
        view: 'chart',
        columns: [
          {
            id: 'saved-previous',
            kind: 'previous',
            name: 'Earlier order',
            items: [
              {
                item: { id: 'saved-a', label: 'Saved previous item' },
                logicalId: 'AAAAAAAAAAAAAA',
              },
            ],
            hiddenItemIds: [],
            preserveCustomLabels: false,
          },
          {
            id: 'saved-current',
            kind: 'current',
            name: 'Latest order',
            items: [
              {
                item: { id: 'saved-b', label: 'Saved current item' },
                logicalId: 'BBBBBBBBBBBBBA',
              },
            ],
            hiddenItemIds: [],
            preserveCustomLabels: false,
          },
        ],
        bestMatchByTitle: true,
        lastImportTab: 'single',
      },
    );
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const loadButton = button('Load');
    expect(loadButton.getAttribute('data-tooltip')).toBe(
      'Left-click to render this chart. Right-click to load it into the staging area.',
    );
    const contextMenuEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    await act(async () => {
      loadButton.dispatchEvent(contextMenuEvent);
    });

    expect(contextMenuEvent.defaultPrevented).toBe(true);
    expect(container.querySelector('.bump-chart-grid--timeline')).toBeNull();
    expect(container.textContent).toContain('1. Earlier order');
    expect(container.textContent).toContain('2. Latest order');
    await act(async () => {
      container
        .querySelectorAll<HTMLButtonElement>('.staged-panel-group-row')
        .forEach((group) => group.click());
    });
    expect(container.textContent).toContain('Saved previous item');
    expect(container.textContent).toContain('Saved current item');
  });

  it('pins a lineage when its added or removed marker icon is clicked', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Removed item');
    await importSingle(1, 'Added item');
    await act(async () => {
      button('Generate chart').click();
    });

    const removedMarker = container.querySelector<SVGGElement>(
      '.bump-chart-change-marker--removed',
    );
    const addedMarker = container.querySelector<SVGGElement>(
      '.bump-chart-change-marker--added',
    );
    for (const [marker, connectedPathCoordinate] of [
      [removedMarker, 2],
      [addedMarker, 0],
    ] as const) {
      const connection = marker?.closest<SVGGElement>(
        '.bump-chart-connection',
      );
      const path = connection?.querySelector<SVGPathElement>('.bump-chart-path');
      const markerX = Number(marker?.querySelector('circle')?.getAttribute('cx'));
      const pathCoordinates =
        path
          ?.getAttribute('d')
          ?.match(/-?\d+(?:\.\d+)?/g)
          ?.map(Number) ?? [];
      expect(pathCoordinates[connectedPathCoordinate]).toBe(markerX);
      expect(
        path && marker
          ? path.compareDocumentPosition(marker) &
              Node.DOCUMENT_POSITION_FOLLOWING
          : 0,
      ).not.toBe(0);
    }
    await act(async () => {
      removedMarker
        ?.querySelector('line')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(
      isFocusActive(removedMarker?.closest('.bump-chart-connection')),
    ).toBe(true);

    await act(async () => {
      addedMarker
        ?.querySelector('line')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(
      isFocusActive(addedMarker?.closest('.bump-chart-connection')),
    ).toBe(true);
  });

  it('opens the item editor from a continuing intermediate rank node', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await act(async () => {
      button('+').click();
    });
    await importSingle(0, 'Continuous');
    await importSingle(1, 'Continuous');
    await importSingle(2, 'Continuous');
    await act(async () => {
      button('Generate chart').click();
    });

    const compactNode = container.querySelector<HTMLElement>(
      '.bump-chart-compact-node',
    );
    expect(compactNode?.dataset.label).toBe('Continuous');
    await act(async () => {
      compactNode?.click();
    });
    expect(document.querySelector('.modal-backdrop')).not.toBeNull();
    expect(container.querySelector('.bump-chart-connection.is-active')).toBeNull();
  });

  it('draws an unchanged run as one straight line and hides its middle pills when Simplified', async () => {
    await renderSeededChart([
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
    ]);

    const connections = container.querySelectorAll<SVGGElement>(
      '.bump-chart-connection',
    );
    expect(connections).toHaveLength(2);
    const path = connections[0]?.querySelector('.bump-chart-path');
    expect(path?.getAttribute('d')).toMatch(/^M \S+ \S+ H \S+$/u);
    expect(
      connections[0]?.dataset.bumpBadgeX?.split(' '),
    ).toHaveLength(2);
    expect(container.querySelectorAll('.bump-chart-compact-node')).toHaveLength(2);

    await act(async () => {
      saveToolsPreferences({ bumpChartStyle: 'simplified' });
    });
    expect(container.querySelectorAll('.bump-chart-compact-node')).toHaveLength(0);
    expect(container.querySelectorAll('.bump-chart-connection')).toHaveLength(2);
    expect(
      container.querySelector<SVGGElement>('.bump-chart-connection')?.dataset.bumpBadgeX
        ?.split(' '),
    ).toHaveLength(1);

    await act(async () => {
      container
        .querySelector('.bump-chart-connection')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelectorAll('.bump-chart-movement-badge')).toHaveLength(1);
  });

  it('keeps Simplified pills where a lineage moves', async () => {
    saveToolsPreferences({ bumpChartStyle: 'simplified' });
    await renderSeededChart([
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
      ['QQQQQQQQQQQQQQ', 'AAAAAAAAAAAAAA'],
      ['QQQQQQQQQQQQQQ', 'AAAAAAAAAAAAAA'],
    ]);

    expect(container.querySelectorAll('.bump-chart-compact-node')).toHaveLength(2);
  });

  it('focuses a lineage under one veil and redraws it above without touching other cells', async () => {
    await renderSeededChart([
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
      ['AAAAAAAAAAAAAA', 'QQQQQQQQQQQQQQ'],
    ]);
    const grid = container.querySelector<HTMLElement>('.bump-chart-grid');
    const pill = container.querySelector('.bump-chart-compact-node');
    const connection = container.querySelector<SVGGElement>('.bump-chart-connection');
    const key = connection!.dataset.bumpLineage!;
    expect(grid?.classList.contains('has-focus')).toBe(false);
    expect(container.querySelector('.bump-chart-focus-lines')).toBeNull();

    await act(async () => {
      connection?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(grid?.classList.contains('has-focus')).toBe(true);
    expect(grid?.dataset.bumpFocusedLineage).toBe(key);
    expect(container.querySelector('style')).toBeNull();
    expect(grid?.querySelector(':scope > .bump-chart-focus-veil')).not.toBeNull();
    expect(container.querySelector('.is-dimmed')).toBeNull();
    const overlay = container.querySelectorAll<SVGGElement>(
      '.bump-chart-focus-svg .bump-chart-connection',
    );
    expect(overlay.length).toBeGreaterThan(0);
    expect([...overlay].every((copy) => copy.dataset.bumpLineage === key)).toBe(true);
    const focusedCells = [
      ...container.querySelectorAll<HTMLElement>('[data-bump-hover-lineage].is-focus'),
    ];
    expect(focusedCells.length).toBeGreaterThan(0);
    expect(focusedCells.every((cell) => cell.dataset.bumpHoverLineage === key)).toBe(true);
    expect(
      focusedCells.every((cell) =>
        cell.closest('[data-bump-column-cell]')?.classList.contains('is-focus'),
      ),
    ).toBe(true);
    expect(container.querySelector('.bump-chart-compact-node')).toBe(pill);

    await act(async () => {
      container
        .querySelector('.bump-chart-center-cell')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('.bump-chart-focus-svg')).toBeNull();
    expect(container.querySelector('.is-focus')).toBeNull();
  });

  it('zooms the chart from the floating control and resets on click', async () => {
    await saveActiveBumpChartWorkspace({
      version: 2,
      view: 'chart',
      columns: [
        {
          id: 'previous-1',
          kind: 'previous',
          items: [
            {
              item: { id: 'AAAAAAAAAAAAAA', label: 'Zoomed item' },
              logicalId: 'AAAAAAAAAAAAAA',
            },
          ],
          hiddenItemIds: [],
          preserveCustomLabels: false,
        },
        {
          id: 'current',
          kind: 'current',
          items: [
            {
              item: { id: 'AAAAAAAAAAAAAA', label: 'Zoomed item' },
              logicalId: 'AAAAAAAAAAAAAA',
            },
          ],
          hiddenItemIds: [],
          preserveCustomLabels: false,
        },
      ],
      bestMatchByTitle: true,
      lastImportTab: 'single',
    });
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      button('Generate chart').click();
    });

    const scaler = container.querySelector<HTMLElement>(
      '.bump-chart-zoom-scaler',
    );
    const value = container.querySelector('.bump-chart-zoom-value');
    expect(value?.textContent).toBe('100%');
    expect(scaler?.style.zoom || '').toBe('');

    // Rapid steps update the label at once and apply to the chart once clicking pauses.
    vi.useFakeTimers();
    try {
      const zoomOut = container.querySelector<HTMLButtonElement>('[title="Zoom out"]')!;
      await act(async () => zoomOut.click());
      await act(async () => zoomOut.click());
      expect(value?.textContent).toBe('80%');
      expect(scaler?.style.zoom || '').toBe('');
      await act(async () => {
        vi.advanceTimersByTime(BUMP_CHART_ZOOM_DEBOUNCE_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(value?.textContent).toBe('80%');
    expect(scaler?.style.zoom || '').toBe('0.8');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[title="Reset zoom"]')
        ?.click();
    });
    expect(value?.textContent).toBe('100%');
    expect(scaler?.style.zoom || '').toBe('');
  });

  it('live-updates timeline matching after editing a logical id', async () => {
    await saveActiveBumpChartWorkspace({
      version: 2,
      view: 'chart',
      columns: [
        {
          id: 'previous-1',
          kind: 'previous',
          items: [
            {
              item: { id: 'AAAAAAAAAAAAAA', label: 'Before label' },
              logicalId: 'AAAAAAAAAAAAAA',
            },
          ],
          hiddenItemIds: [],
          preserveCustomLabels: false,
        },
        {
          id: 'current',
          kind: 'current',
          items: [
            {
              item: { id: 'BBBBBBBBBBBBBB', label: 'After label' },
              logicalId: 'AAAAAAAAAAAAAA',
            },
          ],
          hiddenItemIds: [],
          preserveCustomLabels: false,
        },
      ],
      bestMatchByTitle: true,
      lastImportTab: 'single',
    });
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      button('Generate chart').click();
    });

    expect(container.querySelectorAll('.bump-chart-connection')).toHaveLength(1);
    expect(
      container.querySelector('.bump-chart-connection')?.getAttribute('data-bump-tooltip'),
    ).toBe('After label');
    expect(container.querySelectorAll('.bump-chart-change-marker')).toHaveLength(
      0,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Edit rank 1: Before label"]',
        )
        ?.click();
    });
    await act(async () => {
      button('Show advanced').click();
    });
    const logicalIdInput = document.querySelector<HTMLInputElement>(
      '.edit-item-advanced input',
    );
    if (!logicalIdInput) {
      throw new Error('Logical ID input was not rendered');
    }
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      valueSetter?.call(logicalIdInput, 'QQQQQQQQQQQQQQ');
      logicalIdInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      button('Save').click();
    });

    expect(container.querySelectorAll('.bump-chart-connection')).toHaveLength(2);
    expect(container.querySelectorAll('.bump-chart-change-marker')).toHaveLength(
      2,
    );
  });

  it('keeps an expanded staged sublist open after an equivalent cross-tab refresh', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await importSingle(0, 'Before item');

    const stagedRow = container.querySelector<HTMLButtonElement>(
      '.staged-panel-group-row',
    );
    expect(stagedRow).not.toBeNull();
    await act(async () => {
      stagedRow?.click();
    });
    expect(stagedRow?.getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
      await flushBumpChartStorageWrites();
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: STATE_REVISION_KEY,
          newValue: JSON.stringify({
            scope: 'bump',
            id: 'active',
            source: 'another-tab',
          }),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      container
        .querySelector<HTMLButtonElement>('.staged-panel-group-row')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('does not revert a local add or remove from another tab active snapshot', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      button('+').click();
    });
    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(3);

    await act(async () => {
      await saveActiveBumpChartWorkspace({
        version: 2,
        view: 'staging',
        columns: [
          emptyWorkspaceColumn('previous-1', 'previous'),
          emptyWorkspaceColumn('current', 'current'),
        ],
        bestMatchByTitle: true,
        lastImportTab: 'single',
      });
    });
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: STATE_REVISION_KEY,
          newValue: JSON.stringify({
            scope: 'bump',
            id: 'active',
            source: 'another-tab',
          }),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(3);

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove Current order"]',
        )
        ?.click();
    });
    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(2);

    await act(async () => {
      await saveActiveBumpChartWorkspace({
        version: 2,
        view: 'staging',
        columns: [
          emptyWorkspaceColumn('previous-1', 'previous'),
          emptyWorkspaceColumn('previous-2', 'previous'),
          emptyWorkspaceColumn('previous-3', 'previous'),
          emptyWorkspaceColumn('current', 'current'),
        ],
        bestMatchByTitle: true,
        lastImportTab: 'single',
      });
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: STATE_REVISION_KEY,
          newValue: JSON.stringify({
            scope: 'bump',
            id: 'active',
            source: 'another-tab',
          }),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.querySelectorAll('.bump-chart-import-card')).toHaveLength(2);
  });

  it('remembers the last importer tab when reopened', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      button('Import ranked items').click();
    });
    await act(async () => {
      button('Results').click();
    });
    expect(button('Results').getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      button('Results').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(document.querySelector('.modal-backdrop')).toBeNull();

    await act(async () => {
      button('Import ranked items', 1).click();
    });
    expect(button('Results').getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      button('Results').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      root.unmount();
      await flushBumpChartStorageWrites();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      button('Import ranked items').click();
    });
    expect(button('Results').getAttribute('aria-selected')).toBe('true');
  });

  it('stages both sides and renders only after Generate chart', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('.bump-chart-grid')).toBeNull();
    await importSingle(0, 'Before item');
    await importSingle(1, 'After item');
    expect(container.textContent).toContain('1 staged');
    expect(container.querySelector('.bump-chart-grid')).toBeNull();

    await act(async () => {
      button('Generate chart').click();
    });
    expect(container.querySelector('.bump-chart-grid')).not.toBeNull();
    expect(container.querySelectorAll('.bump-chart-rank')).toHaveLength(2);
    expect(container.textContent).toContain('Return to staging');
    expect(container.textContent).toContain('Export PNG');
    expect(container.textContent).not.toContain('staged');

    await act(async () => {
      button('Return to staging').click();
    });
    expect(container.querySelector('.bump-chart-grid')).toBeNull();
    expect(container.textContent).toContain('From chart');
    const restoredGroups = container.querySelectorAll<HTMLButtonElement>(
      '.bump-chart-import-card .staged-panel-group-row',
    );
    await act(async () => {
      restoredGroups.forEach((group) => group.click());
    });
    expect(container.textContent).toContain('Before item');
    expect(container.textContent).toContain('After item');
  });

  it('keeps the highlighted lineage stable while drag-scrolling', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    for (const label of ['A', 'B', 'C']) {
      await importSingle(0, label);
    }
    for (const label of ['B', 'A', 'C']) {
      await importSingle(1, label);
    }
    await act(async () => {
      button('Generate chart').click();
    });

    const hitPaths = container.querySelectorAll<SVGPathElement>(
      '.bump-chart-path-hit',
    );
    expect(hitPaths).toHaveLength(3);
    expect(container.querySelector('.bump-chart-movement-badge')).toBeNull();

    vi.useFakeTimers();
    act(() => {
      hitPaths[0]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(199);
    });
    expect(container.querySelector('.bump-chart-movement-badge')).toBeNull();
    act(() => {
      hitPaths[0]?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      vi.advanceTimersByTime(1);
    });
    expect(container.querySelector('.bump-chart-movement-badge')).toBeNull();
    act(() => {
      hitPaths[0]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      vi.advanceTimersByTime(200);
    });
    const negativeBadge = container.querySelector<SVGGElement>(
      '.bump-chart-movement-badge',
    );
    expect(negativeBadge?.textContent).toBe('-1');
    expect(negativeBadge?.classList.contains('tool-score-tone--low')).toBe(true);
    expect(negativeBadge?.dataset.pngExclude).toBe('true');

    act(() => {
      hitPaths[1]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      vi.advanceTimersByTime(200);
    });
    const positiveBadge = container.querySelector<SVGGElement>(
      '.bump-chart-movement-badge',
    );
    expect(positiveBadge?.textContent).toBe('+1');
    expect(positiveBadge?.classList.contains('tool-score-tone--high')).toBe(
      true,
    );

    act(() => {
      hitPaths[2]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      vi.advanceTimersByTime(200);
    });
    const neutralBadge = container.querySelector<SVGGElement>(
      '.bump-chart-movement-badge',
    );
    expect(neutralBadge?.textContent).toBe('0');
    expect(neutralBadge?.classList.contains('tool-score-tone--high')).toBe(
      false,
    );
    expect(neutralBadge?.classList.contains('tool-score-tone--low')).toBe(
      false,
    );
    expect(
      neutralBadge?.parentElement?.previousElementSibling?.classList.contains(
        'bump-chart-focus-lines',
      ),
    ).toBe(true);
    const focusCopies = Array.from(
      container.querySelectorAll('.bump-chart-focus-svg .bump-chart-connection'),
    );

    const scroll = container.querySelector<HTMLElement>('.bump-chart-scroll');
    expect(scroll).not.toBeNull();
    Object.defineProperty(scroll, 'scrollWidth', {
      configurable: true,
      value: 1_000,
    });
    Object.defineProperty(scroll, 'clientWidth', {
      configurable: true,
      value: 200,
    });
    scroll!.scrollLeft = 100;
    act(() => {
      dispatchPointer('pointerdown', scroll!, 100);
      dispatchPointer('pointermove', scroll!, 60);
    });
    expect(scroll?.scrollLeft).toBe(140);
    expect(scroll?.classList.contains('is-drag-scroll-dragging')).toBe(true);
    expect(
      container.querySelector('.bump-chart-movement-badge'),
    ).toBe(neutralBadge);
    expect(
      Array.from(
        container.querySelectorAll('.bump-chart-focus-svg .bump-chart-connection'),
      ),
    ).toEqual(focusCopies);

    act(() => {
      dispatchPointer('pointerup', window, 60);
      scroll?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(scroll?.classList.contains('is-drag-scroll-dragging')).toBe(false);
    expect(
      container.querySelector('.bump-chart-movement-badge'),
    ).toBe(neutralBadge);
  });

  it('pins from paths, nodes and label rows, but not from item links', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    for (const label of ['A', 'B']) {
      await importSingle(0, label);
    }
    for (const label of ['B', 'A']) {
      await importSingle(1, label);
    }
    await act(async () => {
      button('Generate chart').click();
    });

    expect(
      container.querySelectorAll(
        '[aria-label="Inferred match from a normalized label"]',
      ).length,
    ).toBe(2);
    const inferredMarkers = container.querySelectorAll<SVGGElement>(
      '.bump-chart-inferred-marker',
    );
    expect(inferredMarkers[0]?.dataset.preferredPathPosition).toBe('0.95');
    expect(Number(inferredMarkers[0]?.dataset.pathPosition)).toBeLessThanOrEqual(
      0.95,
    );
    expect(
      inferredMarkers[0]?.querySelector('.bump-chart-inferred-icon'),
    ).not.toBeNull();
    expect(inferredMarkers[0]?.querySelector('text')).toBeNull();
    expect(inferredMarkers[0]?.querySelector('title')?.textContent).toBe(
      'Inferred match from a normalized label',
    );
    expect(inferredMarkers[0]?.getAttribute('tabindex')).toBe('0');
    const connections = container.querySelectorAll<SVGGElement>(
      '.bump-chart-connection',
    );
    const hitPaths = container.querySelectorAll<SVGPathElement>(
      '.bump-chart-path-hit',
    );

    await act(async () => {
      hitPaths[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      hitPaths[0]?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(isFocusActive(connections[0])).toBe(true);
    expect(isFocusDimmed(connections[1])).toBe(true);
    expect(container.querySelector('.bump-chart-movement-badge')).not.toBeNull();

    await act(async () => {
      hitPaths[1]?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(isFocusActive(connections[0])).toBe(true);
    expect(isFocusActive(connections[1])).toBe(false);

    const secondLineageLabel =
      container.querySelectorAll<HTMLElement>('.bump-chart-item-link')[1];
    expect(secondLineageLabel?.hasAttribute('data-bump-lineage')).toBe(false);
    await act(async () => {
      secondLineageLabel?.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
      secondLineageLabel?.dispatchEvent(
        new MouseEvent('mouseout', { bubbles: true }),
      );
    });
    // A label with nothing to open pins its lineage like the rest of its row.
    expect(secondLineageLabel?.classList.contains('bump-chart-item-link--inert')).toBe(true);
    expect(
      secondLineageLabel?.closest<HTMLElement>('.bump-chart-label-cell')?.dataset.bumpLineage,
    ).toBe(connections[1]?.dataset.bumpLineage);
    expect(isFocusActive(connections[0])).toBe(false);
    expect(isFocusActive(connections[1])).toBe(true);

    const nodes = container.querySelectorAll<SVGCircleElement>(
      '.bump-chart-node',
    );
    await act(async () => {
      nodes[2]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(isFocusActive(connections[1])).toBe(true);

    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(isFocusActive(connections[1])).toBe(true);

    await act(async () => {
      container
        .querySelector('.bump-chart-center-cell')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(
      container.querySelector('.bump-chart-connection.is-active'),
    ).toBeNull();
    expect(
      container.querySelector('.bump-chart-connection.is-dimmed'),
    ).toBeNull();
  });

  it('reacts to Best match by title changes for an existing chart', async () => {
    saveToolsPreferences({ bumpChartBestMatchByTitle: false });
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Same title');
    await importSingle(1, 'Same title');
    await act(async () => {
      button('Generate chart').click();
    });

    expect(container.querySelectorAll('.bump-chart-connection')).toHaveLength(2);
    expect(container.querySelector('.bump-chart-inferred-marker')).toBeNull();

    await act(async () => {
      saveToolsPreferences({ bumpChartBestMatchByTitle: true });
    });
    expect(container.querySelectorAll('.bump-chart-connection')).toHaveLength(1);
    expect(container.querySelector('.bump-chart-inferred-marker')).not.toBeNull();
  });

  it('shrinks the SVG after zoom without retaining its old scroll height', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Before');
    await importSingle(1, 'After');
    await act(async () => {
      button('Generate chart').click();
    });

    const grid = container.querySelector<HTMLElement>('.bump-chart-grid');
    const row = container.querySelector<HTMLElement>('.bump-chart-row');
    const center = container.querySelector<HTMLElement>(
      '.bump-chart-center-cell',
    );
    if (!grid || !row || !center) {
      throw new Error('Bump Chart geometry was not rendered');
    }
    let gridHeight = 240;
    vi.spyOn(grid, 'getBoundingClientRect').mockImplementation(() =>
      domRect(1_000, gridHeight),
    );
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(domRect(1_000, 64));
    vi.spyOn(center, 'getBoundingClientRect').mockReturnValue(
      domRect(280, 64, 360),
    );
    Object.defineProperty(grid, 'scrollHeight', {
      configurable: true,
      value: 600,
    });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(
      container.querySelector<SVGSVGElement>('.bump-chart-svg')?.style.height,
    ).toBe('240px');

    gridHeight = 120;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(
      container.querySelector<SVGSVGElement>('.bump-chart-svg')?.style.height,
    ).toBe('120px');
  });

  it('opens the sorter edit modal from a generated rank number', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Left');
    await importSingle(1, 'Right');
    await act(async () => {
      button('Generate chart').click();
    });
    await act(async () => {
      button('#1', 0).click();
    });
    expect(document.querySelector('.modal-backdrop')).not.toBeNull();
    expect(document.body.textContent).toContain('Edit item');
  });

  it('uses sorter staging groups and exposes duplicate rows that will be skipped', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Duplicate');
    await importSingle(0, 'Duplicate');

    expect(container.textContent).toContain(
      '1 duplicate entry across sources',
    );
    const groups = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '.bump-chart-import-card:first-of-type .staged-panel-group-row',
      ),
    );
    expect(groups).toHaveLength(2);
    await act(async () => {
      groups.forEach((group) => group.click());
    });
    expect(container.textContent).toContain('duplicate — will be skipped');
  });

  it('hides staged groups and allows restoring them', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Restore me');
    const remove = container.querySelector<HTMLButtonElement>(
      '.bump-chart-import-card:first-of-type .staged-panel-group-remove',
    );
    expect(remove).not.toBeNull();

    await act(async () => {
      remove?.click();
    });
    expect(container.textContent).toContain(
      '0 unique items ready across 1 source · 1 hidden',
    );
    const undo = container.querySelector<HTMLButtonElement>(
      '.bump-chart-import-card:first-of-type .staged-panel-group-undo',
    );
    expect(undo).not.toBeNull();

    await act(async () => {
      undo?.click();
    });
    expect(container.textContent).toContain('1 unique item ready across 1 source');
    expect(container.textContent).not.toContain('0 hidden');
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '.bump-chart-import-card:first-of-type .staged-panel-group-row',
        )
        ?.click();
    });
    expect(container.textContent).toContain('Restore me');
  });

  it('restores individually removed items and excludes marked items on generation', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Keep');
    await importSingle(0, 'Remove me');
    const leftGroups = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '.bump-chart-import-card:first-of-type .staged-panel-group-row',
      ),
    );
    await act(async () => {
      leftGroups[1]?.click();
    });
    const removeItem = container.querySelector<HTMLButtonElement>(
      '.bump-chart-import-card:first-of-type .staged-panel-item-remove',
    );
    expect(removeItem).not.toBeNull();

    await act(async () => {
      removeItem?.click();
    });
    const undoItem = container.querySelector<HTMLButtonElement>(
      '.bump-chart-import-card:first-of-type .staged-panel-item-undo',
    );
    expect(undoItem).not.toBeNull();
    await act(async () => {
      undoItem?.click();
    });
    expect(
      container.querySelector(
        '.bump-chart-import-card:first-of-type .staged-panel-item-undo',
      ),
    ).toBeNull();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '.bump-chart-import-card:first-of-type .staged-panel-item-remove',
        )
        ?.click();
    });
    await importSingle(1, 'Keep');
    await act(async () => {
      button('Generate chart').click();
    });
    expect(container.querySelector('.bump-chart-grid')).not.toBeNull();
    expect(container.querySelector('.bump-chart-grid')?.textContent).not.toContain(
      'Remove me',
    );
  });

  it('soft-hides only the selected endpoint of a matched lineage', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Matched item');
    await importSingle(1, 'Matched item');
    await act(async () => {
      button('Generate chart').click();
    });
    await act(async () => {
      button('#1', 0).click();
    });
    expect(button('Remove')).toBeTruthy();

    await act(async () => {
      button('Remove').click();
    });
    expect(container.querySelectorAll('.bump-chart-rank')).toHaveLength(1);
    expect(
      container.querySelector('.bump-chart-change-marker--added'),
    ).not.toBeNull();

    await act(async () => {
      button('Return to staging').click();
    });
    const restoredGroups = container.querySelectorAll<HTMLButtonElement>(
      '.bump-chart-import-card .staged-panel-group-row',
    );
    await act(async () => {
      restoredGroups.forEach((group) => group.click());
    });
    expect(container.textContent).toContain('Matched item');
    const restoreButtons = container.querySelectorAll<HTMLButtonElement>(
      '.staged-panel-item-undo',
    );
    expect(restoreButtons).toHaveLength(1);
    await act(async () => {
      restoreButtons.forEach((restore) => restore.click());
    });
    await act(async () => {
      button('Generate chart').click();
    });
    expect(container.querySelectorAll('.bump-chart-rank')).toHaveLength(2);
  });

  it('soft-hides only an unmatched item and collapses the visible ranks', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await importSingle(0, 'Still ranked');
    await importSingle(0, 'Removed item');
    await importSingle(1, 'Still ranked');
    await act(async () => {
      button('Generate chart').click();
    });
    await act(async () => {
      button('#2').click();
    });
    await act(async () => {
      button('Remove').click();
    });

    expect(container.querySelectorAll('.bump-chart-rank')).toHaveLength(2);
    expect(container.querySelector('.bump-chart-grid')?.textContent).not.toContain(
      'Removed item',
    );
    expect(
      Array.from(container.querySelectorAll('.bump-chart-rank')).map(
        (rank) => rank.textContent,
      ),
    ).toEqual(['#1', '#1']);
  });

  it('restores an autosaved generated workspace to staging after remounting', async () => {
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await act(async () => {
      button('+').click();
    });
    await importSingle(0, 'Autosaved oldest');
    await importSingle(1, 'Autosaved previous');
    await importSingle(2, 'Autosaved current');
    await act(async () => {
      button('Generate chart').click();
    });

    await act(async () => {
      root.unmount();
      await flushBumpChartStorageWrites();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('.bump-chart-grid')).toBeNull();
    expect(container.textContent).toContain('From chart');
    const restoredGroups = container.querySelectorAll<HTMLButtonElement>(
      '.bump-chart-import-card .staged-panel-group-row',
    );
    expect(restoredGroups).toHaveLength(3);
    await act(async () => {
      restoredGroups.forEach((group) => group.click());
    });
    expect(container.textContent).toContain('Autosaved oldest');
    expect(container.textContent).toContain('Autosaved previous');
    expect(container.textContent).toContain('Autosaved current');
  });

  it('saves, loads, restores settings from, and deletes a named chart', async () => {
    saveToolsPreferences({ bumpChartBestMatchByTitle: false });
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await renameOrder('Previous order', 'Saved baseline');
    await renameOrder('Current order', 'Saved current');
    await importSingle(0, 'Named before');
    await importSingle(1, 'Named after');
    await act(async () => {
      button('Generate chart').click();
    });
    await act(async () => {
      button('#1', 0).click();
    });
    await act(async () => {
      button('Remove').click();
    });
    await act(async () => {
      button('Save chart…').click();
    });
    const nameInput = document.querySelector<HTMLInputElement>(
      '[aria-label="Save Bump Chart"] input',
    );
    if (!nameInput) {
      throw new Error('Save chart name input was not rendered');
    }
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      valueSetter?.call(nameInput, 'My chart');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      button('Save chart').click();
      await flushBumpChartStorageWrites();
    });
    await act(async () => {
      button('Return to staging').click();
    });
    expect(container.querySelector('.bump-chart-saved-charts')).not.toBeNull();
    expect(container.textContent).toContain('My chart');
    const savedDimensions = container.querySelector<HTMLElement>(
      '.bump-chart-saved-dimensions',
    );
    expect(savedDimensions?.textContent).toBe('2 × 1');
    expect(savedDimensions?.getAttribute('title')).toBe(
      '2 columns × 1 row',
    );
    expect(savedDimensions?.getAttribute('aria-label')).toBe(
      '2 columns × 1 row',
    );
    const savedChartsToggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Collapse saved charts"]',
    );
    const savedChartsCount = container.querySelector<HTMLElement>(
      '.bump-chart-saved-count',
    );
    expect(savedChartsToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(savedChartsCount?.closest('button')).toBe(savedChartsToggle);

    await act(async () => {
      savedChartsCount?.click();
    });
    const collapsedSavedCharts = container.querySelector(
      '.bump-chart-saved-charts',
    );
    expect(collapsedSavedCharts?.classList.contains('is-collapsed')).toBe(true);
    expect(collapsedSavedCharts?.textContent).toContain('Saved charts');
    expect(collapsedSavedCharts?.textContent).toContain('1 saved');
    expect(collapsedSavedCharts?.textContent).not.toContain('My chart');
    expect(container.querySelector('.bump-chart-saved-list')).toBeNull();

    await act(async () => {
      root.unmount();
      await flushBumpChartStorageWrites();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <BumpChartPanel
          dbSyncRevision={0}
          onOpenMedia={vi.fn()}
          onOpenStaff={vi.fn()}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      container
        .querySelector<HTMLButtonElement>('[aria-label="Expand saved charts"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(container.querySelector('.bump-chart-saved-list')).toBeNull();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Expand saved charts"]',
        )
        ?.click();
    });
    expect(container.querySelector('.bump-chart-saved-list')).not.toBeNull();

    await act(async () => {
      saveToolsPreferences({ bumpChartBestMatchByTitle: true });
      button('Load').click();
    });
    expect(container.querySelector('.bump-chart-grid')).not.toBeNull();
    expect(container.textContent).toContain('Named after');
    expect(
      Array.from(
        container.querySelectorAll('.bump-chart-order-name'),
        (name) => name.textContent,
      ),
    ).toEqual(['Saved baseline', 'Saved current']);
    expect(loadToolsPreferences().bumpChartBestMatchByTitle).toBe(false);
    await act(async () => {
      button('Return to staging').click();
    });
    expect(container.querySelector('.bump-chart-grid')).toBeNull();
    expect(container.textContent).toContain('From chart');
    expect(
      Array.from(
        container.querySelectorAll('.bump-chart-order-name-button'),
        (name) => name.textContent,
      ),
    ).toEqual(['1. Saved baseline', '2. Saved current']);
    const loadedGroups = container.querySelectorAll<HTMLButtonElement>(
      '.bump-chart-import-card .staged-panel-group-row',
    );
    await act(async () => {
      loadedGroups.forEach((group) => group.click());
    });
    expect(container.querySelectorAll('.staged-panel-item-undo')).toHaveLength(1);

    await act(async () => {
      button('Delete').click();
    });
    await act(async () => {
      button('Confirm delete').click();
      await flushBumpChartStorageWrites();
    });
    expect(container.querySelector('.bump-chart-saved-charts')).toBeNull();
  });

  it('omits AniList images and preserves dimmed labels and pinned-line emphasis', async () => {
    const anilistImage =
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/test.jpg';
    const chart = document.createElement('div');
    chart.style.backgroundColor = 'rgb(255, 255, 255)';
    chart.dataset.bumpFocusedLineage = 'focused';
    chart.innerHTML =
      '<div class="bump-chart-order-name-row" ' +
      'style="background-color: rgb(224, 224, 224); border-bottom: 3px solid gray">' +
      '<span class="bump-chart-order-name">Snapshot</span></div>' +
      '<div class="bump-chart-row" style="border-bottom: 1px solid red"></div>' +
      '<div class="bump-chart-row" style="border-bottom-width: 0"></div>' +
      '<div class="bump-chart-timeline-cell bump-chart-event-label" ' +
      'style="opacity: 1; background-color: rgb(255, 255, 255)">' +
      '<div class="bump-chart-event-node" style="opacity: 0.24">' +
      '<a class="bump-chart-item-link"><img src="https://example.invalid/cover.jpg"></a></div></div>' +
      `<a class="bump-chart-item-link"><img src="${anilistImage}"></a>` +
      '<div class="bump-chart-label-cell" style="opacity: 0.24">' +
      '<span class="bump-chart-label">A<span>B</span></span></div>' +
      '<svg class="bump-chart-svg">' +
      '<g class="bump-chart-connection" data-bump-lineage="focused" style="color: red; opacity: 1">' +
      '<path class="bump-chart-path" d="M 0 0 L 10 10"></path></g>' +
      '<g class="bump-chart-connection is-dimmed" style="color: blue; opacity: 0.24">' +
      '<path class="bump-chart-path" d="M 0 10 L 10 0"></path>' +
      '<g class="bump-chart-change-marker"><circle cx="10" cy="0" r="10"></circle></g></g></svg>' +
      '<svg class="bump-chart-svg bump-chart-focus-svg">' +
      '<g class="bump-chart-movement-badge" data-badge-label="+2" ' +
      'data-badge-width="28" data-badge-x="150" data-badge-y="100" ' +
      'data-png-exclude="true" style="color: green">' +
      '<rect style="fill: white; stroke: green"></rect>' +
      '<text style="fill: green; font: 600 11px sans-serif">+2</text></g></svg>' +
      '<svg class="bump-chart-svg bump-chart-bridge-svg">' +
      '<path class="bump-chart-lineage-bridge" d="M 0 20 L 10 20" ' +
      'style="color: purple; opacity: 0.85"></path></svg>';
    document.body.appendChild(chart);
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      right: 300,
      bottom: 200,
      left: 0,
      width: 300,
      height: 200,
      toJSON: () => ({}),
    });
    const rows = chart.querySelectorAll<HTMLElement>('.bump-chart-row');
    const orderNameRow = chart.querySelector<HTMLElement>(
      '.bump-chart-order-name-row',
    )!;
    vi.spyOn(orderNameRow, 'getBoundingClientRect').mockReturnValue(
      domRect(300, 56, 0, 0),
    );
    vi.spyOn(rows[0]!, 'getBoundingClientRect').mockReturnValue(
      domRect(300, 64, 0, 56),
    );
    vi.spyOn(rows[1]!, 'getBoundingClientRect').mockReturnValue(
      domRect(300, 64, 0, 120),
    );
    const eventNode = chart.querySelector<HTMLElement>(
      '.bump-chart-event-node',
    )!;
    vi.spyOn(eventNode, 'getBoundingClientRect').mockReturnValue(
      domRect(180, 52, 60, 70),
    );
    const changeMarkerCircle = chart.querySelector<SVGCircleElement>(
      '.bump-chart-change-marker circle',
    )!;
    Object.defineProperties(changeMarkerCircle, {
      cx: { configurable: true, value: { baseVal: { value: 10 } } },
      cy: { configurable: true, value: { baseVal: { value: 0 } } },
      r: { configurable: true, value: { baseVal: { value: 10 } } },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (input.toString() === 'https://example.invalid/cover.jpg') {
        return new Response(new Blob(['image'], { type: 'image/jpeg' }), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      throw new Error('blocked');
    });
    vi.stubGlobal('fetch', fetchMock);
    class FakeImageBitmap {
      readonly width = 100;
      readonly height = 150;
      readonly close = vi.fn();
    }
    const bitmap = new FakeImageBitmap();
    vi.stubGlobal('ImageBitmap', FakeImageBitmap);
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    vi.stubGlobal(
      'Path2D',
      class {
        constructor(readonly path: string) {}
      },
    );
    const imageElements = chart.querySelectorAll('img');
    imageElements.forEach((image, index) => {
      vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({
        x: index * 50,
        y: 10,
        top: 10,
        right: index * 50 + 38,
        bottom: 58,
        left: index * 50,
        width: 38,
        height: 48,
        toJSON: () => ({}),
      });
    });

    let globalAlpha = 1;
    const strokeAlphas: number[] = [];
    const strokeWidths: number[] = [];
    const drawImageAlphas: number[] = [];
    const fillTextAlphas: number[] = [];
    const fillRecords: Array<{ alpha: number; style: string }> = [];
    let fillStyle = '';
    const context = {
      scale: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(() => {
        globalAlpha = 1;
      }),
      translate: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(() => {
        fillRecords.push({ alpha: globalAlpha, style: fillStyle });
      }),
      stroke: vi.fn(() => {
        strokeAlphas.push(globalAlpha);
        strokeWidths.push(context.lineWidth);
      }),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      drawImage: vi.fn(() => {
        drawImageAlphas.push(globalAlpha);
      }),
      fillText: vi.fn(() => {
        fillTextAlphas.push(globalAlpha);
      }),
      fillStyle,
      strokeStyle: '',
      lineWidth: 1,
      lineCap: '',
      font: '',
      textAlign: '',
      textBaseline: '',
    };
    Object.defineProperty(context, 'globalAlpha', {
      get: () => globalAlpha,
      set: (value: number) => {
        globalAlpha = value;
      },
    });
    Object.defineProperty(context, 'fillStyle', {
      get: () => fillStyle,
      set: (value: string) => {
        fillStyle = value;
      },
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback) => callback(new Blob(['png'])));
    const createObjectUrl = vi.fn(() => 'blob:chart');
    const revokeObjectUrl = vi.fn();
    const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      'createObjectURL',
    );
    const revokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      'revokeObjectURL',
    );
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectUrl,
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const imageDisplayWhileDrawing: string[] = [];
    const anilistImageElement = imageElements[1]!;
    vi.spyOn(document, 'createRange').mockImplementation(
      () =>
        ({
          setStart: (node: Node, offset: number) => {
            if (!(node instanceof Text) || offset > node.data.length) {
              throw new DOMException('Invalid range start');
            }
          },
          setEnd: (node: Node, offset: number) => {
            if (!(node instanceof Text) || offset > node.data.length) {
              throw new DOMException('Invalid range end');
            }
          },
          getBoundingClientRect: () => {
            imageDisplayWhileDrawing.push(anilistImageElement.style.display);
            return {
              x: 0,
              y: 0,
              top: 0,
              right: 8,
              bottom: 16,
              left: 0,
              width: 8,
              height: 16,
              toJSON: () => ({}),
            };
          },
        }) as unknown as Range,
    );

    await exportChartPng(chart, { includeImages: true });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.invalid/cover.jpg',
      { mode: 'cors' },
    );
    expect(fetchMock).not.toHaveBeenCalledWith(anilistImage, { mode: 'cors' });
    expect(context.drawImage).toHaveBeenCalledOnce();
    expect(drawImageAlphas).toEqual([0.24]);
    expect(bitmap.close).toHaveBeenCalledOnce();
    expect(imageDisplayWhileDrawing).toContain('none');
    expect(anilistImageElement.style.display).toBe('');
    expect(rows[0]!.style.height).toBe('');
    expect(rows[1]!.style.height).toBe('');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 300, 56);
    expect(context.fillText).toHaveBeenCalledWith('Snapshot', 0, 8);
    expect(context.fillText).toHaveBeenCalledWith('AB', 0, 8);
    expect(context.fillText).toHaveBeenCalledWith('+2', 150, 100);
    expect(context.roundRect).toHaveBeenCalledWith(136, 90, 28, 20, 10);
    expect(
      context.roundRect.mock.calls.filter(
        ([x, y, width, height, radius]) =>
          x === 60 &&
          y === 70 &&
          width === 180 &&
          height === 52 &&
          radius === 9,
      ),
    ).toHaveLength(2);
    expect(context.moveTo).toHaveBeenCalledTimes(2);
    expect(context.moveTo).toHaveBeenCalledWith(0, 54.5);
    expect(context.moveTo).toHaveBeenCalledWith(0, 119.5);
    expect(strokeAlphas).toEqual([1, 1, 1, 0.24, 0.24, 1, 0.24, 0.85]);
    expect(strokeWidths).toEqual([3, 1, 5, 3, 2.5, 1, 2, 3]);
    expect(
      fillRecords.filter(
        ({ alpha, style }) =>
          alpha === 1 && style === 'rgb(255, 255, 255)',
      ),
    ).toHaveLength(2);
    expect(fillRecords).toContainEqual({
      alpha: 0.24,
      style: 'rgb(255, 255, 255)',
    });
    expect(fillTextAlphas).toContain(0.24);
    expect(toBlob).toHaveBeenCalledOnce();
    expect(createObjectUrl).toHaveBeenCalledOnce();
    if (createObjectUrlDescriptor) {
      Object.defineProperty(
        URL,
        'createObjectURL',
        createObjectUrlDescriptor,
      );
    } else {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
    }
    if (revokeObjectUrlDescriptor) {
      Object.defineProperty(
        URL,
        'revokeObjectURL',
        revokeObjectUrlDescriptor,
      );
    } else {
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
    chart.remove();
  });

  it('reports fuzzy MAL fallbacks only when export opt-in is enabled', async () => {
    const anilistImage =
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/test.jpg';
    const malImage =
      'https://cdn.myanimelist.net/images/anime/4/19644.jpg';
    vi.spyOn(
      bumpChartMalExportImages,
      'resolveBumpMalExportImage',
    ).mockImplementation(async (resolvedItem) =>
      resolvedItem.id === 'anilist:1'
        ? {
            url: malImage,
            cacheKey:
              'https://queue-sorter.invalid/bump-mal-export/v1/anilist%3A1',
            matchKind: 'fuzzy',
          }
        : null,
    );

    const chart = document.createElement('div');
    chart.style.backgroundColor = 'rgb(255, 255, 255)';
    chart.innerHTML =
      `<a class="bump-chart-item-link" data-bump-item-id="anilist:1">` +
      `<img src="${anilistImage}"></a>` +
      `<a class="bump-chart-item-link" data-bump-item-id="custom:item">` +
      `<img src="${anilistImage}"></a>`;
    document.body.appendChild(chart);
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(
      domRect(300, 200),
    );
    const images = Array.from(chart.querySelectorAll('img'));
    images.forEach((image, index) => {
      vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(
        domRect(38, 48, 10 + index * 50, 10),
      );
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new Blob(['image'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    );
    const bitmap = { width: 100, height: 150, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const context = {
      scale: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      drawImage: vi.fn(),
      strokeRect: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
      (callback) => callback(new Blob(['png'])),
    );
    const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      'createObjectURL',
    );
    const revokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      'revokeObjectURL',
    );
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:chart'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const itemsById = new Map<string, Item>([
      [
        'anilist:1',
        {
          id: 'anilist:1',
          label: 'Cowboy Bebop',
          imageUrl: anilistImage,
          source: { kind: 'anilist', externalId: 1 },
        },
      ],
      [
        'custom:item',
        {
          id: 'custom:item',
          label: 'Custom item',
          imageUrl: anilistImage,
        },
      ],
    ]);

    try {
      const skippedResult = await exportChartPng(chart, {
        includeImages: false,
        itemsById,
        useMalImages: true,
      });
      expect(skippedResult.failedMalImageItems).toEqual([]);
      expect(skippedResult.fuzzyMalImageItems).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(context.drawImage).not.toHaveBeenCalled();
      expect(images.every((image) => image.style.display === '')).toBe(true);

      const exportResult = await exportChartPng(chart, {
        includeImages: true,
        itemsById,
        useMalImages: true,
      });
      expect(exportResult.failedMalImageItems.map(({ label }) => label)).toEqual([
        'Custom item',
      ]);
      expect(exportResult.fuzzyMalImageItems.map(({ label }) => label)).toEqual([
        'Cowboy Bebop',
      ]);
    } finally {
      if (createObjectUrlDescriptor) {
        Object.defineProperty(
          URL,
          'createObjectURL',
          createObjectUrlDescriptor,
        );
      } else {
        delete (URL as { createObjectURL?: unknown }).createObjectURL;
      }
      if (revokeObjectUrlDescriptor) {
        Object.defineProperty(
          URL,
          'revokeObjectURL',
          revokeObjectUrlDescriptor,
        );
      } else {
        delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
      }
      chart.remove();
    }

    expect(fetchMock).toHaveBeenCalledWith(malImage, { mode: 'cors' });
    expect(fetchMock).not.toHaveBeenCalledWith(anilistImage, { mode: 'cors' });
    expect(context.drawImage).toHaveBeenCalledOnce();
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it('restores collapsed image layout when canvas export is unavailable', async () => {
    const chart = document.createElement('div');
    chart.innerHTML =
      '<div class="bump-chart-row" style="height: 70px">' +
      '<a class="bump-chart-item-link">' +
      '<img src="https://s4.anilist.co/file/anilistcdn/test.jpg"></a></div>';
    const row = chart.querySelector<HTMLElement>('.bump-chart-row')!;
    const image = chart.querySelector<HTMLImageElement>('img')!;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(domRect(300, 70));
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(domRect(300, 70));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    await expect(exportChartPng(chart)).rejects.toThrow(
      'Canvas export is unavailable.',
    );

    expect(row.style.height).toBe('70px');
    expect(row.style.minHeight).toBe('');
    expect(row.style.maxHeight).toBe('');
    expect(image.style.display).toBe('');
  });
});

describe('floatingRunBadgeX', () => {
  it('sits at its last corridor when that is in view', () => {
    expect(floatingRunBadgeX(900, 100, { left: 0, right: 1260 }, 14, 252)).toBe(900);
  });

  it('waits a gap inside the right edge while its corridor is off-screen', () => {
    expect(floatingRunBadgeX(5000, 100, { left: 0, right: 1260 }, 14, 252)).toBe(994);
    expect(floatingRunBadgeX(5000, 100, { left: 2000, right: 3260 }, 14, 252)).toBe(2994);
  });

  it('does not wait left of the run start', () => {
    expect(floatingRunBadgeX(5000, 1100, { left: 0, right: 1260 }, 14, 252)).toBe(1100);
  });

  it('scrolls off to the left with the chart', () => {
    expect(floatingRunBadgeX(900, 100, { left: 2000, right: 3260 }, 14, 252)).toBe(900);
  });
});

describe('bumpChartExportCanvasLayout', () => {
  it('uses the full scrollable timeline and downscales within canvas limits', () => {
    const chart = document.createElement('div');
    vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue(
      domRect(1_000, 600),
    );
    Object.defineProperties(chart, {
      scrollWidth: { configurable: true, value: 20_000 },
      scrollHeight: { configurable: true, value: 4_000 },
    });

    expect(bumpChartExportCanvasLayout(chart)).toEqual({
      width: 20_000,
      height: 4_000,
      scale: Math.sqrt(100_000_000 / 80_000_000),
      canvasWidth: 22_360,
      canvasHeight: 4_472,
    });
  });
});

describe('bumpTimelineColumnAnchorX', () => {
  it('places two-column endpoint nodes inside the connection corridor', () => {
    const rootLeft = 100;
    const leftCell = { left: 100, right: 460, width: 360 };
    const rightCell = { left: 740, right: 1100, width: 360 };

    const leftAnchor = bumpTimelineColumnAnchorX(
      0,
      2,
      rootLeft,
      leftCell,
    );
    const rightAnchor = bumpTimelineColumnAnchorX(
      1,
      2,
      rootLeft,
      rightCell,
    );

    expect(leftAnchor).toBe(372);
    expect(leftAnchor).toBeGreaterThan(leftCell.right - rootLeft);
    expect(rightAnchor).toBe(628);
    expect(rightAnchor).toBeLessThan(rightCell.left - rootLeft);
  });
});

describe('bumpTimelinePathEndpoints', () => {
  it('connects measured edges of nodes centered on their nominal column anchors', () => {
    expect(
      bumpTimelinePathEndpoints(
        300,
        700,
        { left: 195, right: 405 },
        { left: 595, right: 805 },
      ),
    ).toEqual({ startX: 405, endX: 595 });
  });
});

describe('bumpChangePathEndpoints', () => {
  it('runs added and removed lines underneath the center of their marker', () => {
    expect(bumpChangePathEndpoints('added', 600, 555)).toEqual({
      startX: 555,
      endX: 600,
    });
    expect(bumpChangePathEndpoints('removed', 400, 445)).toEqual({
      startX: 400,
      endX: 445,
    });
  });
});

describe('bumpTimelinePathMidpoint', () => {
  it('aligns a movement badge with a path leading into an intermediate node', () => {
    expect(
      bumpTimelinePathMidpoint(
        300,
        700,
        null,
        { left: 595, right: 805 },
        40,
        80,
      ),
    ).toEqual({ x: 447.5, y: 60 });
  });

  it('aligns a movement badge with a path leading out of an intermediate node', () => {
    expect(
      bumpTimelinePathMidpoint(
        300,
        700,
        { left: 195, right: 405 },
        null,
        80,
        40,
      ),
    ).toEqual({ x: 552.5, y: 60 });
  });
});

describe('inferredMatchMarkerPosition', () => {
  it('prefers 95% while keeping the info icon clear of the right node', () => {
    const wide = inferredMatchMarkerPosition(1_000, 100, 100);
    expect(wide.pathPosition).toBe(0.95);

    const compact = inferredMatchMarkerPosition(280, 100, 100);
    expect(compact.pathPosition).toBeLessThan(0.95);
    expect(compact.nodeSeparation).toBeGreaterThanOrEqual(37.99);
  });
});

describe('focusGuidePath', () => {
  const layout = {
    width: 500,
    height: 100,
    columnXs: [0, 100, 300, 400],
    centersByColumn: [[50], [50], [50], [50]],
    rowSeparatorYs: [],
    eventBoundsByColumn: [[null], [null], [{ left: 250, right: 350 }], [null]],
  };

  it('skips pills and event cards and keeps each piece on the dash period', () => {
    expect(focusGuidePath(layout, 0, 50)).toBe(
      'M 0 50 H 79 M 128 50 H 250 M 352 50 H 400',
    );
  });

  it('runs through columns that have no item in the row', () => {
    expect(
      focusGuidePath({ ...layout, centersByColumn: [[50], [], [], [50]] }, 0, 50),
    ).toBe('M 0 50 H 400');
  });
});
