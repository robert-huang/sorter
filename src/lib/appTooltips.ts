import { attachTooltips } from './tooltips';

/** Descriptions must exist before focus, not just while the visual tip is open.
 * Only watch opted-in elements. Labels describe their actual form control. */
export function installAppTooltips(root: HTMLElement) {
  const detach = attachTooltips(root, 250, 'data-tooltip');
  const descriptions = document.createElement('div');
  descriptions.hidden = true;
  document.body.append(descriptions);
  const links = new Map<Element, () => void>();
  // Large rankings repeat the same action hundreds of times.
  const shared = new Map<string, { node: HTMLElement; users: number }>();
  let serial = 0;
  function update(target: Element) {
    links.get(target)?.();
    links.delete(target);
    const text = target.getAttribute('data-tooltip');
    if (!root.contains(target) || !text) return;
    const parentControl = target.parentElement?.closest('button,a[href],[tabindex="0"]');
    const control = target instanceof HTMLLabelElement && target.tabIndex < 0 ? target.control ?? target
      : target.hasAttribute('data-tooltip-focus') && parentControl ? parentControl : target;
    const cleanups: (() => void)[] = [];
    if (control.getAttribute('aria-label') !== text) {
      let entry = shared.get(text);
      if (!entry) {
        const node = document.createElement('span');
        node.id = `app-tooltip-${++serial}`;
        node.textContent = text;
        descriptions.append(node);
        entry = { node, users: 0 };
        shared.set(text, entry);
      }
      entry.users++;
      const description = entry.node;
      const ids = () => (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      control.setAttribute('aria-describedby', [...ids(), description.id].join(' '));
      cleanups.push(() => {
        const remaining = ids().filter(id => id !== description.id);
        if (remaining.length) control.setAttribute('aria-describedby', remaining.join(' '));
        else control.removeAttribute('aria-describedby');
        if (--entry.users === 0) {
          description.remove();
          shared.delete(text);
        }
      });
    }
    if (target instanceof HTMLElement && target.hasAttribute('data-tooltip-focus') &&
        !target.hasAttribute('tabindex') && !parentControl) {
      target.tabIndex = 0;
      cleanups.push(() => target.removeAttribute('tabindex'));
    }
    links.set(target, () => cleanups.forEach(cleanup => cleanup()));
  }
  function visit(node: Node) {
    if (!(node instanceof Element) || node === descriptions || descriptions.contains(node)) return;
    if (node.matches('[data-tooltip]')) update(node);
    node.querySelectorAll('[data-tooltip]').forEach(update);
  }
  visit(root);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') update(record.target as Element);
      else {
        record.removedNodes.forEach(visit);
        record.addedNodes.forEach(visit);
      }
    }
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-tooltip'] });
  return () => {
    observer.disconnect();
    for (const cleanup of links.values()) cleanup();
    descriptions.remove();
    detach();
  };
}
