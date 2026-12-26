import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ToolPanelProps } from '../toolTypes';
import { useStaleCastMediaIds } from '../useStaleCastMediaIds';
import { ToolRunButton } from '../ToolRunButton';
import { useToolsDisplayLabelRevision } from '../useToolsDisplayLabelRevision';
import {
  rebuildSharedStaffResult,
  type SharedStaffRebuildSource,
} from '../toolsDisplayRelabel';
import {
  finalizeSharedStaffResult,
  parseShowInputs,
  type SharedStaffForm,
  type SharedStaffResult,
  type SharedStaffSection,
} from './sharedStaffLogic';
import {
  runSharedStaffCompare,
  searchAnimeShow,
  type SharedStaffRunProgress,
} from './sharedStaffApi';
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
import { showQueryKey } from '../toolQueryCache';
import {
  anilistUrlForCharacter,
} from '../../lib/importers/anilist/anilistLinks';
import { AnilistMiddleClickLink } from '../../lib/importers/anilist/AnilistMiddleClickLink';
import {
  appendFavouriteStar,
  appendFavouriteStarBeforeRole,
  ToolShowButton,
  ToolStaffButton,
  ToolStudioName,
} from '../toolEntityLinks';
import { DragScroll } from '../../components/DragScroll';
import {
  applyHeaderScrollbarGutter,
  syncTableColumnsByIndex,
} from '../../lib/chartSplitTableSync';
import { useToolsPreferencesRevision } from '../../hooks/useToolsPreferences';
import { getProductionAllRoles } from '../toolsPreferences';
import { useCurrentAnilistFavourites } from '../useCurrentAnilistFavourites';
import type { FavouriteEntityIds } from '../../lib/importers/anilist/readQueries';

const DEFAULT_FORM: SharedStaffForm = {
  showText: '',
  stagedQueries: [],
  sortByPopularity: true,
  ignoreRelated: false,
  includeAll: false,
  enableSingleShowMode: false,
  topMatchCount: 5,
};

/**
 * Persist the full Compare form across reloads — textarea contents
 * plus every toggle/number — so reopening the tool restores exactly
 * what the user last had set up. The Clear button below the label
 * still only wipes the textarea (matches the user's mental model of
 * "clear the input box", not "reset all settings").
 *
 * Legacy key {@link LS_LEGACY_QUERY_KEY} held just `showText`; we read
 * it on first load if the new key is missing so we don't lose the
 * user's previously-saved query when this expands.
 */
const LS_KEY = 'anime-tools-shared-staff-form';
/** @deprecated migrated into {@link LS_KEY} */
const LS_LEGACY_QUERY_KEY = 'anime-tools-shared-staff-query';

type PersistedSharedStaffForm = SharedStaffForm;

function clampTopMatchCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_FORM.topMatchCount;
  }
  return Math.min(20, Math.max(1, Math.trunc(value)));
}

function loadForm(): SharedStaffForm {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedSharedStaffForm>;
      return {
        ...DEFAULT_FORM,
        showText: typeof parsed.showText === 'string' ? parsed.showText : '',
        stagedQueries: normalizeStagedQueries(parsed.stagedQueries),
        sortByPopularity:
          typeof parsed.sortByPopularity === 'boolean'
            ? parsed.sortByPopularity
            : DEFAULT_FORM.sortByPopularity,
        ignoreRelated:
          typeof parsed.ignoreRelated === 'boolean'
            ? parsed.ignoreRelated
            : DEFAULT_FORM.ignoreRelated,
        includeAll:
          typeof parsed.includeAll === 'boolean'
            ? parsed.includeAll
            : DEFAULT_FORM.includeAll,
        enableSingleShowMode:
          typeof parsed.enableSingleShowMode === 'boolean'
            ? parsed.enableSingleShowMode
            : DEFAULT_FORM.enableSingleShowMode,
        topMatchCount: clampTopMatchCount(parsed.topMatchCount),
      };
    }
    const legacyShowText = localStorage.getItem(LS_LEGACY_QUERY_KEY) ?? '';
    return { ...DEFAULT_FORM, showText: legacyShowText };
  } catch {
    return { ...DEFAULT_FORM };
  }
}

