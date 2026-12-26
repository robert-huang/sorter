import { TooltipButton } from '../../components/TooltipButton';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ANILIST_ACCOUNTS_CHANGED,
  findAnilistAccountByName,
} from '../../lib/importers/anilist/anilistAuth';
import { withLastAnilistUsername } from '../../lib/importers/anilist/lastUsername';
import type { ToolPanelProps } from '../toolTypes';
import { ToolClearableInput } from '../ToolClearableInput';
import { ToolClearableTextarea } from '../ToolClearableTextarea';
import { ToolRunButton } from '../ToolRunButton';
import { ToolShowButton } from '../toolEntityLinks';
import { updateListEntry, massUpdateListEntryNotes } from './updateListEntryApi';
import {
  MEDIA_LIST_STATUSES,
  wantsNotesUpdate,
  type ListEntryChange,
  type UpdateListEntryForm,
} from './updateListEntryLogic';

const LS_KEY = 'anime-tools-update-list-entry-form';

const FIELD_IDS = {
  username: 'update-list-entry-username',
  mediaId: 'update-list-entry-media-id',
  status: 'update-list-entry-status',
  progress: 'update-list-entry-progress',
  progressVolumes: 'update-list-entry-progress-volumes',
  score: 'update-list-entry-score',
  notesFind: 'update-list-entry-notes-find',
  notesReplace: 'update-list-entry-notes-replace',
} as const;

const DEFAULT_FORM: UpdateListEntryForm = {
  username: '',
  mediaId: '',
  status: '',
  progress: '',
  progressVolumes: '',
  score: '',
  notesFind: '',
  notesReplace: '',
};

type PersistedForm = Pick<UpdateListEntryForm, 'username'>;

function loadForm(): UpdateListEntryForm {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedForm>;
      return {
        ...DEFAULT_FORM,
        username: withLastAnilistUsername(parsed.username ?? ''),
      };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_FORM, username: withLastAnilistUsername('') };
}

function saveUsername(username: string): void {
  try {
    const persisted: PersistedForm = { username };
    localStorage.setItem(LS_KEY, JSON.stringify(persisted));
  } catch {
    /* ignore */
  }
}

function authHintForUsername(username: string): string | null {
  const handle = username.trim();
  if (!handle) {
    return null;
  }
  const account = findAnilistAccountByName(handle);
  if (!account) {
    return 'Not signed in — gear → Databases → Sign in to AniList.';
  }
  if (account.status !== 'ok') {
    return `Sign-in expired for @${account.userName} — sign in again.`;
  }
  return `Signed in as @${account.userName}.`;
}

