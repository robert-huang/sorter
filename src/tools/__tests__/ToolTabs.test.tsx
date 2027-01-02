import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getToolTabHelpPlacement, ToolTabs, type ToolTab } from '../ToolTabs';

// React 18 requires this flag for act() outside of a test renderer.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const TABS: ReadonlyArray<ToolTab<'a' | 'b'>> = [
  { id: 'a', label: 'Alpha', title: 'Alpha description' },
  { id: 'b', label: 'Beta', title: 'Beta description' },
];

describe('getToolTabHelpPlacement', () => {
  it('squishes while centered before shifting inward at both edges', () => {
    expect(getToolTabHelpPlacement(160, 500, 320)).toEqual({ left: 160, width: 296 });
    expect(getToolTabHelpPlacement(80, 500, 320)).toEqual({ left: 112, width: 200 });
    expect(getToolTabHelpPlacement(340, 500, 320)).toEqual({ left: 340, width: 296 });
    expect(getToolTabHelpPlacement(420, 500, 320)).toEqual({ left: 388, width: 200 });
  });
});

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  );
  if (!btn) throw new Error(`button ${label} not found`);
  return btn;
}

describe('ToolTabs help strip', () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('hides the help strip until a tab is hovered', () => {
    act(() => {
      root.render(<ToolTabs tabs={TABS} activeTab="a" onTabChange={() => {}} />);
    });
    expect(container.querySelector('.tool-tab-help')).toBeNull();
  });

  it('remembers category choices and opens menus without activating inactive groups', () => {
    const tabs = [
      { ...TABS[0]!, category: 'Queries' },
      { ...TABS[1]!, category: 'Queries' },
      { id: 'calendar', label: 'Calendar', title: 'Calendar description' },
    ];
    const change = vi.fn();
    const render = (activeTab: string, grouped = true, key = 0) => act(() => {
      root.render(<ToolTabs key={key} tabs={tabs} activeTab={activeTab} grouped={grouped} onTabChange={change} />);
    });
    const category = () => container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    const menu = () => container.querySelector('[role="menu"]');
    localStorage.removeItem('anime-tools:last-tool:Queries');
    render('calendar');
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
    act(() => category().querySelector<HTMLElement>('.tool-category-arrow')!.click());
    expect(menu()).not.toBeNull();
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(category());
    act(() => { category().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); });
    expect(change).not.toHaveBeenCalled();
    act(() => findButton(container, 'Beta').click());
    expect(change).toHaveBeenLastCalledWith('b');
    render('b');
    act(() => category().click());
    expect(menu()?.querySelector('[aria-checked="true"]')?.textContent).toBe('Beta');
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(menu()).toBeNull();
    act(() => findButton(container, 'Calendar').click());
    expect(change).toHaveBeenLastCalledWith('calendar');
    render('calendar', true, 1);
    act(() => category().click());
    expect(change).toHaveBeenLastCalledWith('b');
    render('calendar', false);
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
    expect(category()).toBeNull();
    localStorage.removeItem('anime-tools:last-tool:Queries');
  });

  it('shows the hovered tab description, then hides on mouse-out', () => {
    act(() => {
      root.render(<ToolTabs tabs={TABS} activeTab="a" onTabChange={() => {}} />);
    });

    const beta = findButton(container, 'Beta');
    // React synthesizes onMouseEnter from a native mouseover with no relatedTarget.
    act(() => {
      beta.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(container.querySelector('.tool-tab-help')?.textContent).toBe(
      'Beta description',
    );

    act(() => {
      beta.dispatchEvent(
        new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(container.querySelector('.tool-tab-help')).toBeNull();
  });
});
