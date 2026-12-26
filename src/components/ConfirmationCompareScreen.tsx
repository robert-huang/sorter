import { gapCard, gapIndex } from '../lib/tiers';
import { liveTiers } from './LiveTiers';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ConfirmationState, Item, ItemId } from '../lib/types';
import { getCompareProgress, getPair } from '../lib/engine';
import { getInsertContext } from './listScreenH';
import {
  COMPARE_EXIT_ANIM_NAMES,
  COMPARE_EXIT_FALLBACK_MS,
  COMPARE_RUSH_DURATION_MS,
  confirmationAnimKinds,
  insertingItemLanded,
  type ConfirmationComparePhase,
  type SlotAnimKind,
} from './compareScreenH';
import type { LastInteraction } from './CompareScreen';
import { ItemCard, REMOVE_ITEM_TOOLTIP } from './ItemCard';
import { ItemThumb } from './ItemThumb';
import { DetailButtonSlot } from './DetailButton';
import { EditItemModal, type EditItemSavePayload } from './EditItemModal';
import { CircularArrowGlyph } from './CircularArrowGlyph';
import { RemoveGlyph } from './RemoveGlyph';
import { reorderKeepingControlPosition } from './reorderScrollH';
import { usePrefersReducedMotion } from './usePrefersReducedMotion';

interface Props {
  state: ConfirmationState;
  lastInteraction: LastInteraction;
  onPickLeft: () => void;
  onPickRight: () => void;
  onHide: (id: ItemId, unranked?: boolean) => void;
  onUnhide: (id: ItemId) => void;
  onEditItem: (id: ItemId, patch: EditItemSavePayload) => void;
  onReorderConfirmed: (index: number, direction: -1 | 1) => void;
  onReturnToPending: (id: ItemId) => void;
  autoInsertEnabled: boolean;
}

interface OutgoingPair {
  id: number;
  leftExiting: Item | null;
  rightExiting: Item | null;
  pickedSide: 'left' | 'right';
  exitKind: 'slide';
  leftHidden: boolean;
  rightHidden: boolean;
}

function ListThumb({ item }: { item: Item }) {
  return <ItemThumb item={item} className="thumb" placeholderClass="" />;
}

function rowClassName(
  state: ConfirmationState,
  id: ItemId,
  index: number,
  hidden: Set<ItemId>,
): string {
  const base = `queue-item-row${hidden.has(id) ? ' hidden' : ''}`;
  if (state.phase !== 'insert') return base;
  const ctx = getInsertContext(state);
  if (!ctx) return base;
  const inWindow = index >= ctx.windowLo && index <= ctx.windowHi;
  const isProbe = id === ctx.probeId;
  return (
    `${base} list-merge-context-row` +
    (inWindow ? ' list-merge-context-in-window' : ' list-merge-context-out-of-window') +
    (isProbe ? ' list-merge-context-active' : '')
  );
}

