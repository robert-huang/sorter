import { useLayoutEffect, useMemo, useRef, useState } from 'react';

const TOOL_TAB_HELP_VIEWPORT_GAP = 12;
const TOOL_TAB_HELP_MIN_WIDTH = 200;

export type ToolTabHelpPlacement = {
  left: number;
  width: number;
};

/** Squish toward 200px while centered, then shift inward only when necessary. */
export function getToolTabHelpPlacement(
  center: number,
  viewportWidth: number,
  preferredWidth: number,
): ToolTabHelpPlacement {
  if (viewportWidth <= TOOL_TAB_HELP_VIEWPORT_GAP * 2) {
    return { left: viewportWidth / 2, width: 0 };
  }
  const availableWidth = viewportWidth - TOOL_TAB_HELP_VIEWPORT_GAP * 2;
  const fullWidth = Math.min(preferredWidth, availableWidth);
  const minimumWidth = Math.min(TOOL_TAB_HELP_MIN_WIDTH, fullWidth);
  const centeredWidth = Math.max(
    0,
    2 *
      Math.min(
        center - TOOL_TAB_HELP_VIEWPORT_GAP,
        viewportWidth - TOOL_TAB_HELP_VIEWPORT_GAP - center,
      ),
  );
  const width = Math.max(minimumWidth, Math.min(fullWidth, centeredWidth));
  const minCenter = TOOL_TAB_HELP_VIEWPORT_GAP + width / 2;
  const maxCenter = viewportWidth - minCenter;
  return {
    left: Math.min(maxCenter, Math.max(minCenter, center)),
    width,
  };
}

export interface ToolTab<T extends string> {
  id: T;
  category?: string;
  label: string;
  /** One-line description shown in the help strip while the tab is hovered. */
  title: string;
}

interface Props<T extends string> {
  tabs: ReadonlyArray<ToolTab<T>>;
  grouped?: boolean;
  activeTab: T;
  onTabChange: (id: T) => void;
}

const lastToolKey = (category: string) => `anime-tools:last-tool:${category}`;

/**
 * Floating tab strip with a sliding accent indicator. The measure/observe
 * logic is lifted from the Sorter `Header.tsx` tab strip, generalized over
 * an arbitrary tab list so the Tools app can reuse the same look.
 */
