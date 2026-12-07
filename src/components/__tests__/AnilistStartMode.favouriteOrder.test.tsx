import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnilistStartMode } from '../AnilistStartMode';
import { productionReads } from '../../lib/importers/anilist/readQueries';

vi.mock('../../lib/db/client', () => ({
  exec: vi.fn(async () => []),
  execBatch: vi.fn(async () => undefined),
}));

const USER = { id: 7, name: 'robert' };
const FAVOURITES = [
  { externalId: 30, label: 'Third added', imageUrl: null },
  { externalId: 10, label: 'First added', imageUrl: null },
  { externalId: 20, label: 'Second added', imageUrl: null },
];

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(productionReads, 'getLatestAnilistUser').mockResolvedValue(USER as never);
  vi.spyOn(productionReads, 'getAnilistUserByName').mockResolvedValue(USER as never);
  vi.spyOn(productionReads, 'getLastFavouritesRefresh').mockResolvedValue(null);
  vi.spyOn(productionReads, 'getFavouritesAsItems').mockImplementation(
    async (_id, type) => (type === 'CHARACTERS' ? FAVOURITES : []) as never,
  );
  vi.spyOn(productionReads, 'getListedMedia').mockResolvedValue([] as never);
  vi.spyOn(productionReads, 'getListedMediaCount').mockResolvedValue(0 as never);
  vi.spyOn(productionReads, 'getLastFullRefresh').mockResolvedValue(null);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function button(text: RegExp): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) =>
    text.test(b.textContent ?? ''),
  );
  if (!found) throw new Error(`no button ${text}`);
  return found;
}

async function stageCachedFavourites(keepOrder: boolean) {
  const onAddToStaged = vi.fn();
  act(() => root.render(<AnilistStartMode dbSyncRevision={0} onAddToStaged={onAddToStaged} />));
  await flush();
  act(() => button(/Use cached favourites/).click());
  await flush();
  const labels = [...container.querySelectorAll('label')];
  for (const name of ['Third added', 'First added', 'Second added']) {
    const box = labels
      .find((l) => l.textContent?.includes(name))!
      .querySelector('input')!;
    if (!box.checked) act(() => box.click());
  }
  const keep = [...container.querySelectorAll('label')]
    .find((l) => l.classList.contains('anilist-start-keep-order'))!
    .querySelector('input')!;
  if (keepOrder) act(() => keep.click());
  act(() => button(/selected to staged/).click());
  expect(onAddToStaged).toHaveBeenCalledTimes(1);
  return onAddToStaged.mock.calls[0]!;
}

describe('AnilistStartMode favourite order', () => {
  it('stages favourites as one ranked list in AniList order when asked', async () => {
    const [items, , ranked] = await stageCachedFavourites(true);
    expect(ranked).toBe(true);
    expect(items.map((it: { id: string }) => it.id)).toEqual([
      'anilist-character:30',
      'anilist-character:10',
      'anilist-character:20',
    ]);
  });

  it('starts unticked again after a remount', async () => {
    await stageCachedFavourites(true);
    act(() => root.unmount());
    root = createRoot(container);
    const [, , ranked] = await stageCachedFavourites(false);
    expect(ranked).toBe(false);
  });

  it('shift-click sets every row between the anchor and the clicked row', async () => {
    act(() => root.render(<AnilistStartMode dbSyncRevision={0} onAddToStaged={vi.fn()} />));
    await flush();
    act(() => button(/Use cached favourites/).click());
    await flush();
    const rows = [...container.querySelectorAll('label.anilist-start-preview-row')];
    const boxes = rows.map((r) => r.querySelector('input')!);
    const start = boxes.map((b) => b.checked);
    act(() => boxes[0]!.click());
    act(() => {
      rows[2]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, shiftKey: true }));
      boxes[2]!.click();
    });
    const want = !start[2];
    expect(boxes.map((b) => b.checked)).toEqual([want, want, want]);
  });

  it('stages favourites unranked by default', async () => {
    const [, , ranked] = await stageCachedFavourites(false);
    expect(ranked).toBe(false);
  });
});
