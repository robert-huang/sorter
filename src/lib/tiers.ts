import type { SortProgress, SortState } from './types';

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
  return ids.filter((id) => !hidden.has(id));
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

// Retain the original ranked population during an incomplete merge. A section
// re-sort redistributes existing ranks, not the capacity of their tiers.
export function carryTiers(before: SortState, after: SortState): SortState {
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
