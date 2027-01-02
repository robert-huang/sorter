import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MultiSelectChip } from '../filters';

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true;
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

function chipIsActive(selected: string[], allSelectedFilters?: boolean, emptyFilters?: boolean): boolean {
  act(() => {
    root.render(
      <MultiSelectChip<string>
        label="format"
        options={['TV', 'MOVIE']}
        selected={selected}
        onToggle={vi.fn()}
        allSelectedFilters={allSelectedFilters}
        emptyFilters={emptyFilters}
      />,
    );
  });
  return container.querySelector('.filter-chip')!.classList.contains('active');
}

it.each([0, 1, 2])('uses custom tooltips for both toolbar actions with %i selections', count => {
  const options = ['TV', 'MOVIE'];
  act(() => root.render(
    <MultiSelectChip label="format" options={options} selected={options.slice(0, count)}
      onToggle={vi.fn()} onReplaceAll={vi.fn()} />,
  ));
  act(() => container.querySelector<HTMLButtonElement>('.filter-chip-button')!.click());
  const toolbar = container.querySelector('.filter-chip-toolbar')!;
  expect(toolbar.querySelector('[title]')).toBeNull();
  expect(Array.from(toolbar.querySelectorAll('button'), button =>
    button.closest('[data-tooltip]')?.getAttribute('data-tooltip'),
  )).toEqual(['Select every option', 'Clear the current selection']);
});

describe('MultiSelectChip highlight', () => {
  it('highlights only a partial selection', () => {
    expect(chipIsActive([])).toBe(false);
    expect(chipIsActive(['TV'])).toBe(true);
    expect(chipIsActive(['TV', 'MOVIE'])).toBe(false);
  });

  it('keeps an all-selected chip highlighted when selecting everything still filters', () => {
    expect(chipIsActive(['TV', 'MOVIE'], true)).toBe(true);
  });

  it('highlights an empty chip when selecting nothing hides everything', () => {
    expect(chipIsActive([], false, true)).toBe(true);
  });

  it('ignores saved selections that have no matching option', () => {
    const render = (options: string[], selected: string[]) => {
      act(() => {
        root.render(
          <MultiSelectChip<string>
            label="genre"
            emptyFilters
            options={options}
            selected={selected}
            onToggle={vi.fn()}
          />,
        );
      });
      const chip = container.querySelector('.filter-chip')!;
      return { active: chip.classList.contains('active'), text: chip.querySelector('.filter-chip-button')!.textContent };
    };

    expect(render([], ['Action', 'Comedy'])).toEqual({ active: false, text: expect.not.stringContaining('·') });
    expect(render(['Action', 'Drama'], ['Action', 'Comedy'])).toEqual({ active: true, text: expect.stringContaining('· 1') });
  });

  it('shows a count only while the chip narrows results', () => {
    const label = (selected: string[], allSelectedFilters?: boolean, emptyFilters?: boolean) => {
      chipIsActive(selected, allSelectedFilters, emptyFilters);
      return container.querySelector('.filter-chip-button')!.textContent;
    };
    expect(label(['TV', 'MOVIE'])).toBe('format');
    expect(label(['TV', 'MOVIE'], true)).toBe('format · all');
    expect(label(['TV'])).toBe('format · 1');
    expect(label([])).toBe('format');
    expect(label([], false, true)).toBe('format · 0');
  });
});
