import { useState } from 'react';
import type { Item, ItemId } from '../lib/types';
import { CircularArrowGlyph } from './CircularArrowGlyph';
import { ItemThumb } from './ItemThumb';
import { RemoveGlyph } from './RemoveGlyph';

interface Props {
  items: readonly Item[];
  /** Ranks a candidate through the normal insert comparisons. */
  onPlace?: (id: ItemId) => void;
  /** Moves a candidate to Hidden items. */
  onHide?: (id: ItemId) => void;
  className?: string;
}

/** The sort's candidates: kept with it but not ranked. Collapsible; hidden when empty. */
export function CandidatesSection({ items, onPlace, onHide, className = '' }: Props) {
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  return (
    <div className={`candidates-section ${className}`.trim()}>
      <button
        type="button"
        className="list-section-label candidates-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '▾' : '▸'} Candidate items ({items.length})
      </button>
      {open && (
        <p className="candidates-blurb">
          Items kept with this sort but not ranked yet. They aren't compared and
          don't appear in the ranking. In the bump chart they sit unranked in a
          group below the ranked items, so an item moved here drops into that
          group until you <strong>Place</strong> it, which ranks it with insert
          comparisons. <strong>Remove</strong> moves it to Hidden items.
        </p>
      )}
      {open && (
        <div className="queue-sublist">
          <div className="queue-sublist-items">
            {items.map((item) => (
              <div key={item.id} className="queue-item-row">
                <span className="rank">—</span>
                <ItemThumb item={item} className="thumb" placeholderClass="" />
                <span className="label-cell" title={item.label}>
                  {item.label}
                </span>
                <span className="actions">
                  {onPlace && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-text"
                      onClick={() => onPlace(item.id)}
                      title="Rank this item with insert comparisons"
                    >
                      <span className="icon-btn-glyph-slot" aria-hidden="true">
                        <CircularArrowGlyph />
                      </span>
                      <span>Place</span>
                    </button>
                  )}
                  {onHide && (
                    <button
                      type="button"
                      className="icon-btn danger icon-btn-text"
                      onClick={() => onHide(item.id)}
                      title="Move to Hidden items"
                      aria-label={`Remove ${item.label}`}
                    >
                      <span className="icon-btn-glyph-slot" aria-hidden="true">
                        <RemoveGlyph />
                      </span>
                      <span>Remove</span>
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
