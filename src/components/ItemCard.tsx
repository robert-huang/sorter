import { useContext, useState } from 'react';
import type { Item } from '../lib/types';
import { InfoIcon, TrashIcon } from './icons';
import { canOpenItemDetail, ItemDetailContext } from './itemDetailContext';

export const REMOVE_ITEM_TOOLTIP =
  'Left-click: preserve rank and hide\n\nRight-click: remove from ranking';

interface Props {
  item: Item;
  onPick?: () => void;
  onRemove?: (unranked?: boolean) => void;
  /** When true, clicking does nothing (e.g. while in done state showing previews). */
  disabled?: boolean;
}

export function ItemCard({ item, onPick, onRemove, disabled }: Props) {
  const [imgFailed, setImgFailed] = useState(false);
  // App-provided opener for the detail panel (media -> AnilistDetailModal,
  // staff -> StaffDetailModal). Only AniList media + staff items have a
  // panel to show (see canOpenItemDetail), so mirror ItemThumb's gate and
  // skip the button entirely for other source kinds (and in tests / hosts
  // that don't wrap the tree with the provider, where opener is null).
  const opener = useContext(ItemDetailContext);
  const canOpenDetail = !!opener && canOpenItemDetail(item);

  function onDetailClick(e: React.MouseEvent): void {
    // Stop the card's onClick (a pick) from also firing.
    e.stopPropagation();
    opener?.(item);
  }

  function onClick(): void {
    if (disabled) return;
    if (onPick) onPick();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (disabled) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    // Only handle activation when the card itself is focused. Without
    // this guard, Enter pressed on the inner remove-button or external
    // link would double-fire: once for the child's native action, again
    // here as the keydown bubbles up to the card.
    if (e.target !== e.currentTarget) return;
    e.preventDefault(); // Space scrolls the page by default; suppress.
    if (onPick) onPick();
  }

  function onRemoveClick(e: React.MouseEvent): void {
    e.stopPropagation();
    if (onRemove) onRemove();
  }

  function onRemoveContextMenu(e: React.MouseEvent): void {
    e.preventDefault();
    e.stopPropagation();
    onRemove?.(true);
  }

  const showImage = item.imageUrl && !imgFailed;
  const divider = 'divider' in item && item.divider === true;

  return (
    <div
      className={`item-card${disabled ? ' disabled' : ''}${
        showImage ? '' : ' text-only'
      }`}
      onClick={onClick}
      onKeyDown={onKeyDown}
      role="button"
      // Disabled cards stay focusable for screen readers but skip
      // activation. tabIndex=-1 would hide them from tab order; we
      // prefer aria-disabled so the read order still flows naturally.
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      aria-label={`Pick ${item.label}`}
      title={item.label}
    >
      {item.url && !disabled && (
        <a
          className="item-card-link-target"
          href={item.url}
          rel="noopener noreferrer"
          tabIndex={-1}
          aria-label={`Open ${item.label} link`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
              e.stopPropagation();
              return;
            }
            // Plain left-click still picks the card through its parent.
            e.preventDefault();
          }}
        />
      )}
      {onRemove && !divider && (
        <button
          className="remove-btn"
          onClick={onRemoveClick}
          onContextMenu={onRemoveContextMenu}
          aria-label={`Remove ${item.label}`}
          data-tooltip-help title="" data-tooltip={REMOVE_ITEM_TOOLTIP}
        >
          <TrashIcon size={14} />
        </button>
      )}
      {showImage && (
        <div className="image-wrap">
          <img
            src={item.imageUrl}
            alt={item.label}
            onError={() => setImgFailed(true)}
            draggable={false}
          />
        </div>
      )}
      <div className="label">
        {divider ? <div>{item.label}<small className="divider-choice">Pick this divider to put the title below it. Pick the title to put it above.</small></div> : item.label}
      </div>
      {item.url && (
        <a
          className="link-icon"
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={item.url}
        >
          🔗
        </a>
      )}
      {canOpenDetail && (
        <button
          type="button"
          className="detail-btn"
          onClick={onDetailClick}
          aria-label={`Details for ${item.label}`}
          title="View details"
        >
          <InfoIcon size={14} />
        </button>
      )}
    </div>
  );
}
