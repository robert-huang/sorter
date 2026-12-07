import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createStandaloneBumpChartHtml,
  exportStandaloneBumpChartHtml,
} from '../panels/bumpChartHtmlExport';
import { BUMP_CHART_ZOOM_DEBOUNCE_MS } from '../panels/bumpChartZoom';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-theme');
  document.head.querySelector('[data-test-chart-style]')?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function chartFixture(): HTMLDivElement {
  const chart = document.createElement('div');
  chart.className = 'bump-chart-grid';
  chart.dataset.bumpPinnedLineage = 'lineage-A';
  chart.innerHTML = `
    <div
      class="bump-chart-label-cell is-dimmed"
      data-bump-hover-lineage="lineage-B"
    >B</div>
    <svg class="bump-chart-svg">
      <g
        class="bump-chart-connection is-active"
        data-bump-lineage="lineage-A"
        data-bump-movement="2"
        data-bump-badge-x="5"
        data-bump-badge-y="5"
      >
        <path class="bump-chart-path" d="M 0 0 L 10 10"></path>
      </g>
      <g
        class="bump-chart-connection is-dimmed"
        data-bump-lineage="lineage-B"
        data-bump-movement="-1"
        data-bump-badge-x="6"
        data-bump-badge-y="6"
      >
        <path class="bump-chart-path" d="M 0 10 L 10 0"></path>
      </g>
    </svg>
    <svg class="bump-chart-svg bump-chart-bridge-svg">
      <path
        class="bump-chart-lineage-bridge is-active"
        data-bump-lineage="lineage-A"
        d="M 10 10 L 20 20"
      ></path>
    </svg>
  `;
  Object.defineProperty(chart, 'scrollWidth', {
    configurable: true,
    value: 2_400,
  });
  vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    right: 1_000,
    bottom: 600,
    left: 0,
    width: 1_000,
    height: 600,
    toJSON: () => ({}),
  });
  return chart;
}

function dispatchPointer(
  type: string,
  target: EventTarget,
  clientX: number,
  clientY: number,
  pointerId = 1,
): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    button: { value: 0 },
    clientX: { value: clientX },
    clientY: { value: clientY },
    pointerId: { value: pointerId },
  });
  target.dispatchEvent(event);
}

