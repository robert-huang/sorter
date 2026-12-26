/** Keep this function self-contained: standalone Bump Chart embeds its source. */
export function attachTooltips(
  root: HTMLElement,
  delayMs = 250,
  attribute = 'data-bump-tooltip',
): () => void {
  const chart = attribute === 'data-bump-tooltip';
  const selector = `[${attribute}]`;
  const tip = document.createElement('div');
  tip.className = 'bump-chart-tooltip';
  tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  let timer = 0;
  let current: Element | null = null;
  let keyboard = false;
  let x = 0;
  let y = 0;

  function place() {
    if (!current || tip.hidden) return;
    if (keyboard) {
      const box = current.getBoundingClientRect();
      x = box.left + box.width / 2;
      y = box.top;
      if (y < tip.offsetHeight + 18) y = box.bottom;
    }
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = x + 14 + w > window.innerWidth ? x - 14 - w : x + 14;
    const top = y - 14 - h < 4 ? y + 14 : y - 14 - h;
    tip.style.left = `${Math.max(4, Math.min(left, window.innerWidth - w - 4))}px`;
    tip.style.top = `${Math.max(4, Math.min(top, window.innerHeight - h - 4))}px`;
  }
  function hide() {
    window.clearTimeout(timer);
    root.removeEventListener('wheel', wheel);
    tip.hidden = true;
    current = null;
    watch.disconnect();
  }
  function render() {
    const text = current?.getAttribute(attribute);
    if (!current || !text || !root.contains(current)) return hide();
    const explicitHeading = current.getAttribute('data-tooltip-heading');
    const heading = chart || (explicitHeading === null
      ? current.hasAttribute('data-tooltip-wide') && text.includes('\n\n')
      : explicitHeading !== 'false');
    tip.classList.toggle('tooltip-plain', !heading);
    tip.classList.toggle('tooltip-wide', current.hasAttribute('data-tooltip-wide'));
    const [first, ...lines] = text.split('\n');
    tip.textContent = heading ? first : '';
    let body = tip;
    if (heading && lines.length) {
      body = document.createElement('div');
      body.className = 'bump-chart-tooltip-items';
      tip.append(body);
    }
    const content = heading ? lines.join('\n') : text;
    let cursor = 0;
    // Ranges are relative to the body (after the optional heading and blank line).
    const base = heading && content.startsWith('\n') ? 1 : 0;
    const ranges = current.getAttribute('data-tooltip-highlights');
    if (ranges) {
      for (const match of ranges.matchAll(/(\d+):(\d+):(up|down|new|removed)/g)) {
        const start = base + Number(match[1]);
        const end = start + Number(match[2]);
        if (start < cursor || end > content.length) continue;
        const span = document.createElement('span');
        span.className = `tooltip-movement ${match[3]}`;
        span.textContent = content.slice(start, end);
        body.append(content.slice(cursor, start), span);
        cursor = end;
      }
    }
    if (cursor < content.length) body.append(content.slice(cursor));
    tip.hidden = false;
    tip.scrollTop = 0;
    place();
    if (tip.scrollHeight > tip.clientHeight) root.addEventListener('wheel', wheel, { passive: false });
  }
  const watch = new MutationObserver(records => {
    if (!current || !root.contains(current) || !current.getAttribute(attribute)) hide();
    else if (!tip.hidden && records.some(r => r.target === current && r.type === 'attributes')) render();
  });
  function targetOf(node: EventTarget | null) {
    if (!(node instanceof Element)) return null;
    const target = node.closest(selector);
    if (!target || !root.contains(target)) return null;
    // A native tip on an inner link/action takes precedence over the outer cell.
    const native = node.closest('[title]');
    return native && target.contains(native) && native.getAttribute('title') ? null : target;
  }
  function show(target: Element | null, focus: boolean) {
    if (current === target && keyboard === focus) return;
    hide();
    if (!target?.getAttribute(attribute)) return;
    current = target;
    keyboard = focus;
    watch.observe(root, { childList: true, subtree: true });
    watch.observe(target, { attributes: true, attributeFilter: [attribute, 'data-tooltip-highlights', 'data-tooltip-heading'] });
    timer = window.setTimeout(render, target.hasAttribute('data-tooltip-help') ? 450 : delayMs);
  }
  function over(event: MouseEvent) {
    // Tab can scroll another element under a stationary pointer.
    if (keyboard && current) return;
    x = event.clientX;
    y = event.clientY;
    show(targetOf(event.target), false);
  }
  function move(event: MouseEvent) {
    if (keyboard && current) {
      if (!event.movementX && !event.movementY) return;
      show(targetOf(event.target), false);
    }
    x = event.clientX;
    y = event.clientY;
    place();
  }
  function out(event: MouseEvent) {
    if (!keyboard && targetOf(event.relatedTarget) !== current) hide();
  }
  function focus(event: FocusEvent) {
    if (event.target instanceof Element && event.target.matches(':focus-visible')) {
      show(targetOf(event.target), true);
    }
  }
  function key(event: KeyboardEvent) {
    if (event.key === 'Escape' && current) {
      if (!tip.hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      hide();
    }
    if (keyboard && !tip.hidden && (event.key === 'PageDown' || event.key === 'PageUp') &&
        tip.scrollHeight > tip.clientHeight) {
      event.preventDefault();
      tip.scrollTop += (event.key === 'PageDown' ? 1 : -1) * tip.clientHeight;
    }
  }
  function down(event: PointerEvent) {
    // A playlist right-click updates its instructions in place.
    if (event.button !== 2) hide();
  }
  function scroll(event: Event) {
    if (event.target === tip) return;
    if (keyboard && current) place();
    else hide();
  }
  // The floating layer ignores pointer events. Scroll long histories while
  // still over the trigger, then let the page take over at either end.
  function wheel(event: WheelEvent) {
    if (tip.hidden || event.ctrlKey || targetOf(event.target) !== current) return;
    const before = tip.scrollTop;
    tip.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? tip.clientHeight : 1);
    if (tip.scrollTop !== before) event.preventDefault();
  }
  root.addEventListener('mouseover', over);
  root.addEventListener('mousemove', move);
  root.addEventListener('mouseout', out);
  root.addEventListener('focusin', focus);
  root.addEventListener('focusout', hide);
  window.addEventListener('keydown', key, true);
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('scroll', scroll, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  return () => {
    hide();
    root.removeEventListener('mouseover', over);
    root.removeEventListener('mousemove', move);
    root.removeEventListener('mouseout', out);
    root.removeEventListener('focusin', focus);
    root.removeEventListener('focusout', hide);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('scroll', scroll, true);
    window.removeEventListener('resize', hide);
    window.removeEventListener('blur', hide);
    tip.remove();
  };
}