function saveForm(form: SharedStaffForm): void {
  try {
    const persisted: PersistedSharedStaffForm = {
      showText: form.showText,
      stagedQueries: form.stagedQueries,
      sortByPopularity: form.sortByPopularity,
      ignoreRelated: form.ignoreRelated,
      includeAll: form.includeAll,
      enableSingleShowMode: form.enableSingleShowMode,
      topMatchCount: form.topMatchCount,
    };
    localStorage.setItem(LS_KEY, JSON.stringify(persisted));
  } catch {
    /* ignore quota / SecurityError */
  }
}

function progressLabel(progress: SharedStaffRunProgress | null): string | null {
  if (!progress) {
    return null;
  }
  switch (progress.phase) {
    case 'resolve':
      return `Resolving show ${progress.showIndex}/${progress.showTotal}: ${progress.label}…`;
    case 'fetch-cast':
      return `Fetching cast (${progress.showIndex}/${progress.showTotal})…`;
    case 'load-show':
      return `Loading credits (${progress.showIndex}/${progress.showTotal}): ${progress.label}…`;
    case 'single-scan':
      return `Scanning staff filmographies (${progress.staffIndex}/${progress.staffTotal}): ${progress.staffName}…`;
    case 'single-top':
      return `Loading top match: ${progress.label}…`;
    default:
      return null;
  }
}

