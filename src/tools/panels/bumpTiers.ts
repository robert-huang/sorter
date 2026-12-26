import type { BumpChartItem, BumpTimeline, BumpTimelineColumn } from './bumpChartLogic';
import type { Tier } from '../../lib/tiers';

type Columns = readonly { items: readonly BumpChartItem[] }[];
type Constraint = { column: number; above: string; below: string };

/** Rebuild display runs from the staged items, without changing their ranks or IDs. */
export function stagedTierRuns(items: readonly BumpChartItem[]): Tier[] | undefined {
  if (!items.some(item => item.tier && !item.unplaced)) return;
  const runs: Tier[] = [];
  for (const [index, item] of items.entries()) {
    const label = item.tier?.label;
    if (index === 0 || label !== items[index - 1]?.tier?.label) {
      runs.push({ id: String(index), label: label ?? 'Rank only', count: 1 });
    } else {
      runs[runs.length - 1]!.count++;
    }
  }
  return runs;
}

/** Keep the source of each ordering constraint, including indirect conflicts across versions. */
export function tierOrder(columns: Columns) {
  const edges = new Map<string, Map<string, Constraint>>();
  function path(start: string, end: string): Constraint[] | undefined {
    const parents = new Map<string, Constraint>();
    const queue = [start];
    for (const label of queue) {
      if (label === end) {
        const result: Constraint[] = [];
        for (let at = end; at !== start;) {
          const edge = parents.get(at)!;
          result.push(edge);
          at = edge.above;
        }
        return result.reverse();
      }
      for (const edge of edges.get(label)!.values()) {
        if (parents.has(edge.below)) continue;
        parents.set(edge.below, edge);
        queue.push(edge.below);
      }
    }
  }
  for (const [column, { items }] of columns.entries()) {
    let above: string | undefined;
    for (const { tier, unplaced } of items) {
      if (!tier || unplaced || tier.label === above) continue;
      const below = tier.label;
      if (!edges.has(below)) edges.set(below, new Map());
      if (above && !edges.get(above)!.has(below)) {
        const edge = { column, above, below };
        const previous = path(below, above);
        if (previous) return { conflict: [edge, ...previous] };
        edges.get(above)!.set(below, edge);
      }
      above = below;
    }
  }
  const order: string[] = [];
  while (edges.size) {
    const incoming = new Set([...edges.values()].flatMap((s) => [...s.keys()]));
    const first = [...edges.keys()].find((k) => !incoming.has(k))!;
    order.push(first);
    edges.delete(first);
  }
  return { order };
}

export function tierBands(columns: Columns) {
  const { order } = tierOrder(columns);
  if (!order?.length) return;
  const sizes = new Map<string, number>();
  const keys = columns.map(({ items }) => {
    const counts = new Map<string, number>();
    return items.map(({ tier, unplaced }) => {
      if (unplaced || !tier) return null;
      const key = tier.label;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      sizes.set(key, Math.max(sizes.get(key) ?? 0, counts.get(key)!));
      return key;
    });
  });
  const headers = new Map<number, string>(),
    offsets = new Map<string, number>();
  let height = 0;
  for (const label of order) {
    headers.set(height++, label);
    offsets.set(label, height);
    height += sizes.get(label)!;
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
  // Keep the same row heights across the timeline, but break each divider at
  // rank-only columns. A new run needs its own label after a gap.
  const spans: { first: number; last: number }[] = [];
  keys.forEach((col, index) => {
    if (!col.some(Boolean)) return;
    const previous = spans[spans.length - 1];
    if (previous && previous.last === index - 1) previous.last = index;
    else spans.push({ first: index, last: index });
  });
  return { headers, rows, keys, spans };
}

/** Project the already matched chart. Never match the smaller set again:
 * removing an ambiguous name must not create a new connection. */
export function tierChanges(columns: BumpTimelineColumn[], full: BumpTimeline) {
  const keep = columns.map(() => new Set<number>());
  const changed = full.lineages.filter((lineage) => {
    const tiers = new Set(
      lineage.itemIndexes.map((i, c) => {
        const item = i == null ? undefined : columns[c]?.items[i];
        return item?.unplaced ? undefined : item?.tier?.label;
      }).filter(Boolean),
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
