import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installAppTooltips } from '../../lib/appTooltips';
import { snapshotFromRankedItems, sortVersionChangeTooltipProps } from '../../lib/sortVersions';
import { TooltipButton } from '../TooltipButton';

describe('shared tooltips', () => {
  let detach: () => void;
  let tip: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    detach = installAppTooltips(document.body);
    tip = document.querySelector('[role="tooltip"]')!;
  });
  afterEach(() => {
    detach();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function hover(target: Element) {
    target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  }

  it.each([4, 30])('colours only generated tier arrows and rank deltas (limit %i)', async limit => {
    const items = ['Alpha ↑99', 'Beta', 'Gamma', 'Delta'].map(label => ({ id: label, label }));
    const tiers = [{ id: 'a', label: 'S', count: 2 }, { id: 'b', label: 'A', count: 2 }];
    const prev = snapshotFromRankedItems(items, '2026-01-01', [], tiers)!;
    const next = snapshotFromRankedItems(
      [items[2]!, items[1]!, items[3]!, items[0]!], '2026-01-02', [], tiers,
    )!;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(
      <button data-tooltip-wide {...sortVersionChangeTooltipProps(prev, next, 'raw', limit)}>History</button>,
    ));
    const button = host.querySelector('button')!;
    hover(button);
    vi.advanceTimersByTime(250);
    const marks = (dir: string) => Array.from(tip.querySelectorAll(`.tooltip-movement.${dir}`), el => el.textContent);
    expect(marks('up')).toEqual(limit === 4 ? ['→', '↑2'] : ['→', '↑2', '↑1']);
    expect(marks('down')).toEqual(['→', '↓3']);
    expect(tip.textContent).toContain('Alpha ↑99 ↓3 (#1 → #4)');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent)
      .toBe(button.dataset.tooltip);
    act(() => root.unmount());
  });

  it('highlights new labels and strikes only removed titles, including candidates', async () => {
    const a = { id: 'a', label: 'Old ranking' };
    const b = { id: 'b', label: 'New ranking' };
    const c = { id: 'c', label: 'Old candidate' };
    const d = { id: 'd', label: 'New candidate' };
    const prev = snapshotFromRankedItems([a], '2026-01-01', [c])!;
    const next = snapshotFromRankedItems([b], '2026-01-02', [d])!;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(
      <button {...sortVersionChangeTooltipProps(prev, next)}>History</button>,
    ));
    hover(host.querySelector('button')!);
    vi.advanceTimersByTime(250);
    expect(Array.from(tip.querySelectorAll('.new'), el => el.textContent)).toEqual(['new', 'new']);
    expect(Array.from(tip.querySelectorAll('.removed'), el => el.textContent))
      .toEqual(['Old ranking', 'Old candidate']);
    act(() => root.unmount());
  });

  it('uses separate delays and respects native actions inside a data cell', () => {
    document.body.insertAdjacentHTML('afterbegin',
      '<div data-tooltip="Score"><a title="Open">Link</a></div><button data-tooltip-help data-tooltip="Help">Action</button>');
    hover(document.body.firstElementChild!);
    vi.advanceTimersByTime(249);
    expect(tip.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tip.textContent).toBe('Score');
    hover(document.querySelector('a')!);
    vi.advanceTimersByTime(500);
    expect(tip.hidden).toBe(true);
    const button = document.querySelector('button')!;
    hover(button);
    vi.advanceTimersByTime(449);
    expect(tip.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tip.textContent).toBe('Help');
    expect(tip.hidden).toBe(false);
    button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    expect(tip.hidden).toBe(true);
  });

  it('updates while hovered, treats content as text, and dismisses on removal', async () => {
    const dot = document.createElement('span');
    dot.dataset.tooltip = 'Adding…';
    document.body.append(dot);
    hover(dot);
    vi.advanceTimersByTime(250);
    dot.dataset.tooltip = '<track>\nAdded';
    await Promise.resolve();
    expect(tip.textContent).toBe('<track>\nAdded');
    expect(tip.children).toHaveLength(0);
    dot.remove();
    await Promise.resolve();
    expect(tip.hidden).toBe(true);
  });

  it('describes the checkbox before focus and preserves its other descriptions after dismissal', async () => {
    document.body.insertAdjacentHTML('afterbegin',
      '<label data-tooltip="Jitter"><input type="checkbox" aria-describedby="prior">Vary</label>');
    await Promise.resolve();
    const input = document.querySelector('input')!;
    const ids = input.getAttribute('aria-describedby')!.split(' ');
    expect(ids[0]).toBe('prior');
    expect(document.getElementById(ids[1]!)?.textContent).toBe('Jitter');
    input.focus();
    vi.advanceTimersByTime(500);
    expect(tip.hidden).toBe(false);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(tip.hidden).toBe(true);
    expect(input.getAttribute('aria-describedby')).toBe(ids.join(' '));
    input.blur();
    input.focus();
    vi.advanceTimersByTime(500);
    input.blur();
    expect(tip.hidden).toBe(true);
    input.parentElement!.removeAttribute('data-tooltip');
    await Promise.resolve();
    expect(input.getAttribute('aria-describedby')).toBe('prior');
  });

  it('keeps disabled actions inert with focusable explanations and an accessible name', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const click = vi.fn();
    await act(async () => root.render(
      <TooltipButton disabled onClick={click} aria-label="Push" data-tooltip="No slots">↑</TooltipButton>,
    ));
    const button = host.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Push');
    button.click();
    expect(click).not.toHaveBeenCalled();
    button.parentElement!.focus();
    vi.advanceTimersByTime(450);
    expect(tip.textContent).toBe('No slots');
    act(() => root.unmount());
  });
});
