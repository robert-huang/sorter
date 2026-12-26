import { useState, type ReactNode } from 'react';
import { convertMarkers, dividerMove, type Tier } from '../lib/tiers';
import { Modal } from './Modal';
import { reorderKeepingControlPosition } from './reorderScrollH';

export type TierEdit = (tiers: Tier[] | undefined, ids: string[]) => void;

export function tierRows(
  rows: ReactNode[],
  tiers?: Tier[],
  move?: (next: Tier[]) => void,
  view: 'list' | 'results' = 'list',
) {
  if (!tiers) return rows;
  const output: ReactNode[] = [];
  const Tag = view === 'list' ? 'div' : 'li';
  let offset = 0;
  tiers.forEach((tier, i) => {
    output.push(
      <Tag className="tier-divider" key={`tier:${tier.id}`}>
        <strong>{tier.label}</strong>{' '}
        <small>({tier.count})</small>
        {move && i > 0 && (
          <span className="tier-arrows">
            {([-1, 1] as const).map((dir) => (
              <button
                key={dir}
                className="icon-btn"
                title={`Move ${tier.label} divider ${dir < 0 ? 'up' : 'down'}`}
                disabled={!tiers[dir < 0 ? i - 1 : i]?.count}
                onClick={(event) => {
                  const button = event.currentTarget;
                  const divider = button.closest<HTMLElement>('.tier-divider')!;
                  const row = dir < 0 ? divider.previousElementSibling : divider.nextElementSibling;
                  let parent = button.parentElement;
                  while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY))
                    parent = parent.parentElement;
                  const scrollContainer = parent ?? undefined;
                  reorderKeepingControlPosition(button, () => move(dividerMove(tiers, i, dir)), {
                    scrollContainer,
                    animationPairs: [
                      { beforeElement: divider },
                      ...(row instanceof HTMLElement ? [{ beforeElement: row }] : []),
                    ],
                  });
                }}
              >
                {dir < 0 ? '↑' : '↓'}
              </button>
            ))}
          </span>
        )}
      </Tag>,
      ...rows.slice(offset, offset + tier.count),
    );
    offset += tier.count;
  });
  return output;
}

type Props = {
  tiers?: Tier[];
  ids: string[];
  items: Record<string, { label: string }>;
  onEdit?: TierEdit;
};

export function TierEditor(props: Props) {
  const [open, setOpen] = useState(false);
  if (!props.onEdit) return null;
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>
        Manage tiers
      </button>
      {open && <Setup {...props} close={() => setOpen(false)} />}
    </>
  );
}

function TierBoundary({ ids, items, rank }: Pick<Props, 'ids' | 'items'> & { rank: number }) {
  if (!Number.isInteger(rank) || rank < 1 || rank > ids.length + 1) return null;
  const describe = (position: number) => {
    const id = ids[position - 1];
    return id == null ? (position === 0 ? 'Start' : 'End') : `#${position} ${items[id]?.label ?? id}`;
  };
  const above = describe(rank - 1);
  const below = describe(rank);
  return (
    <div className="tier-boundary">
      <span data-tooltip-focus data-tooltip={above}>{above}</span>
      <span data-tooltip-focus data-tooltip={below}>{below}</span>
    </div>
  );
}

