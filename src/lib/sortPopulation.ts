import { frozenSectionIds } from './sectionResortShape';
import type { ItemId, SortProgress, SortState } from './types';

/** Ids that occupy a visible ranking slot (sorted, pending, queue, etc.). */
export function rankingSlotIds(state: SortProgress): Set<ItemId> {
  const ranked = new Set<ItemId>();
  if (state.engine === 'insertion') {
    for (const id of state.sorted) ranked.add(id);
    for (const id of state.pending) ranked.add(id);
  } else if (state.engine === 'confirmation') {
    for (const id of state.confirmed) ranked.add(id);
    for (const id of state.queue) ranked.add(id);
    if (state.candidate) ranked.add(state.candidate);
  } else {
    for (const sub of state.queue) {
      for (const id of sub) ranked.add(id);
    }
    for (const id of state.toBeInserted) ranked.add(id);
  }
  for (const id of frozenSectionIds(state.section)) ranked.add(id);
  return ranked;
}

/**
 * Ranking slots plus any in-flight insert ids. Ignores stale `items`
 * catalog entries left over after dismiss / forget.
 */
export function activeRankingIds(state: SortProgress): Set<ItemId> {
  const ids = rankingSlotIds(state);
  if (state.engine === 'insertion') {
    if (state.current) ids.add(state.current.insertingId);
  } else if (state.engine === 'confirmation') {
    if (state.insertFrame) ids.add(state.insertFrame.insertingId);
  } else {
    if (state.current) {
      for (const id of state.current.left) ids.add(id);
      for (const id of state.current.right) ids.add(id);
      for (const id of state.current.merged) ids.add(id);
    }
    for (const id of state.pendingManualInserts) ids.add(id);
    if (state.currentManualInsert) {
      ids.add(state.currentManualInsert.insertingId);
    }
    const ai = state.currentAutoInsert;
    if (ai) {
      for (const id of ai.target) ids.add(id);
      for (const id of ai.pendingInserts) ids.add(id);
      if (ai.frame) ids.add(ai.frame.insertingId);
    }
  }
  return ids;
}

/** True when `id` already participates in the sort (not merely in `items`). */
export function isItemInActiveRanking(
  state: SortProgress,
  id: ItemId,
): boolean {
  return activeRankingIds(state).has(id);
}

/**
 * Count of items participating in the sort right now — ranking slots plus
 * any in-flight insert ids. Ignores stale `items` catalog entries left
 * over after dismiss / forget.
 */
export function activeSortItemCount(state: SortProgress): number {
  const ids = activeRankingIds(state);
  for (const id of state.tierGaps ?? []) ids.delete(id);
  return ids.size;
}

/** LIST header alias — same count, accepts full in-memory state. */
export function listHeaderItemCount(state: SortState): number {
  return activeSortItemCount(state);
}

/**
 * Hidden ids that still have catalog metadata. Used by Add Items to show
 * “will reinsert” without treating them as hard duplicates of active ranking
 * slots.
 */
export function hiddenSortIds(state: SortState): Set<ItemId> {
  const ids = new Set<ItemId>();
  for (const id of state.hidden) {
    if (state.items[id]) ids.add(id);
  }
  return ids;
}
