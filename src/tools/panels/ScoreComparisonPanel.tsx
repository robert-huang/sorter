import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DragScroll } from '../../components/DragScroll';
import {
  ALL_LIST_STATUSES,
  ANILIST_INITIAL_CHIP_STATE,
  AnilistChips,
  ListDateChip,
  MultiSelectChip,
  ScoreRangeChip,
  computeAllowedMediaIds,
  isInitialState,
  toggleInArray,
  type AnilistFilterChipState,
} from '../../lib/importers/anilist/filters';
import { pickMediaTitle } from '../../lib/importers/anilist/mediaDisplayLabel';
import {
  DEFAULT_MULTI_USER_LIST_DATE_FILTER,
  listDateOptions,
} from '../../lib/importers/anilist/listDateFilter';
import { useClickOutside } from '../../lib/hooks/useClickOutside';
import { useFloatingMenuStyle } from '../../lib/hooks/useFloatingMenuStyle';
import { useToolsPreferences } from '../../hooks/useToolsPreferences';
import type { AnilistMediaListStatus } from '../../lib/importers/anilist/types';
import { ToolAnimeMangaMediaTypeFilter } from '../ToolSegmentedFilter';
import { ToolShowButton } from '../toolEntityLinks';
import { ToolUserChipsField } from '../ToolUserChipsField';
import type { ToolPanelProps } from '../toolTypes';
import { useToolsDisplayLabelRevision } from '../useToolsDisplayLabelRevision';
import { publishScoreComparisonFit } from '../scoreComparisonFitStore';
import { loadComparisonList, type LoadedComparisonList } from './scoreComparisonApi';
import {
  ANILIST_SORT_COLUMN,
  COMPARISON_STAT_OPTIONS,
  DEFAULT_COMPARISON_SORT,
  RAW_NORMALIZATION,
  baseStat,
  buildComparisonRows,
  cellGlobalDifference,
  cellValue,
  isGlobalStat,
  isNormalizedStat,
  rowAnilistScore,
  formatComparisonValue,
  formatSignedComparisonValue,
  loadScoreComparisonSettings,
  nextComparisonSort,
  rowStat,
  saveScoreComparisonSettings,
  sortComparisonRows,
  statusesForUser,
  userColumnSummaries,
  userKey,
  userSortColumn,
  userWholeListStats,
  fitRescaleTarget,
  visibleComparisonRows,
  type ComparisonCell,
  type ComparisonFilters,
  type ComparisonMedia,
  type ComparisonMediaType,
  type ComparisonNormalization,
  type ComparisonRow,
  type ComparisonSortColumn,
  type ComparisonStat,
  type ComparisonStatOption,
  type ComparisonUserList,
  type ScoreComparisonSettings,
  type SortContext,
  type UserListStats,
} from './scoreComparisonLogic';
import { listStatusScoreLabel, scoreDisplayToneClass } from './seasonalScoresLogic';

type ListLoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; list: LoadedComparisonList }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

const STAT_LABELS: Record<'mean' | 'stddev', string> = {
  mean: 'Mean',
  stddev: 'Standard Deviation',
};

const STAT_OPTION_LABELS: Record<ComparisonStatOption, string> = {
  mean: 'Mean',
  stddev: 'Standard Deviation',
  normalizedMean: 'Normalized Mean',
  normalizedStddev: 'Disagreement',
  globalDifference: 'Global Difference',
  globalDeviation: 'Global Deviation',
};

const STAT_OPTION_TOOLTIPS: Record<ComparisonStatOption, string> = {
  mean: 'The average of the raters\' scores.',
  normalizedMean:
    'The average of each rater\'s score relative to their own scoring habits (normalized to mean 0, standard deviation 1, customizable in the settings menu).',
  stddev:
    'How far apart the raters\' scores are (standard deviation of the scores, in score points). Blank with fewer than 2 raters.',
  normalizedStddev:
    'How far apart the raters are once each person\'s scoring habits are factored out: each score becomes "how far above or below my own average, in my own standard deviations", then this is the spread of those values. Blank with fewer than 2 raters.\n\nRough guide (unscaled):\n0–0.3: they feel about the same\n~0.5: a noticeable split\n1+: a strong split, one loved it and another didn\'t',
  globalDifference:
    'How much higher (+) or lower (−) the raters scored it than AniList (average of score − AniList mean score, in score points). Blank when AniList has no score.',
  globalDeviation:
    'How far the raters\' scores are from AniList\'s, above or below (root mean square of score − AniList mean score, in score points). Blank when AniList has no score.',
};

