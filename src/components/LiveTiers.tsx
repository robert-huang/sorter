import type { Ref } from 'react';
import { gapCard, gapIndex } from '../lib/tiers';
import type { SortProgress } from '../lib/types';

/** Project only this slice of a live ranking. Engine indices still include dividers. */
export function liveTiers(state: SortProgress, ids: string[], prefix = state.section?.before ?? []) {
  let start = 0;
  for (const id of prefix) start = gapIndex(state, id) || start;
  const hidden = new Set(state.hidden);
  const counts = new Map<number, number>();
  let tier = start;
  let count = 0;
  const ranks = ids.map(id => {
    const boundary = gapIndex(state, id);
    if (boundary) tier = boundary;
    else if (!state.tiers || !hidden.has(id)) {
      counts.set(tier, (counts.get(tier) ?? 0) + 1);
      count++;
    }
    return count;
  });
  function heading(index: number, active?: string, ref?: Ref<HTMLDivElement>) {
    const label = state.tiers?.[index]?.label;
    if (!label) return null;
    return (
      <div key={`header:${index}`} ref={ref}
        className={`tier-divider${active ? ' list-merge-context-active' : ''}`}>
        <strong>{label}</strong> <small>({counts.get(index) ?? 0})</small>
        {active && <span className="list-merge-context-tag">{active}</span>}
      </div>
    );
  }
  return {
    count, ranks,
    first: counts.has(start) && (state.tierGaps || state.tiers?.length === 1) ? heading(start) : null,
    divider(id: string, active?: string, ref?: Ref<HTMLDivElement>) {
      const index = gapIndex(state, id);
      if (index && !counts.has(index) && !ref) return boundaryRow(state, id, active);
      return index ? heading(index, active, ref) : null;
    },
  };
}

export function boundaryRow(state: SortProgress, id: string, tag?: string) {
  const gap = gapCard(state, id);
  return gap ? (
    <div key={id} className={`tier-divider${tag ? ' list-merge-context-active' : ''}`}>
      <strong>{gap.label}</strong>
      {tag && <span className="list-merge-context-tag">{tag}</span>}
    </div>
  ) : null;
}
