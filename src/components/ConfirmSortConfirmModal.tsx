import { useState } from 'react';
import { derivedSlotName } from '../lib/completedSortEditH';
import { Modal } from './Modal';

interface Props {
  itemCount: number;
  slotName: string;
  onConfirm: (target: 'slot' | 'version', remember: boolean) => void;
  onCancel: () => void;
}

export function ConfirmSortConfirmModal({
  itemCount,
  slotName,
  onConfirm,
  onCancel,
}: Props) {
  const newSlotName = derivedSlotName(slotName, 'confirm');
  const [remember, setRemember] = useState(false);

  return (
    <Modal label="Confirm sort confirmation" onClose={onCancel}>
      <h3>Confirm this ranking?</h3>
      <p style={{ color: 'var(--text-muted)' }}>
        The confirmation sort checks {itemCount} ranked item{itemCount === 1 ? '' : 's'} from top to bottom. Items that
        still fit are confirmed with one comparison; misplaced items are
        binary-inserted into the confirmed prefix.
      </p>
      <p style={{ color: 'var(--text-muted)' }}>
        <strong>Create new slot</strong> starts &ldquo;{newSlotName}&rdquo; and
        leaves &ldquo;{slotName}&rdquo; unchanged.
      </p>
      {itemCount > 1 && (
        <p style={{ color: 'var(--text-muted)' }}>
          <strong>New version</strong> keeps the current ranking in this slot&rsquo;s
          history and confirms the whole list in place.
        </p>
      )}
      <label className="checkbox-row">
        <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
        Don&rsquo;t ask again — remember my choice
      </label>
      <div className="modal-actions">
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        {itemCount > 1 && (
          <button className="btn" onClick={() => onConfirm('version', remember)}>
            New version
          </button>
        )}
        <button className="btn primary" onClick={() => onConfirm('slot', remember)}>
          Create new slot
        </button>
      </div>
    </Modal>
  );
}
