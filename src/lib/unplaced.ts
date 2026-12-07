import { addItem, forgetHiddenItem, hideItem, type EngineOptions } from './engine';
import { unplacedField, unplacedIdsOf } from './unplacedShape';
import type { Item, ItemId, SortState } from './types';

function withUnplaced(state: SortState, ids: readonly ItemId[]): SortState {
  const { unplacedIds: _old, ...rest } = state;
  return { ...rest, ...unplacedField(ids) } as SortState;
}

/** Takes a ranked or hidden item out of the sort and appends it to the unplaced section. */
export function moveToUnplaced(
  state: SortState,
  id: ItemId,
  options?: EngineOptions,
): SortState | null {
  if (!state.items[id] || unplacedIdsOf(state).includes(id)) return null;
  const hidden = state.hidden.includes(id) ? state : hideItem(state, id, options);
  if (!hidden.hidden.includes(id)) return null;
  const out = forgetHiddenItem(hidden, id, options);
  if (out.hidden.includes(id) || !out.items[id]) return null;
  return withUnplaced(out, [...unplacedIdsOf(state), id]);
}

/** Ranks an unplaced item through the engine's normal insert comparisons. */
export function placeUnplaced(
  state: SortState,
  id: ItemId,
  options?: EngineOptions,
): SortState | null {
  const ids = unplacedIdsOf(state);
  const item = state.items[id];
  if (!item || !ids.includes(id)) return null;
  const without = withUnplaced(state, ids.filter((other) => other !== id));
  return addItem(without, item, options);
}

/** Moves an unplaced item to hidden, unranked, the same shape `hideItemUnranked` leaves. */
export function hideUnplaced(state: SortState, id: ItemId): SortState | null {
  const ids = unplacedIdsOf(state);
  if (!ids.includes(id)) return null;
  const next = withUnplaced(state, ids.filter((other) => other !== id));
  return { ...next, hidden: [...next.hidden, id].sort() } as SortState;
}

/**
 * Appends new items to the unplaced section without comparisons. Ids already ranked,
 * hidden or unplaced are skipped; returns null when nothing was added.
 */
export function addAsUnplaced(state: SortState, items: readonly Item[]): SortState | null {
  const ids = unplacedIdsOf(state);
  const taken = new Set(ids);
  const hidden = new Set(state.hidden);
  const added: Item[] = [];
  for (const item of items) {
    if (taken.has(item.id) || hidden.has(item.id)) continue;
    if (state.items[item.id] && !isUnrankedLeftover(state, item.id)) continue;
    taken.add(item.id);
    added.push(item);
  }
  if (added.length === 0) return null;
  const next = withUnplaced(state, [...ids, ...added.map((item) => item.id)]);
  const merged = { ...state.items };
  for (const item of added) merged[item.id] = item;
  return { ...next, items: merged } as SortState;
}

/** A freshly seeded sort with the start screen's unplaced items added. */
export function withStartUnplaced<S extends SortState>(state: S, unplaced?: readonly Item[]): S {
  if (!unplaced || unplaced.length === 0) return state;
  return (addAsUnplaced(state, unplaced) as S | null) ?? state;
}

/** Whether a start draft has anything to rank, beside its unplaced items. */
export function hasRankableStartItems(args: { sublists: Item[][]; extras: Item[] }): boolean {
  return args.extras.length > 0 || args.sublists.some((sub) => sub.length > 0);
}

/** An `items` entry that is neither ranked, hidden nor unplaced (e.g. a stale unplaced id). */
function isUnrankedLeftover(state: SortState, id: ItemId): boolean {
  const probe = withUnplaced(state, [id]);
  return unplacedIdsOf(probe).length === 1;
}