/** Entries changed by the last run. Held in component state only, so a reload clears it. */
function UpdatedEntriesList({
  changes,
  onOpenMedia,
}: {
  changes: readonly ListEntryChange[];
  onOpenMedia: ToolPanelProps['onOpenMedia'];
}) {
  if (changes.length === 0) {
    return null;
  }
  return (
    <details className="tool-update-list-entry-changes" open>
      <summary>
        {changes.length === 1 ? '1 entry updated' : `${changes.length} entries updated`}
      </summary>
      <ul>
        {changes.map((entry) => (
          <li key={entry.mediaId}>
            <ToolShowButton
              mediaId={entry.mediaId}
              title={entry.title ?? `Media ${entry.mediaId}`}
              mediaType={entry.mediaType ?? undefined}
              onOpenMedia={onOpenMedia}
              compact
              hideAvatar
              className="tool-update-list-entry-change-title"
            />{' '}
            <span className="tool-update-list-entry-change-id">#{entry.mediaId}</span>
            {entry.changes.map((line) => (
              <div key={line} className="tool-update-list-entry-change-line">
                {line}
              </div>
            ))}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function UpdateListEntryPanel({ onOpenMedia }: ToolPanelProps) {
  const [form, setForm] = useState<UpdateListEntryForm>(() => loadForm());
  const [running, setRunning] = useState(false);
  const [massConfirmPending, setMassConfirmPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [changes, setChanges] = useState<ListEntryChange[]>([]);
  const [authRevision, setAuthRevision] = useState(0);

  useEffect(() => {
    saveUsername(form.username);
  }, [form.username]);

  useEffect(() => {
    const onAccountsChanged = (): void => {
      setAuthRevision((n) => n + 1);
    };
    window.addEventListener(ANILIST_ACCOUNTS_CHANGED, onAccountsChanged);
    return () => {
      window.removeEventListener(ANILIST_ACCOUNTS_CHANGED, onAccountsChanged);
    };
  }, []);

  const authHint = useMemo(
    () => authHintForUsername(form.username),
    [form.username, authRevision],
  );

  const patchForm = useCallback((patch: Partial<UpdateListEntryForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  const massNotesReady = useMemo(
    () => wantsNotesUpdate({ find: form.notesFind, replace: form.notesReplace }),
    [form.notesFind, form.notesReplace],
  );

  const onSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setRunning(true);
      setError(null);
      setSuccess(null);
      setChanges([]);
      setMassConfirmPending(false);
      try {
        const result = await updateListEntry(form);
        setSuccess(result.message);
        setChanges(result.changes);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Update failed.');
      } finally {
        setRunning(false);
      }
    },
    [form],
  );

  const onMassUpdateNotes = useCallback(async () => {
    if (running || !massNotesReady) {
      return;
    }
    if (!massConfirmPending) {
      setMassConfirmPending(true);
      return;
    }
    setMassConfirmPending(false);
    setRunning(true);
    setError(null);
    setSuccess(null);
    setChanges([]);
    try {
      const result = await massUpdateListEntryNotes(form, undefined, (change) => {
        setChanges((prev) => [...prev, change]);
      });
      setSuccess(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mass update failed.');
    } finally {
      setRunning(false);
    }
  }, [form, massConfirmPending, massNotesReady, running]);

  return (
    <section className="tool-panel">
      <p className="tool-panel-lead">
        Patch one AniList list entry via <code>SaveMediaListEntry</code>. Only filled
        fields are sent (blank fields are ignored).
      </p>
      <p className="tool-panel-lead tool-panel-lead-secondary">
        Notes support find-and-replace (
        <code>*</code> replaces the entire note). Use Enter for new lines —{' '}
        <code>\n</code> is not interpreted as a line break.
      </p>
      <p className="tool-panel-lead tool-panel-lead-secondary">
        Use <strong>Mass Update Notes</strong> to run mass_tagger.py-style find/replace rules
        across your whole anime and manga list (double-click to confirm).
      </p>

      <form className="tool-form-card tool-update-list-entry-form" autoComplete="off" onSubmit={onSubmit}>
        <div className="tool-update-list-entry-grid">
          <label className="tool-update-list-entry-label" htmlFor={FIELD_IDS.username}>
            Username
          </label>
          <div className="tool-update-list-entry-control">
            <input
              id={FIELD_IDS.username}
              className="slot-search tool-update-list-entry-username-input"
              type="text"
              name="anilist-username"
              disabled={running}
              placeholder="AL Username"
              value={form.username}
              onChange={(e) => patchForm({ username: e.target.value })}
              spellCheck={false}
              autoComplete="one-time-code"
              data-1p-ignore
              data-lpignore="true"
            />
            {authHint && <span className="tool-field-hint tool-field-hint-inline">{authHint}</span>}
          </div>

          <label className="tool-update-list-entry-label" htmlFor={FIELD_IDS.mediaId}>
            Media ID
          </label>
          <div className="tool-update-list-entry-control">
            <ToolClearableInput
              id={FIELD_IDS.mediaId}
              className="tool-update-list-entry-media-id"
              type="number"
              min={1}
              step={1}
              disabled={running}
              placeholder="AniList Media ID"
              value={form.mediaId}
              onChange={(mediaId) => patchForm({ mediaId })}
            />
          </div>

          <label className="tool-update-list-entry-label" htmlFor={FIELD_IDS.status}>
            Status
          </label>
          <div className="tool-update-list-entry-control">
            <select
              id={FIELD_IDS.status}
              className="slot-search select-chevron tool-update-list-entry-status"
              disabled={running}
              value={form.status}
              onChange={(e) => patchForm({ status: e.target.value })}
            >
              <option value="">(unchanged)</option>
              {MEDIA_LIST_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>

          <label className="tool-update-list-entry-label" htmlFor={FIELD_IDS.progress}>
            Progress
          </label>
          <div className="tool-update-list-entry-control">
            <ToolClearableInput
              id={FIELD_IDS.progress}
              className="tool-update-list-entry-number"
              type="number"
              min={0}
              step={1}
              disabled={running}
              placeholder="Episodes / Chapters"
              value={form.progress}
              onChange={(progress) => patchForm({ progress })}
            />

            <label
              className="tool-update-list-entry-label"
              htmlFor={FIELD_IDS.progressVolumes}
            >
              Progress Volumes
            </label>
            <ToolClearableInput
              id={FIELD_IDS.progressVolumes}
              className="tool-update-list-entry-number"
              type="number"
              min={0}
              step={1}
              disabled={running}
              placeholder="Manga Volumes"
              value={form.progressVolumes}
              onChange={(progressVolumes) => patchForm({ progressVolumes })}
            />
          </div>

          <label className="tool-update-list-entry-label" htmlFor={FIELD_IDS.score}>
            Score
          </label>
          <div className="tool-update-list-entry-control">
            <ToolClearableInput
              id={FIELD_IDS.score}
              className="tool-update-list-entry-number"
              type="number"
              min={0}
              max={100}
              step={1}
              disabled={running}
              placeholder=""
              value={form.score}
              onChange={(score) => patchForm({ score })}
            />
          </div>

          <label className="tool-update-list-entry-label" htmlFor={FIELD_IDS.notesFind}>
            Notes Find
          </label>
          <div className="tool-update-list-entry-control">
            <ToolClearableTextarea
              id={FIELD_IDS.notesFind}
              className="tool-update-list-entry-notes-input"
              disabled={running}
              placeholder="Find (* = full replace)"
              value={form.notesFind}
              onChange={(notesFind) => patchForm({ notesFind })}
            />

            <label
              className="tool-update-list-entry-label"
              htmlFor={FIELD_IDS.notesReplace}
            >
              Notes Replace
            </label>
            <ToolClearableTextarea
              id={FIELD_IDS.notesReplace}
              className="tool-update-list-entry-notes-input"
              disabled={running}
              placeholder="Replace with (multi-line OK)"
              value={form.notesReplace}
              onChange={(notesReplace) => patchForm({ notesReplace })}
            />
          </div>

          <p className="tool-field-hint tool-update-list-entry-hint-row">
            Leave Find empty to set notes directly on all entries with no notes. Find must match to replace (first match only).
          </p>

          <div className="tool-actions tool-update-list-entry-actions">
            <ToolRunButton
              label="Update"
              running={running}
              disabled={running}
              onRun={() => {
                /* mutation tool — no force-refresh */
              }}
              forceRefreshTitle=""
            />
            <TooltipButton
              type="button"
              className={['btn', massConfirmPending ? 'primary' : ''].filter(Boolean).join(' ')}
              disabled={running || !massNotesReady}
              data-tooltip-help data-tooltip={
                massNotesReady
                  ? 'Apply Notes Find/Replace to every list entry (click twice to confirm)'
                  : 'Fill Notes Find or Replace first'
              }
              onClick={() => {
                void onMassUpdateNotes();
              }}
              onMouseLeave={() => {
                setMassConfirmPending(false);
              }}
            >
              {running ? 'Running…' : massConfirmPending ? 'Are you sure?' : 'Mass Update Notes'}
            </TooltipButton>
          </div>
        </div>
      </form>

      {error && <p className="tool-error tool-update-list-entry-result">{error}</p>}
      {success && <p className="tool-field-hint tool-update-list-entry-result">{success}</p>}
      <UpdatedEntriesList changes={changes} onOpenMedia={onOpenMedia} />

    </section>
  );
}
