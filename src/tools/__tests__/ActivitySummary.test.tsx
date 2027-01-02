import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ActivitySummary } from '../activity/ActivitySummary';

const { scan, resolve } = vi.hoisted(() => ({
  scan: vi.fn<typeof import('../../lib/importers/anilist/activityApi').scanActivity>().mockResolvedValue(undefined),
  resolve: vi.fn(async () => ({ id: 1, name: 'Example' })),
}));
vi.mock('../../lib/importers/anilist/activityApi', () => ({
  scanActivity: scan,
  resolveActivityUser: resolve,
  checkpoint: async () => undefined,
}));
vi.mock('../../lib/importers/anilist/toolsImportContext', () => ({
  getToolsImportContext: () => ({
    db: { exec: async () => [{
      kind: 'scans',
      payload: JSON.stringify({ after: 0, before: 1700000000, observed: 1700000001, ids: [] }),
    }] },
  }),
}));

it('requires Load after reload and two consecutive clicks for a full rescan', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const button = (label: string) =>
    Array.from(container.querySelectorAll('button')).find(b => b.textContent === label)!;
  const mount = (key: number) => act(async () => root.render(
    <ActivitySummary key={key} dbSyncRevision={0} onOpenMedia={vi.fn()} onOpenStaff={vi.fn()} />,
  ));
  try {
    localStorage.setItem('tools:activitySummary:v1', JSON.stringify({
      username: 'Example', account: 1, tab: 'Timeline', view: 'Media',
    }));
    await mount(1);
    expect(container.querySelector('.as-tabs')).toBeNull();
    await act(async () => button('Load').click());
    expect(container.querySelector('.as-tabs')).not.toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    await mount(2);
    expect(container.querySelector('.as-tabs')).toBeNull();
    expect(button('Refresh activity').className).toBe('btn');
    expect(button('Full rescan').classList.contains('danger')).toBe(true);
    await act(async () => button('Full rescan').click());
    await act(async () => {
      button('Are you sure?').dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    await act(async () => button('Full rescan').click());
    expect(scan).not.toHaveBeenCalled();
    await act(async () => button('Are you sure?').click());
    await act(async () => button('Refresh activity').click());
    expect(scan.mock.calls.map(([, , mode]) => mode)).toEqual(['full', 'refresh']);
    expect(container.querySelector('.as-tabs')).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
