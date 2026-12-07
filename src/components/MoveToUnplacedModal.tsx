import { useMemo, useState } from 'react';
import type { Item, ItemId } from '../lib/types';
import { ItemThumb } from './ItemThumb';
import { Modal } from './Modal';

interface Props {
  ranking: readonly Item[];
  /** Hidden items, listed after the ranking; they can become candidates too. */
  hidden?: readonly Item[];
  onCancel: () => void;
  onMove: (ids: ItemId[]) => void;
}

type Row = { item: Item; rank: number | null };

/** Pick ranked or hidden items to move into the Candidates section. */
export function MoveToUnplacedModal({ ranking, hidden = [], onCancel, onMove }: Props) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<ItemId>>(new Set());
  const [anchorId, setAnchorId] = useState<ItemId | null>(null);
  const needle = query.trim().toLowerCase();
  const rankedRows = useMemo<Row[]>(
    () =>
      ranking
        .map((item, i) => ({ item, rank: i + 1 }))
        .filter(({ item }) => !needle || item.label.toLowerCase().includes(needle)),
    [ranking, needle],
  );
  const hiddenRows = useMemo<Row[]>(
    () =>
      hidden
        .map((item) => ({ item, rank: null }))
        .filter(({ item }) => !needle || item.label.toLowerCase().includes(needle)),
    [hidden, needle],
  );
  const rows = useMemo(() => [...rankedRows, ...hiddenRows], [rankedRows, hiddenRows]);

  // Shift extends from the last clicked row over the rows the filter shows,
  // setting them all to the clicked row's new state.
  const toggle = (id: ItemId, shift: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev);
      const select = !prev.has(id);
      const anchor = shift && anchorId ? rows.findIndex((r) => r.item.id === anchorId) : -1;
      const target = rows.findIndex((r) => r.item.id === id);
      const range =
        anchor >= 0 && target >= 0
          ? rows.slice(Math.min(anchor, target), Math.max(anchor, target) + 1)
          : rows.filter((r) => r.item.id === id);
      for (const { item } of range) {
        if (select) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
    setAnchorId(id);
  };

  // Ranking order, then hidden order, so the moved items keep their relative order.
  const move = (): void =>
    onMove([...ranking, ...hidden].filter((it) => selected.has(it.id)).map((it) => it.id));

  const renderRow = ({ item, rank }: Row) => {
    const isSelected = selected.has(item.id);
    return (
      <li
        key={item.id}
        role="button"
        tabIndex={0}
        className={`section-resort-row${isSelected ? ' selected' : ''}`}
        aria-pressed={isSelected}
        onMouseDown={(e) => {
          if (e.shiftKey) e.preventDefault();
        }}
        onClick={(e) => toggle(item.id, e.shiftKey)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          toggle(item.id, e.shiftKey);
        }}
      >
        <span className="section-resort-rank-num">{rank ?? '—'}</span>
        <ItemThumb item={item} className="section-resort-thumb" />
        <span className="section-resort-label">{item.label}</span>
      </li>
    );
  };

  return (
    <Modal label="Move items to candidate list" onClose={onCancel} className="modal-section-resort">
      <h3>Move items to candidate list</h3>
      <p className="section-resort-hint">
        Takes the selected items out of the ranking or Hidden items. They stay with the sort
        as candidates until you place them again. Shift-click to select a range.
      </p>
      <input
        type="search"
        className="slot-search move-unplaced-search"
        placeholder="Filter by name"
        aria-label="Filter by name"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoFocus
      />
      <div className="section-resort-list move-unplaced-list">
        <ol aria-label="Ranking">{rankedRows.map(renderRow)}</ol>
        {hiddenRows.length > 0 && (
          <>
            <div className="list-section-label move-unplaced-group">Hidden items</div>
            <ol aria-label="Hidden items">{hiddenRows.map(renderRow)}</ol>
          </>
        )}
      </div>
      <div className="modal-actions section-resort-footer">
        <span className="section-resort-summary" aria-live="polite">
          {selected.size} selected
        </span>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={selected.size === 0}
          onClick={move}
        >
          Move {selected.size > 0 ? `${selected.size} ` : ''}to candidate list
        </button>
      </div>
    </Modal>
  );
}
