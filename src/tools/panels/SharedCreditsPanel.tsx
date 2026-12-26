import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ToolPanelProps } from '../toolTypes';
import { useStaleStaffIds } from '../useStaleCastMediaIds';
import { ToolRunButton } from '../ToolRunButton';
import { ToolUsernameField } from '../ToolUsernameField';
import { useUsernameListRefresh } from '../useUsernameListRefresh';
import { useToolsDisplayLabelRevision } from '../useToolsDisplayLabelRevision';
import {
  rebuildSharedCreditsResult,
  type SharedCreditsRebuildSource,
} from '../toolsDisplayRelabel';
import {
  buildSharedCreditsResult,
  parseStaffInputs,
  type SharedCreditsForm,
  type SharedCreditsResult,
} from './sharedCreditsLogic';
import {
  resolveStaffIds,
  resolveStaffQuery,
  runSharedCreditsCompare,
  staffInputQueryKey,
  type SharedCreditsRunProgress,
} from './sharedCreditsApi';
import {
  ToolQueryStagingList,
  mergeStagedQueries,
  textWithUnstagedQueries,
  normalizeStagedQueries,
  pendingQueries,
  useQueryRowStates,
} from '../ToolQueryStaging';
import {
  handleToolCommentShortcut,
  TOOL_COMMENT_HINT,
  toolCommentsOnly,
  withToolComments,
} from '../toolLineComments';
import { SharedCreditsResultsTable } from './sharedCreditsTable';
import { StaleStaffIdsContext, ToolShowButton, ToolStaffButton } from '../toolEntityLinks';
import { ToolSegmentedFilter } from '../ToolSegmentedFilter';
import { useCurrentAnilistFavourites } from '../useCurrentAnilistFavourites';

const DEFAULT_FORM: SharedCreditsForm = {
  staffText: '',
  stagedQueries: [],
  useIds: false,
  roleMode: 'voice',
  minMatches: null,
  mainRoleOnly: false,
  usernameInclude: '',
  usernameExclude: '',
  diffMode: false,
  oldestFirst: false,
};

/**
 * Persist the full Compare form across reloads — textarea contents
 * plus every toggle, role mode, min-shared, and username filter —
 * so reopening the tool restores exactly what the user last had set
 * up. The Clear button in the label row still only wipes the staff
 * textarea (matches the user's mental model of "clear the input
 * box", not "reset all settings").
 *
 * Legacy key {@link LS_LEGACY_QUERY_KEY} held just `staffText`; we
 * read it on first load if the new key is missing so we don't lose
 * the user's previously-saved query when this expands.
 */
const LS_KEY = 'anime-tools-shared-credits-form';
/** @deprecated migrated into {@link LS_KEY} */
const LS_LEGACY_QUERY_KEY = 'anime-tools-shared-credits-query';

type PersistedSharedCreditsForm = SharedCreditsForm;

function normalizeRoleMode(value: unknown): SharedCreditsForm['roleMode'] {
  return value === 'production' || value === 'all' ? value : 'voice';
}

function normalizeMinMatches(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(1, Math.trunc(value));
}

function loadForm(): SharedCreditsForm {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedSharedCreditsForm>;
      const roleMode = normalizeRoleMode(parsed.roleMode);
      return {
        ...DEFAULT_FORM,
        staffText: typeof parsed.staffText === 'string' ? parsed.staffText : '',
        stagedQueries: normalizeStagedQueries(parsed.stagedQueries),
        useIds: typeof parsed.useIds === 'boolean' ? parsed.useIds : DEFAULT_FORM.useIds,
        roleMode,
        minMatches:
          parsed.minMatches === null ? null : normalizeMinMatches(parsed.minMatches),
        mainRoleOnly:
          roleMode === 'voice' && typeof parsed.mainRoleOnly === 'boolean'
            ? parsed.mainRoleOnly
            : DEFAULT_FORM.mainRoleOnly,
        usernameInclude:
          typeof parsed.usernameInclude === 'string' ? parsed.usernameInclude : '',
        usernameExclude:
          typeof parsed.usernameExclude === 'string' ? parsed.usernameExclude : '',
        diffMode:
          typeof parsed.diffMode === 'boolean' ? parsed.diffMode : DEFAULT_FORM.diffMode,
        oldestFirst:
          typeof parsed.oldestFirst === 'boolean'
            ? parsed.oldestFirst
            : DEFAULT_FORM.oldestFirst,
      };
    }
    const legacyStaffText = localStorage.getItem(LS_LEGACY_QUERY_KEY) ?? '';
    return { ...DEFAULT_FORM, staffText: legacyStaffText };
  } catch {
    return { ...DEFAULT_FORM };
  }
}

