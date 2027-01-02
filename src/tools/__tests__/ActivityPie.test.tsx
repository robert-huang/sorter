import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CategoryPie } from '../activity/Review';

let container: HTMLDivElement;
let root: Root;
const titles = [
  { id: 1, type: 'ANIME' as const, title: 'One', format: 'TV', mainStudios: ['Lead'],
    genres: ['Drama'], tags: Array.from({ length: 22 }, (_, i) => `Tag ${i + 1}`) },
  { id: 2, type: 'MANGA' as const, title: 'Two', genres: ['Drama'], tags: ['Tag 1'] },
];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  ['Studios', 'Lead', ['One']],
  ['Genres', 'Drama', ['One', 'Two']],
  ['Formats', 'Unknown', ['Two']],
  ['Tags', 'Tag 1', ['One', 'Two']],
] as const)('opens matching %s titles from slices and legend buttons', async (kind, name, expected) => {
  const open = vi.fn();
  await act(async () => root.render(<CategoryPie kind={kind} titles={titles} open={open} />));
  for (const target of ['path', 'button']) {
    const trigger = container.querySelector(`.as-pie ${target}[data-tooltip^="${name}\\a "]`)!;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const dialog = container.querySelector('[role="dialog"]')!;
    const links = Array.from(dialog.querySelectorAll('a'));
    expect(links.map(link => link.textContent)).toEqual(expected);
    await act(async () => links[0]!.click());
    expect(open).toHaveBeenCalledWith(expected[0] === 'One' ? 1 : 2, expected[0]);
    expect(dialog.querySelector('button')).toBeNull();
    await act(async () => {
      if (target === 'path') dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else dialog.parentElement!.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  }
});

it('sorts Other studios by studio then title, keeping co-productions together', async () => {
  const shows = [
    ...Array.from({ length: 24 }, (_, i) => ({ title: `Show ${i}`, mainStudios: [`Lead ${i % 8}`] })),
    { title: 'Alpha', mainStudios: ['Zeta'] },
    { title: 'Charlie', mainStudios: ['Beta'] },
    { title: 'Bravo', mainStudios: ['Zeta', 'Beta'] },
  ].map((show, id) => ({ ...show, id: id + 1, type: 'ANIME' as const }));
  await act(async () => root.render(<CategoryPie kind="Studios" titles={shows} open={vi.fn()} />));
  await act(async () => container.querySelector<HTMLButtonElement>('.as-pie button:last-child')!.click());
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(Array.from(dialog.querySelectorAll('a'), a => a.textContent)).toEqual(['Bravo', 'Charlie', 'Alpha']);
  expect(dialog.querySelector('small')?.textContent).toBe('Beta, Zeta');
});

it('ignores legacy low-ranked tags in matches, displayed tags and Other membership', async () => {
  const tagged = [
    ...titles,
    { id: 3, type: 'ANIME' as const, title: 'Three', tags: ['Crafts'], additionalTags: ['Tag 1', 'Work'] },
    { id: 4, type: 'MANGA' as const, title: 'Four', tags: ['Rare'], additionalTags: ['Another'] },
    { id: 5, type: 'MANGA' as const, title: 'Five', tags: [] },
  ];
  await act(async () => root.render(<CategoryPie kind="Tags" titles={tagged} open={vi.fn()} />));
  const buttons = container.querySelectorAll('.as-pie button');
  expect(buttons).toHaveLength(21);
  expect(buttons[0]!.getAttribute('data-tooltip')).toContain('2 of');
  await act(async () => (buttons[0] as HTMLButtonElement).click());
  const first = container.querySelector('[role="dialog"]')!;
  expect(Array.from(first.querySelectorAll('a'), a => a.textContent)).toEqual(['One', 'Two']);
  expect(first.textContent).toContain('Tag 21, Tag 22');
  await act(async () => first.parentElement!.click());
  expect(buttons[20]!.getAttribute('data-tooltip')).toContain('Other (no top tags)');
  await act(async () => (buttons[20] as HTMLButtonElement).click());
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(Array.from(dialog.querySelectorAll('a'), a => a.textContent)).toEqual(['Three', 'Five', 'Four']);
  expect(Array.from(dialog.querySelectorAll('small'), el => el.textContent))
    .toEqual(['Crafts', 'No tags at 60% or above', 'Rare']);
});