/** Stat column text; Global Difference gets an explicit sign. */
function formatStatValue(
  value: number | null,
  stat: ComparisonStat,
  normalization: ComparisonNormalization,
): string {
  if (value !== null && stat === 'globalDifference') return formatSignedComparisonValue(value);
  return formatComparisonValue(value, normalization);
}

function statOptionTooltip(option: ComparisonStatOption, suffix?: string): string {
  const tooltip = STAT_OPTION_TOOLTIPS[option];
  return suffix ? `${tooltip}\n\n${suffix}` : tooltip;
}

function loadKey(username: string, mediaType: ComparisonMediaType): string {
  return `${mediaType}:${userKey(username)}`;
}

/** Loads lists on demand (cached unless refreshed), keyed by media type + user. */
function useComparisonLists() {
  const [states, setStates] = useState<Record<string, ListLoadState>>({});

  const load = useCallback(
    (username: string, mediaType: ComparisonMediaType, forceRefresh: boolean) => {
      const key = loadKey(username, mediaType);
      setStates((prev) => ({ ...prev, [key]: { kind: 'loading' } }));
      void loadComparisonList(username, mediaType, { forceRefresh })
        .then((list) => {
          setStates((prev) => ({
            ...prev,
            [key]: list ? { kind: 'ready', list } : { kind: 'missing' },
          }));
        })
        .catch((e: unknown) => {
          const message = e instanceof Error ? e.message : String(e);
          setStates((prev) => ({ ...prev, [key]: { kind: 'error', message } }));
        });
    },
    [],
  );

  const stateFor = (username: string, mediaType: ComparisonMediaType): ListLoadState =>
    states[loadKey(username, mediaType)] ?? { kind: 'loading' };

  const isLoading = (username: string, mediaType: ComparisonMediaType): boolean =>
    states[loadKey(username, mediaType)]?.kind === 'loading';

  return { stateFor, isLoading, load };
}

