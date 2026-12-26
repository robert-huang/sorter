import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlotMeta } from '../../lib/types';
import { SlotList } from '../SlotList';

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function slot(
  id: string,
  done: boolean,
  overrides: Partial<SlotMeta> = {},
): SlotMeta {
  return {
    id,
    name: id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    totalItems: 2,
    comparisons: 1,
    done,
    ...overrides,
  };
}

async function renderSlotList(
  slots: SlotMeta[],
  cloudControlsVisible = false,
  loadedSlotId: string | null = null,
): Promise<void> {
  const noop = vi.fn();
  await act(async () => {
    root.render(
      <SlotList
        slots={slots}
        loadedSlotId={loadedSlotId}
        onSwitch={noop}
        onDelete={noop}
        onRename={noop}
        onDownload={noop}
        onTogglePin={noop}
        cloudControlsVisible={cloudControlsVisible}
        onCloudToggleOptIn={noop}
        onCloudPush={noop}
        onCloudPull={noop}
        cloudPushingIds={new Set()}
        cloudPullingIds={new Set()}
      />,
    );
  });
}

describe('SlotList opening focus', () => {
  it('focuses the scrollable rows so paging keys stay inside the slot list', async () => {
    await renderSlotList([slot('First', false), slot('Second', false)]);

    const scrollArea = container.querySelector('.slot-list-scroll');
    expect(scrollArea?.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(scrollArea);
  });

  it('scrolls the loaded slot row into view', async () => {
    const original = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    );
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });

    try {
      await renderSlotList(
        [slot('First', false), slot('Loaded', false)],
        false,
        'Loaded',
      );
      expect(scrollIntoView).toHaveBeenCalledOnce();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      if (original) {
        Object.defineProperty(
          HTMLElement.prototype,
          'scrollIntoView',
          original,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    }
  });
});

describe('SlotList metadata classes', () => {
  it('marks only completed slot metadata rows as done', async () => {
    const noop = vi.fn();
    await act(async () => {
      root.render(
        <SlotList
          slots={[slot('complete', true), slot('active', false)]}
          loadedSlotId="active"
          onSwitch={noop}
          onDelete={noop}
          onRename={noop}
          onDownload={noop}
          onTogglePin={noop}
          cloudControlsVisible={false}
          onCloudToggleOptIn={noop}
          onCloudPush={noop}
          onCloudPull={noop}
          cloudPushingIds={new Set()}
          cloudPullingIds={new Set()}
        />,
      );
    });

    const metadata = Array.from(container.querySelectorAll('.slot-meta'));
    expect(metadata).toHaveLength(2);
    expect(metadata[0]?.classList.contains('slot-meta--done')).toBe(true);
    expect(metadata[1]?.classList.contains('slot-meta--done')).toBe(false);
  });

  it('badges slots with at least one recorded version', async () => {
    await renderSlotList([
      slot('versioned', true, { versionCount: 3 }),
      slot('single', true, { versionCount: 1 }),
      slot('none', true, { versionCount: 0 }),
      slot('legacy', true),
    ]);
    const badges = Array.from(container.querySelectorAll('.slot-version-badge'));
    expect(badges.map((b) => b.textContent)).toEqual(['v3', 'v1']);
    expect(badges[0]?.getAttribute('data-tooltip')).toBe('3 recorded versions');
  });

  it('counts an unfinished re-sort as the next version', async () => {
    await renderSlotList([
      slot('resorting', false, { versionCount: 2 }),
      slot('first sort', false, { versionCount: 0 }),
    ]);
    const badges = Array.from(container.querySelectorAll('.slot-version-badge'));
    expect(badges.map((b) => b.textContent)).toEqual(['v3']);
    expect(badges[0]?.getAttribute('data-tooltip')).toBe('2 recorded versions + 1 in progress');
  });

  it('makes every badge a button that views that slot, loaded or not', async () => {
    const noop = vi.fn();
    const onViewVersions = vi.fn();
    await act(async () => {
      root.render(
        <SlotList
          slots={[slot('loaded', false, { versionCount: 2 }), slot('other', true, { versionCount: 1 })]}
          loadedSlotId="loaded"
          onSwitch={noop}
          onDelete={noop}
          onRename={noop}
          onDownload={noop}
          onTogglePin={noop}
          cloudControlsVisible={false}
          onCloudToggleOptIn={noop}
          onCloudPush={noop}
          onCloudPull={noop}
          cloudPushingIds={new Set()}
          cloudPullingIds={new Set()}
          onViewVersions={onViewVersions}
        />,
      );
    });
    const badges = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button.slot-version-badge'),
    );
    expect(badges.map((b) => b.textContent)).toEqual(['v3', 'v1']);
    await act(async () => badges[1]!.click());
    expect(onViewVersions).toHaveBeenCalledWith('other');
    expect(noop).not.toHaveBeenCalled();
  });
});

describe('SlotList status icons', () => {
  it('puts the reusable pin icon before pinned slot names and metadata', async () => {
    await renderSlotList([
      slot('Pinned sort', false, {
        pinned: true,
        totalItems: 332,
        comparisons: 733,
      }),
      slot('Unpinned sort', false),
    ]);

    const rows = Array.from(container.querySelectorAll('.slot-row'));
    const pinnedRow = rows.find(
      (row) => row.querySelector('.slot-name')?.textContent === 'Pinned sort',
    );
    const unpinnedRow = rows.find(
      (row) => row.querySelector('.slot-name')?.textContent === 'Unpinned sort',
    );
    const nameRow = pinnedRow?.querySelector('.slot-name-row');
    const metadata = pinnedRow?.querySelector('.slot-meta');

    expect(nameRow?.firstElementChild?.matches('svg.pin-icon')).toBe(true);
    expect(pinnedRow?.querySelectorAll('.pin-icon')).toHaveLength(1);
    expect(metadata?.textContent).toContain('332 items · 733 comparisons');
    expect(metadata?.textContent).not.toContain('pinned');
    expect(unpinnedRow?.querySelector('.pin-icon')).toBeNull();
  });

  it('wraps the cloud glyph in its alignment class', async () => {
    await renderSlotList([slot('Cloud sort', false)], true);

    const cloudIcon = container.querySelector('.cloud-icon');
    expect(cloudIcon?.textContent?.trim()).toBe('☁');
    expect(cloudIcon?.parentElement?.classList.contains('icon-button')).toBe(true);
  });
});
