import type { Item, SortProgress, SortState } from './types';

export type Tier = { id: string; label: string; count: number };

export function readTiers(value: unknown, size?: number): Tier[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || !value.length) throw Error('Invalid tier list');
  const ids = new Set<string>();
  let total = 0;
  for (const t of value) {
    if (
      !t ||
      typeof t.id !== 'string' ||
      !t.id.trim() ||
      ids.has(t.id) ||
      typeof t.label !== 'string' ||
      !t.label.trim() ||
      !Number.isSafeInteger(t.count) ||
      t.count < 0
    )
      throw Error('Invalid tier ID, label or count');
    ids.add(t.id);
    total += t.count;
  }
  if (size !== undefined && total !== size)
    throw Error(`Tier counts cover ${total} items, expected ${size}`);
  return value;
}

export function rankedOrder(p: SortProgress): string[] {
  const ids =
    p.engine === 'insertion'
      ? p.sorted
      : p.engine === 'confirmation'
        ? p.confirmed
        : (p.currentAutoInsert?.target ?? p.queue[0] ?? []);
  const hidden = new Set(p.hidden);
  if (p.engine === 'merge') for (const id of p.toBeInserted ?? []) hidden.add(id);
  return ids.filter((id) => !hidden.has(id) && !p.tierGaps?.includes(id));
}

/** Insert the N−1 boundaries into the engine order, not the catalogue or saved rankings. */
export function tieredOrder(ids: string[], tiers: Tier[], items: Record<string, Item>, hidden: string[] = []) {
  const unavailable = new Set(hidden);
  const tierOrder = ids.filter(id => !unavailable.has(id));
  const order: string[] = [];
  const tierGaps: string[] = [];
  let cursor = 0;
  for (const [i, tier] of tiers.entries()) {
    if (i) {
      let token = `tier-gap:${tier.id}`;
      while (token in items || tierGaps.includes(token)) token += ':';
      tierGaps.push(token);
      order.push(token);
    }
    let count = 0;
    while (cursor < ids.length && count < tier.count) {
      const id = ids[cursor++]!;
      order.push(id);
      if (!unavailable.has(id)) count++;
    }
  }
  order.push(...ids.slice(cursor));
  return { order, tiers, tierOrder, tierGaps };
}

export function openTierGaps<S extends SortState>(state: S): S {
  if (!state.done || !state.tiers || state.tiers.length < 2 || state.tierGaps) return state;
  const ids = state.engine === 'merge' ? state.queue[0] ?? []
    : state.engine === 'confirmation' ? state.confirmed : state.sorted;
  const { order, ...fields } = tieredOrder(ids, state.tiers, state.items, state.hidden);
  const ranked = state.engine === 'merge' ? { queue: [order] }
    : state.engine === 'confirmation' ? { confirmed: order } : { sorted: order };
  return { ...state, ...fields, ...ranked };
}

export function gapFields(state: SortProgress) {
  return state.tierGaps ? { tiers: state.tiers, tierGaps: state.tierGaps, tierOrder: state.tierOrder } : {};
}

export function gapIndex(state: SortProgress, id: string) {
  return (state.tierGaps?.indexOf(id) ?? -1) + 1;
}

export function gapCard(state: SortProgress, id: string): (Item & { divider: true }) | undefined {
  const i = gapIndex(state, id);
  if (!i || !state.tiers) return;
  return { id, divider: true, label: `${state.tiers[i-1]!.label} / ${state.tiers[i]!.label} divider` };
}

/** A completed order determines the new sizes, even when no titles were added. */
export function closeTierGaps(state: SortState): SortState {
  if (!state.done || !state.tiers || !state.tierGaps || state.section) return state;
  const { tierGaps, tierOrder: _base, ...rest } = state;
  const ids = state.engine === 'merge' ? state.queue[0] ?? []
    : state.engine === 'confirmation' ? state.confirmed : state.sorted;
  const tiers = state.tiers.map(t => ({ ...t, count: 0 }));
  const hidden = new Set(state.hidden);
  const ranked: string[] = [];
  let index = 0;
  for (const id of ids) {
    if (tierGaps.includes(id)) {
      index++;
    } else {
      ranked.push(id);
      if (!hidden.has(id)) tiers[index]!.count++;
    }
  }
  if (rest.engine === 'merge') return { ...rest, tiers, queue: [ranked] };
  if (rest.engine === 'confirmation') return { ...rest, tiers, confirmed: ranked };
  return { ...rest, tiers, sorted: ranked };
}

