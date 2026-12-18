import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../../App';
import { readSettings } from '../../lib/storage';

it('defaults binary search jitter off and remembers the choice across app mounts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  async function openSettings(key: string) {
    await act(async () => root.render(<App key={key} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Settings"]')!.click());
    const label = Array.from(document.querySelectorAll('label')).find(
      (el) => el.textContent?.trim() === 'Binary search jitter',
    );
    return label!.querySelector('input')!;
  }
  try {
    const checkbox = await openSettings('initial');
    expect(checkbox.checked).toBe(false);
    await act(async () => checkbox.click());
    expect(readSettings().binarySearchJitter).toBe(true);
    expect((await openSettings('reloaded')).checked).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});
