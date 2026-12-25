import type { BumpChartItem, BumpTimeline, BumpTimelineColumn } from './bumpChartLogic';

type Columns = readonly { items: readonly BumpChartItem[] }[];
type Tag = NonNullable<BumpChartItem['tier']>;
const identity = (t: Tag) => JSON.stringify([t.source, t.id]);

/** Stable slot identity first. Different slots can only share a unique name. */
export function tierBands(columns: Columns) {
  const labels = new Map<string, string>();
  const sources = new Map<string, Map<string, string>>();
  for (const { items } of columns)
    for (const { tier: t } of items) {
      if (!t) continue;
      const key = identity(t);
      labels.set(key, t.label);
      const bySource = sources.get(t.label) ?? new Map<string, string>();
      const source = t.source ?? '';
      if (bySource.has(source) && bySource.get(source) !== key)
        throw Error(`Ambiguous tier: ${t.label}`);
      bySource.set(source, key);
      sources.set(t.label, bySource);
    }
  if (!labels.size) return;
  const alias = new Map<string, string>();
  for (const ids of sources.values()) {
    const first = [...ids.values()][0]!;
    for (const id of ids.values()) alias.set(id, alias.get(first) ?? first);
  }
  const keyOf = (t: Tag) => alias.get(identity(t))!;
  const edges = new Map<string, Set<string>>(),
    sizes = new Map<string, number>();
  const keys = columns.map(({ items }) => {
    let prev: string | undefined;
    const counts = new Map<string, number>();
    return items.map(({ tier, unplaced }) => {
      if (unplaced || !tier) return null;
      const key = keyOf(tier);
      if (!edges.has(key)) edges.set(key, new Set());
      if (prev && prev !== key) edges.get(prev)!.add(key);
      prev = key;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      sizes.set(key, Math.max(sizes.get(key) ?? 0, counts.get(key)!));
      return key;
    });
  });
  const headers = new Map<number, string>(),
    offsets = new Map<string, number>();
  let height = 0;
  while (edges.size) {
    const incoming = new Set([...edges.values()].flatMap((s) => [...s]));
    const first = [...edges.keys()].find((k) => !incoming.has(k));
    if (!first)
      throw Error('Tier order conflicts between rankings. Check the order before generating.');
    headers.set(height++, labels.get(first)!);
    offsets.set(first, height);
    height += sizes.get(first)!;
    edges.delete(first);
  }
  const rows = keys.map((col) => {
    const next = new Map(offsets);
    let free = col.some(Boolean) ? height : 0;
    return col.map((key) => {
      if (!key) {
        while (headers.has(free)) free++;
        return free++;
      }
      const row = next.get(key)!;
      next.set(key, row + 1);
      return row;
    });
  });
  return { headers, rows, keys };
}

/** Project the already matched chart. Never match the smaller set again:
 * removing an ambiguous name must not create a new connection. */
export function tierChanges(columns: BumpTimelineColumn[], full: BumpTimeline) {
  const keys = tierBands(columns)?.keys;
  const keep = columns.map(() => new Set<number>());
  const changed = full.lineages.filter((lineage) => {
    const tiers = new Set(
      lineage.itemIndexes.map((i, c) => (i == null ? null : keys?.[c]?.[i])).filter(Boolean),
    );
    if (tiers.size < 2) return false;
    lineage.itemIndexes.forEach((i, c) => {
      if (i != null) keep[c]!.add(i);
    });
    return true;
  });
  const indexes = keep.map((set) => [...set].sort((a, b) => a - b));
  const maps = indexes.map((col) => new Map(col.map((i, j) => [i, j])));
  const remap = (c: number, i: number | null) => (i == null ? null : maps[c]!.get(i)!);
  const lineageByOccurrence: BumpTimeline['lineageByOccurrence'] = new Map();
  const lineages = changed.map((l) => {
    const itemIndexes = l.itemIndexes.map((i, c) => remap(c, i));
    const gaps = l.gaps.map((g) => ({
      ...g,
      fromItemIndex: remap(g.fromColumnIndex, g.fromItemIndex)!,
      toItemIndex: remap(g.toColumnIndex, g.toItemIndex)!,
    }));
    const result = { ...l, itemIndexes, gaps };
    itemIndexes.forEach((i, c) => {
      if (i != null) lineageByOccurrence.set(`${c}:${i}`, result);
    });
    return result;
  });
  const selected = new Set(changed.map((l) => l.key));
  const segments = full.segments
    .filter((s) => selected.has(s.lineageKey))
    .map((s) => ({
      ...s,
      leftIndex: remap(s.pairIndex, s.leftIndex),
      rightIndex: remap(s.pairIndex + 1, s.rightIndex),
    }));
  return { indexes, timeline: { segments, lineages, lineageByOccurrence } };
}