/** Media-level AniList chips (genre, tag, …) over the union of every list. */
function useAllowedMediaIds(
  mediaIds: readonly number[],
  chipState: AnilistFilterChipState,
): ReadonlySet<number> | null {
  const [allowed, setAllowed] = useState<ReadonlySet<number> | null>(null);
  const idsKey = mediaIds.join(',');
  const chipKey = JSON.stringify(chipState);
  useEffect(() => {
    const mediaOnly: AnilistFilterChipState = {
      ...chipState,
      listStatuses: ALL_LIST_STATUSES,
      userScoreInclude: 'any',
      scoreMin: null,
      scoreMax: null,
    };
    if (isInitialState(mediaOnly)) {
      setAllowed(null);
      return;
    }
    let cancelled = false;
    void computeAllowedMediaIds(mediaIds, mediaOnly).then((next) => {
      if (!cancelled) setAllowed(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, chipKey]);
  return allowed;
}

function sortIndicator(sort: ScoreComparisonSettings['sort'], column: ComparisonSortColumn) {
  if (sort.column !== column) return null;
  return (
    <span className="tool-chart-sort-indicator" aria-hidden="true">
      {sort.direction === 'desc' ? '↓' : '↑'}
    </span>
  );
}

function UserColumnHeader({
  username,
  state,
  statuses,
  sort,
  onSort,
  onStatusesChange,
}: {
  username: string;
  state: ListLoadState;
  statuses: readonly AnilistMediaListStatus[];
  sort: ScoreComparisonSettings['sort'];
  onSort: () => void;
  onStatusesChange: (statuses: AnilistMediaListStatus[]) => void;
}) {
  const column = userSortColumn(username);
  const label = state.kind === 'ready' ? state.list.name : username;
  return (
    <th className="tool-score-compare-user-th">
      <div className="tool-score-compare-user-head">
        <button type="button" className="tool-chart-sort-th tool-score-compare-sort-btn" onClick={onSort}>
          {label}
          {sortIndicator(sort, column)}
        </button>
        <MultiSelectChip<AnilistMediaListStatus>
          label={`${label} list statuses`}
          labelHint={`List statuses shown for ${label}`}
          triggerLabel={
            statuses.length === 0 || statuses.length >= ALL_LIST_STATUSES.length
              ? 'all'
              : String(statuses.length)
          }
          options={ALL_LIST_STATUSES}
          selected={[...statuses]}
          onToggle={(status) => onStatusesChange(toggleInArray([...statuses], status))}
          onReplaceAll={(values) => onStatusesChange([...values])}
          floatingMenu
        />
      </div>
      {state.kind === 'loading' && <span className="tool-field-hint">Loading…</span>}
      {state.kind === 'missing' && <span className="tool-error">User not found</span>}
      {state.kind === 'error' && <span className="tool-error">{state.message}</span>}
    </th>
  );
}

/** Left click sorts; right click (or the ▾ caret, for touch) picks the stat. */
function StatColumnHeader({
  stat,
  sort,
  onSort,
  onStatChange,
}: {
  stat: ComparisonStatOption;
  sort: ScoreComparisonSettings['sort'];
  onSort: () => void;
  onStatChange: (stat: ComparisonStatOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));
  const menuStyle = useFloatingMenuStyle(true, open, rootRef, menuRef);
  const menuTitle = 'Right-click to change the stat';
  return (
    <th className="tool-score-compare-stat-th">
      <div
        ref={rootRef}
        className="tool-score-compare-stat-head"
        onContextMenu={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
      >
        <button
          type="button"
          className="tool-chart-sort-th tool-score-compare-sort-btn"
          data-tooltip-help data-tooltip={statOptionTooltip(stat, menuTitle)}
          onClick={onSort}
        >
          {STAT_OPTION_LABELS[stat]}
          {sortIndicator(sort, 'stat')}
        </button>
        <button
          type="button"
          className="tool-score-compare-stat-caret"
          aria-label="Change stat"
          aria-haspopup="menu"
          aria-expanded={open}
          data-tooltip-help data-tooltip={menuTitle}
          onClick={() => setOpen((x) => !x)}
        >
          ▾
        </button>
        {open && (
          <div
            ref={menuRef}
            className="filter-chip-menu tool-score-compare-stat-menu"
            style={menuStyle}
            role="menu"
          >
            {COMPARISON_STAT_OPTIONS.map((option) => (
              <label key={option} className="filter-chip-option" data-tooltip-help data-tooltip={statOptionTooltip(option)}>
                <input
                  type="radio"
                  name="score-compare-stat"
                  checked={stat === option}
                  onChange={() => {
                    onStatChange(option);
                    setOpen(false);
                  }}
                />
                <span className="filter-chip-option-text">{STAT_OPTION_LABELS[option]}</span>
              </label>
            ))}
          </div>
        )}
      </div>
    </th>
  );
}

function ScoreCell({
  cell,
  stats,
  normalization,
  showAllRows,
  mediaType,
  globalAnilistScore,
}: {
  cell: ComparisonCell;
  stats: UserListStats | null;
  normalization: ComparisonNormalization;
  showAllRows: boolean;
  mediaType: ComparisonMediaType;
  /** Set for global stats: the cell shows its difference from this score instead. */
  globalAnilistScore?: number | null;
}) {
  if (!cell.entry || (cell.excluded && !showAllRows)) {
    return <td className="tool-score-compare-cell" />;
  }
  const value = cellValue(cell, stats, normalization);
  const difference =
    globalAnilistScore === undefined ? null : cellGlobalDifference(cell, globalAnilistScore);
  let text: string;
  if (value === null) {
    text = listStatusScoreLabel(cell.entry.status, cell.entry.score, mediaType) ?? '–';
  } else if (globalAnilistScore !== undefined) {
    text = difference === null ? '–' : formatSignedComparisonValue(difference);
  } else {
    text = formatComparisonValue(value, normalization);
  }
  const className = [
    'tool-score-compare-cell',
    normalization.kind === 'raw' ? scoreDisplayToneClass(cell.entry.score || null) : '',
    cell.excluded ? 'tool-score-compare-cell--excluded' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <td className={className} data-tooltip={cell.entry.status}>
      {text}
      {cell.favourite && (
        <span className="tool-score-compare-fav" data-tooltip-focus data-tooltip="Favourite" aria-label="Favourite">
          ♥
        </span>
      )}
    </td>
  );
}

function ComparisonTable({
  usernames,
  states,
  rows,
  summaries,
  passingCount,
  totalCount,
  settings,
  mediaType,
  ctx,
  onSort,
  onStatusesChange,
  onStatChange,
  onOpenMedia,
}: {
  usernames: readonly string[];
  states: readonly ListLoadState[];
  rows: readonly ComparisonRow[];
  summaries: readonly (UserListStats | null)[];
  passingCount: number;
  totalCount: number;
  settings: ScoreComparisonSettings;
  mediaType: ComparisonMediaType;
  ctx: SortContext;
  onSort: (column: ComparisonSortColumn) => void;
  onStatusesChange: (username: string, statuses: AnilistMediaListStatus[]) => void;
  onStatChange: (stat: ComparisonStatOption) => void;
  onOpenMedia: ToolPanelProps['onOpenMedia'];
}) {
  const { sort, showAllRows } = settings;
  const { normalization, stat } = ctx;
  const global = isGlobalStat(stat);
  return (
    <div className="tool-results tool-score-compare-outer">
    <DragScroll className="tool-score-compare-scroll">
      <table className="tool-score-compare-table">
        <thead>
          <tr>
            <th className="tool-score-compare-title-th">
              <button type="button" className="tool-chart-sort-th tool-score-compare-sort-btn" onClick={() => onSort('title')}>
                Title
                {sortIndicator(sort, 'title')}
              </button>
            </th>
            <StatColumnHeader
              stat={settings.stat}
              sort={sort}
              onSort={() => onSort('stat')}
              onStatChange={onStatChange}
            />
            {global && (
              <th className="tool-score-compare-user-th">
                <button
                  type="button"
                  className="tool-chart-sort-th tool-score-compare-sort-btn"
                  data-tooltip-help data-tooltip="AniList mean score. User columns show each score minus this."
                  onClick={() => onSort(ANILIST_SORT_COLUMN)}
                >
                  AniList
                  {sortIndicator(sort, ANILIST_SORT_COLUMN)}
                </button>
              </th>
            )}
            {usernames.map((name, index) => (
              <UserColumnHeader
                key={userKey(name)}
                username={name}
                state={states[index]!}
                statuses={statusesForUser(settings.filters, name)}
                sort={sort}
                onSort={() => onSort(userSortColumn(name))}
                onStatusesChange={(next) => onStatusesChange(name, next)}
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.media.id} className={row.passes ? undefined : 'tool-score-compare-row--failing'}>
              <td className="tool-score-compare-title">
                <ToolShowButton
                  mediaId={row.media.id}
                  title={row.media.title}
                  coverImage={row.media.coverImage}
                  mediaType={mediaType}
                  onOpenMedia={onOpenMedia}
                  compact
                />
              </td>
              <td className="tool-score-compare-cell tool-score-compare-stat">
                {formatStatValue(rowStat(row, stat, ctx.userStats, normalization), stat, normalization)}
              </td>
              {global && (
                <td className={`tool-score-compare-cell ${scoreDisplayToneClass(rowAnilistScore(row))}`}>
                  {formatComparisonValue(rowAnilistScore(row), RAW_NORMALIZATION)}
                </td>
              )}
              {row.cells.map((cell, index) => (
                <ScoreCell
                  key={usernames[index]}
                  cell={cell}
                  stats={ctx.userStats[index] ?? null}
                  normalization={normalization}
                  showAllRows={showAllRows}
                  mediaType={mediaType}
                  globalAnilistScore={global ? rowAnilistScore(row) : undefined}
                />
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          {(['mean', 'stddev'] as const).map((summaryStat) => (
            <tr key={summaryStat}>
              <th scope="row" className="tool-score-compare-title">{STAT_LABELS[summaryStat]}</th>
              <td className="tool-score-compare-cell tool-score-compare-stat" />
              {global && <td className="tool-score-compare-cell" />}
              {summaries.map((summary, index) => (
                <td key={usernames[index]} className="tool-score-compare-cell">
                  {summary
                    ? formatComparisonValue(
                        summaryStat === 'mean' ? summary.mean : summary.stdDev,
                        RAW_NORMALIZATION,
                      )
                    : ''}
                </td>
              ))}
            </tr>
          ))}
        </tfoot>
      </table>
    </DragScroll>
    <div className="tool-score-compare-count">
      Showing {passingCount} of {totalCount}
    </div>
    </div>
  );
}

export function ScoreComparisonPanel({ onOpenMedia }: ToolPanelProps) {
  const [settings, setSettings] = useState<ScoreComparisonSettings>(loadScoreComparisonSettings);
  const displayLabelRevision = useToolsDisplayLabelRevision();
  const { filters, showAllRows, sort } = settings;
  const { prefs } = useToolsPreferences();
  const stat = baseStat(settings.stat);
  const normalization: ComparisonNormalization = useMemo(() => {
    if (!isNormalizedStat(settings.stat)) return RAW_NORMALIZATION;
    if (!prefs.scoreComparisonRescale) return { kind: 'z' };
    return {
      kind: 'rescaled',
      mean: prefs.scoreComparisonTargetMean,
      stdDev: prefs.scoreComparisonTargetStdDev,
    };
  }, [
    settings.stat,
    prefs.scoreComparisonRescale,
    prefs.scoreComparisonTargetMean,
    prefs.scoreComparisonTargetStdDev,
  ]);
  const { stateFor, isLoading, load } = useComparisonLists();
  // Snapshot taken by Compare; nothing loads until the first click.
  const [compared, setCompared] = useState<{
    usernames: readonly string[];
    mediaType: ComparisonMediaType;
  } | null>(null);
  const mediaType = compared?.mediaType ?? settings.mediaType;
  // Removing or reordering users updates the columns right away; additions wait for Compare.
  const usernames = useMemo(() => {
    const comparedKeys = new Set((compared?.usernames ?? []).map(userKey));
    return settings.usernames.filter((name) => comparedKeys.has(userKey(name)));
  }, [compared, settings.usernames]);
  const compare = () => {
    for (const name of settings.usernames) load(name, settings.mediaType, false);
    setCompared({ usernames: settings.usernames, mediaType: settings.mediaType });
    setSettings((prev) => ({ ...prev, stat: 'mean', sort: DEFAULT_COMPARISON_SORT }));
  };
  const refresh = (name: string) => load(name, settings.mediaType, true);

  useEffect(() => {
    saveScoreComparisonSettings(settings);
  }, [settings]);

  const patch = useCallback((next: Partial<ScoreComparisonSettings>) => {
    setSettings((prev) => ({ ...prev, ...next }));
  }, []);
  const patchFilters = useCallback((next: Partial<ComparisonFilters>) => {
    setSettings((prev) => ({ ...prev, filters: { ...prev.filters, ...next } }));
  }, []);

  const chipState: AnilistFilterChipState = useMemo(
    () => ({ ...ANILIST_INITIAL_CHIP_STATE, ...(settings.chipState ?? {}) }),
    [settings.chipState],
  );

  const states = usernames.map((name) => stateFor(name, mediaType));
  const readyLists = states.map((state) => (state.kind === 'ready' ? state.list : null));
  const readyKey = readyLists.map((list) => (list ? `${list.name}:${list.entries.size}` : '-')).join('|');

  const { users, mediaById, userStats } = useMemo(() => {
    const nextUsers: ComparisonUserList[] = [];
    const nextMedia = new Map<number, ComparisonMedia>();
    const nextStats: (UserListStats | null)[] = [];
    usernames.forEach((name, index) => {
      const list = readyLists[index];
      nextUsers.push({
        username: name,
        entries: list?.entries ?? new Map(),
        favouriteMediaIds: list?.favouriteMediaIds ?? new Set(),
      });
      nextStats.push(list ? userWholeListStats(list.entries.values()) : null);
      for (const media of list?.media ?? []) {
        if (!nextMedia.has(media.id)) {
          nextMedia.set(media.id, {
            id: media.id,
            title: pickMediaTitle(media),
            coverImage: media.cover_image,
            anilistScore: media.mean_score,
          });
        }
      }
    });
    return { users: nextUsers, mediaById: nextMedia, userStats: nextStats };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyKey, usernames, displayLabelRevision]);

  const mediaIds = useMemo(() => [...mediaById.keys()].sort((a, b) => a - b), [mediaById]);
  const mediaIdSet = useMemo(() => new Set<number>(mediaIds), [mediaIds]);
  const allowedMediaIds = useAllowedMediaIds(mediaIds, chipState);
  const listDateFilter = filters.listDate ?? DEFAULT_MULTI_USER_LIST_DATE_FILTER;
  const listDateSliderOptions = useMemo(
    () =>
      listDateOptions(
        users.flatMap((user) => [...user.entries.values()].map((entry) => entry.listDates)),
        listDateFilter.state.listDateField,
      ),
    [users, listDateFilter.state.listDateField],
  );

  const rows = useMemo(
    () => buildComparisonRows(users, mediaById, filters, allowedMediaIds),
    [users, mediaById, filters, allowedMediaIds],
  );

  const firstUsername = users[0]?.username;
  const firstUserStats = userStats[0] ?? null;
  useEffect(() => {
    const target = firstUsername ? fitRescaleTarget(rows, 0, firstUserStats) : null;
    publishScoreComparisonFit(firstUsername && target ? { username: firstUsername, target } : null);
  }, [rows, firstUsername, firstUserStats]);
  useEffect(() => () => publishScoreComparisonFit(null), []);
  const ctx: SortContext = useMemo(
    () => ({ usernames, userStats, normalization, stat }),
    [usernames, userStats, normalization, stat],
  );
  const displayRows = useMemo(
    () => sortComparisonRows(visibleComparisonRows(rows, showAllRows), sort, ctx),
    [rows, showAllRows, sort, ctx],
  );
  const summaries = useMemo(
    () => userColumnSummaries(rows, usernames.length),
    [rows, usernames.length],
  );
  const passingCount = rows.filter((row) => row.passes).length;

  const addUser = (name: string) => {
    if (settings.usernames.some((existing) => userKey(existing) === userKey(name))) return;
    patch({ usernames: [...settings.usernames, name] });
  };
  const removeUser = (name: string) => {
    const key = userKey(name);
    setSettings((prev) => ({
      ...prev,
      usernames: prev.usernames.filter((existing) => userKey(existing) !== key),
    }));
  };
  return (
    <section className="tool-panel tool-score-compare">
      <p className="tool-panel-lead">
        Compare AniList scores across users. Lists load from the local cache when available; use ↻
        in a column to refresh one user.
      </p>
      <div className="tool-form-card tool-score-compare-controls">
        <ToolUserChipsField
          inputName="score-compare-username"
          usernames={settings.usernames}
          isLoading={(name) => isLoading(name, settings.mediaType)}
          onAdd={addUser}
          onRemove={removeUser}
          onRefresh={refresh}
          onReorder={(next) => patch({ usernames: next })}
        />
        <div className="tool-score-compare-options">
          <label className="tool-field tool-field-label-row tool-score-compare-min-lists-field">
            <span className="tool-field-label">Min Lists</span>
            <input
              className="slot-search tool-shared-credits-min-shared-input tool-score-compare-min-lists"
              type="number"
              min={0}
              step={1}
              value={filters.minLists ?? ''}
              placeholder="all"
              onChange={(e) => {
                const parsed = Number.parseInt(e.target.value.trim(), 10);
                patchFilters({ minLists: Number.isFinite(parsed) && parsed > 0 ? parsed : null });
              }}
            />
          </label>
          <ToolAnimeMangaMediaTypeFilter
            value={settings.mediaType}
            onChange={(next) => patch({ mediaType: next })}
          />
          <label
            className="tool-checkbox"
            data-tooltip-help data-tooltip={'Show every row, including ones hidden by the filters (show filters, Min Lists, score range, watch / read dates). Failing rows are faded; cells hidden by a user\'s status filter are dimmed instead of blank.\n\nThe count, footer stats, and Stat column still use only the rows and cells that pass.'}
          >
            <input
              type="checkbox"
              checked={showAllRows}
              onChange={(e) => patch({ showAllRows: e.target.checked })}
            />
            Show all rows
          </label>
          <label
            className="tool-checkbox"
            data-tooltip-help data-tooltip={'Only count a list toward Min Lists when that user has rated the show. Shows they have on their list without a score (e.g. Planning) don\'t count.\n\nWith Min Lists blank, every user must have rated it.'}
          >
            <input
              type="checkbox"
              checked={filters.excludeUnrated === true}
              onChange={(e) => patchFilters({ excludeUnrated: e.target.checked })}
            />
            Exclude unrated
          </label>
        </div>
        <div className="filter-bar tool-score-compare-filters">
          <ScoreRangeChip
            pill={filters.score.pill}
            min={filters.score.min}
            max={filters.score.max}
            mode={filters.score.mode}
            onModeChange={(mode) => patchFilters({ score: { ...filters.score, mode } })}
            onChange={(next) =>
              patchFilters({
                score: {
                  ...filters.score,
                  pill: next.userScoreInclude ?? filters.score.pill,
                  min: next.scoreMin !== undefined ? next.scoreMin : filters.score.min,
                  max: next.scoreMax !== undefined ? next.scoreMax : filters.score.max,
                },
              })
            }
          />
          <ListDateChip
            options={listDateSliderOptions}
            value={listDateFilter.state}
            mediaType={mediaType}
            mode={listDateFilter.mode}
            onModeChange={(mode) => patchFilters({ listDate: { ...listDateFilter, mode } })}
            onChange={(next) =>
              patchFilters({
                listDate: { ...listDateFilter, state: { ...listDateFilter.state, ...next } },
              })
            }
          />
          <AnilistChips
            externalIds={mediaIdSet}
            chipState={chipState}
            onChipStateChange={(next) => patch({ chipState: next })}
            hideUserChips
          />
        </div>
        <div className="tool-actions">
          <button
            type="button"
            className="btn primary"
            disabled={settings.usernames.length === 0}
            onClick={compare}
          >
            Compare
          </button>
        </div>
      </div>
      {usernames.length > 0 && (
        <ComparisonTable
          usernames={usernames}
          states={states}
          rows={displayRows}
          summaries={summaries}
          passingCount={passingCount}
          totalCount={rows.length}
          settings={settings}
          mediaType={mediaType}
          ctx={ctx}
          onSort={(column) => patch({ sort: nextComparisonSort(sort, column) })}
          onStatusesChange={(name, statuses) =>
            patchFilters({ userStatuses: { ...filters.userStatuses, [userKey(name)]: statuses } })
          }
          onStatChange={(next) =>
            patch({
              stat: next,
              sort: !isGlobalStat(next) && sort.column === ANILIST_SORT_COLUMN ? DEFAULT_COMPARISON_SORT : sort,
            })
          }
          onOpenMedia={onOpenMedia}
        />
      )}
    </section>
  );
}