function saveForm(form: SharedCreditsForm): void {
  try {
    const persisted: PersistedSharedCreditsForm = {
      staffText: form.staffText,
      stagedQueries: form.stagedQueries,
      useIds: form.useIds,
      roleMode: form.roleMode,
      minMatches: form.minMatches,
      mainRoleOnly: form.mainRoleOnly,
      usernameInclude: form.usernameInclude,
      usernameExclude: form.usernameExclude,
      diffMode: form.diffMode,
      oldestFirst: form.oldestFirst,
    };
    localStorage.setItem(LS_KEY, JSON.stringify(persisted));
  } catch {
    /* ignore quota / SecurityError */
  }
}

function progressLabel(progress: SharedCreditsRunProgress | null): string | null {
  if (!progress) {
    return null;
  }
  switch (progress.phase) {
    case 'resolve':
      return 'Resolving staff…';
    case 'names':
      return 'Loading staff names…';
    case 'roles':
      return `Fetching roles for ${progress.staffName} (${progress.staffIndex}/${progress.staffTotal})…`;
    case 'user-list':
      return 'Loading user list for cross-reference…';
    case 'compare':
      return 'Comparing…';
    default:
      return null;
  }
}

export function SharedCreditsPanel({ onOpenMedia, onOpenStaff, dbSyncRevision }: ToolPanelProps) {
  const { refreshing: refreshingList, refreshUsernameList } = useUsernameListRefresh();
  const favourites = useCurrentAnilistFavourites();
  const displayLabelRevision = useToolsDisplayLabelRevision();
  const [form, setForm] = useState<SharedCreditsForm>(() => loadForm());
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<SharedCreditsRunProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SharedCreditsResult | null>(null);
  const comparedStaffIds = useMemo(() => {
    if (result?.kind === 'table') return result.staffIds;
    if (result?.kind === 'diff') return result.blocks.map((block) => block.staffId);
    return [];
  }, [result]);
  const staleStaffIds = useStaleStaffIds(comparedStaffIds, dbSyncRevision);
  const abortRef = useRef<AbortController | null>(null);
  const rebuildSourceRef = useRef<SharedCreditsRebuildSource | null>(null);
  // Monotonic generation guard: every new Compare and every relabel start
  // bumps the counter so an older async rebuild can't clobber a newer result.
  const rebuildGenerationRef = useRef(0);

  useEffect(() => {
    const source = rebuildSourceRef.current;
    if (!source) {
      return;
    }
    rebuildGenerationRef.current += 1;
    const gen = rebuildGenerationRef.current;
    void rebuildSharedCreditsResult(source)
      .then((rebuilt) => {
        if (rebuildGenerationRef.current === gen) {
          setResult(rebuilt);
        }
      })
      .catch((e) => {
        if (rebuildGenerationRef.current === gen) {
          setError(e instanceof Error ? e.message : 'Failed to relabel results.');
        }
      });
  }, [displayLabelRevision]);

  const patchForm = useCallback((patch: Partial<SharedCreditsForm>) => {
    setError(null);
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  useEffect(() => {
    saveForm(form);
  }, [form]);

  const onClearStaffText = useCallback(() => {
    patchForm({ staffText: '' });
  }, [patchForm]);

  const pending = pendingQueries(
    form.stagedQueries,
    parseStaffInputs(form.staffText, form.useIds),
  );
  const compareQueries = [...form.stagedQueries, ...pending];
  const keyFor = useCallback(
    (query: string) => staffInputQueryKey(query, form.useIds),
    [form.useIds],
  );
  const { stateFor, setRowState } = useQueryRowStates(compareQueries.map(keyFor));

  const onAddToStaged = useCallback(() => {
    setForm((prev) => ({
      ...prev,
      stagedQueries: mergeStagedQueries(
        prev.stagedQueries,
        parseStaffInputs(prev.staffText, prev.useIds),
      ),
      staffText: toolCommentsOnly(prev.staffText),
    }));
  }, []);

  const onClearStaged = useCallback(() => {
    setForm((prev) => ({
      ...prev,
      stagedQueries: [],
      staffText: withToolComments(
        textWithUnstagedQueries(
          prev.stagedQueries,
          parseStaffInputs(prev.staffText, prev.useIds),
        ),
        prev.staffText,
      ),
    }));
  }, []);

  const onRemoveStaged = useCallback((query: string) => {
    setForm((prev) => ({
      ...prev,
      stagedQueries: prev.stagedQueries.filter((existing) => existing !== query),
    }));
  }, []);

  const onRefreshQuery = useCallback(
    (query: string) => {
      const key = keyFor(query);
      setRowState(key, { kind: 'loading' });
      void resolveStaffQuery(query, form.useIds, undefined, { forceRefresh: true })
        .then((match) => setRowState(key, { kind: 'resolved', match }))
        .catch((e: unknown) =>
          setRowState(key, {
            kind: 'error',
            message: e instanceof Error ? e.message : 'Search failed.',
          }),
        );
    },
    [form.useIds, keyFor, setRowState],
  );

  const onCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setProgress(null);
  }, []);

  const onCompare = useCallback(async (forceRefresh = false) => {
    const inputs = compareQueries;
    if (inputs.length === 0) {
      setError('Enter at least one staff name or id.');
      setResult(null);
      return;
    }
    onAddToStaged();
    if (form.usernameInclude.trim() && form.usernameExclude.trim()) {
      setError('Use either include or exclude username, not both.');
      setResult(null);
      return;
    }
    if (form.diffMode && inputs.length < 2) {
      setError('Diff mode needs at least two staff.');
      setResult(null);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    rebuildGenerationRef.current += 1;

    setRunning(true);
    setError(null);
    setResult(null);
    rebuildSourceRef.current = null;
    setProgress({ phase: 'resolve' });

    try {
      const staffIds = await resolveStaffIds(inputs, form.useIds, controller.signal, {
        forceRefresh,
        onResolved: (query, match) => setRowState(keyFor(query), { kind: 'resolved', match }),
      });
      const { staffNameFields, lists, userMediaIds, usernameMode } =
        await runSharedCreditsCompare({
          staffIds,
          roleMode: form.roleMode,
          usernameInclude: form.usernameInclude,
          usernameExclude: form.usernameExclude,
          signal: controller.signal,
          onProgress: setProgress,
          fetchOptions: forceRefresh ? { forceRefresh: true } : undefined,
        });

      const source: SharedCreditsRebuildSource = {
        staffIds,
        staffNameFields,
        lists,
        roleMode: form.roleMode,
        form,
        userMediaIds,
        usernameMode,
      };
      rebuildSourceRef.current = source;
      setResult(
        buildSharedCreditsResult(
          staffIds,
          staffNameFields,
          lists,
          form,
          userMediaIds,
          usernameMode,
        ),
      );
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        return;
      }
      setError(e instanceof Error ? e.message : 'Compare failed.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
        setProgress(null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, keyFor, setRowState]);

  const statusText = running ? progressLabel(progress) : null;

  return (
    <StaleStaffIdsContext.Provider value={staleStaffIds}>
    <section className="tool-panel">
      <p className="tool-panel-lead">
        Find anime shared between voice actors or production staff — port of{' '}
        <code>compare_vas.py</code>.
      </p>

      <form
        className="tool-form-card"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!running) {
            void onCompare(false);
          }
        }}
      >
        <div className="tool-field">
          <div className="tool-field-label-row tool-field-label-header">
            <span className="tool-field-label">Staff (one per line)</span>
            <div className="tool-field-label-header-actions">
              <button
                type="button"
                className="btn btn-small"
                disabled={running || form.staffText.length === 0}
                onClick={onClearStaffText}
                title="Clear the textarea"
              >
                Clear
              </button>
              <button
                type="button"
                className="btn btn-small primary"
                disabled={running || pending.length === 0}
                onClick={onAddToStaged}
                title="Move these lines into the staged list below"
              >
                Add to staged
              </button>
              <label className="tool-checkbox tool-checkbox-header">
                <input
                  type="checkbox"
                  checked={form.useIds}
                  disabled={running}
                  onChange={(e) => patchForm({ useIds: e.target.checked })}
                />
                Staff IDs
              </label>
            </div>
          </div>
          <textarea
            className="tool-textarea csv-textarea tool-textarea--compact"
            rows={3}
            value={form.staffText}
            disabled={running}
            onChange={(e) => patchForm({ staffText: e.target.value })}
            onKeyDown={(e) =>
              handleToolCommentShortcut(e, (staffText) => patchForm({ staffText }))
            }
            placeholder={`e.g. Kana Hanazawa\nYuki Kaji\n${TOOL_COMMENT_HINT}`}
            data-tooltip-help data-tooltip={TOOL_COMMENT_HINT}
          />
          <ToolQueryStagingList
            staged={form.stagedQueries}
            pending={pending}
            stateFor={stateFor}
            keyFor={keyFor}
            renderMatch={(match) => (
              <ToolStaffButton
                staffId={match.id}
                name={match.title}
                imageUrl={match.coverImage}
                onOpenStaff={onOpenStaff}
                compact
                favourite={favourites.staffIds.has(match.id)}
              />
            )}
            onRefresh={onRefreshQuery}
            onRemove={onRemoveStaged}
            onClear={onClearStaged}
            disabled={running}
            emptyHint="No staff staged yet. Type names above and click Add to staged."
          />
        </div>

        <div className="tool-shared-credits-role-row">
          <ToolSegmentedFilter
            label="Role type"
            labelId="shared-credits-role-label"
            className="tool-field-inline"
            options={[
              { value: 'voice', label: 'Voice Acting' },
              { value: 'production', label: 'Production' },
              { value: 'all', label: 'All' },
            ]}
            value={form.roleMode}
            disabled={running}
            onChange={(roleMode) =>
              patchForm({
                roleMode,
                mainRoleOnly: roleMode === 'voice' ? form.mainRoleOnly : false,
              })
            }
          />
          <label className="tool-checkbox">
            <input
              type="checkbox"
              checked={form.mainRoleOnly}
              disabled={running || form.roleMode !== 'voice'}
              onChange={(e) => patchForm({ mainRoleOnly: e.target.checked })}
            />
            Main Roles Only
          </label>
          <label className="tool-checkbox">
            <input
              type="checkbox"
              checked={form.diffMode}
              disabled={running}
              onChange={(e) => patchForm({ diffMode: e.target.checked })}
            />
            Differences Only
          </label>
          <label className="tool-checkbox">
            <input
              type="checkbox"
              checked={form.oldestFirst}
              disabled={running}
              onChange={(e) => patchForm({ oldestFirst: e.target.checked })}
            />
            Oldest First
          </label>
        </div>

        <div className="tool-shared-credits-filters-row">
          <label className="tool-field tool-field-label-row tool-shared-credits-min-shared">
            <span className="tool-field-label">Min Shared</span>
            <input
              className="slot-search tool-shared-credits-min-shared-input"
              type="number"
              // min=0 (not 1) so the spinner / wheel can step down past 1
              // into 0 — which we treat as "clear the filter back to all".
              min={0}
              step={1}
              disabled={running || form.diffMode}
              value={form.minMatches ?? ''}
              placeholder="all"
              onChange={(e) => {
                const raw = e.target.value.trim();
                if (raw === '') {
                  patchForm({ minMatches: null });
                  return;
                }
                const parsed = Number.parseInt(raw, 10);
                // Stepping/typing down to 0 (or below) clears the filter
                // — matches the "all" placeholder shown when null.
                patchForm({
                  minMatches:
                    !Number.isFinite(parsed) || parsed <= 0 ? null : parsed,
                });
              }}
            />
          </label>
          <ToolUsernameField
            label="List Only"
            value={form.usernameInclude}
            disabled={running}
            refreshing={refreshingList}
            inputName="anilist-username-include"
            onChange={(usernameInclude) => patchForm({ usernameInclude })}
            onRefresh={() => refreshUsernameList(form.usernameInclude, running)}
          />
          <ToolUsernameField
            label="Exclude List"
            value={form.usernameExclude}
            disabled={running}
            refreshing={refreshingList}
            inputName="anilist-username-exclude"
            onChange={(usernameExclude) => patchForm({ usernameExclude })}
            onRefresh={() => refreshUsernameList(form.usernameExclude, running)}
          />
        </div>

        <div className="tool-actions">
          <ToolRunButton
            label="Compare"
            running={running}
            onRun={(forceRefresh) => void onCompare(forceRefresh)}
          />
          {running && (
            <button type="button" className="btn" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>

        {statusText && <p className="tool-status">{statusText}</p>}
        {error && <p className="tool-error">{error}</p>}
      </form>

      {result?.kind === 'empty' && <p className="tool-empty">{result.message}</p>}

      {result?.kind === 'diff' && (
        <div className="tool-results">
          {result.blocks.map((block) => (
            <div key={block.staffId} className="tool-diff-block">
              <h3 className="tool-diff-title">
                <ToolStaffButton
                  staffId={block.staffId}
                  name={block.staffName}
                  imageUrl={block.staffImage ?? null}
                  onOpenStaff={onOpenStaff}
                  compact
                  favourite={favourites.staffIds.has(block.staffId)}
                />
              </h3>
              <ul className="tool-diff-list">
                {block.shows.map((show) => (
                  <li key={show.mediaId}>
                    <ToolShowButton
                      mediaId={show.mediaId}
                      title={show.title}
                      coverImage={show.coverImage}
                      onOpenMedia={onOpenMedia}
                      compact
                      favourite={favourites.mediaIds.has(show.mediaId)}
                    />
                    {show.rolesLabel && (
                      <span className="tool-diff-roles"> — {show.rolesLabel}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {result?.kind === 'table' && (
        <div className="tool-chart-fullbleed">
          <SharedCreditsResultsTable
            staffIds={result.staffIds}
            staffNames={result.staffNames}
            staffImages={result.staffImages}
            rows={result.rows}
            favourites={favourites}
            onOpenMedia={onOpenMedia}
            onOpenStaff={onOpenStaff}
          />
        </div>
      )}
    </section>
    </StaleStaffIdsContext.Provider>
  );
}
