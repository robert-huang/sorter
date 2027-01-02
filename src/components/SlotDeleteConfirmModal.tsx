import { useState } from 'react';
import { Modal } from './Modal';

interface Props {
  slotName: string;
  /**
   * True when the slot has an established cloud binding. Switches the
   * modal to the two-button variant — "Remove from device" (keeps the
   * cloud copy) vs "Delete everywhere" (moves the cloud copy to trash).
   *
   * When false (most slots), the original single-button confirm is
   * shown, complete with the "Don't ask again" preference for users
   * who want to skip the prompt entirely.
   */
  hasCloudCopy: boolean;
  onConfirm: (target: 'device' | 'everywhere', remember: boolean) => void;
  onCancel: () => void;
}

export function SlotDeleteConfirmModal({
  slotName,
  hasCloudCopy,
  onConfirm,
  onCancel,
}: Props) {
  const [dontAsk, setDontAsk] = useState(false);
  return (
    <Modal label={`Delete slot "${slotName}" confirmation`} onClose={onCancel}>
      <h3>Delete &ldquo;{slotName}&rdquo;?</h3>
      {hasCloudCopy ? (
        <>
          <p style={{ color: 'var(--text-muted)' }}>
            This slot is also backed up to your cloud folder.
          </p>
          <ul style={{ color: 'var(--text-muted)', paddingLeft: '1.25em' }}>
            <li>
              <strong>Remove from device</strong> deletes the slot from this
              browser. The cloud copy stays in your Drive folder &mdash; you can
              Pull it back from the cloud library later.
            </li>
            <li>
              <strong>Delete everywhere</strong> also moves the cloud copy to
              Drive&rsquo;s Trash, where it can be restored for up to 30 days.
            </li>
          </ul>
        </>
      ) : (
        <p style={{ color: 'var(--text-muted)' }}>
          This deletes the slot, including its autosave and undo history. Your
          other slots are unaffected, and any JSON files you downloaded are also
          unaffected.
        </p>
      )}
      <div className="checkbox-row">
        <input
          id="dont-ask-delete-slot"
          type="checkbox"
          checked={dontAsk}
          onChange={(e) => setDontAsk(e.target.checked)}
        />
        <label htmlFor="dont-ask-delete-slot">
          Don&rsquo;t ask again{hasCloudCopy ? ' — remember my choice for cloud-backed slots' : ' for local-only slots'}
        </label>
      </div>
      <div className="modal-actions">
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn danger" onClick={() => onConfirm('device', dontAsk)}>
          {hasCloudCopy ? 'Remove from device' : 'Delete slot'}
        </button>
        {hasCloudCopy && (
          <button className="btn danger" onClick={() => onConfirm('everywhere', dontAsk)}>
            Delete everywhere
          </button>
        )}
      </div>
    </Modal>
  );
}
