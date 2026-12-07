export const BUMP_CHART_TOOLTIP_DELAY_MS = 250;

/** Clicks inside these do their own action; a click anywhere else on a lineage pins it. */
export const BUMP_CHART_ACTION_SELECTOR =
  'a:not(.bump-chart-item-link--inert), button, [role="button"], summary, ' +
  '.bump-chart-item-link:not(.bump-chart-item-link--inert)';

/**
 * Shows `data-bump-tooltip` text after a short hover: the first line as a
 * heading, any further lines as a muted list. Replaces SVG `<title>`
 * tooltips whose delay the browser controls. Self-contained, so the HTML
 * export can embed its source. Returns the cleanup.
 */
export function attachBumpChartTooltips(root: HTMLElement, delayMs: number): () => void {
  const tip = document.createElement('div');
  tip.className = 'bump-chart-tooltip';
  tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  let timer = 0;
  let current: Element | null = null;
  let pointerX = 0;
  let pointerY = 0;
  const place = (): void => {
    const gap = 14;
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const left =
      pointerX + gap + width > window.innerWidth ? pointerX - gap - width : pointerX + gap;
    // Above the pointer, unless that would leave the top of the viewport.
    const top = pointerY - gap - height < 4 ? pointerY + gap : pointerY - gap - height;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, top)}px`;
  };
  const hide = (): void => {
    window.clearTimeout(timer);
    tip.hidden = true;
    current = null;
  };
  const onOver = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target.closest('[data-bump-tooltip]') : null;
    if (target === current) return;
    hide();
    const text = target?.getAttribute('data-bump-tooltip');
    if (!target || !text) return;
    current = target;
    timer = window.setTimeout(() => {
      const [heading = '', ...items] = text.split('\n');
      tip.textContent = heading;
      if (items.length > 0) {
        const list = document.createElement('div');
        list.className = 'bump-chart-tooltip-items';
        list.textContent = items.join('\n');
        tip.append(list);
      }
      tip.hidden = false;
      place();
    }, delayMs);
  };
  const onMove = (event: MouseEvent): void => {
    pointerX = event.clientX;
    pointerY = event.clientY;
    if (!tip.hidden) place();
  };
  const onOut = (event: MouseEvent): void => {
    if (current && event.relatedTarget instanceof Node && current.contains(event.relatedTarget)) {
      return;
    }
    hide();
  };
  root.addEventListener('mouseover', onOver);
  root.addEventListener('mousemove', onMove);
  root.addEventListener('mouseout', onOut);
  root.addEventListener('pointerdown', hide);
  return () => {
    hide();
    root.removeEventListener('mouseover', onOver);
    root.removeEventListener('mousemove', onMove);
    root.removeEventListener('mouseout', onOut);
    root.removeEventListener('pointerdown', hide);
    tip.remove();
  };
}