function SharedStaffVaRoleCell({
  label,
  characterId,
  favourite,
}: {
  label: string;
  characterId: number | null | undefined;
  favourite: boolean;
}) {
  const anilistUrl =
    characterId != null && characterId > 0 ? anilistUrlForCharacter(characterId) : null;

  return (
    <AnilistMiddleClickLink
      url={anilistUrl}
      className={[
        'tool-character-name-link',
        characterId != null ? 'anilist-detail-character-name' : '',
        favourite ? 'anilist-detail-character-name--favourite' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {appendFavouriteStarBeforeRole(label, favourite)}
    </AnilistMiddleClickLink>
  );
}

export function StaffCompareSectionTable({
  section,
  shows,
  favourites,
  onOpenMedia,
  onOpenStaff,
  staleCastMediaIds,
}: {
  section: SharedStaffSection;
  shows: Array<{ id: number; title: string; coverImage: string | null }>;
  favourites: FavouriteEntityIds;
  onOpenMedia: ToolPanelProps['onOpenMedia'];
  onOpenStaff: ToolPanelProps['onOpenStaff'];
  /** Shows whose cast data is over 90 days old. */
  staleCastMediaIds?: ReadonlySet<number>;
}) {
  const headerWrapRef = useRef<HTMLDivElement>(null);
  const headerTableRef = useRef<HTMLTableElement>(null);
  const bodyTableRef = useRef<HTMLTableElement>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);

  const syncTableLayout = useCallback(() => {
    const headerWrap = headerWrapRef.current;
    const bodyScroll = bodyScrollRef.current;
    const headerTable = headerTableRef.current;
    const bodyTable = bodyTableRef.current;
    if (!headerWrap || !bodyScroll || !headerTable || !bodyTable) {
      return;
    }
    applyHeaderScrollbarGutter(headerWrap, bodyScroll);
    syncTableColumnsByIndex(headerTable, bodyTable, {
      bodyScroll,
      headerWrap,
    });
  }, []);

  useLayoutEffect(() => {
    syncTableLayout();
    const bodyScroll = bodyScrollRef.current;
    const bodyTable = bodyTableRef.current;
    if (!bodyScroll) {
      return;
    }
    const observer = new ResizeObserver(() => {
      syncTableLayout();
    });
    observer.observe(bodyScroll);
    if (bodyTable) {
      observer.observe(bodyTable);
    }
    return () => {
      observer.disconnect();
    };
  }, [section.rows, shows, syncTableLayout]);

  const syncHeaderScroll = useCallback((el: HTMLElement) => {
    if (headerWrapRef.current) {
      headerWrapRef.current.scrollLeft = el.scrollLeft;
    }
  }, []);

  return (
    <div className="tool-results tool-table-wrap tool-staff-compare-wrap">
      <div ref={headerWrapRef} className="tool-chart-pinned-header">
        <table ref={headerTableRef} className="tool-result-table tool-staff-compare-table">
          <thead>
            <tr>
              <th className="tool-staff-compare-entity tool-staff-compare-section-th">
                <h3 className="tool-section-title">{section.title}</h3>
              </th>
              {shows.map((show, colIdx) => (
                <th key={`${show.id}-${colIdx}`}>
                  <ToolShowButton
                    mediaId={show.id}
                    title={show.title}
                    coverImage={show.coverImage}
                    onOpenMedia={onOpenMedia}
                    compact
                    favourite={favourites.mediaIds.has(show.id)}
                    className={
                      staleCastMediaIds?.has(show.id) ? 'tool-stale-cast-title' : undefined
                    }
                  />
                </th>
              ))}
            </tr>
          </thead>
        </table>
      </div>
      <DragScroll
        className="tool-staff-compare-body-scroll"
        scrollRef={bodyScrollRef}
        onUserScroll={syncHeaderScroll}
      >
        <table ref={bodyTableRef} className="tool-result-table tool-staff-compare-table">
          <tbody>
            {section.rows.map((row, idx) => (
              <tr key={`${section.title}-${row.entityId}-${idx}`}>
                <td className="tool-staff-compare-entity">
                  {row.name ? (
                    row.kind === 'studio' ? (
                      <ToolStudioName
                        studioId={row.entityId}
                        name={row.name}
                        favourite={favourites.studioIds.has(row.entityId)}
                      />
                    ) : (
                      <ToolStaffButton
                        staffId={row.entityId}
                        name={row.name}
                        imageUrl={row.imageUrl}
                        onOpenStaff={onOpenStaff}
                        compact
                        favourite={favourites.staffIds.has(row.entityId)}
                      />
                    )
                  ) : null}
                </td>
                {row.cells.map((cell, colIdx) => (
                  <td key={`${idx}-${colIdx}`}>
                    {row.kind === 'va' && cell ? (
                      <SharedStaffVaRoleCell
                        label={cell}
                        characterId={row.characterIds?.[colIdx]}
                        favourite={
                          row.characterIds?.[colIdx] != null &&
                          favourites.characterIds.has(row.characterIds?.[colIdx] ?? 0)
                        }
                      />
                    ) : (
                      cell
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </DragScroll>
    </div>
  );
}

export function SharedStaffPanel({ onOpenMedia, onOpenStaff, dbSyncRevision }: ToolPanelProps) {
  const displayLabelRevision = useToolsDisplayLabelRevision();
  const toolsPrefsRevision = useToolsPreferencesRevision();
  const favourites = useCurrentAnilistFavourites();
  const [form, setForm] = useState<SharedStaffForm>(() => loadForm());
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<SharedStaffRunProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SharedStaffResult | null>(null);
  const comparedShowIds = useMemo(
    () => (result?.kind === 'compare' ? result.shows.map((show) => show.id) : []),
    [result],
  );
  const staleCastMediaIds = useStaleCastMediaIds(comparedShowIds, dbSyncRevision);
  const abortRef = useRef<AbortController | null>(null);
  const rebuildSourceRef = useRef<SharedStaffRebuildSource | null>(null);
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
    void rebuildSharedStaffResult(source)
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
    // toolsPrefsRevision: re-derive sections when the "show all production
    // roles" toggle changes — bundles are unchanged, so reuse rebuildSourceRef.
  }, [displayLabelRevision, toolsPrefsRevision]);

  const patchForm = useCallback((patch: Partial<SharedStaffForm>) => {
    setError(null);
    setForm((prev) => ({ ...prev, ...patch }));
  }, []);

  useEffect(() => {
    saveForm(form);
  }, [form]);

  const onClearShowText = useCallback(() => {
    patchForm({ showText: '' });
  }, [patchForm]);

  const pending = pendingQueries(form.stagedQueries, parseShowInputs(form.showText));
  const compareQueries = [...form.stagedQueries, ...pending];
  const keyFor = useCallback(
    (query: string) => showQueryKey(query, form.sortByPopularity),
    [form.sortByPopularity],
  );
  const { stateFor, setRowState } = useQueryRowStates(compareQueries.map(keyFor));

  const onAddToStaged = useCallback(() => {
    setForm((prev) => ({
      ...prev,
      stagedQueries: mergeStagedQueries(prev.stagedQueries, parseShowInputs(prev.showText)),
      showText: toolCommentsOnly(prev.showText),
    }));
  }, []);

  const onClearStaged = useCallback(() => {
    setForm((prev) => ({
      ...prev,
      stagedQueries: [],
      showText: withToolComments(
        textWithUnstagedQueries(prev.stagedQueries, parseShowInputs(prev.showText)),
        prev.showText,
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
      void searchAnimeShow(query, form.sortByPopularity, undefined, { forceRefresh: true })
        .then((match) => setRowState(key, { kind: 'resolved', match }))
        .catch((e: unknown) =>
          setRowState(key, {
            kind: 'error',
            message: e instanceof Error ? e.message : 'Search failed.',
          }),
        );
    },
    [form.sortByPopularity, keyFor, setRowState],
  );

  const onCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setProgress(null);
  }, []);

  const onCompare = useCallback(async (forceRefresh = false) => {
    const shows = compareQueries;
    if (shows.length === 0) {
      setError('Enter at least one show title.');
      setResult(null);
      return;
    }
    onAddToStaged();

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    rebuildGenerationRef.current += 1;

    setRunning(true);
    setError(null);
    setResult(null);
    rebuildSourceRef.current = null;

    const singleShowActive = shows.length === 1 && form.enableSingleShowMode;

    try {
      const { shows: bundles, singleShowReport, singleShowSource } =
        await runSharedStaffCompare({
        showSearches: shows,
        sortByPopularity: form.sortByPopularity,
        ignoreRelated: singleShowActive ? form.ignoreRelated : false,
        enableSingleShowMode: singleShowActive,
        topMatchCount: form.topMatchCount,
        signal: controller.signal,
        onProgress: setProgress,
        onResolved: (query, match) => setRowState(keyFor(query), { kind: 'resolved', match }),
        fetchOptions: forceRefresh ? { forceRefresh: true } : undefined,
      });

      rebuildSourceRef.current = {
        bundles,
        form,
        singleShow: singleShowSource,
      };
      setResult(
        finalizeSharedStaffResult(
          bundles,
          { includeAll: form.includeAll, productionAllRoles: getProductionAllRoles() },
          singleShowReport,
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
  const showCount = compareQueries.length;
  const singleShowEligible = showCount === 1;
  const singleShowOptionsActive = singleShowEligible && form.enableSingleShowMode;
  const singleShowReport = result?.kind === 'compare' ? result.singleShowReport : undefined;
  const sourceTitleFavourite = singleShowReport
    ? favourites.mediaIds.has(singleShowReport.sourceMediaId)
    : false;
  const sourceTitle = singleShowReport ? (
    <span
      className={`anilist-detail-media-title${
        sourceTitleFavourite ? ' anilist-detail-media-title--favourite' : ''
      }`}
    >
      {appendFavouriteStar(singleShowReport.sourceTitle, sourceTitleFavourite)}
    </span>
  ) : null;

  return (
    <section className="tool-panel">
      <p className="tool-panel-lead">
        Compare studios, production staff, and Japanese voice actors across shows — port
        of <code>compare_staff.py</code>.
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
            <span className="tool-field-label">Shows (one per line)</span>
            <div className="tool-field-label-header-actions">
              <button
                type="button"
                className="btn btn-small"
                disabled={running || form.showText.length === 0}
                onClick={onClearShowText}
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
            </div>
          </div>
          <textarea
            className="tool-textarea csv-textarea tool-textarea--compact"
            rows={3}
            value={form.showText}
            disabled={running}
            onChange={(e) => patchForm({ showText: e.target.value })}
            onKeyDown={(e) =>
              handleToolCommentShortcut(e, (showText) => patchForm({ showText }))
            }
            placeholder={`e.g. Steins;Gate\nYour Name\n${TOOL_COMMENT_HINT}`}
            data-tooltip-help data-tooltip={TOOL_COMMENT_HINT}
          />
          <ToolQueryStagingList
            staged={form.stagedQueries}
            pending={pending}
            stateFor={stateFor}
            keyFor={keyFor}
            renderMatch={(match) => (
              <ToolShowButton
                mediaId={match.id}
                title={match.title}
                coverImage={match.coverImage}
                onOpenMedia={onOpenMedia}
                compact
                favourite={favourites.mediaIds.has(match.id)}
              />
            )}
            onRefresh={onRefreshQuery}
            onRemove={onRemoveStaged}
            onClear={onClearStaged}
            disabled={running}
            emptyHint="No shows staged yet. Type titles above and click Add to staged."
          />
        </div>

        <div className="tool-field-row">
          <label className="tool-checkbox">
            <input
              type="checkbox"
              checked={form.sortByPopularity}
              disabled={running}
              onChange={(e) => patchForm({ sortByPopularity: e.target.checked })}
            />
            Match by popularity
          </label>
          <label
            className="tool-checkbox"
            data-tooltip-help data-tooltip="Show every studio/staff/VA from any show, leaving the cell blank where a show lacks that entity. Off by default — only entities common to every show are listed."
          >
            <input
              type="checkbox"
              checked={form.includeAll}
              disabled={running}
              onChange={(e) => patchForm({ includeAll: e.target.checked })}
            />
            Include all (show blanks)
          </label>
        </div>

        <details className="tool-form-details">
          <summary
            className="tool-form-details-summary"
            data-tooltip-help data-tooltip="scan staff filmographies for the most overlapping anime (slow)"
          >
            Single-show Mode
          </summary>
          <div
            className={`tool-form-options-stack${singleShowEligible ? '' : ' tool-form-options-stack-disabled'}`}
          >
            <label
              className="tool-checkbox"
              tabIndex={singleShowEligible ? undefined : 0}
              data-tooltip-help data-tooltip={
                singleShowEligible
                  ? 'Scan each production staff member’s filmography for anime with the most staff in common. Can take several minutes.'
                  : 'Enter exactly one show to use single-show mode.'
              }
            >
              <input
                type="checkbox"
                checked={form.enableSingleShowMode}
                disabled={running || !singleShowEligible}
                onChange={(e) => patchForm({ enableSingleShowMode: e.target.checked })}
              />
              Enable Single-show Mode
            </label>
            <label
              className={`tool-checkbox${singleShowOptionsActive ? '' : ' tool-form-options-stack-disabled'}`}
            >
              <input
                type="checkbox"
                checked={form.ignoreRelated}
                disabled={running || !singleShowOptionsActive}
                onChange={(e) => patchForm({ ignoreRelated: e.target.checked })}
              />
              Ignore related shows to avoid sequels and spinoffs
            </label>
            <label
              className={`tool-field tool-field-label-row${singleShowOptionsActive ? '' : ' tool-form-options-stack-disabled'}`}
            >
              <span className="tool-field-label">Top matches</span>
              <input
                className="slot-search tool-input-narrow"
                type="number"
                min={1}
                max={20}
                disabled={running || !singleShowOptionsActive}
                value={form.topMatchCount}
                onChange={(e) =>
                  patchForm({
                    topMatchCount: Math.max(1, Number.parseInt(e.target.value, 10) || 5),
                  })
                }
              />
            </label>
          </div>
        </details>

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

      {result?.kind === 'compare' && result.singleShowReport && (
        <div className="tool-results tool-single-show-report">
          <h3 className="tool-diff-title">
            Shows with most production staff in common with{' '}
            {sourceTitle}
          </h3>
          <ul className="tool-rank-list">
            {result.singleShowReport.topOverall.map((row) => (
              <li key={row.mediaId}>
                <span className="tool-rank-count">{row.sharedStaffCount}</span>
                <ToolShowButton
                  mediaId={row.mediaId}
                  title={row.title}
                  coverImage={row.coverImage}
                  onOpenMedia={onOpenMedia}
                  compact
                  favourite={favourites.mediaIds.has(row.mediaId)}
                />
              </li>
            ))}
          </ul>
          {result.singleShowReport.byCategory.map((block) => (
            <div key={block.label} className="tool-category-block">
              <h4 className="tool-category-title">
                Top {block.label} overlaps with {sourceTitle}
              </h4>
              <ul className="tool-rank-list">
                {block.matches.map((row) => (
                  <li key={`${block.label}-${row.mediaId}`}>
                    <span className="tool-rank-count">{row.sharedStaffCount}</span>
                    <ToolShowButton
                      mediaId={row.mediaId}
                      title={row.title}
                      coverImage={row.coverImage}
                      onOpenMedia={onOpenMedia}
                      compact
                      favourite={favourites.mediaIds.has(row.mediaId)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {result?.kind === 'compare' && (
        <div className="tool-chart-fullbleed">
          {result.sections.map((section) => (
            <StaffCompareSectionTable
              key={section.title}
              section={section}
              shows={result.shows}
              favourites={favourites}
              onOpenMedia={onOpenMedia}
              onOpenStaff={onOpenStaff}
              staleCastMediaIds={staleCastMediaIds}
            />
          ))}
        </div>
      )}
    </section>
  );
}