describe('standalone Bump Chart HTML export', () => {
  it('preserves the pinned lineage and embeds interactive hover controls', () => {
    document.documentElement.dataset.theme = 'dark';
    const style = document.createElement('style');
    style.dataset.testChartStyle = 'true';
    style.textContent = '.bump-chart-grid { background: rebeccapurple; }';
    document.head.appendChild(style);

    const html = createStandaloneBumpChartHtml(chartFixture());

    expect(html).toContain('<html lang="en" data-theme="dark">');
    expect(html).toContain('data-bump-pinned-lineage="lineage-A"');
    expect(html).toContain('data-bump-export-root="true"');
    expect(html).toContain('width: 2400px');
    expect(html).toContain('background: rebeccapurple');
    expect(html).toContain(
      'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans',
    );
    expect(html).toContain("let pinnedKey = root.dataset.bumpPinnedLineage");
    expect(html).toContain("root.addEventListener('mouseover'");
    expect(html).toContain("root.addEventListener('click'");
    expect(html).toContain("root.addEventListener('pointermove'");
    expect(html).toContain(
      ".bump-chart-lineage-bridge.is-active { opacity: 0.85; }",
    );
  });

  it('drops the live focus overlay so the export script owns highlighting', () => {
    const chart = chartFixture();
    chart.classList.add('has-focus');
    chart.querySelector('.bump-chart-label-cell')?.classList.add('is-focus');
    chart.insertAdjacentHTML(
      'beforeend',
      '<div class="bump-chart-focus-veil"></div>' +
        '<svg class="bump-chart-svg bump-chart-focus-svg"><g class="bump-chart-connection" data-bump-lineage="lineage-A"></g></svg>',
    );

    const exported = new DOMParser().parseFromString(
      createStandaloneBumpChartHtml(chart),
      'text/html',
    );

    expect(exported.querySelector('.bump-chart-focus-veil, .bump-chart-focus-svg')).toBeNull();
    expect(exported.querySelector('.has-focus, .is-focus')).toBeNull();
    expect(exported.querySelectorAll('.bump-chart-connection')).toHaveLength(2);
    expect(chart.querySelector('.bump-chart-focus-svg')).not.toBeNull();
  });

  it('pins row heights and event widths so baked paths stay attached', () => {
    const chart = chartFixture();
    chart.insertAdjacentHTML(
      'afterbegin',
      '<div class="bump-chart-order-name-row"></div>' +
        '<div class="bump-chart-row"><div data-bump-event="true"></div></div>',
    );
    const sizes = new Map<string, Partial<DOMRect>>([
      ['bump-chart-order-name-row', { height: 56.5 }],
      ['bump-chart-row', { height: 81.25 }],
    ]);
    for (const element of chart.querySelectorAll<HTMLElement>('div')) {
      const size = element.dataset.bumpEvent
        ? { width: 173.5 }
        : sizes.get(element.className);
      if (size) {
        vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
          size as DOMRect,
        );
      }
    }

    const exported = new DOMParser().parseFromString(
      createStandaloneBumpChartHtml(chart),
      'text/html',
    );

    const header = exported.querySelector<HTMLElement>(
      '.bump-chart-order-name-row',
    );
    const row = exported.querySelector<HTMLElement>('.bump-chart-row');
    const event = exported.querySelector<HTMLElement>('[data-bump-event]');
    expect(header?.style.height).toBe('56.5px');
    expect(row?.style.height).toBe('81.25px');
    expect(row?.style.maxHeight).toBe('81.25px');
    expect(event?.style.width).toBe('173.5px');
  });

  it('zooms with the floating control and resets when the percentage is clicked', () => {
    const exported = new DOMParser().parseFromString(
      createStandaloneBumpChartHtml(chartFixture()),
      'text/html',
    );
    document.body.innerHTML = exported.body.innerHTML;
    const script = document.body.querySelector('script')?.textContent;
    if (!script) {
      throw new Error('Standalone chart script was not exported');
    }
    vi.useFakeTimers();
    try {
      window.eval(script);

      const root = document.querySelector<HTMLElement>(
        '[data-bump-export-root]',
      )!;
      const value = document.querySelector<HTMLButtonElement>(
        '.bump-chart-zoom-value',
      )!;
      const zoomOut = document.querySelector<HTMLButtonElement>(
        '[title="Zoom out"]',
      )!;
      expect(value.textContent).toBe('100%');

      // The label follows each click; the chart scales once clicking pauses.
      zoomOut.click();
      zoomOut.click();
      expect(value.textContent).toBe('80%');
      expect(root.style.zoom).toBeFalsy();
      vi.advanceTimersByTime(BUMP_CHART_ZOOM_DEBOUNCE_MS);
      expect(root.style.zoom).toBe('0.8');

      // Reset applies at once and cancels a pending step.
      zoomOut.click();
      value.click();
      expect(value.textContent).toBe('100%');
      expect(root.style.zoom).toBe('1');
      vi.advanceTimersByTime(BUMP_CHART_ZOOM_DEBOUNCE_MS);
      expect(root.style.zoom).toBe('1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('downloads one HTML file without a backend', () => {
    const createObjectUrl = vi.fn((_blob: Blob) => 'blob:bump-chart');
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    exportStandaloneBumpChartHtml(chartFixture());

    expect(createObjectUrl).toHaveBeenCalledOnce();
    const blob = createObjectUrl.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe('text/html;charset=utf-8');
    expect(click).toHaveBeenCalledOnce();
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:bump-chart');
  });

  it('loads the saved highlight but still clears and changes it', () => {
    vi.useFakeTimers();
    const exported = new DOMParser().parseFromString(
      createStandaloneBumpChartHtml(chartFixture()),
      'text/html',
    );
    document.body.innerHTML = exported.body.innerHTML;
    const script = document.body.querySelector('script')?.textContent;
    if (!script) {
      throw new Error('Standalone chart script was not exported');
    }
    window.eval(script);

    const root = document.querySelector<HTMLElement>(
      '[data-bump-export-root]',
    )!;
    const connections = root.querySelectorAll('.bump-chart-connection');
    const bridge = root.querySelector('.bump-chart-lineage-bridge');
    expect(connections[0]?.classList.contains('is-active')).toBe(true);
    expect(connections[1]?.classList.contains('is-dimmed')).toBe(true);
    expect(bridge?.classList.contains('is-active')).toBe(true);
    expect(
      root.querySelector('.bump-chart-movement-badge')?.textContent,
    ).toBe('+2');

    root.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(connections[0]?.classList.contains('is-active')).toBe(false);
    expect(connections[1]?.classList.contains('is-dimmed')).toBe(false);
    expect(bridge?.classList.contains('is-active')).toBe(false);
    expect(root.querySelector('.bump-chart-movement-badge')).toBeNull();

    const label = root.querySelector<HTMLElement>(
      '[data-bump-hover-lineage="lineage-B"]',
    )!;
    label.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    vi.advanceTimersByTime(200);
    expect(connections[0]?.classList.contains('is-dimmed')).toBe(true);
    expect(connections[1]?.classList.contains('is-active')).toBe(true);
    expect(
      root.querySelector('.bump-chart-movement-badge')?.textContent,
    ).toBe('-1');
  });

  it('drag-pans the page without treating the gesture as a click', () => {
    vi.useFakeTimers();
    const exported = new DOMParser().parseFromString(
      createStandaloneBumpChartHtml(chartFixture()),
      'text/html',
    );
    document.body.innerHTML = exported.body.innerHTML;
    const script = document.body.querySelector('script')?.textContent;
    if (!script) {
      throw new Error('Standalone chart script was not exported');
    }
    const root = document.querySelector<HTMLElement>(
      '[data-bump-export-root]',
    )!;
    root.setPointerCapture = vi.fn();
    root.releasePointerCapture = vi.fn();
    document.documentElement.scrollLeft = 100;
    document.documentElement.scrollTop = 50;
    window.eval(script);

    dispatchPointer('pointerdown', root, 100, 100);
    dispatchPointer('pointermove', root, 60, 80);

    expect(document.documentElement.scrollLeft).toBe(140);
    expect(document.documentElement.scrollTop).toBe(70);
    expect(root.classList.contains('is-bump-dragging')).toBe(true);

    dispatchPointer('pointerup', window, 60, 80);
    root.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(root.classList.contains('is-bump-dragging')).toBe(false);
    expect(
      root
        .querySelector('.bump-chart-connection')
        ?.classList.contains('is-active'),
    ).toBe(true);
  });
});