function Setup({ tiers, ids, items, onEdit, close }: Props & { close: () => void }) {
  const [draft, setDraft] = useState(tiers ?? []);
  const [label, setLabel] = useState('');
  const [rankText, setRankText] = useState(String(ids.length + 1));
  const rank = draft.length ? Number(rankText) : 1;
  const [markers, setMarkers] = useState(new Map<string, string>());
  const [prefix, setPrefix] = useState('');
  const converting = markers.size > 0;
  const valid =
    (!converting || markers.has(ids[0]!) || !!prefix.trim()) &&
    [...markers.values(), ...draft.map((t) => t.label)].every((s) => s.trim());
  let index = 0;
  const preview =
    converting && valid ? convertMarkers(ids, markers, prefix.trim(), () => String(index++)) : null;
  const labels = (preview?.tiers ?? draft).map((t) => t.label.trim());
  const duplicate = new Set(labels).size !== labels.length;
  const split = () => {
    let offset = 0;
    const next = draft.slice();
    const added = { id: crypto.randomUUID(), label: label.trim(), count: ids.length };
    if (!next.length) next.push(added);
    else
      for (const [i, t] of next.entries()) {
        const left = rank - 1 - offset;
        if (left <= t.count) {
          next.splice(i, 1, { ...t, count: left }, { ...added, count: t.count - left });
          break;
        }
        offset += t.count;
      }
    setDraft(next);
    setLabel('');
    setRankText(String(ids.length + 1));
  };
  let start = 1;
  return (
    <Modal label="Manage tiers" className="tier-editor" onClose={close}>
      <h3>Manage tiers</h3>
      {(preview?.tiers ?? draft).map((t, i) => {
        const first = start;
        start += t.count;
        return (
          <div className="tier-form tier-edit-row" key={t.id}>
            {converting ? (
              <strong>{t.label}</strong>
            ) : (
              <input
                aria-label={`Tier ${i + 1}`}
                value={t.label}
                onChange={(e) =>
                  setDraft(draft.map((x) => (x === t ? { ...x, label: e.target.value } : x)))
                }
              />
            )}
            <small>{t.count ? `#${first}–${start - 1}` : 'Empty'}</small>
            {!converting && (
              <button
                className="btn"
                onClick={() => {
                  const next = draft.filter((x) => x !== t);
                  const j = Math.max(0, i - 1);
                  if (next[j]) next[j] = { ...next[j]!, count: next[j]!.count + t.count };
                  setDraft(next);
                }}
              >
                {draft.length === 1 ? 'Remove tiers' : i ? 'Merge up' : 'Merge down'}
              </button>
            )}
            <TierBoundary ids={preview?.rankedIds ?? ids} items={items} rank={first} />
          </div>
        );
      })}
      {!converting && (
        <>
          <div className="tier-form tier-add-row">
            <input
              placeholder={draft.length ? 'New tier' : 'First tier'}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <label title="Starts at rank">
              Rank
              <input
                type="number"
                aria-label="Starts at rank"
                min={1}
                max={ids.length + 1}
                disabled={!draft.length}
                value={draft.length ? rankText : 1}
                onChange={(e) => setRankText(e.target.value)}
              />
            </label>
            <button
              className="btn"
              disabled={
                !label.trim() || !Number.isInteger(rank) || rank < 1 || rank > ids.length + 1
              }
              onClick={split}
            >
              Add tier
            </button>
            {!!draft.length && <TierBoundary ids={ids} items={items} rank={rank} />}
          </div>
        </>
      )}
      {!draft.length && (
        <details>
          <summary>Convert selected rows to dividers</summary>
          <p>Only checked rows will be removed from this ranking.</p>
          <input
            placeholder="Tier before first divider"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
          />
          <div style={{ maxHeight: '32vh', overflow: 'auto' }}>
            {ids.map((id, i) => (
              <div key={id}>
                <label>
                  <input
                    type="checkbox"
                    checked={markers.has(id)}
                    onChange={(e) => {
                      const next = new Map(markers);
                      if (e.target.checked)
                        next.set(id, items[id]!.label.replace(/^-+|-+$/g, '').trim());
                      else next.delete(id);
                      setMarkers(next);
                    }}
                  />{' '}
                  #{i + 1} {items[id]?.label}
                </label>
                {markers.has(id) && (
                  <input
                    value={markers.get(id)}
                    onChange={(e) => setMarkers(new Map(markers).set(id, e.target.value))}
                  />
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      {duplicate && <p role="alert">Use a distinct name for each tier.</p>}
      <div className="tier-form">
        <button className="btn" onClick={close}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={!valid || duplicate || !!label.trim() || preview?.rankedIds.length === 0}
          onClick={() => {
            const result = converting ? convertMarkers(ids, markers, prefix.trim()) : null;
            onEdit?.(
              result?.tiers ??
                (draft.length ? draft.map((t) => ({ ...t, label: t.label.trim() })) : undefined),
              result?.rankedIds ?? ids,
            );
            close();
          }}
        >
          Apply
        </button>
      </div>
    </Modal>
  );
}