export function tierMap(ids: readonly string[], tiers?: readonly Tier[]) {
  const result = new Map<string, Tier>();
  let i = 0;
  for (const tier of tiers ?? []) {
    const end = Math.min(ids.length, i + tier.count);
    while (i < end) result.set(ids[i++]!, tier);
  }
  return result;
}

export function dividerMove(tiers: Tier[], index: number, dir: -1 | 1) {
  if (index <= 0 || index >= tiers.length || !tiers[dir < 0 ? index - 1 : index]?.count)
    return tiers;
  return tiers.map((t, i) =>
    i === index || i === index - 1 ? { ...t, count: t.count + (i === index ? -dir : dir) } : t,
  );
}

export function boundaryAt(tiers: Tier[], rank: number, dir: -1 | 1) {
  let start = 0;
  for (const [i, t] of tiers.entries()) {
    if (rank >= start && rank < start + t.count) {
      if (dir < 0 && rank === start && i > 0) return i;
      if (dir > 0 && rank === start + t.count - 1 && i + 1 < tiers.length) return i + 1;
      break;
    }
    start += t.count;
  }
  return -1;
}

export function convertMarkers(
  ids: string[],
  markers: Map<string, string>,
  prefix: string,
  makeId = () => crypto.randomUUID() as string,
) {
  const rankedIds: string[] = [],
    tiers: Tier[] = [];
  for (const id of ids) {
    const label = markers.get(id);
    if (label !== undefined) {
      if (tiers[tiers.length - 1]?.label !== label) tiers.push({ id: makeId(), label, count: 0 });
    } else {
      if (!tiers.length) tiers.push({ id: makeId(), label: prefix, count: 0 });
      tiers[tiers.length - 1]!.count++;
      rankedIds.push(id);
    }
  }
  readTiers(tiers, rankedIds.length);
  return { rankedIds, tiers };
}

export function replaceOrder(state: SortState, order: string[], tiers?: Tier[]): SortState {
  const hidden = new Set(state.hidden);
  const previous =
    state.engine === 'merge'
      ? state.queue[0]
      : state.engine === 'insertion'
        ? state.sorted
        : state.confirmed;
  if (hidden.size && previous) {
    const kept = new Set(order);
    let i = 0;
    order = previous.flatMap((id) => (hidden.has(id) ? [id] : kept.has(id) ? [order[i++]!] : []));
  }
  if (state.engine === 'confirmation') return { ...state, confirmed: order, tiers };
  if (state.engine === 'insertion') return { ...state, sorted: order, tiers };
  return { ...state, queue: [order], tiers };
}

// Older unfinished saves have no gap tokens. Keep their original placement rules.
export function carryTiers(before: SortState, after: SortState): SortState {
  if (after.tierGaps) return closeTierGaps(after);
  if (!before.tiers || before === after || (after.tiers && after.tiers !== before.tiers))
    return after;
  const base = before.tierOrder ?? rankedOrder(before);
  if (!after.done) return { ...after, tiers: before.tiers, tierOrder: after.tierOrder ?? base };
  const ids = rankedOrder(after);
  // Renames and reorders leave the boundaries in place.
  if (before.done && ids.length === base.length) return { ...after, tiers: before.tiers };
  const kept = new Set(ids);
  const membership = tierMap(base, before.tiers);
  const tiers = before.tiers.map((t) => ({ ...t, count: 0 }));
  const byId = new Map(tiers.map((t) => [t.id, t]));
  for (const [id, t] of membership) if (kept.has(id)) byId.get(t.id)!.count++;
  // New items take the tier of the next surviving rank, or the last tier at the end.
  let target = tiers[tiers.length - 1]!;
  for (let i = ids.length - 1; i >= 0; i--) {
    const existing = membership.get(ids[i]!);
    if (existing) target = byId.get(existing.id)!;
    else target.count++;
  }
  const { tierOrder: _order, ...rest } = after;
  return { ...rest, tiers };
}
