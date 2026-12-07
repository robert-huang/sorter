import { activeRankingIds } from './sortPopulation';
import type { Item, ItemId, SortProgress } from './types';

// Kept free of engine imports so every engine's snapshot can carry the list.

/** Spread into a progress object so an empty list doesn't add the key. */
export function unplacedField(ids: readonly ItemId[] | undefined): { unplacedIds?: ItemId[] } {
  return ids && ids.length > 0 ? { unplacedIds: ids.slice() } : {};
}

/**
 * The unplaced section in order, keeping only ids that still have an item and aren't
 * ranked or hidden. An undo or an Add can rank an id the list still names; it then
 * reads as ranked rather than in both places.
 */
export function unplacedIdsOf(
  state: SortProgress & { items: Readonly<Record<ItemId, Item>> },
): ItemId[] {
  const ids = state.unplacedIds;
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const ranked = activeRankingIds(state);
  const hidden = new Set(state.hidden);
  const seen = new Set<ItemId>();
  return ids.filter((id) => {
    if (seen.has(id) || !state.items[id] || ranked.has(id) || hidden.has(id)) return false;
    seen.add(id);
    return true;
  });
}
