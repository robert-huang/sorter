import { gapFields, gapIndex, tieredOrder, type Tier } from './tiers';
import {
  type InsertOptions,
  adoptInsertFrameResult,
  applyInsertPick,
  getInsertPair as getInsertPairPrimitive,
  getInsertPeekRightIds,
  countInsertPeekRightOverflow,
  insertComparisonsRemaining,
  reorderDisturbsInsertFrame,
  skipHiddenInsertProbes,
  startInsert,
  worstCaseInsertCost,
} from './binaryInsertion';
import { sectionField } from './sectionResortShape';
import { unplacedField } from './unplacedShape';
import type {
  ConfirmationProgress,
  ConfirmationState,
  InsertFrame,
  Item,
  ItemId,
} from './types';

// ---------- readers ----------

export function getCandidateId(state: ConfirmationState): ItemId | null {
  if (state.phase === 'insert' && state.insertFrame) {
    return state.insertFrame.insertingId;
  }
  return state.candidate;
}

/** Active pending item (confirm candidate or insert inserting-id). */
export function getActivePendingId(state: ConfirmationState): ItemId | null {
  return getCandidateId(state);
}

/** Remaining ids for LIST display: active pending first, then queue (deduped). */
export function getRemainingIds(state: ConfirmationState): ItemId[] {
  const active = getActivePendingId(state);
  const ids: ItemId[] = [];
  const seen = new Set<ItemId>();
  if (active) {
    ids.push(active);
    seen.add(active);
  }
  for (const id of state.queue) {
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function dedupeQueueFromActive(progress: ConfirmationProgress): ItemId[] {
  const active =
    progress.phase === 'insert' && progress.insertFrame
      ? progress.insertFrame.insertingId
      : progress.candidate;
  if (!active) return progress.queue.slice();
  return progress.queue.filter((id) => id !== active);
}

/** Strip queue entries that duplicate the active pending id (legacy saves). */
export function normalizeConfirmationProgress(
  progress: ConfirmationProgress,
): ConfirmationProgress {
  const queue = dedupeQueueFromActive(progress);
  if (queue.length === progress.queue.length) return progress;
  return { ...progress, queue };
}

export function getPair(
  state: ConfirmationState,
): { leftId: ItemId; rightId: ItemId } | null {
  if (state.done) return null;
  const hidden = new Set(state.hidden);

  if (state.phase === 'insert' && state.insertFrame) {
    if (hidden.has(state.insertFrame.insertingId)) return null;
    const skipped = skipHiddenInsertProbes(
      state.insertFrame,
      state.confirmed,
      hidden,
    );
    if ('done' in skipped) return null;
    return getInsertPairPrimitive(skipped, state.confirmed);
  }

  if (state.phase !== 'confirm' || !state.candidate) return null;
  if (hidden.has(state.candidate)) return null;
  const frontier = visibleFrontierIndex(state.confirmed, hidden);
  if (frontier === -1) return null;
  return { leftId: state.confirmed[frontier]!, rightId: state.candidate };
}

/** Index of the last confirmed item that isn't hidden; hidden ones keep their slot but aren't compared. */
function visibleFrontierIndex(confirmed: readonly ItemId[], hidden: ReadonlySet<ItemId>): number {
  for (let i = confirmed.length - 1; i >= 0; i--) {
    if (!hidden.has(confirmed[i]!)) return i;
  }
  return -1;
}

/** With nothing visible to compare against, the candidate is confirmed for free (like the first seeded item). */
function confirmCandidatesWithoutFrontier(progress: ConfirmationProgress): void {
  const hidden = new Set(progress.hidden);
  while (
    progress.phase === 'confirm' &&
    progress.candidate !== null &&
    visibleFrontierIndex(progress.confirmed, hidden) === -1
  ) {
    progress.confirmed = [...progress.confirmed, progress.candidate];
    progress.candidate = null;
    advanceCandidate(progress);
  }
}

export function getPeekRightIds(state: ConfirmationState, n = 3): ItemId[] {
  if (state.phase !== 'insert' || !state.insertFrame) return [];
  const hidden = new Set(state.hidden);
  if (hidden.has(state.insertFrame.insertingId)) return [];
  const skipped = skipHiddenInsertProbes(
    state.insertFrame,
    state.confirmed,
    hidden,
  );
  if ('done' in skipped) return [];
  return getInsertPeekRightIds(skipped, state.confirmed, hidden, n);
}

export function getPeekLeftIds(_state: ConfirmationState, _n = 3): ItemId[] {
  return [];
}

export function getPeekRightOverflowCount(
  state: ConfirmationState,
  labeledDepth: number,
): number {
  if (state.phase !== 'insert' || !state.insertFrame) return 0;
  const hidden = new Set(state.hidden);
  if (hidden.has(state.insertFrame.insertingId)) return 0;
  const skipped = skipHiddenInsertProbes(
    state.insertFrame,
    state.confirmed,
    hidden,
  );
  if ('done' in skipped) return 0;
  return countInsertPeekRightOverflow(
    skipped,
    state.confirmed,
    hidden,
    labeledDepth,
  );
}

export function getPeekLeftOverflowCount(
  _state: ConfirmationState,
  _labeledDepth: number,
): number {
  return 0;
}

/** Best-case remaining if every future item is a single left-click confirm. */
export function optimisticComparisonsRemaining(
  state: ConfirmationState,
): number {
  if (state.done) return 0;
  let m = state.queue.length;
  if (state.phase === 'confirm' && state.candidate) m += 1;
  return m;
}

export function comparisonsRemaining(state: ConfirmationState): number {
  if (state.done) return 0;
  return comparisonsRemainingFromProgress(state);
}

/**
 * Confirmation progress gives every item requiring a decision an equal
 * section. Once a rejection starts binary insertion, that item's section is
 * split across the rejection and its worst-case insertion comparisons.
 */
export function getItemProgress(
  state: ConfirmationState,
): { completed: number; total: number; pct: number } {
  const activeCount =
    (state.phase === 'insert' && state.insertFrame) || state.candidate ? 1 : 0;
  const total = Math.max(
    0,
    state.confirmed.length + activeCount + state.queue.length - 1,
  );

  if (state.done) return { completed: total, total, pct: 100 };
  if (total === 0) return { completed: 0, total: 0, pct: 0 };

  let completed = Math.max(0, state.confirmed.length - 1);
  if (state.phase === 'insert' && state.insertFrame) {
    const insertTotal = worstCaseInsertCost(state.confirmed.length);
    const insertRemaining = insertComparisonsRemaining(state.insertFrame);
    const insertCompleted = Math.max(0, insertTotal - insertRemaining);
    completed += (1 + insertCompleted) / (1 + insertTotal);
  }

  const pct = Math.min(99.9, Math.round((completed / total) * 1000) / 10);
  return { completed, total, pct };
}

function comparisonsRemainingFromProgress(
  progress: ConfirmationProgress,
): number {
  if (progress.done) return 0;
  let total = 0;
  let confirmedLen = progress.confirmed.length;

  if (progress.phase === 'insert' && progress.insertFrame) {
    total += insertComparisonsRemaining(progress.insertFrame);
    confirmedLen += 1;
  } else if (progress.candidate) {
    total += 1;
    // The first candidate can be prepended directly, but every later
    // rejection may require a full-range binary insertion.
    if (confirmedLen > 1) {
      total += worstCaseInsertCost(confirmedLen);
    }
    confirmedLen += 1;
  }

  for (let i = 0; i < progress.queue.length; i++) {
    total += 1;
    if (confirmedLen > 1) {
      total += worstCaseInsertCost(confirmedLen);
    }
    confirmedLen += 1;
  }
  return total;
}

export function getRanking(state: ConfirmationState): ItemId[] {
  if (!state.done) return [];
  const hidden = new Set(state.hidden);
  return state.confirmed.filter((id) => !hidden.has(id));
}

// ---------- snapshot ----------

export function snapshotProgress(
  state: ConfirmationState,
): ConfirmationProgress {
  return {
    ...gapFields(state),
    engine: 'confirmation',
    confirmed: state.confirmed.slice(),
    queue: state.queue.slice(),
    candidate: state.candidate,
    phase: state.phase,
    insertFrame: state.insertFrame
      ? {
          insertingId: state.insertFrame.insertingId,
          lo: state.insertFrame.lo,
          hi: state.insertFrame.hi,
          probe: state.insertFrame.probe,
        }
      : null,
    comparisons: state.comparisons,
    done: state.done,
    hidden: state.hidden.slice(),
    totalComparisonsEverNeeded: state.totalComparisonsEverNeeded,
    ...sectionField(state.section),
    ...unplacedField(state.unplacedIds),
  };
}

export function restoreProgress(
  state: ConfirmationState,
  progress: ConfirmationProgress,
): ConfirmationState {
  const queue = dedupeQueueFromActive(progress);
  return {
    ...progress,
    confirmed: progress.confirmed.slice(),
    queue,
    insertFrame: progress.insertFrame
      ? {
          insertingId: progress.insertFrame.insertingId,
          lo: progress.insertFrame.lo,
          hi: progress.insertFrame.hi,
          probe: progress.insertFrame.probe,
        }
      : null,
    hidden: progress.hidden.slice(),
    ...sectionField(progress.section),
    items: state.items,
  };
}

// ---------- seed ----------

export function seedConfirmation(items: Item[], tiers?: Tier[]): ConfirmationState {
  const itemsDict: Record<ItemId, Item> = {};
  for (const it of items) itemsDict[it.id] = it;

  if (items.length === 0) {
    const progress: ConfirmationProgress = {
      engine: 'confirmation',
      confirmed: [],
      queue: [],
      candidate: null,
      phase: 'confirm',
      insertFrame: null,
      comparisons: 0,
      done: true,
      hidden: [],
      totalComparisonsEverNeeded: 0,
    };
    return { ...progress, items: itemsDict };
  }

  if (items.length === 1) {
    const progress: ConfirmationProgress = {
      ...(tiers ? { tiers } : {}),
      engine: 'confirmation',
      confirmed: [items[0].id],
      queue: [],
      candidate: null,
      phase: 'confirm',
      insertFrame: null,
      comparisons: 0,
      done: true,
      hidden: [],
      totalComparisonsEverNeeded: 0,
    };
    return { ...progress, items: itemsDict };
  }

  const ids = items.map(item => item.id);
  const expanded = tiers && tiers.length > 1 ? tieredOrder(ids, tiers, itemsDict) : undefined;
  const order = expanded?.order ?? ids;
  const progress: ConfirmationProgress = {
    engine: 'confirmation',
    ...(tiers ? { tiers, tierOrder: ids, tierGaps: expanded?.tierGaps } : {}),
    confirmed: [order[0]!],
    queue: order.slice(2),
    candidate: order[1]!,
    phase: 'confirm',
    insertFrame: null,
    comparisons: 0,
    done: false,
    hidden: [],
    totalComparisonsEverNeeded: 0,
  };
  skipAdjacentGaps(progress);
  progress.totalComparisonsEverNeeded =
    comparisonsRemainingFromProgress(progress);
  return { ...progress, items: itemsDict };
}

// ---------- internal transitions ----------

function bumpTotalComparisons(progress: ConfirmationProgress): void {
  const current = comparisonsRemainingFromProgress(progress);
  if (current > progress.totalComparisonsEverNeeded) {
    progress.totalComparisonsEverNeeded = current;
  }
}

function markDoneIfFinished(progress: ConfirmationProgress): void {
  if (
    progress.phase === 'confirm' &&
    progress.candidate === null &&
    progress.queue.length === 0 &&
    progress.insertFrame === null
  ) {
    progress.done = true;
  }
}

/** Boundaries are ordered relative to one another, so never ask the user to compare two. */
function skipAdjacentGaps(progress: ConfirmationProgress): void {
  if (!progress.tierGaps) return;
  const hidden = new Set(progress.hidden);
  while (progress.candidate && gapIndex(progress, progress.candidate) &&
    gapIndex(progress, progress.confirmed[visibleFrontierIndex(progress.confirmed, hidden)]!)) {
    progress.confirmed.push(progress.candidate);
    progress.candidate = progress.queue.shift() ?? null;
  }
  markDoneIfFinished(progress);
}

function advanceCandidate(progress: ConfirmationProgress): void {
  if (progress.queue.length === 0) {
    progress.candidate = null;
    markDoneIfFinished(progress);
    return;
  }
  progress.candidate = progress.queue[0];
  progress.queue = progress.queue.slice(1);
  skipAdjacentGaps(progress);
}

function spliceInsertAndResume(progress: ConfirmationProgress, position: number): void {
  const insertingId = progress.insertFrame!.insertingId;
  progress.confirmed = [
    ...progress.confirmed.slice(0, position),
    insertingId,
    ...progress.confirmed.slice(position),
  ];
  progress.insertFrame = null;
  progress.phase = 'confirm';
  progress.candidate = null;
  advanceCandidate(progress);
}

function startInsertPhase(progress: ConfirmationProgress, options?: InsertOptions, restart = false): void {
  const insertingId = progress.candidate;
  if (!insertingId) return;
  const hidden = new Set(progress.hidden);
  const boundary = gapIndex(progress, insertingId);
  const lo = boundary > 1 ? progress.confirmed.indexOf(progress.tierGaps![boundary - 2]!) + 1 : 0;
  // The candidate already beat the frontier. Don't repeat that comparison.
  const hi = progress.tierGaps && !restart
    ? visibleFrontierIndex(progress.confirmed, hidden) - 1
    : progress.confirmed.length - 1;
  const res = startInsert(progress.confirmed, insertingId, lo, hi, options, hidden);
  if ('done' in res) {
    progress.confirmed.splice(res.position, 0, insertingId);
    progress.candidate = null;
    advanceCandidate(progress);
    return;
  }
  progress.insertFrame = res;
  const frame = adoptInsertFrameResult(res, progress.confirmed, hidden, (position) => {
    spliceInsertAndResume(progress, position);
  });
  if (frame) {
    progress.phase = 'insert';
    progress.insertFrame = frame;
    return;
  }
}

function applyConfirmPick(
  state: ConfirmationState,
  side: 'left' | 'right',
  options?: InsertOptions,
): ConfirmationState {
  if (state.phase !== 'confirm' || !state.candidate) return state;
  const next = snapshotProgress(state);
  next.comparisons += 1;
  if (side === 'left') {
    next.confirmed = [...next.confirmed, next.candidate!];
    next.candidate = null;
    advanceCandidate(next);
    bumpTotalComparisons(next);
    return { ...next, items: state.items };
  }
  if (side === 'right') {
    // Sole visible confirmed item: put the candidate just above it
    // instead of a pointless binary-insert sub-phase.
    const hidden = new Set(next.hidden);
    const visibleConfirmed = next.confirmed.filter((id) => !hidden.has(id));
    if (visibleConfirmed.length === 1) {
      const at = next.confirmed.indexOf(visibleConfirmed[0]!);
      next.confirmed = [
        ...next.confirmed.slice(0, at),
        next.candidate!,
        ...next.confirmed.slice(at),
      ];
      next.candidate = null;
      advanceCandidate(next);
      bumpTotalComparisons(next);
      return { ...next, items: state.items };
    }
    startInsertPhase(next, options);
    bumpTotalComparisons(next);
    return { ...next, items: state.items };
  }
  return state;
}

function applyInsertPickSide(
  state: ConfirmationState,
  side: 'left' | 'right',
  options?: InsertOptions,
): ConfirmationState {
  if (state.phase !== 'insert' || !state.insertFrame) return state;
  const hidden = new Set(state.hidden);
  if (hidden.has(state.insertFrame.insertingId)) return state;
  const visibleFrame = skipHiddenInsertProbes(
    state.insertFrame,
    state.confirmed,
    hidden,
  );
  if ('done' in visibleFrame) {
    const next = snapshotProgress(state);
    spliceInsertAndResume(next, visibleFrame.position);
    bumpTotalComparisons(next);
    return { ...next, items: state.items };
  }
  const next = snapshotProgress(state);
  next.insertFrame = visibleFrame;
  const picked = side === 'left' ? 'inserting' : 'sorted';
  const r = applyInsertPick(visibleFrame, picked, state.confirmed, options, hidden);
  next.comparisons += 1;
  let splicePosition: number | null = null;
  const frame = adoptInsertFrameResult(r, next.confirmed, hidden, (position) => {
    splicePosition = position;
  });
  if (splicePosition !== null) {
    spliceInsertAndResume(next, splicePosition);
    bumpTotalComparisons(next);
    return { ...next, items: state.items };
  }
  next.insertFrame = frame;
  bumpTotalComparisons(next);
  return { ...next, items: state.items };
}

export function pickLeft(state: ConfirmationState, options?: InsertOptions): ConfirmationState {
  if (state.phase === 'confirm') return applyConfirmPick(state, 'left', options);
  // Insert sub-phase: visual left is the probe (engine pair's rightId).
  return applyInsertPickSide(state, 'right', options);
}

export function pickRight(state: ConfirmationState, options?: InsertOptions): ConfirmationState {
  if (state.phase === 'confirm') return applyConfirmPick(state, 'right', options);
  // Insert sub-phase: visual right is the inserting candidate (engine pair's leftId).
  return applyInsertPickSide(state, 'left', options);
}

// ---------- list mutations ----------

export function reorderInConfirmed(
  state: ConfirmationState,
  confirmedIndex: number,
  direction: -1 | 1,
  options?: InsertOptions,
): ConfirmationState {
  if (confirmedIndex < 0 || confirmedIndex >= state.confirmed.length) return state;
  const target = confirmedIndex + direction;
  if (target < 0 || target >= state.confirmed.length) return state;

  const next = snapshotProgress(state);
  const newConfirmed = next.confirmed.slice();
  [newConfirmed[confirmedIndex], newConfirmed[target]] = [
    newConfirmed[target],
    newConfirmed[confirmedIndex],
  ];
  next.confirmed = newConfirmed;

  if (
    next.phase === 'insert' &&
    next.insertFrame &&
    reorderDisturbsInsertFrame(next.insertFrame, confirmedIndex, target)
  ) {
    const insertingId = next.insertFrame.insertingId;
    next.insertFrame = null;
    next.phase = 'confirm';
    next.candidate = insertingId;
    startInsertPhase(next, options, true);
  }

  if (next.phase === 'confirm') skipAdjacentGaps(next);
  bumpTotalComparisons(next);
  return { ...next, items: state.items };
}

function isInConfirmationRanking(
  state: ConfirmationState,
  id: ItemId,
): boolean {
  return (
    state.confirmed.includes(id) ||
    state.queue.includes(id) ||
    state.candidate === id ||
    (state.phase === 'insert' && state.insertFrame?.insertingId === id)
  );
}

/** Append `id` to the back of the remaining queue without changing the active candidate. */
function appendToConfirmationQueue(
  progress: ConfirmationProgress,
  id: ItemId,
): void {
  if (progress.phase === 'insert' && progress.insertFrame) {
    progress.insertFrame = null;
    progress.phase = 'confirm';
  }
  if (progress.done) progress.done = false;
  if (progress.candidate === id) return;
  progress.queue = [...progress.queue.filter((qid) => qid !== id), id];
}

/** When the sort was idle (done / no candidate), pull the next queued id forward. */
function resumeQueueIfNeeded(progress: ConfirmationProgress): void {
  if (
    progress.candidate === null &&
    progress.queue.length > 0 &&
    progress.confirmed.length > 0
  ) {
    advanceCandidate(progress);
  }
}

function mergeCatalogItem(state: ConfirmationState, item: Item): Item {
  const existing = state.items[item.id];
  return existing
    ? {
        ...existing,
        ...item,
        url: existing.url ?? item.url,
        imageUrl: existing.imageUrl ?? item.imageUrl,
      }
    : item;
}

export function addItem(
  state: ConfirmationState,
  item: Item,
): ConfirmationState | null {
  if (state.hidden.includes(item.id)) {
    const merged = mergeCatalogItem(state, item);
    const withItems: ConfirmationState = {
      ...state,
      items: { ...state.items, [merged.id]: merged },
    };
    if (withItems.confirmed.includes(item.id)) {
      return returnCandidateToQueue(unhideItem(withItems, item.id), item.id);
    }
    return restoreHiddenItem(withItems, item.id);
  }
  if (isInConfirmationRanking(state, item.id)) return null;
  const merged = mergeCatalogItem(state, item);
  const next = snapshotProgress(state);
  const items = { ...state.items, [merged.id]: merged };

  if (next.confirmed.length === 0) {
    next.confirmed = [merged.id];
    next.done = true;
    bumpTotalComparisons(next);
    return { ...next, items };
  }

  appendToConfirmationQueue(next, merged.id);
  resumeQueueIfNeeded(next);
  bumpTotalComparisons(next);
  markDoneIfFinished(next);
  return { ...next, items };
}

export function addItems(
  state: ConfirmationState,
  items: Item[],
): { state: ConfirmationState; skipped: ItemId[]; restored: ItemId[] } {
  const skipped: ItemId[] = [];
  const restored: ItemId[] = [];
  let cur = state;
  for (const it of items) {
    const wasHidden = cur.hidden.includes(it.id);
    const added = addItem(cur, it);
    if (added === null) {
      skipped.push(it.id);
      if (cur.items[it.id]) {
        cur = {
          ...cur,
          items: {
            ...cur.items,
            [it.id]: mergeCatalogItem(cur, it),
          },
        };
      }
    } else {
      cur = added;
      if (wasHidden) restored.push(it.id);
    }
  }
  return { state: cur, skipped, restored };
}

export function returnCandidateToQueue(
  state: ConfirmationState,
  id: ItemId,
): ConfirmationState {
  const idx = state.confirmed.indexOf(id);
  if (idx < 0) return state;
  const next = snapshotProgress(state);
  next.confirmed = [
    ...next.confirmed.slice(0, idx),
    ...next.confirmed.slice(idx + 1),
  ];
  if (next.done) next.done = false;

  if (next.phase === 'insert' && next.insertFrame) {
    next.insertFrame = null;
    next.phase = 'confirm';
  }

  appendToConfirmationQueue(next, id);

  if (next.tierGaps) {
    confirmCandidatesWithoutFrontier(next);
    skipAdjacentGaps(next);
  }
  bumpTotalComparisons(next);
  return { ...next, items: state.items };
}

// ---------- hide / unhide ----------

export function hideItem(
  state: ConfirmationState,
  id: ItemId,
): ConfirmationState {
  if (!state.items[id] || state.hidden.includes(id)) return state;
  const next = snapshotProgress(state);
  next.hidden = [...next.hidden, id].sort();

  if (next.insertFrame?.insertingId === id) {
    next.insertFrame = null;
    next.phase = 'confirm';
    next.candidate = null;
    advanceCandidate(next);
  } else if (next.candidate === id) {
    next.candidate = null;
    advanceCandidate(next);
  } else {
    const qi = next.queue.indexOf(id);
    if (qi >= 0) next.queue.splice(qi, 1);
  }

  // Mirror insertion engine: any hide during an active insert may advance
  // past a hidden probe or collapse the frame entirely.
  if (next.phase === 'insert' && next.insertFrame) {
    const hidden = new Set(next.hidden);
    if (hidden.has(next.insertFrame.insertingId)) {
      next.insertFrame = null;
      next.phase = 'confirm';
      next.candidate = null;
      advanceCandidate(next);
    } else {
      const skipped = skipHiddenInsertProbes(
        next.insertFrame,
        next.confirmed,
        hidden,
      );
      if ('done' in skipped) {
        spliceInsertAndResume(next, skipped.position);
      } else {
        next.insertFrame = skipped;
      }
    }
  }

  confirmCandidatesWithoutFrontier(next);
  if (next.phase === 'confirm') skipAdjacentGaps(next);
  markDoneIfFinished(next);
  return { ...next, items: state.items };
}

export function unhideItem(state: ConfirmationState, id: ItemId): ConfirmationState {
  if (!state.hidden.includes(id)) return state;
  const next = snapshotProgress(state);
  next.hidden = next.hidden.filter((h) => h !== id);
  return { ...next, items: state.items };
}

export function dismissHidden(state: ConfirmationState, id: ItemId): ConfirmationState {
  if (!state.hidden.includes(id)) return state;
  const next = snapshotProgress(state);
  next.hidden = next.hidden.filter((h) => h !== id);
  return { ...next, items: state.items };
}

export function forgetHiddenItem(
  state: ConfirmationState,
  id: ItemId,
): ConfirmationState {
  return dismissHidden(state, id);
}

export function restoreHiddenItem(
  state: ConfirmationState,
  id: ItemId,
): ConfirmationState {
  if (!state.hidden.includes(id)) return state;
  if (!state.items[id]) return dismissHidden(state, id);
  if (isInConfirmationRanking(state, id)) {
    return unhideItem(state, id);
  }
  const next = snapshotProgress(state);
  next.hidden = next.hidden.filter((h) => h !== id);
  appendToConfirmationQueue(next, id);
  resumeQueueIfNeeded(next);
  bumpTotalComparisons(next);
  markDoneIfFinished(next);
  return { ...next, items: state.items };
}

export function getInsertFrame(state: ConfirmationState): InsertFrame | null {
  return state.phase === 'insert' ? state.insertFrame : null;
}
