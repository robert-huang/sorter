import { Modal } from './Modal';

interface Props {
  /** Slots whose unpushed local changes the pull would overwrite. */
  changedSlotNames: readonly string[];
  /** Number of slots in the pull with no local changes. */
  unchangedCount: number;
  onCancel: () => void;
  onConfirmOverwrite: () => void;
  /** Bulk pull only: pull the slots without local changes and leave the rest. */
  onPullUnchangedOnly?: () => void;
}

/**
 * Surfaced before a slot Pull would replace local edits made since the
 * slot's last push or pull. The source DB pull doesn't use this.
 */
export function CloudPullOverwriteConfirmModal({
  changedSlotNames,
  unchangedCount,
  onCancel,
  onConfirmOverwrite,
  onPullUnchangedOnly,
}: Props) {
  const single = changedSlotNames.length === 1 && unchangedCount === 0;
  return (
    <Modal label="Overwrite local changes confirmation" onClose={onCancel}>
      <h3>
        {single
          ? <>Overwrite local changes to &ldquo;{changedSlotNames[0]}&rdquo;?</>
          : 'Overwrite local changes?'}
      </h3>
      <p style={{ color: 'var(--text-muted)' }}>
        {single
          ? 'This slot has changes that were never pushed. Pulling replaces them with the cloud copy.'
          : 'These slots have changes that were never pushed. Pulling replaces them with their cloud copies:'}
      </p>
      {single ? null : (
        <ul style={{ color: 'var(--text-muted)', paddingLeft: '1.25em' }}>
          {changedSlotNames.map((name, index) => (
            <li key={`${name}-${index}`}>{name}</li>
          ))}
        </ul>
      )}
      <div className="modal-actions">
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        {onPullUnchangedOnly && unchangedCount > 0 ? (
          <button className="btn" onClick={onPullUnchangedOnly}>
            Pull {unchangedCount} unchanged only
          </button>
        ) : null}
        <button className="btn danger" onClick={onConfirmOverwrite}>
          {single ? 'Overwrite' : 'Overwrite and pull all'}
        </button>
      </div>
    </Modal>
  );
}