export function ConfirmationCompareScreen({
  state,
  lastInteraction,
  onPickLeft,
  onPickRight,
  onHide,
  onUnhide,
  onEditItem,
  onReorderConfirmed,
  onReturnToPending,
  autoInsertEnabled,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingItem = editingId ? state.items[editingId] ?? null : null;
  const otherIds = useMemo(() => {
    const m = new Map<string, string>();
    for (const it of Object.values(state.items)) {
      if (it.id === editingId) continue;
      m.set(it.id, it.label);
    }
    return m;
  }, [state.items, editingId]);

  const pair = getPair(state);
  const prefersReducedMotion = usePrefersReducedMotion();
  const hidden = useMemo(() => new Set(state.hidden), [state.hidden]);
  const { pct } = getCompareProgress(state, { autoInsertEnabled });
  const insertCtx = state.phase === 'insert' ? getInsertContext(state) : null;

  const phase: ConfirmationComparePhase =
    state.phase === 'insert' ? 'insert' : 'confirm';
  const isInsertPhase = phase === 'insert' && !!state.insertFrame;
  const insertingId = isInsertPhase
    ? state.insertFrame?.insertingId ?? null
    : null;

  // Confirm: left hero = frontier, right = candidate.
  // Insert: left hero = probe, right = inserting candidate (same card as confirm).
  const heroId = isInsertPhase
    ? pair?.rightId ?? null
    : pair?.leftId ?? null;
  const rightCardId = isInsertPhase
    ? pair?.leftId ?? null
    : pair?.rightId ?? null;
  const visualPair =
    heroId && rightCardId
      ? { leftId: heroId, rightId: rightCardId }
      : null;

  const heroItem = heroId ? state.items[heroId] ?? gapCard(state, heroId) : null;
  const rightItem = rightCardId ? state.items[rightCardId] ?? gapCard(state, rightCardId) : null;

  const listIds = state.confirmed;
  const layout = liveTiers(state, listIds);
  const showList = listIds.length > 0;

  const prevPairRef = useRef<{ leftId: ItemId; rightId: ItemId } | null>(null);
  const prevPhaseRef = useRef<ConfirmationComparePhase | null>(null);
  const [outgoing, setOutgoing] = useState<OutgoingPair | null>(null);
  const outgoingRef = useRef<OutgoingPair | null>(null);
  const outgoingCounterRef = useRef(0);
  const exitFinishCountRef = useRef(0);
  const [popInKeyLeft, setPopInKeyLeft] = useState(0);
  const [popInKeyRight, setPopInKeyRight] = useState(0);
  const [leftRevealed, setLeftRevealed] = useState(true);
  const [rightRevealed, setRightRevealed] = useState(true);
  const incomingAnimatedRef = useRef({ left: false, right: false });
  const overlayContainerRef = useRef<HTMLDivElement | null>(null);
  const pairContainerRef = useRef<HTMLDivElement | null>(null);
  const confirmedListRef = useRef<HTMLDivElement | null>(null);
  const [confirmedListMaxHeight, setConfirmedListMaxHeight] = useState<
    number | null
  >(null);
  const deckBumpRafRef = useRef<{ left?: number; right?: number }>({});

  function cancelDeferredDeckBumps(): void {
    const raf = deckBumpRafRef.current;
    if (raf.left !== undefined) {
      cancelAnimationFrame(raf.left);
      raf.left = undefined;
    }
    if (raf.right !== undefined) {
      cancelAnimationFrame(raf.right);
      raf.right = undefined;
    }
  }

  function scheduleDeferredDeckBump(
    side: 'left' | 'right',
    bump: () => void,
  ): void {
    const raf = deckBumpRafRef.current;
    const prev = raf[side];
    if (prev !== undefined) cancelAnimationFrame(prev);
    raf[side] = requestAnimationFrame(() => {
      raf[side] = undefined;
      bump();
    });
  }

  const completeOutgoingOverlay = useCallback((): void => {
    const cur = outgoingRef.current;
    if (!cur) return;

    exitFinishCountRef.current = 0;
    outgoingRef.current = null;
    setOutgoing(null);
    if (cur.leftExiting) {
      setLeftRevealed(true);
      if (cur.leftHidden && !incomingAnimatedRef.current.left) {
        setPopInKeyLeft((k) => k + 1);
      }
    }
    if (cur.rightExiting) {
      setRightRevealed(true);
      if (cur.rightHidden && !incomingAnimatedRef.current.right) {
        setPopInKeyRight((k) => k + 1);
      }
    }
    incomingAnimatedRef.current = { left: false, right: false };
    overlayContainerRef.current?.style.removeProperty('--anim-duration');
  }, []);

  const recordOverlayAnimationFinished = useCallback(
    (animationName: string): void => {
      if (!COMPARE_EXIT_ANIM_NAMES.has(animationName)) return;
      exitFinishCountRef.current += 1;
      const cur = outgoingRef.current;
      const expected =
        (cur?.leftExiting ? 1 : 0) + (cur?.rightExiting ? 1 : 0);
      if (exitFinishCountRef.current < expected) return;
      completeOutgoingOverlay();
    },
    [completeOutgoingOverlay],
  );

  const { left: leftAnimKind, right: rightAnimKind } = useMemo<{
    left: SlotAnimKind;
    right: SlotAnimKind;
  }>(() => {
    const prev = prevPairRef.current;
    const prevPhase = prevPhaseRef.current;
    const vp = visualPair;
    if (!vp || !prev || !prevPhase) {
      return { left: 'pop', right: 'pop' };
    }
    return confirmationAnimKinds(prev, vp, prevPhase, phase, insertingId);
  }, [visualPair?.leftId, visualPair?.rightId, phase, insertingId]);

  useEffect(() => {
    outgoingRef.current = outgoing;
  }, [outgoing]);

  useLayoutEffect(() => {
    if (!outgoing) return;
    if (prefersReducedMotion) {
      completeOutgoingOverlay();
      return;
    }

    const overlay = overlayContainerRef.current;
    const handleAnimationCancel = (event: Event): void => {
      recordOverlayAnimationFinished(
        (event as AnimationEvent).animationName,
      );
    };
    overlay?.addEventListener('animationcancel', handleAnimationCancel);
    const fallback = window.setTimeout(
      completeOutgoingOverlay,
      COMPARE_EXIT_FALLBACK_MS,
    );
    return () => {
      window.clearTimeout(fallback);
      overlay?.removeEventListener('animationcancel', handleAnimationCancel);
    };
  }, [
    outgoing,
    prefersReducedMotion,
    completeOutgoingOverlay,
    recordOverlayAnimationFinished,
  ]);

  // The card pair changes height with image dimensions, viewport width,
  // and browser zoom. Measure the list's actual remaining viewport space,
  // but keep up to five confirmed rows visible even on a short viewport.
  useLayoutEffect(() => {
    const pairContainer = pairContainerRef.current;
    const confirmedList = confirmedListRef.current;
    if (!showList || !pairContainer || !confirmedList) return;

    function measure(): void {
      const list = confirmedListRef.current;
      if (!list) return;
      const page = list.closest<HTMLElement>('.page');
      const pageBottomPadding = page
        ? Number.parseFloat(window.getComputedStyle(page).paddingBottom) || 0
        : 0;
      const viewport = window.visualViewport;
      const viewportBottom = viewport
        ? viewport.offsetTop + viewport.height
        : window.innerHeight;
      const available =
        viewportBottom - list.getBoundingClientRect().top - pageBottomPadding;
      const visibleRows = Array.from(
        list.querySelectorAll<HTMLElement>('.queue-item-row'),
      ).slice(0, 5);
      const lastVisibleRow = visibleRows[visibleRows.length - 1];
      const listStyles = window.getComputedStyle(list);
      const fiveRowMinimum = lastVisibleRow
        ? lastVisibleRow.getBoundingClientRect().bottom -
          list.getBoundingClientRect().top +
          (Number.parseFloat(listStyles.paddingBottom) || 0) +
          (Number.parseFloat(listStyles.borderBottomWidth) || 0)
        : 0;
      setConfirmedListMaxHeight(
        Math.max(Math.ceil(fiveRowMinimum), Math.floor(available)),
      );
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pairContainer);
    const listItems = confirmedList.querySelector<HTMLElement>(
      '.queue-sublist-items',
    );
    if (listItems) observer.observe(listItems);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, [showList]);

  useLayoutEffect(() => {
    const prev = prevPairRef.current;
    const prevPhase = prevPhaseRef.current;
    const landed =
      prevPhase === 'insert' &&
      insertingItemLanded(prevPhase, prev, insertingId);

    if (!visualPair) {
      if (prev && landed && lastInteraction?.kind === 'pick') {
        const oldLeft = state.items[prev.leftId] ?? null;
        const oldRight = state.items[prev.rightId] ?? null;
        prevPairRef.current = null;
        prevPhaseRef.current = null;
        if (!oldLeft && !oldRight) return;

        const newOutgoing: OutgoingPair = {
          id: ++outgoingCounterRef.current,
          leftExiting: oldLeft,
          rightExiting: oldRight,
          pickedSide:
            lastInteraction.side === 'left' ? 'left' : 'right',
          exitKind: 'slide',
          leftHidden: !!oldLeft,
          rightHidden: !!oldRight,
        };

        if (outgoingRef.current === null) {
          incomingAnimatedRef.current = { left: false, right: false };
          cancelDeferredDeckBumps();
          setOutgoing(newOutgoing);
          if (oldLeft) setLeftRevealed(false);
          if (oldRight) setRightRevealed(false);
        }
      } else {
        prevPairRef.current = null;
        prevPhaseRef.current = null;
      }
      return;
    }

    prevPairRef.current = {
      leftId: visualPair.leftId,
      rightId: visualPair.rightId,
    };
    prevPhaseRef.current = phase;
    if (!prev) return;

    const sameLeft = prev.leftId === visualPair.leftId;
    const sameRight = prev.rightId === visualPair.rightId;
    if (sameLeft && sameRight) return;

    const modeBoundary = prevPhase !== phase;
    const bumpLeft = !sameLeft || modeBoundary;
    const bumpRight = !sameRight || modeBoundary || landed;

    if (lastInteraction?.kind !== 'pick') {
      if (bumpLeft) setPopInKeyLeft((k) => k + 1);
      if (bumpRight) setPopInKeyRight((k) => k + 1);
      return;
    }

    if (prefersReducedMotion) {
      cancelDeferredDeckBumps();
      exitFinishCountRef.current = 0;
      outgoingRef.current = null;
      setOutgoing(null);
      setLeftRevealed(true);
      setRightRevealed(true);
      if (bumpLeft) setPopInKeyLeft((k) => k + 1);
      if (bumpRight) setPopInKeyRight((k) => k + 1);
      incomingAnimatedRef.current = { left: false, right: false };
      return;
    }

    let oldLeft =
      sameLeft && !modeBoundary
        ? null
        : state.items[prev.leftId] ?? null;
    let oldRight =
      sameRight && !modeBoundary && !landed
        ? null
        : state.items[prev.rightId] ?? null;

    if (!oldLeft && !oldRight) {
      if (bumpLeft) setPopInKeyLeft((k) => k + 1);
      if (bumpRight) setPopInKeyRight((k) => k + 1);
      return;
    }

    const newOutgoing: OutgoingPair = {
      id: ++outgoingCounterRef.current,
      leftExiting: oldLeft,
      rightExiting: oldRight,
      pickedSide: lastInteraction.side,
      exitKind: 'slide',
      leftHidden: !!oldLeft && leftAnimKind !== 'deck',
      rightHidden: !!oldRight && rightAnimKind !== 'deck',
    };

    if (outgoingRef.current === null) {
      incomingAnimatedRef.current = { left: false, right: false };
      cancelDeferredDeckBumps();
      setOutgoing(newOutgoing);
      if (oldLeft) {
        if (newOutgoing.leftHidden) setLeftRevealed(false);
        else if (bumpLeft) {
          scheduleDeferredDeckBump('left', () => {
            setPopInKeyLeft((k) => k + 1);
            incomingAnimatedRef.current.left = true;
          });
        }
      } else if (bumpLeft) {
        setPopInKeyLeft((k) => k + 1);
        incomingAnimatedRef.current.left = true;
      }
      if (oldRight) {
        if (newOutgoing.rightHidden) setRightRevealed(false);
        else if (bumpRight) {
          scheduleDeferredDeckBump('right', () => {
            setPopInKeyRight((k) => k + 1);
            incomingAnimatedRef.current.right = true;
          });
        }
      } else if (bumpRight) {
        setPopInKeyRight((k) => k + 1);
        incomingAnimatedRef.current.right = true;
      }
    } else {
      cancelDeferredDeckBumps();
      if (overlayContainerRef.current) {
        overlayContainerRef.current.style.setProperty(
          '--anim-duration',
          `${COMPARE_RUSH_DURATION_MS}ms`,
        );
      }
      setLeftRevealed(true);
      setRightRevealed(true);
      if (bumpLeft) {
        setPopInKeyLeft((k) => k + 1);
        incomingAnimatedRef.current.left = true;
      }
      if (bumpRight) {
        setPopInKeyRight((k) => k + 1);
        incomingAnimatedRef.current.right = true;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    visualPair?.leftId,
    visualPair?.rightId,
    phase,
    lastInteraction,
    insertingId,
    prefersReducedMotion,
  ]);

  function handleOverlayAnimationFinished(
    e: React.AnimationEvent<HTMLDivElement>,
  ): void {
    recordOverlayAnimationFinished(e.animationName);
  }

  const leftSlotClass = `compare-confirmation-hero compare-slot compare-slot--left${
    leftRevealed ? '' : ' compare-slot--hidden'
  }`;
  const rightSlotClass = `compare-slot compare-slot--right${
    rightRevealed ? '' : ' compare-slot--hidden'
  }`;

  return (
    <div className="page">
      <div className="compare-progress" title={`${pct}%`}>
        <div className="compare-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="compare-help">
        Which do you prefer? Click a card or use ← / → · ↑ to undo · middle-click to open link
      </div>
      <div className="compare compare--confirmation">
        <div ref={pairContainerRef} className="compare-confirmation-pair">
          <div className={leftSlotClass} data-anim={leftAnimKind}>
            {heroItem ? (
              <ItemCard
                key={popInKeyLeft}
                item={heroItem}
                onPick={onPickLeft}
                onRemove={(unranked) =>
                  unranked ? onHide(heroItem.id, true) : onHide(heroItem.id)
                }
              />
            ) : (
              <div className="compare-confirmation-empty">No confirmed items yet</div>
            )}
          </div>
          <div className={rightSlotClass} data-anim={rightAnimKind}>
            {rightItem ? (
              <ItemCard
                key={popInKeyRight}
                item={rightItem}
                onPick={onPickRight}
                onRemove={(unranked) =>
                  unranked ? onHide(rightItem.id, true) : onHide(rightItem.id)
                }
              />
            ) : (
              <div className="compare-confirmation-empty">Done</div>
            )}
          </div>
          {outgoing && (
            <div
              ref={overlayContainerRef}
              className={`compare-overlay compare-overlay--exit-${outgoing.exitKind}`}
              onAnimationEnd={handleOverlayAnimationFinished}
              key={`overlay-${outgoing.id}`}
            >
              <div
                className={
                  outgoing.leftExiting
                    ? `compare-overlay-slot exiting-left${
                        outgoing.pickedSide === 'left' ? ' picked' : ''
                      }`
                    : 'compare-overlay-slot'
                }
              >
                {outgoing.leftExiting && (
                  <ItemCard item={outgoing.leftExiting} disabled />
                )}
              </div>
              <div
                className={
                  outgoing.rightExiting
                    ? `compare-overlay-slot exiting-right${
                        outgoing.pickedSide === 'right' ? ' picked' : ''
                      }`
                    : 'compare-overlay-slot'
                }
              >
                {outgoing.rightExiting && (
                  <ItemCard item={outgoing.rightExiting} disabled />
                )}
              </div>
            </div>
          )}
        </div>
        {showList && (
          <div className="compare-confirmation-list-col">
            <div
              ref={confirmedListRef}
              className="compare-confirmation-list queue-sublist"
              style={
                confirmedListMaxHeight === null
                  ? undefined
                  : { maxHeight: `${confirmedListMaxHeight}px` }
              }
            >
              <div className="queue-sublist-items">
                {layout.first}
                {listIds.map((id, index) => {
                  if (gapIndex(state, id)) return layout.divider(id, insertCtx?.probeId === id ? 'probe' : undefined);
                  const item = state.items[id];
                  if (!item) return null;
                  const isProbe = insertCtx?.probeId === id;
                  const isHidden = hidden.has(id);
                  return (
                    <div
                      key={id}
                      className={rowClassName(state, id, index, hidden)}
                    >
                      <span className="rank">{isHidden ? '—' : `${layout.ranks[index]}.`}</span>
                      <ListThumb item={item} />
                      <span className="label-cell" title={item.label}>
                        {item.label}
                      </span>
                      <span className="actions">
                        {isProbe && (
                          <span className="list-merge-context-tag">probe</span>
                        )}
                        <DetailButtonSlot item={item} variant="row" />
                        {!isHidden && (
                          <>
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={index === 0}
                              onClick={(event) =>
                                reorderKeepingControlPosition(
                                  event.currentTarget,
                                  () => onReorderConfirmed(index, -1),
                                  {
                                    scrollContainer:
                                      confirmedListRef.current,
                                    direction: -1,
                                  },
                                )
                              }
                              title="Move up"
                              aria-label={`Move ${item.label} up`}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={index === listIds.length - 1}
                              onClick={(event) =>
                                reorderKeepingControlPosition(
                                  event.currentTarget,
                                  () => onReorderConfirmed(index, 1),
                                  {
                                    scrollContainer:
                                      confirmedListRef.current,
                                    direction: 1,
                                  },
                                )
                              }
                              title="Move down"
                              aria-label={`Move ${item.label} down`}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() => onReturnToPending(id)}
                              title="Pull out and re-confirm"
                              aria-label={`Re-confirm ${item.label}`}
                            >
                              <CircularArrowGlyph />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setEditingId(id)}
                          title={`Edit "${item.label}"`}
                          aria-label={`Edit ${item.label}`}
                        >
                          ✎
                        </button>
                        {isHidden ? (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => onUnhide(id)}
                            title="Restore"
                            aria-label={`Restore ${item.label}`}
                          >
                            <CircularArrowGlyph direction="counterclockwise" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => onHide(id)}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              onHide(id, true);
                            }}
                            data-tooltip-help data-tooltip={REMOVE_ITEM_TOOLTIP}
                            aria-label={`Remove ${item.label}`}
                          >
                            <RemoveGlyph size={12} />
                          </button>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
      {editingItem && (
        <EditItemModal
          item={editingItem}
          onCancel={() => setEditingId(null)}
          onSave={(patch) => {
            onEditItem(editingItem.id, patch);
            setEditingId(null);
          }}
          allowEditId
          currentId={editingItem.id}
          otherIds={otherIds}
        />
      )}
    </div>
  );
}