export function ToolTabs<T extends string>({
  tabs,
  grouped = false,
  activeTab,
  onTabChange,
}: Props<T>) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const helpRef = useRef<HTMLDivElement | null>(null);
  const pillRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  // Anchor coords (viewport space) for the floating help box, measured from
  // the hovered pill so the box sits directly beneath it without shifting the
  // page. `null` = nothing hovered → box hidden.
  const [hovered, setHovered] = useState<{
    id: T;
    left: number;
    top: number;
  } | null>(null);
  const [helpPlacement, setHelpPlacement] = useState<ToolTabHelpPlacement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ id: T; center: number; top: number; transient: boolean } | null>(null);
  const hoverTimer = useRef<number>();
  const stopTimer = () => window.clearTimeout(hoverTimer.current);
  const [menuHelp, setMenuHelp] = useState<{ title: string; left: number; top: number; width: number; side: boolean } | null>(null);
  const [remembered, setRemembered] = useState(() => {
    const last: Record<string, string> = {};
    try {
      for (const { category } of tabs) {
        if (category) last[category] ??= localStorage.getItem(lastToolKey(category)) ?? '';
      }
    } catch { /* Use the first tool when storage is unavailable. */ }
    return last;
  });
  const activeCategory = tabs.find(tab => tab.id === activeTab)?.category;
  useLayoutEffect(() => {
    stopTimer();
    setMenu(null);
    setHovered(null);
    if (!activeCategory || remembered[activeCategory] === activeTab) return;
    setRemembered(prev => ({ ...prev, [activeCategory]: activeTab }));
    try {
      localStorage.setItem(lastToolKey(activeCategory), activeTab);
    } catch { /* Keep the in-memory selection. */ }
  }, [activeCategory, activeTab, grouped, remembered]);

  const pills = useMemo(() => {
    const groups = new Map<string, ToolTab<T>[]>();
    for (const tab of tabs) {
      const key = grouped && tab.category ? tab.category : tab.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(tab);
    }
    return Array.from(groups, ([key, choices]) => ({
      key, choices,
      tab: choices.find(t => t.id === activeTab) ??
        choices.find(t => t.id === remembered[key]) ?? choices[0]!,
    }));
  }, [tabs, grouped, activeTab, remembered]);
  const openGroup = menu && pills.find(p => p.tab.id === menu.id);

  useLayoutEffect(() => stopTimer, []);

  function toggleMenu(id: T, transient = false) {
    stopTimer();
    const rect = pillRefs.current[id]?.getBoundingClientRect();
    if (!rect) return;
    setHovered(null);
    setMenu(menu?.id === id && !menu.transient ? null :
      { id, transient, center: rect.left + rect.width / 2, top: rect.bottom + 8 });
  }

  function leaveMenu() {
    stopTimer();
    // Allow the pointer to cross the gap between the tab and the menu.
    if (menu?.transient) hoverTimer.current = window.setTimeout(() => setMenu(null), 180);
  }

  function showMenuHelp(button: HTMLButtonElement, title: string) {
    const panel = menuRef.current!.getBoundingClientRect();
    const row = button.getBoundingClientRect();
    const spaceRight = window.innerWidth - panel.right;
    const right = spaceRight >= panel.left;
    const available = Math.max(spaceRight, panel.left) - TOOL_TAB_HELP_VIEWPORT_GAP;
    const side = available >= TOOL_TAB_HELP_MIN_WIDTH;
    const width = Math.min(240, side ? available : window.innerWidth - 2 * TOOL_TAB_HELP_VIEWPORT_GAP);
    const edge = right ? panel.right + width / 2 : panel.left - width / 2;
    setMenuHelp({
      title, width, side,
      left: side ? edge : window.innerWidth / 2,
      top: side ? row.top + row.height / 2 : panel.bottom,
    });
  }

  useLayoutEffect(() => {
    setMenuHelp(null);
    if (!menu) return;
    const panel = menuRef.current!;
    const trigger = pillRefs.current[menu.id];
    const position = () => {
      const inset = panel.offsetWidth / 2 + TOOL_TAB_HELP_VIEWPORT_GAP;
      panel.style.left = `${Math.max(inset, Math.min(menu.center, window.innerWidth - inset))}px`;
    };
    position();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null;
    observer?.observe(panel);
    if (!menu.transient) panel.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenu(null);
    }
    document.addEventListener('keydown', escape);
    function dismiss(event: Event) {
      if (event.target instanceof Node && (panel.contains(event.target) || trigger?.contains(event.target))) return;
      setMenu(null);
    }
    const start = trigger?.getBoundingClientRect();
    function onScroll() {
      const current = trigger?.getBoundingClientRect();
      if (current?.left !== start?.left || current?.bottom !== start?.bottom) setMenu(null);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menu]);

  useLayoutEffect(() => {
    function measure(): void {
      const card = cardRef.current;
      const pill = pillRefs.current[activeTab];
      if (!card || !pill) return;
      setIndicator({ left: pill.offsetLeft, width: pill.offsetWidth });
    }
    measure();
    const card = cardRef.current;
    if (!card) return;

    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(card);
    for (const t of tabs) {
      const pill = pillRefs.current[t.id];
      if (pill) {
        ro?.observe(pill);
      }
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeTab, tabs, pills]);

  useLayoutEffect(() => {
    const help = helpRef.current;
    if (!hovered || !help) {
      return;
    }
    const preferredWidth = help.getBoundingClientRect().width;
    const positionHelp = (): void => {
      setHelpPlacement(
        getToolTabHelpPlacement(hovered.left, window.innerWidth, preferredWidth),
      );
    };
    positionHelp();
    window.addEventListener('resize', positionHelp);
    return () => {
      window.removeEventListener('resize', positionHelp);
    };
  }, [hovered]);

  const showHelp = (id: T): void => {
    if (menu && !menu.transient) return;
    const pill = pillRefs.current[id];
    if (!pill) return;
    const r = pill.getBoundingClientRect();
    // Center under the pill, 8px gap below it.
    setHovered({
      id,
      left: r.left + r.width / 2,
      top: r.bottom + 8,
    });
    setHelpPlacement(null);
  };

  const clearHover = (id: T): void => {
    setHovered((prev) => (prev && prev.id === id ? null : prev));
  };

  const hoveredPill = hovered && pills.find(p => p.tab.id === hovered.id);

  return (
    <>
      <div className="tabs-card-wrap tools-tabs-wrap">
        <div className="tabs-card tools-tabs-card" role="tablist" ref={cardRef}>
          <div
            className="tab-indicator"
            style={{
              transform: `translateX(${indicator.left}px)`,
              width: indicator.width,
            }}
          />
          {pills.map(({ key, choices, tab: t }) => (
            <button
              key={key}
              ref={(el) => {
                pillRefs.current[t.id] = el;
              }}
              role="tab"
              aria-selected={activeTab === t.id}
              aria-label={`${choices.length > 1 ? `${key}: ` : ''}${t.label}: ${t.title}`}
              aria-haspopup={choices.length > 1 ? 'menu' : undefined}
              aria-expanded={choices.length > 1 ? menu?.id === t.id : undefined}
              className={`tab-pill ${activeTab === t.id ? 'active' : ''}`}
              onClick={e => {
                stopTimer();
                if (choices.length > 1 && (activeTab === t.id || (e.target as Element).closest('.tool-category-arrow'))) {
                  toggleMenu(t.id);
                } else {
                  setMenu(null);
                  onTabChange(t.id);
                }
              }}
              onContextMenu={e => {
                if (choices.length === 1) return;
                e.preventDefault();
                toggleMenu(t.id);
              }}
              onKeyDown={e => {
                if (choices.length > 1 && e.key === 'ArrowDown') {
                  e.preventDefault();
                  toggleMenu(t.id);
                }
              }}
              onPointerEnter={e => {
                if (choices.length === 1 || e.pointerType !== 'mouse' || (menu && !menu.transient)) return;
                stopTimer();
                if (menu?.id !== t.id) hoverTimer.current = window.setTimeout(() => toggleMenu(t.id, true), 150);
              }}
              onPointerLeave={choices.length > 1 ? leaveMenu : undefined}
              onMouseEnter={() => {
                if (choices.length === 1) {
                  if (menu?.transient) setMenu(null);
                  showHelp(t.id);
                }
              }}
              onMouseLeave={() => clearHover(t.id)}
              onFocus={() => { if (choices.length === 1) showHelp(t.id); }}
              onBlur={() => clearHover(t.id)}
            >
              {choices.length === 1 ? t.label : (
                <>
                  <span className="tool-category-label">
                    {choices.map(choice => (
                      <span key={choice.id} aria-hidden={choice.id !== t.id}>{choice.label}</span>
                    ))}
                  </span>
                  <span className="tool-category-name">{key}<span className="tool-category-arrow">▾</span></span>
                </>
              )}
            </button>
          ))}
        </div>
      </div>
      {menu && openGroup && (
        <div ref={menuRef} role="menu" aria-label={openGroup.key} className="tool-category-menu"
          onPointerEnter={stopTimer}
          onPointerLeave={leaveMenu}
          style={{ top: menu.top, maxHeight: `calc(100dvh - ${menu.top + 12}px)` }}
          onScroll={() => setMenuHelp(null)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setMenu(null);
              pillRefs.current[menu.id]?.focus();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
              const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
              buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
            }
          }}>
          <div className="tool-menu-sizer" aria-hidden="true">
            {tabs.filter(t => t.category).map(t => <span key={t.id}>{t.label}</span>)}
          </div>
          {openGroup.choices.map(choice => (
            <button key={choice.id} role="menuitemradio" tabIndex={-1} aria-checked={choice.id === menu.id}
              aria-description={choice.title}
              onMouseEnter={e => showMenuHelp(e.currentTarget, choice.title)}
              onMouseLeave={() => setMenuHelp(null)}
              onFocus={e => {
                if (e.currentTarget.matches(':focus-visible')) showMenuHelp(e.currentTarget, choice.title);
              }}
              onBlur={() => setMenuHelp(null)}
              onClick={() => {
                pillRefs.current[menu.id]?.focus();
                setMenu(null);
                onTabChange(choice.id);
              }}>
              {choice.label}
            </button>
          ))}
        </div>
      )}
      {menu && menuHelp && (
        <div role="tooltip" className="tool-tab-help" style={{
          left: menuHelp.left, top: menuHelp.top, width: menuHelp.width,
          transform: menuHelp.side ? 'translate(-50%, -50%)' : undefined,
        }}>{menuHelp.title}</div>
      )}
      {!menu && hovered && hoveredPill ? (
        <div
          key={hoveredPill.key}
          ref={helpRef}
          className="tool-tab-help"
          role="tooltip"
          style={{
            left: helpPlacement?.left ?? hovered.left,
            top: hovered.top,
            width: helpPlacement?.width,
          }}
        >
          {hoveredPill.tab.title}
        </div>
      ) : null}
    </>
  );
}
