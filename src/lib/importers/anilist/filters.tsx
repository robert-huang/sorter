import { TooltipButton } from '../../../components/TooltipButton';
/**
 * AniList LIST-tab filter chips. Plugged into the generic
 * [FilterBar](../../../components/FilterBar.tsx) shell via
 * `registerSourceFilters('anilist', ...)` so the LIST tab stays
 * source-agnostic and other importers (Spotify / Steam / ...) can
 * register their own chip modules later without touching this file.
 *
 * Chip set (in render order):
 *   - list status     multi-select OR (per-user MediaList.status,
 *                     default = CURRENT + COMPLETED + REPEATING)
 *   - status          multi-select OR (media.status release/publication)
 *   - genre           multi-select OR
 *   - format          multi-select OR
 *   - year            multi-select OR (media.start_year)
 *   - seasonYear      range slider over (season, season_year) tuples
 *   - score           per-user score on `media_list_entry`. Three-way
 *                     pill (Any / Only rated / Only unrated) combined
 *                     with a 1..100 range slider that sub-filters the
 *                     rated subset. Unrated = no list entry OR
 *                     `media_list_entry.score = 0` (AniList convention:
 *                     POINT_100 score of 0 means "not rated"). Chip
 *                     button label stays "score" — tooltip clarifies
 *                     it's the USER's score, not community mean_score.
 *   - studio          multi-select OR (matches if media has ANY selected)
 *   - voice actor     multi-select OR (matches if cached cast joins ANY
 *                     selected staff; lazy-loaded — chip exposes a
 *                     bulk-expand button for the uncached candidates)
 *   - source          multi-select OR (media.source; OTHER also matches no source)
 *   - list date       per-user list-entry started / completed dates
 *                     (month range; undated entries hidden while set)
 *   - tag             tri-state per tag (✓ include / ✗ exclude) with
 *                     mode (OR / AND) + min rank threshold in the menu
 *
 * The filter operates almost entirely on the media table + its
 * junctions inside `anilist.sqlite`. User-scoping is opportunistic —
 * `list status` uses the latest known AniList user
 * (`getLatestAnilistUser`) so the chip "just works" without making
 * the slot blob carry user identity. If the DB has zero anilist_user
 * rows (e.g. items in this slot came from an old import that's since
 * been wiped), per-user chips degrade to "pass everything through".
 */

import type { KeyboardEvent, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useClickOutside } from '../../hooks/useClickOutside';
import { useFloatingMenuStyle } from '../../hooks/useFloatingMenuStyle';
import * as client from '../../db/client';
import type { DbRow } from '../../db/rpc';
import {
  type FilterChipState,
  registerSourceFilters,
  type SourceFilterModule,
} from '../../db/source-registry';
import { ANILIST_SOURCE_ID } from './anilistSource';
import type { AnilistDbExecutor, SqlBindable } from './context';
import {
  anilistUrlForMediaEntry,
  anilistUrlForStaffId,
} from './anilistLinks';
import { AnilistMiddleClickLink } from './AnilistMiddleClickLink';
import {
  getLatestAnilistUser,
  getListEntriesByMediaIds,
  getMediaByIds,
  getMediaIdsWithDisallowedListStatus,
  getVoiceActorsForCandidates,
  mediaOptionFormatLabel,
  type MediaOption,
  type VoiceActorOption,
} from './readQueries';
import {
  formatListMonth,
  LIST_DATE_FIELD_LABELS,
  listDateChipName,
  listDateFilterActive,
  listDateOptions,
  listDatePasses,
  listEntryDatesFromRow,
  listMonthYear,
  normalizeListDateFilter,
  parseListMonth,
  type ListDateField,
  type ListDateFilterState,
  type ListEntryDates,
} from './listDateFilter';
import { runAnilistMediaLazyExpansion } from './runners';
import {
  ALL_ANILIST_MEDIA_SOURCES,
  type AnilistCharacterRole,
  type AnilistMediaFormat,
  type AnilistMediaListStatus,
  type AnilistMediaSeason,
  type AnilistMediaSource,
  type AnilistMediaStatus,
  type AnilistMediaType,
} from './types';
import { anilistMediaSourceLabel } from './mediaSourceLabel';

// ---------------------------------------------------------------------
// Chip state
//
// Plain JSON-serialisable shape so the FilterBar shell's chipStates
// map can be persisted later without touching this module. Most chips
// default to "off" (empty set / null) so the initial state passes
// every item through; `listStatuses` is the exception — see comment
// on the field below.
// ---------------------------------------------------------------------

export type TagFilterMode = 'or' | 'and';

export interface AnilistFilterChipState extends FilterChipState {
  genres: string[];
  years: number[];
  formats: AnilistMediaFormat[];
  statuses: AnilistMediaStatus[];
  /** Adaptation sources; empty = all. OTHER also matches media with no source. */
  sources?: AnilistMediaSource[];
  studioIds: number[];
  tagNames: string[];
  tagMode: TagFilterMode;
  tagMinRank: number; // 0..100; 0 means "any rank"
  tagExclude: string[];
  // Per-user MediaList.status. Default pre-selects CURRENT/COMPLETED/
  // REPEATING so a freshly imported list doesn't blast the sorter
  // with PLANNING + DROPPED entries — those are the statuses the
  // user is almost never ranking. Raw AniList enum values are used
  // as labels to avoid the anime ("Watching") vs manga ("Reading")
  // disambiguation problem at chip-render time. Items missing a list
  // entry entirely (favourites-only imports) always pass through
  // this chip — semantics is "exclude entries whose status is NOT
  // in this set", not "require a list entry of this status".
  listStatuses: AnilistMediaListStatus[];
  // Per-user score on `media_list_entry`. Two orthogonal knobs:
  //   - userScoreInclude: canonical state behind the chip's Rated /
  //     Unrated multi-select (see toggleScoreBucket for the mapping):
  //       'any'     — both buckets shown, no rated/unrated filter
  //                   (default; also the both-deselected fallback)
  //       'rated'   — only items with score > 0 pass (drops unrated +
  //                   items without a list entry at all)
  //       'unrated' — only items with score === 0 OR no list entry
  //                   pass (sub-slider is ignored in this bucket)
  //   - scoreMin / scoreMax: 1..100 inclusive range within the RATED
  //     subset. Null bound = unbounded on that side. Slider edge (1
  //     for min, 100 for max) collapses to null so the chip turns
  //     off naturally. The range never applies to unrated items —
  //     they're routed by the pill, not the slider.
  // Items WITHOUT a media_list_entry row (e.g. favourites-only
  // imports for a different user) are treated as unrated by the pill
  // — same convention the user would expect ("I haven't scored
  // this"), and parallel to how the listStatuses chip lets entry-less
  // items pass through.
  userScoreInclude: 'any' | 'rated' | 'unrated';
  scoreMin: number | null;
  scoreMax: number | null;
  // Per-user list date chip (see listDateFilter.ts). Optional because
  // slot state persisted before this chip shipped won't have them.
  listDateField?: ListDateFilterState['listDateField'];
  listDateMin?: number | null;
  listDateMax?: number | null;
  // Season-year range over (season, season_year) tuples, encoded as
  // year*4 + season_idx (WINTER=0, SPRING=1, SUMMER=2, FALL=3) so a
  // single integer comparison covers the whole chronological order.
  // Items with NULL season or season_year are excluded when this
  // chip is active (we can't place them on the timeline).
  seasonYearMin: number | null;
  seasonYearMax: number | null;
  // Staff ids of voice actors. Empty = chip off. When non-empty,
  // a show passes iff ANY cached character_voice_actor row joins
  // one of these staff ids. Cast data is lazy-loaded (only fetched
  // when the user opens a show's detail panel or hits the chip's
  // "Fetch cast for all N shows" button) — see anilist plan §A for
  // the lazy-expansion contract.
  voiceActorIds: number[];
  // Optional character-role refinement on the VA chip. Empty = no
  // role restriction (any role passes). Non-empty = the VA must
  // appear in a character whose `media_character.role` is in this
  // set. Characters with `role IS NULL` are EXCLUDED when this is
  // non-empty (SQL `IN (...)` naturally drops nulls, which matches
  // the desired UX: roleless rows are too ambiguous to honor a
  // role filter for). Only meaningful alongside `voiceActorIds`;
  // setting roles without selecting any VA is a no-op (the chip's
  // EXISTS clause doesn't fire at all in that case).
  voiceActorRoles: AnilistCharacterRole[];
}

/** Default `listStatuses` selection. Exported so the chip UI and
 *  the `isPassthrough` check can refer to the same source of truth. */
export const DEFAULT_ALLOWED_LIST_STATUSES: AnilistMediaListStatus[] = [
  'CURRENT',
  'COMPLETED',
  'REPEATING',
];

/** Full universe of AniList MediaListStatus values. Used for both
 *  the chip's dropdown options and the "all 6 selected = passthrough"
 *  check (functionally equivalent to no filter).
 *
 *  Order mirrors the user's typical engagement funnel —
 *  currently-watching first, then the historical-positive bucket
 *  (REPEATING + COMPLETED), then the on-deck bucket (PLANNING +
 *  PAUSED), then the dropped tail. Matches how the chip dropdown
 *  visually groups "stuff you're sorting by default" vs "stuff you
 *  might also include". The default selection
 *  ({@link DEFAULT_ALLOWED_LIST_STATUSES}) sits in the top three
 *  rows so it reads as a contiguous block. */
export const ALL_LIST_STATUSES: AnilistMediaListStatus[] = [
  'CURRENT',
  'REPEATING',
  'COMPLETED',
  'PLANNING',
  'PAUSED',
  'DROPPED',
];

/** AniList seasons in chronological order within a year. The index
 *  doubles as the low-bit encoding for the seasonYear range slider:
 *  encoded = year*4 + SEASON_INDEX[season]. */
const SEASON_INDEX: Record<AnilistMediaSeason, number> = {
  WINTER: 0,
  SPRING: 1,
  SUMMER: 2,
  FALL: 3,
};
const SEASON_BY_INDEX: AnilistMediaSeason[] = [
  'WINTER',
  'SPRING',
  'SUMMER',
  'FALL',
];

export function encodeSeasonYear(season: AnilistMediaSeason, year: number): number {
  return year * 4 + SEASON_INDEX[season];
}

/**
 * Build the ordered seasonYear slider domain for a paired year filter.
 * Selected years intentionally contribute all four seasons, including
 * seasons with no candidates, so every selected year has predictable
 * Winter → Spring → Summer → Fall steps. With no year filter, preserve
 * the discovered candidate tuples.
 */
export function seasonYearOptionsForSelectedYears(
  discoveredOptions: readonly number[],
  selectedYears: readonly number[],
): number[] {
  const years = [...new Set(selectedYears)]
    .filter((year) => Number.isInteger(year))
    .sort((a, b) => a - b);
  if (years.length > 0) {
    return years.flatMap((year) =>
      SEASON_BY_INDEX.map((season) => encodeSeasonYear(season, year)),
    );
  }
  return [...new Set(discoveredOptions)]
    .filter((option) => Number.isInteger(option))
    .sort((a, b) => a - b);
}

export type SeasonYearRange = {
  seasonYearMin: number | null;
  seasonYearMax: number | null;
};

/**
 * Keep explicit range bounds on valid option steps after the paired
 * year selection changes. A range with no overlap is cleared instead
 * of leaving a stale bound that would hide every selected year.
 */
export function normalizeSeasonYearRangeToOptions(
  options: readonly number[],
  min: number | null,
  max: number | null,
): SeasonYearRange {
  if (options.length === 0) {
    return { seasonYearMin: min, seasonYearMax: max };
  }
  const firstAllowedIndex =
    min === null ? 0 : options.findIndex((option) => option >= min);
  let lastAllowedIndex = options.length - 1;
  if (max !== null) {
    lastAllowedIndex = -1;
    for (let index = options.length - 1; index >= 0; index -= 1) {
      if (options[index]! <= max) {
        lastAllowedIndex = index;
        break;
      }
    }
  }
  if (
    firstAllowedIndex < 0 ||
    lastAllowedIndex < 0 ||
    firstAllowedIndex > lastAllowedIndex
  ) {
    return { seasonYearMin: null, seasonYearMax: null };
  }
  return {
    seasonYearMin:
      firstAllowedIndex === 0 ? null : options[firstAllowedIndex]!,
    seasonYearMax:
      lastAllowedIndex === options.length - 1
        ? null
        : options[lastAllowedIndex]!,
  };
}

function decodeSeasonYear(encoded: number): {
  season: AnilistMediaSeason;
  year: number;
} {
  return {
    season: SEASON_BY_INDEX[encoded & 0b11]!,
    year: Math.floor(encoded / 4),
  };
}

function formatSeasonYear(encoded: number): string {
  const { season, year } = decodeSeasonYear(encoded);
  // Display in title-case ("Winter 2018") rather than the raw enum,
  // since the seasonYear chip is the one place users see a season
  // label outside of detail screens.
  const seasonLabel = season.charAt(0) + season.slice(1).toLowerCase();
  return `${seasonLabel} ${year}`;
}

/** SQL fragment that converts a media row's (season, season_year)
 *  into the same encoded integer as `encodeSeasonYear`. Yields NULL
 *  when either column is null, so BETWEEN/>=/<= correctly excludes
 *  un-placeable rows. */
const SEASON_YEAR_ENCODED_SQL = `(
  m.season_year * 4 + CASE m.season
    WHEN 'WINTER' THEN 0
    WHEN 'SPRING' THEN 1
    WHEN 'SUMMER' THEN 2
    WHEN 'FALL' THEN 3
  END
)`;

export const ANILIST_INITIAL_CHIP_STATE: AnilistFilterChipState = {
  genres: [],
  years: [],
  formats: [],
  statuses: [],
  sources: [],
  studioIds: [],
  tagNames: [],
  tagMode: 'or',
  tagMinRank: 0,
  tagExclude: [],
  listStatuses: DEFAULT_ALLOWED_LIST_STATUSES,
  userScoreInclude: 'any',
  scoreMin: null,
  scoreMax: null,
  listDateField: 'active',
  listDateMin: null,
  listDateMax: null,
  seasonYearMin: null,
  seasonYearMax: null,
  voiceActorIds: [],
  voiceActorRoles: [],
};

/** Full universe of AniList CharacterRole enum values. Exported so
 *  the chip UI and tests share one source of truth. Order mirrors
 *  AniList's own "primary cast first" presentation. */
export const ALL_CHARACTER_ROLES: AnilistCharacterRole[] = [
  'MAIN',
  'SUPPORTING',
  'BACKGROUND',
];

// ---------------------------------------------------------------------
// SQL builder
//
// Builds the `WHERE` clause + parameter list for a "select media ids
// from a candidate set that pass every active chip" query. Pure
// function, no DB access — tests cover it by comparing the produced
// SQL/params to fixtures.
//
// Conventions:
//   - "active" means "the chip's selection is non-empty / non-null".
//     Inactive chips don't contribute any clauses.
//   - Tag mode `'or'` uses `EXISTS` per tag-name; mode `'and'` uses
//     a HAVING COUNT(DISTINCT) trick to require all names matched.
//     Min rank filters the EXISTS subquery so a tag at rank < threshold
//     doesn't count.
//   - `listStatuses` is per-user and is NOT emitted here — it's
//     applied as a post-SQL set intersection by `computeAllowedMediaIds`
//     because the builder doesn't have a user id to bind against.
// ---------------------------------------------------------------------

export interface AnilistFilterSql {
  sql: string;
  params: SqlBindable[];
}

/**
 * Returns null when no SQL-side chips are active. Caller can then
 * skip the SQL round-trip entirely and either pass everything
 * through or feed the candidate set straight into the post-SQL
 * stages (list status).
 */
export function buildAnilistFilterSql(
  candidateMediaIds: readonly number[],
  state: AnilistFilterChipState,
): AnilistFilterSql | null {
  const clauses: string[] = [];
  const params: SqlBindable[] = [];

  if (candidateMediaIds.length === 0) return null;

  const placeholders = (n: number) => new Array(n).fill('?').join(', ');

  // Genres — stored as JSON array on the media row. The Phase D plan
  // calls these out as a small fixed set and v1 keeps them denormalised.
  // The cheapest correct filter: `instr(genres_json, '"<genre>"') > 0`.
  // We anchor with quotes so substring collisions (e.g. "Action" vs
  // "Action & Adventure") don't trip the filter.
  for (const g of state.genres) {
    clauses.push(`instr(COALESCE(m.genres_json, '[]'), ?) > 0`);
    params.push(`"${g}"`);
  }

  if (state.years.length > 0) {
    clauses.push(`m.start_year IN (${placeholders(state.years.length)})`);
    params.push(...state.years);
  }
  if (state.formats.length > 0) {
    clauses.push(`m.format IN (${placeholders(state.formats.length)})`);
    params.push(...state.formats);
  }
  if (state.statuses.length > 0) {
    clauses.push(`m.status IN (${placeholders(state.statuses.length)})`);
    params.push(...state.statuses);
  }
  // `?? []`: slot state persisted before the source chip has no `sources`.
  const sources = state.sources ?? [];
  if (sources.length > 0) {
    const inClause = `m.source IN (${placeholders(sources.length)})`;
    clauses.push(sources.includes('OTHER') ? `(${inClause} OR m.source IS NULL)` : inClause);
    params.push(...sources);
  }

  // User-score range + rated/unrated pill: per-user, applied post-SQL
  // by `computeAllowedMediaIds` (it needs a user id from
  // getLatestAnilistUser, same precedence as the listStatuses chip).
  // Intentionally NOT emitted here so the builder stays pure.

  // Season-year range. Both bounds compare against the encoded
  // (year*4 + season_idx) expression; rows missing season or
  // season_year yield NULL from the encoder and are excluded.
  if (state.seasonYearMin !== null) {
    clauses.push(`${SEASON_YEAR_ENCODED_SQL} >= ?`);
    params.push(state.seasonYearMin);
  }
  if (state.seasonYearMax !== null) {
    clauses.push(`${SEASON_YEAR_ENCODED_SQL} <= ?`);
    params.push(state.seasonYearMax);
  }

  if (state.studioIds.length > 0) {
    clauses.push(
      `EXISTS (
        SELECT 1 FROM media_studio ms
        WHERE ms.media_id = m.id
          AND ms.studio_id IN (${placeholders(state.studioIds.length)})
      )`,
    );
    params.push(...state.studioIds);
  }

  if (state.tagNames.length > 0) {
    if (state.tagMode === 'or') {
      clauses.push(
        `EXISTS (
          SELECT 1 FROM media_tag mt
          WHERE mt.media_id = m.id
            AND mt.tag_name IN (${placeholders(state.tagNames.length)})
            AND mt.rank >= ?
        )`,
      );
      params.push(...state.tagNames, state.tagMinRank);
    } else {
      // AND mode: every selected tag must match at >= minRank.
      clauses.push(
        `(SELECT COUNT(DISTINCT mt.tag_name) FROM media_tag mt
           WHERE mt.media_id = m.id
             AND mt.tag_name IN (${placeholders(state.tagNames.length)})
             AND mt.rank >= ?) = ?`,
      );
      params.push(...state.tagNames, state.tagMinRank, state.tagNames.length);
    }
  }

  if (state.tagExclude.length > 0) {
    clauses.push(
      `NOT EXISTS (
        SELECT 1 FROM media_tag mt
        WHERE mt.media_id = m.id
          AND mt.tag_name IN (${placeholders(state.tagExclude.length)})
      )`,
    );
    params.push(...state.tagExclude);
  }

  // Voice actors. Cast data is lazy — shows whose detail panel
  // hasn't been opened (and that aren't covered by the chip's bulk
  // expand button) won't have character_voice_actor rows yet, so
  // they correctly NOT match. The chip UI surfaces the count of
  // uncached candidates so this isn't a silent footgun.
  //
  // Defensive `?? []`: `voiceActorRoles` was added after the chip
  // shipped, so an older persisted slot state may omit it. Treating
  // it as empty preserves the v1 behaviour (any role passes).
  if (state.voiceActorIds.length > 0) {
    const roles = state.voiceActorRoles ?? [];
    if (roles.length > 0) {
      // Role refinement: JOIN media_character to constrain the
      // matched character's role. `mc.role IN (...)` naturally
      // drops `role IS NULL` rows because SQL `NULL` never equals
      // any literal — that's the intended UX (roleless characters
      // don't honor a role filter when one is set).
      clauses.push(
        `EXISTS (
          SELECT 1 FROM character_voice_actor cva
          JOIN media_character mc
            ON mc.media_id = cva.media_id
           AND mc.character_id = cva.character_id
          WHERE cva.media_id = m.id
            AND cva.staff_id IN (${placeholders(state.voiceActorIds.length)})
            AND mc.role IN (${placeholders(roles.length)})
        )`,
      );
      params.push(...state.voiceActorIds, ...roles);
    } else {
      clauses.push(
        `EXISTS (
          SELECT 1 FROM character_voice_actor cva
          WHERE cva.media_id = m.id
            AND cva.staff_id IN (${placeholders(state.voiceActorIds.length)})
        )`,
      );
      params.push(...state.voiceActorIds);
    }
  }

  if (clauses.length === 0) return null;

  const sql = `
    SELECT m.id
    FROM media m
    WHERE m.id IN (${placeholders(candidateMediaIds.length)})
      AND ${clauses.join(' AND ')}
  `;
  return {
    sql,
    params: [...candidateMediaIds, ...params],
  };
}

// ---------------------------------------------------------------------
// FilterModule (runtime registration)
// ---------------------------------------------------------------------

/**
 * True iff applying `state` would let every candidate id through
 * (no filtering happens). Also surfaced via
 * `anilistFilterModule.isPassthrough` so the FilterBar's fast-path
 * doesn't accidentally treat the *default* list-status selection as
 * "filter inactive" (those 3 statuses are a real filter — defaulting
 * to them is the whole point of the chip).
 *
 * For `listStatuses`: empty array OR all-6 selected ⇒ passthrough
 * (both mean "don't reject anything based on list status"). The
 * default ['CURRENT','COMPLETED','REPEATING'] is NOT passthrough.
 *
 * For range chips (`scoreMin/Max`, `seasonYearMin/Max`): both bounds
 * null ⇒ passthrough. Either bound set ⇒ active.
 *
 * For the user-score chip: passthrough iff `userScoreInclude === 'any'`
 * AND the slider bounds are both null. `'rated'` / `'unrated'` are
 * active by themselves even with a null range — the pill is the
 * dominant control.
 *
 * For `voiceActorIds`: empty array ⇒ passthrough. Any non-empty
 * selection is active even if every cached VA is selected — there's
 * no "universe size" we can compare against because the cast cache
 * is per-show and partial.
 */
export function isInitialState(state: AnilistFilterChipState): boolean {
  const listStatusActive =
    state.listStatuses.length > 0 &&
    state.listStatuses.length < ALL_LIST_STATUSES.length;
  const userScoreActive =
    state.userScoreInclude !== 'any' ||
    state.scoreMin !== null ||
    state.scoreMax !== null;
  const seasonYearActive =
    state.seasonYearMin !== null || state.seasonYearMax !== null;
  return (
    state.genres.length === 0 &&
    state.years.length === 0 &&
    state.formats.length === 0 &&
    state.statuses.length === 0 &&
    (state.sources ?? []).length === 0 &&
    state.studioIds.length === 0 &&
    state.tagNames.length === 0 &&
    state.tagExclude.length === 0 &&
    state.voiceActorIds.length === 0 &&
    !listStatusActive &&
    !userScoreActive &&
    !seasonYearActive &&
    !listDateFilterActive(normalizeListDateFilter(state))
  );
}

function selectsEvery<T>(selected: readonly T[], options: readonly T[]): boolean {
  const chosen = new Set(selected);
  return options.every((option) => chosen.has(option));
}

/**
 * Clears chips whose selection covers every option `loadChipOptions`
 * offers for these candidates, so "Select all" filters nothing — items
 * with no year / format / status / studio stay in, instead of failing
 * an `IN (...)` they can never match. Genres are left alone: they AND
 * together, so selecting all of them is a real (strict) filter.
 */
async function clearAllSelectedChips(
  candidateMediaIds: readonly number[],
  state: AnilistFilterChipState,
): Promise<AnilistFilterChipState> {
  const next: AnilistFilterChipState = { ...state };
  if (state.statuses.length > 0 && selectsEvery(state.statuses, ALL_STATUSES)) {
    next.statuses = [];
  }
  const sources = state.sources ?? [];
  if (state.years.length > 0 || state.formats.length > 0 || sources.length > 0) {
    const media = await getMediaByIds(defaultDbForFilters(), candidateMediaIds);
    const types = new Set(media.map((m) => m.type));
    const mediaType =
      types.size === 1 && (types.has('ANIME') || types.has('MANGA'))
        ? (media[0]!.type as AnilistMediaType)
        : null;
    const years = media.flatMap((m) => (m.start_year === null ? [] : [m.start_year]));
    if (state.years.length > 0 && selectsEvery(state.years, years)) {
      next.years = [];
    }
    if (state.formats.length > 0 && selectsEvery(state.formats, formatOptionsForType(mediaType))) {
      next.formats = [];
    }
    const presentSources = media.map((m) => m.source ?? 'OTHER');
    if (sources.length > 0 && selectsEvery(sources, presentSources)) {
      next.sources = [];
    }
  }
  if (state.studioIds.length > 0) {
    const ph = new Array(candidateMediaIds.length).fill('?').join(', ');
    const rows = await defaultExec(
      `SELECT DISTINCT studio_id FROM media_studio WHERE media_id IN (${ph})`,
      [...candidateMediaIds],
    );
    if (selectsEvery(state.studioIds, rows.map((r) => Number(r.studio_id)))) {
      next.studioIds = [];
    }
  }
  return next;
}

/**
 * Compute the subset of `candidateMediaIds` that pass `state`. The
 * SQL chips run first, then the per-user list-status chip is applied
 * as a set intersect (it needs a user id from `getLatestAnilistUser`
 * and is awkward to bind through the pure SQL builder).
 */
export async function computeAllowedMediaIds(
  candidateMediaIds: readonly number[],
  requestedState: AnilistFilterChipState,
): Promise<Set<number>> {
  if (candidateMediaIds.length === 0) return new Set();
  if (isInitialState(requestedState)) {
    return new Set(candidateMediaIds);
  }
  const state = await clearAllSelectedChips(candidateMediaIds, requestedState);
  if (isInitialState(state)) {
    return new Set(candidateMediaIds);
  }

  // Stage 1: SQL chips. Route through defaultDbForFilters so the test
  // injection seam (setFilterDbForTesting) covers this code path.
  let allowed: Set<number>;
  const sqlOut = buildAnilistFilterSql(candidateMediaIds, state);
  if (sqlOut) {
    const rows = await defaultExec(sqlOut.sql, sqlOut.params);
    allowed = new Set(rows.map((r) => Number(r.id)));
  } else {
    allowed = new Set(candidateMediaIds);
  }

  // Stage 2: list status filter — per-user, so handled here rather
  // than in the SQL builder. Only active when the user has touched
  // the chip (not the all-allowed passthrough state). Items WITHOUT
  // a media_list_entry pass through (think favourites-only imports);
  // only items whose list entry has a status NOT in `listStatuses`
  // are excluded. Semantics: "hide entries in statuses I'm not
  // interested in", not "require a list entry in one of these
  // statuses".
  const listStatusActive =
    state.listStatuses.length > 0 &&
    state.listStatuses.length < ALL_LIST_STATUSES.length;
  const userScoreActive =
    state.userScoreInclude !== 'any' ||
    state.scoreMin !== null ||
    state.scoreMax !== null;

  // Both per-user filters need the latest user id — fetch once and
  // share across stages. If there's no anilist_user row at all (stale
  // shared DB, new install, etc.) we fail OPEN for the list-status
  // chip and the user-score chip alike: better to show too much than
  // to silently render "0 items" when the real cause is missing user
  // context, not a real filter mismatch.
  let cachedUserId: number | null | undefined;
  async function getUserId(): Promise<number | null> {
    if (cachedUserId !== undefined) return cachedUserId;
    const user = await getLatestAnilistUser(defaultDbForFilters());
    cachedUserId = user ? user.id : null;
    return cachedUserId;
  }

  if (listStatusActive) {
    const db = defaultDbForFilters();
    const userId = await getUserId();
    if (userId !== null) {
      const disallowed = await getMediaIdsWithDisallowedListStatus(
        db,
        userId,
        state.listStatuses,
        candidateMediaIds,
      );
      if (disallowed.size > 0) {
        const filtered = new Set<number>();
        for (const id of allowed) {
          if (!disallowed.has(id)) filtered.add(id);
        }
        allowed = filtered;
      }
    }
  }

  // Stage 3: per-user score filter (rated/unrated pill + 1..100 range
  // within the rated subset). Items without a media_list_entry row
  // are treated as unrated — that mirrors what the user perceives
  // ("I haven't scored this") and is symmetric with how listStatuses
  // lets entry-less items pass through.
  if (userScoreActive && allowed.size > 0) {
    const userId = await getUserId();
    if (userId !== null) {
      // Only query for the ids still in the allowed set after stage 2
      // — no point asking about ids the listStatuses chip already
      // dropped. (Empty allowed set returns Map() immediately.)
      const allowedIds = Array.from(allowed);
      const entries = await getListEntriesByMediaIds(
        defaultDbForFilters(),
        userId,
        allowedIds,
      );
      const filtered = new Set<number>();
      for (const id of allowed) {
        const entry = entries.get(id);
        // AniList POINT_100 convention: 0 means "unrated"; an entry
        // with score > 0 is "rated". An entirely absent entry is
        // also "unrated" per the favourites-only convention above.
        const score = entry?.score ?? 0;
        const isRated = score > 0;

        if (state.userScoreInclude === 'rated' && !isRated) continue;
        if (state.userScoreInclude === 'unrated' && isRated) continue;

        // Range only applies inside the rated bucket; unrated items
        // that survive the pill always pass the range stage.
        if (isRated) {
          if (state.scoreMin !== null && score < state.scoreMin) continue;
          if (state.scoreMax !== null && score > state.scoreMax) continue;
        }
        filtered.add(id);
      }
      allowed = filtered;
    }
  }

  // Stage 4: per-user list date. Items without a list entry count as
  // undated, so they're hidden while a range is set.
  const listDate = normalizeListDateFilter(state);
  if (listDateFilterActive(listDate) && allowed.size > 0) {
    const userId = await getUserId();
    if (userId !== null) {
      const entries = await getListEntriesByMediaIds(
        defaultDbForFilters(),
        userId,
        Array.from(allowed),
      );
      const filtered = new Set<number>();
      for (const id of allowed) {
        const entry = entries.get(id);
        if (listDatePasses(entry ? listEntryDatesFromRow(entry) : null, listDate)) {
          filtered.add(id);
        }
      }
      allowed = filtered;
    }
  }

  return allowed;
}

// Test injection seam — tests use `setFilterDbForTesting(db)` to point
// the chip discovery and computeAllowedMediaIds at an in-memory DB
// instead of the worker-backed client. Defaults to the real client so
// production callers don't need to thread anything.
let injectedDb: AnilistDbExecutor | null = null;

export function setFilterDbForTesting(db: AnilistDbExecutor | null): void {
  injectedDb = db;
}

function defaultDbForFilters(): AnilistDbExecutor {
  if (injectedDb) return injectedDb;
  return {
    exec: (sql, params) =>
      client.exec(ANILIST_SOURCE_ID, sql, params ? [...params] : undefined),
    execBatch: (statements) =>
      client.execBatch(
        ANILIST_SOURCE_ID,
        statements.map((s) => ({
          sql: s.sql,
          params: s.params ? [...s.params] : undefined,
        })),
      ),
  };
}

function defaultExec(sql: string, params: readonly SqlBindable[]): Promise<DbRow[]> {
  return defaultDbForFilters().exec(sql, params);
}

// ---------------------------------------------------------------------
// Chip UI
//
// Compact chip controls rendered inline by the FilterBar shell. Each
// chip is a popover-less inline button or a button with a small
// floating menu — no modal dialogs, no third-party popover lib, to
// keep the bar visually flat and the dependency surface small.
// ---------------------------------------------------------------------

function patchState(
  current: AnilistFilterChipState,
  patch: Partial<AnilistFilterChipState>,
): AnilistFilterChipState {
  return { ...current, ...patch };
}

export function toggleInArray<T>(arr: readonly T[], value: T): T[] {
  return arr.includes(value)
    ? arr.filter((x) => x !== value)
    : [...arr, value];
}

interface ChipsHostProps {
  externalIds: ReadonlySet<string | number>;
  chipState: FilterChipState;
  onChipStateChange: (patch: FilterChipState) => void;
  /** Skip the list status + score chips (hosts that filter per user themselves). */
  hideUserChips?: boolean;
}

// AniList splits `format` cleanly by media type: the first group only
// ever appears on ANIME rows, the second only on MANGA rows. The chip
// shows just the group that matches the slot's media type so users
// aren't offered "TV" while sorting a manga list (or "ONE_SHOT" while
// sorting anime). Mixed/empty slots fall back to the full list.
const ANIME_FORMATS: AnilistMediaFormat[] = [
  'TV',
  'TV_SHORT',
  'MOVIE',
  'SPECIAL',
  'OVA',
  'ONA',
  'MUSIC',
];
const MANGA_FORMATS: AnilistMediaFormat[] = ['MANGA', 'NOVEL', 'ONE_SHOT'];
const ALL_FORMATS: AnilistMediaFormat[] = [...ANIME_FORMATS, ...MANGA_FORMATS];

/** Pick the format-chip options for a slot's resolved media type. */
export function formatOptionsForType(
  mediaType: AnilistMediaType | null,
): AnilistMediaFormat[] {
  if (mediaType === 'ANIME') return ANIME_FORMATS;
  if (mediaType === 'MANGA') return MANGA_FORMATS;
  return ALL_FORMATS;
}

// Genre that's pinned to the bottom of the chip list regardless of
// alphabetical order, so it never sits between mainstream genres.
const GENRE_PINNED_LAST = 'Hentai';

/** Alphabetical genre order, except {@link GENRE_PINNED_LAST} always
 *  sorts to the very bottom. */
export function compareGenres(a: string, b: string): number {
  if (a === b) return 0;
  if (a === GENRE_PINNED_LAST) return 1;
  if (b === GENRE_PINNED_LAST) return -1;
  return a.localeCompare(b);
}
export const ALL_STATUSES: AnilistMediaStatus[] = [
  'FINISHED',
  'RELEASING',
  'NOT_YET_RELEASED',
  'CANCELLED',
  'HIATUS',
];

/**
 * Discovery query: pull the universe of options for chip selectors
 * (genres, years, studios, tag names, season+year tuples, cached
 * voice actors) FROM the candidate ids actually in the slot. Keeps
 * chip menus relevant — no "filter by Sci-Fi" when the user's slot
 * has zero sci-fi shows.
 */
interface ChipOptions {
  genres: string[];
  years: number[];
  studios: Array<{ id: number; name: string }>;
  /** Sources present in the slot, in AniList enum order; no source counts as OTHER. */
  sources: AnilistMediaSource[];
  tagNames: string[];
  seasonYearEncoded: number[]; // sorted ascending
  // VAs are only discovered for shows whose cast has been lazy-fetched.
  // The chip UI surfaces the count of uncached candidates so the
  // discovery cap is visible to the user.
  voiceActors: VoiceActorOption[];
  cachedCastMediaIds: ReadonlySet<number>;
  // Resolved media type of the slot's candidates: 'ANIME' or 'MANGA'
  // when every candidate agrees, else null (mixed or empty). Drives
  // the format chip's option set and whether the VA chip shows at all
  // (manga has no voice actors).
  mediaType: AnilistMediaType | null;
  /** Latest user's list-entry dates for the candidates (list date slider steps). */
  listDates: ListEntryDates[];
}

async function loadCandidateListDates(
  db: AnilistDbExecutor,
  externalIds: readonly number[],
): Promise<ListEntryDates[]> {
  const user = await getLatestAnilistUser(db);
  if (!user) return [];
  const entries = await getListEntriesByMediaIds(db, user.id, externalIds);
  return Array.from(entries.values(), listEntryDatesFromRow);
}

async function loadChipOptions(
  externalIds: readonly number[],
): Promise<ChipOptions> {
  if (externalIds.length === 0) {
    return {
      genres: [],
      years: [],
      studios: [],
      sources: [],
      tagNames: [],
      seasonYearEncoded: [],
      voiceActors: [],
      cachedCastMediaIds: new Set(),
      mediaType: null,
      listDates: [],
    };
  }
  const db = defaultDbForFilters();
  const media = await getMediaByIds(db, externalIds);
  const genres = new Set<string>();
  const years = new Set<number>();
  const sources = new Set<AnilistMediaSource>();
  const seasonYearEncoded = new Set<number>();
  // Track which media types are present so a homogeneous slot (the
  // common case for list imports and per-type favourites) resolves to
  // a single type; a mixed slot stays null and keeps the full chips.
  let sawAnime = false;
  let sawManga = false;
  for (const m of media) {
    if (m.type === 'ANIME') sawAnime = true;
    else if (m.type === 'MANGA') sawManga = true;
    if (m.genres_json) {
      try {
        const arr = JSON.parse(m.genres_json) as unknown;
        if (Array.isArray(arr)) {
          for (const g of arr) {
            if (typeof g === 'string') genres.add(g);
          }
        }
      } catch {
        // Malformed JSON shouldn't crash chip discovery — just skip.
      }
    }
    if (m.start_year !== null) years.add(m.start_year);
    sources.add(m.source ?? 'OTHER');
    if (m.season !== null && m.season_year !== null) {
      // Encode here (rather than at chip-render time) so the
      // SeasonYearChip can sort + dedupe by a primitive int.
      seasonYearEncoded.add(
        encodeSeasonYear(m.season as AnilistMediaSeason, m.season_year),
      );
    }
  }
  const ph = new Array(externalIds.length).fill('?').join(', ');
  const studioRows = await defaultExec(
    `SELECT DISTINCT s.id, s.name
       FROM media_studio ms JOIN studio s ON s.id = ms.studio_id
       WHERE ms.media_id IN (${ph})
       ORDER BY s.name COLLATE NOCASE`,
    externalIds,
  );
  const tagRows = await defaultExec(
    `SELECT DISTINCT tag_name FROM media_tag
       WHERE media_id IN (${ph})
       ORDER BY tag_name COLLATE NOCASE`,
    externalIds,
  );
  // Voice actors discoverable from the candidate set's cached cast.
  // Surfaced as both a flat list (chip dropdown) and a set of media
  // ids with cached cast (so the chip can show "X/Y shows have cast
  // cached" + offer to expand the rest).
  const voiceActors = await getVoiceActorsForCandidates(db, externalIds);
  // "Cast cached" must mean "we've TRIED to fetch cast for this media",
  // not "this media has VAs in our DB". The latter is wrong because
  // lazy expansion legitimately produces zero CVA rows for manga,
  // shows with no Japanese voice actors (Korean/Chinese productions),
  // and shows with empty AniList character data. Querying CVA presence
  // would treat all of those as forever-uncached, so the "Fetch cast
  // for N shows" button would loop indefinitely on the same set.
  // media_cast_expansion is the per-attempt marker maintained by the
  // lazy expander (see migration 002 + lazyExpansion.ts).
  const cachedCastRows = await defaultExec(
    `SELECT media_id FROM media_cast_expansion
       WHERE media_id IN (${ph})`,
    externalIds,
  );
  const cachedCastMediaIds = new Set<number>();
  for (const r of cachedCastRows) cachedCastMediaIds.add(Number(r.media_id));
  // Only resolve to a concrete type when the slot is homogeneous;
  // a mix of anime + manga (or no rows at all) leaves it null.
  let mediaType: AnilistMediaType | null = null;
  if (sawAnime && !sawManga) mediaType = 'ANIME';
  else if (sawManga && !sawAnime) mediaType = 'MANGA';
  return {
    genres: Array.from(genres).sort(compareGenres),
    years: Array.from(years).sort((a, b) => b - a),
    studios: studioRows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
    })),
    sources: ALL_ANILIST_MEDIA_SOURCES.filter((source) => sources.has(source)),
    tagNames: tagRows.map((r) => String(r.tag_name)),
    seasonYearEncoded: Array.from(seasonYearEncoded).sort((a, b) => a - b),
    voiceActors,
    cachedCastMediaIds,
    mediaType,
    listDates: await loadCandidateListDates(db, externalIds),
  };
}

/**
 * Checkbox row for filter-chip dropdowns. Optional `anilistUrl` enables
 * middle-click to open AniList in a new tab; left-click still toggles
 * the checkbox only.
 */
export function FilterChipSelectableOption({
  checked,
  onToggle,
  anilistUrl,
  children,
}: {
  checked: boolean;
  onToggle: () => void;
  anilistUrl?: string | null;
  children: ReactNode;
}): ReactNode {
  return (
    <label
      className="filter-chip-option filter-chip-option-link"
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.target instanceof HTMLInputElement
        ) {
          return;
        }
        event.preventDefault();
        onToggle();
      }}
    >
      {anilistUrl ? (
        <AnilistMiddleClickLink
          url={anilistUrl}
          className="filter-chip-option-link-target"
          onPrimaryClick={() => onToggle()}
        >
          {null}
        </AnilistMiddleClickLink>
      ) : null}
      <input type="checkbox" checked={checked} onChange={onToggle} />
      <span className="filter-chip-option-text">{children}</span>
    </label>
  );
}

/** Title + format pill for media rows in filter-chip pickers. */
export function renderMediaOptionChipLabel(media: MediaOption): ReactNode {
  const formatLabel = mediaOptionFormatLabel(media);
  return (
    <span className="filter-chip-option-text">
      <span className="filter-chip-option-title">{media.title}</span>
      <span
        className="tool-franchise-format"
        data-tooltip-help data-tooltip={`AniList format: ${formatLabel}`}
      >
        {formatLabel}
      </span>
    </span>
  );
}

/** Menu class for long searchable lists — max-width cap, titles wrap. */
export const FILTER_CHIP_MENU_CAPPED_CLASS = 'filter-chip-menu-capped';

/**
 * Shared media picker for character/staff "appears in" / "voiced in"
 * chips — format pill, capped menu width, middle-click opens AniList.
 */
export function MediaOptionMultiSelectChip({
  label,
  mediaOptions,
  selected,
  onToggle,
  onReplaceAll,
  searchPlaceholder = 'Search media…',
}: {
  label: string;
  mediaOptions: readonly MediaOption[];
  selected: readonly number[];
  onToggle: (id: number) => void;
  onReplaceAll?: (ids: readonly number[]) => void;
  searchPlaceholder?: string;
}): ReactNode {
  const byId = new Map(mediaOptions.map((m) => [m.id, m]));
  return (
    <MultiSelectChip<number>
      label={label}
      options={mediaOptions.map((m) => m.id)}
      allSelectedFilters
      selected={selected}
      onToggle={onToggle}
      formatOption={(id) => byId.get(id)?.title ?? String(id)}
      renderOption={(id) => {
        const media = byId.get(id);
        return media ? renderMediaOptionChipLabel(media) : String(id);
      }}
      getOptionAnilistUrl={(id) => {
        const media = byId.get(id);
        return media
          ? anilistUrlForMediaEntry(media.mediaType, media.id)
          : null;
      }}
      onReplaceAll={onReplaceAll}
      searchable
      searchPlaceholder={searchPlaceholder}
      menuClassName={FILTER_CHIP_MENU_CAPPED_CLASS}
    />
  );
}

/** Whether a multi-select chip is currently narrowing results. */
function isMultiSelectChipActive(
  count: number,
  allSelected: boolean,
  allSelectedFilters: boolean,
  emptyFilters: boolean,
): boolean {
  if (count === 0) return emptyFilters;
  return allSelectedFilters || !allSelected;
}

/** Trigger suffix; blank whenever the chip isn't narrowing results. */
function multiSelectChipCountLabel(
  count: number,
  allSelected: boolean,
  allSelectedFilters: boolean,
  emptyFilters: boolean,
): string {
  if (count === 0) return emptyFilters ? ' · 0' : '';
  if (!allSelected) return ` · ${count}`;
  return allSelectedFilters ? ' · all' : '';
}

export function MultiSelectChip<T extends string | number>({
  label,
  labelHint,
  options,
  selected,
  onToggle,
  formatOption,
  renderOption,
  onReplaceAll,
  menuStatus,
  searchable = false,
  searchPlaceholder,
  menuClassName,
  getOptionAnilistUrl,
  triggerLabel,
  floatingMenu = false,
  allSelectedFilters = false,
  emptyFilters = false,
}: {
  label: string;
  /** Set when selecting every option still narrows results (e.g. AND-matched
   *  genres), so the chip stays highlighted. */
  allSelectedFilters?: boolean;
  /** Set when selecting nothing hides every item, so the empty chip is highlighted. */
  emptyFilters?: boolean;
  /** Replaces the "label · count" trigger text (e.g. a compact "3"). */
  triggerLabel?: ReactNode;
  /** Position the menu against the viewport so scroll containers don't clip it. */
  floatingMenu?: boolean;
  /** Optional tooltip on the chip trigger (e.g. filter semantics). */
  labelHint?: string;
  options: readonly T[];
  selected: readonly T[];
  onToggle: (value: T) => void;
  formatOption?: (value: T) => string;
  /** When set, replaces the default text span for each option row. */
  renderOption?: (value: T) => ReactNode;
  /** When set, middle-click on a row opens this AniList URL in a new tab. */
  getOptionAnilistUrl?: (value: T) => string | null;
  /** Optional muted one-line status at the top of the open menu. */
  menuStatus?: string;
  /** Optional bulk-set callback. When provided, the popover renders
   *  "Select all" + "Clear" buttons in a toolbar at the top. With an
   *  active search, "Select all visible" adds every currently listed
   *  unselected match to the existing selection; with no search (or
   *  when the chip is not searchable), "Select all" replaces the
   *  selection with the full options array. Clearing replaces it with
   *  []. Each button is disabled when its action would be a no-op. */
  onReplaceAll?: (values: readonly T[]) => void;
  /** When true, render a search input at the top of the menu (mirrors
   *  the voice-actor chip). Selected options always render above the
   *  search-filtered unselected list so toggling a selection off after
   *  a search doesn't make it disappear from view. */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Extra class(es) on the dropdown menu (e.g. `filter-chip-menu-wide`). */
  menuClassName?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // Ref wraps the whole chip (trigger + menu) so the outside-click
  // hook recognises a click on the trigger as "inside" — otherwise
  // the same mousedown that opens the menu would also fire the
  // outside-click handler and immediately close it again.
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));
  const menuStyle = useFloatingMenuStyle(floatingMenu, open, triggerRef, menuRef);
  // Persisted selections can outlive their options (e.g. genres saved from a
  // list that isn't loaded), so only selections the menu can show are counted.
  const optionSet = new Set<T>(options);
  const count = selected.filter((value) => optionSet.has(value)).length;
  const hasOptions = options.length > 0;

  // Format-or-stringify helper, used both for rendering and for the
  // search needle match so what the user types matches what they see.
  const formatOpt = (opt: T): string =>
    formatOption ? formatOption(opt) : String(opt);

  const optionLabel = (opt: T): ReactNode =>
    renderOption ? renderOption(opt) : <span>{formatOpt(opt)}</span>;

  const renderSelectableRow = (
    opt: T,
    checked: boolean,
    keyPrefix: string,
  ): ReactNode => (
    <FilterChipSelectableOption
      key={`${keyPrefix}${String(opt)}`}
      checked={checked}
      onToggle={() => onToggle(opt)}
      anilistUrl={getOptionAnilistUrl?.(opt)}
    >
      {optionLabel(opt)}
    </FilterChipSelectableOption>
  );

  // Split + filter only when we're actually rendering the menu — the
  // chip might never be opened in a session, no point doing work
  // upfront. Selected-on-top mirrors VoiceActorChip's contract.
  let selectedOptions: readonly T[] = options;
  let unselectedOptions: readonly T[] = [];
  const searchNeedle = searchable ? search.trim().toLowerCase() : '';
  if (searchable) {
    const selectedSet = new Set<T>(selected);
    selectedOptions = options.filter((o) => selectedSet.has(o));
    const restOptions = options.filter((o) => !selectedSet.has(o));
    unselectedOptions = searchNeedle
      ? restOptions.filter((o) => formatOpt(o).toLowerCase().includes(searchNeedle))
      : restOptions;
  }

  const allSelected =
    options.length > 0 &&
    options.every((opt) => selected.includes(opt));

  const selectAllValues = multiSelectChipBulkSelectValues(
    options,
    selected,
    unselectedOptions,
    searchable,
    searchNeedle,
  );
  const selectAllDisabled = multiSelectChipBulkSelectDisabled(
    options,
    selected,
    unselectedOptions,
    searchable,
    searchNeedle,
  );
  const selectAllLabel =
    searchable && searchNeedle ? 'Select all visible' : 'Select all';
  const selectAllTitle =
    searchable && searchNeedle
      ? 'Add every option that matches the current search'
      : 'Select every option';

  const narrowsWhenEmpty = emptyFilters && hasOptions;
  const chipCountLabel = multiSelectChipCountLabel(
    count,
    allSelected,
    allSelectedFilters,
    narrowsWhenEmpty,
  );

  return (
    <div
      ref={rootRef}
      className={`filter-chip ${isMultiSelectChipActive(count, allSelected, allSelectedFilters, narrowsWhenEmpty) ? 'active' : ''}`}
    >
      <button
        ref={triggerRef}
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        data-tooltip-help data-tooltip={labelHint}
        onClick={() => setOpen((x) => !x)}
        aria-label={triggerLabel === undefined ? undefined : label}
      >
        {triggerLabel ?? (
          <>
            {label}
            {chipCountLabel}
          </>
        )}
      </button>
      {open && (
        <div
          ref={menuRef}
          className={['filter-chip-menu', menuClassName]
            .filter(Boolean)
            .join(' ')}
          style={menuStyle}
          role="menu"
        >
          {(searchable && options.length > 0) ||
          (onReplaceAll && options.length > 0) ||
          menuStatus ? (
            <div className="filter-chip-menu-header">
              {searchable && options.length > 0 && (
                <input
                  type="search"
                  className="filter-chip-search"
                  placeholder={searchPlaceholder ?? `Search ${label}…`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  autoFocus
                />
              )}
              {onReplaceAll && options.length > 0 && (
                <div className="filter-chip-toolbar">
                  <TooltipButton
                    type="button"
                    className="filter-chip-action"
                    disabled={selectAllDisabled}
                    onClick={() => onReplaceAll(selectAllValues)}
                    data-tooltip-help data-tooltip={selectAllTitle}
                  >
                    {selectAllLabel}
                  </TooltipButton>
                  <TooltipButton
                    type="button"
                    className="filter-chip-action"
                    disabled={count === 0}
                    onClick={() => onReplaceAll([])}
                    data-tooltip-help data-tooltip="Clear the current selection"
                  >
                    Clear
                  </TooltipButton>
                </div>
              )}
              {menuStatus ? (
                <div className="filter-chip-menu-status">{menuStatus}</div>
              ) : null}
            </div>
          ) : null}
          <div className="filter-chip-menu-scroll">
            {options.length === 0 && (
              <div className="filter-chip-empty">(no options)</div>
            )}
            {searchable ? (
              <>
                {selectedOptions.map((opt) => renderSelectableRow(opt, true, 'sel-'))}
                {selectedOptions.length > 0 && unselectedOptions.length > 0 && (
                  <div className="filter-chip-divider" />
                )}
                {options.length > 0 &&
                  selectedOptions.length === 0 &&
                  unselectedOptions.length === 0 &&
                  searchNeedle && (
                  <div className="filter-chip-empty">(no matches)</div>
                )}
                {unselectedOptions.map((opt) =>
                  renderSelectableRow(opt, false, ''),
                )}
              </>
            ) : (
              options.map((opt) =>
                renderSelectableRow(opt, selected.includes(opt), ''),
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Normalized [min, max] emitted to callers after a drag step. */
export function sortedDualRangePair(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a];
}

/** Values passed to `onReplaceAll` from {@link MultiSelectChip}'s bulk-select button. */
export function multiSelectChipBulkSelectValues<T>(
  options: readonly T[],
  selected: readonly T[],
  matchingUnselected: readonly T[],
  searchable: boolean,
  searchNeedle: string,
): readonly T[] {
  if (searchable && searchNeedle) {
    return [...selected, ...matchingUnselected];
  }
  return options;
}

/** Whether {@link MultiSelectChip}'s bulk-select button should be disabled. */
export function multiSelectChipBulkSelectDisabled<T>(
  options: readonly T[],
  selected: readonly T[],
  matchingUnselected: readonly T[],
  searchable: boolean,
  searchNeedle: string,
): boolean {
  if (searchable && searchNeedle) {
    return matchingUnselected.length === 0;
  }
  return (
    options.length === 0 || options.every((opt) => selected.includes(opt))
  );
}

/**
 * Dual-handle range slider. Two `<input type="range">` are absolutely
 * positioned over a shared track + fill bar. Handles may cross while
 * dragging — the dragged thumb follows the pointer and start/end swap
 * once it moves past the anchored partner.
 *
 * The pointer-events trick: the range inputs cover the whole width
 * but only the thumb pseudo-elements re-enable pointer events, so
 * clicks land on whichever thumb the cursor is over (the underlying
 * fill/track are decoration only).
 */
/** Up/Right step forward one notch, Down/Left step back; other keys 0. */
export function arrowKeyStepDelta(key: string): -1 | 0 | 1 {
  if (key === 'ArrowUp' || key === 'ArrowRight') return 1;
  if (key === 'ArrowDown' || key === 'ArrowLeft') return -1;
  return 0;
}

export function DualRangeSlider({
  min,
  max,
  step = 1,
  value,
  onChange,
  ariaLabelMin,
  ariaLabelMax,
}: {
  min: number;
  max: number;
  step?: number;
  value: [number, number];
  onChange: (next: [number, number]) => void;
  ariaLabelMin?: string;
  ariaLabelMax?: string;
}): ReactNode {
  const [lo, hi] = value;
  const [activeHandle, setActiveHandle] = useState<'lo' | 'hi' | null>(null);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const dragAnchorRef = useRef(0);

  // Clamp into [min, max] for display — a stale chip state (e.g.
  // candidates changed and the stored bound is now outside the new
  // slider universe) shouldn't crash, just pin to the nearest edge.
  const safeLo = Math.min(Math.max(lo, min), max);
  const safeHi = Math.min(Math.max(hi, min), max);
  const span = Math.max(0, max - min);
  const disabled = span === 0;

  const endDrag = (): void => {
    setActiveHandle(null);
    setDragValue(null);
  };

  useEffect(() => {
    if (activeHandle === null) {
      return;
    }
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    return () => {
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    };
  }, [activeHandle]);

  let loThumb = safeLo;
  let hiThumb = safeHi;
  if (activeHandle === 'lo' && dragValue !== null) {
    loThumb = dragValue;
    hiThumb = dragAnchorRef.current;
  } else if (activeHandle === 'hi' && dragValue !== null) {
    hiThumb = dragValue;
    loThumb = dragAnchorRef.current;
  }

  const [fillLo, fillHi] = sortedDualRangePair(loThumb, hiThumb);
  const loPct = span === 0 ? 0 : ((fillLo - min) / span) * 100;
  const hiPct = span === 0 ? 100 : ((fillHi - min) / span) * 100;

  const beginLoDrag = (): void => {
    dragAnchorRef.current = safeHi;
    setActiveHandle('lo');
    setDragValue(safeLo);
  };

  const beginHiDrag = (): void => {
    dragAnchorRef.current = safeLo;
    setActiveHandle('hi');
    setDragValue(safeHi);
  };

  const handleLoChange = (v: number): void => {
    setDragValue(v);
    onChange(sortedDualRangePair(v, dragAnchorRef.current));
  };

  const handleHiChange = (v: number): void => {
    setDragValue(v);
    onChange(sortedDualRangePair(v, dragAnchorRef.current));
  };

  // Native range keyboard stepping would pair against a stale drag
  // anchor, so step explicitly against the current partner thumb.
  const handleArrowKey = (
    e: KeyboardEvent<HTMLInputElement>,
    handle: 'lo' | 'hi',
  ): void => {
    const delta = arrowKeyStepDelta(e.key);
    if (delta === 0 || disabled) return;
    e.preventDefault();
    const current = handle === 'lo' ? safeLo : safeHi;
    const partner = handle === 'lo' ? safeHi : safeLo;
    const next = Math.min(Math.max(current + delta * step, min), max);
    onChange(sortedDualRangePair(next, partner));
  };

  return (
    <div className={`dual-range-slider ${disabled ? 'disabled' : ''}`}>
      <div className="dual-range-track" />
      <div
        className="dual-range-fill"
        style={{ left: `${loPct}%`, right: `${100 - hiPct}%` }}
      />
      <input
        type="range"
        className={activeHandle === 'lo' ? 'dual-range-active' : undefined}
        min={min}
        max={max}
        step={step}
        value={loThumb}
        disabled={disabled}
        onPointerDown={beginLoDrag}
        onKeyDown={(e) => handleArrowKey(e, 'lo')}
        onChange={(e) => {
          handleLoChange(Number(e.target.value));
        }}
        aria-label={ariaLabelMin ?? 'range minimum'}
      />
      <input
        type="range"
        className={activeHandle === 'hi' ? 'dual-range-active' : undefined}
        min={min}
        max={max}
        step={step}
        value={hiThumb}
        disabled={disabled}
        onPointerDown={beginHiDrag}
        onKeyDown={(e) => handleArrowKey(e, 'hi')}
        onChange={(e) => {
          handleHiChange(Number(e.target.value));
        }}
        aria-label={ariaLabelMax ?? 'range maximum'}
      />
    </div>
  );
}

/**
 * Range chip for the season-year filter. The slider runs over option
 * indices rather than encoded calendar integers, so sparse paired
 * year selections skip every unselected year while retaining
 * season-level precision. Year-only number inputs flank the slider
 * for quick jumps to the nearest allowed year.
 *
 * Edge collapse: any time a handle is dragged or a year is typed
 * that puts the bound at the slider's extreme, the corresponding
 * chip-state field becomes `null` so the chip naturally toggles
 * back to "off" — keeps the UI's active vs inactive feel
 * symmetrical between slider drags and explicit clears.
 */
export function SeasonYearChip({
  options,
  min,
  max,
  onChange,
}: {
  options: readonly number[]; // encoded values, sorted ascending
  min: number | null;
  max: number | null;
  onChange: (patch: {
    seasonYearMin: number | null;
    seasonYearMax: number | null;
  }) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));
  const normalizedRange = normalizeSeasonYearRangeToOptions(options, min, max);
  const normalizedMin = normalizedRange.seasonYearMin;
  const normalizedMax = normalizedRange.seasonYearMax;
  const active = normalizedMin !== null || normalizedMax !== null;
  const label = active
    ? `seasonYear · ${rangeLabel(normalizedMin, normalizedMax, formatSeasonYear)}`
    : 'seasonYear';

  const hasOptions = options.length > 0;
  const firstOption = hasOptions ? options[0]! : 0;
  const lastOption = hasOptions ? options[options.length - 1]! : 0;
  const loIndex =
    normalizedMin === null
      ? 0
      : Math.max(0, options.indexOf(normalizedMin));
  const hiIndex =
    normalizedMax === null
      ? Math.max(0, options.length - 1)
      : Math.max(0, options.indexOf(normalizedMax));
  const lo = hasOptions ? options[loIndex]! : 0;
  const hi = hasOptions ? options[hiIndex]! : 0;
  const sliderMinYear = Math.floor(firstOption / 4);
  const sliderMaxYear = Math.floor(lastOption / 4);

  useEffect(() => {
    if (
      hasOptions &&
      (normalizedMin !== min || normalizedMax !== max)
    ) {
      onChange(normalizedRange);
    }
  }, [
    hasOptions,
    max,
    min,
    normalizedMax,
    normalizedMin,
    onChange,
  ]);

  // Year-only text state: the slider exposes season-level precision,
  // but the inputs deal in whole years to keep typing fast. Sync from
  // chip state via useEffect so external changes (slider drag, clear)
  // flow back to the inputs.
  const [minText, setMinText] = useState<string>(
    normalizedMin === null ? '' : String(Math.floor(lo / 4)),
  );
  const [maxText, setMaxText] = useState<string>(
    normalizedMax === null ? '' : String(Math.floor(hi / 4)),
  );
  useEffect(() => {
    setMinText(
      normalizedMin === null ? '' : String(Math.floor(lo / 4)),
    );
  }, [lo, normalizedMin]);
  useEffect(() => {
    setMaxText(
      normalizedMax === null ? '' : String(Math.floor(hi / 4)),
    );
  }, [hi, normalizedMax]);

  function parseYear(text: string): number | null | undefined {
    if (text === '') return null;
    const n = Number(text);
    if (!Number.isInteger(n)) return undefined; // reject
    return n;
  }

  function commitMin(): void {
    const parsed = parseYear(minText);
    if (parsed === undefined) {
      setMinText(
        normalizedMin === null ? '' : String(Math.floor(lo / 4)),
      );
      return;
    }
    if (parsed === null) {
      onChange({ seasonYearMin: null, seasonYearMax: normalizedMax });
      return;
    }
    const target = parsed * 4;
    const index = options.findIndex((option) => option >= target);
    const encoded = index < 0 ? lastOption : options[index]!;
    const nextMin = encoded === firstOption ? null : encoded;
    // Keep max >= min by pushing max up if the typed min outranges it.
    const nextMax =
      normalizedMax !== null &&
      nextMin !== null &&
      normalizedMax < nextMin
        ? nextMin
        : normalizedMax;
    onChange({ seasonYearMin: nextMin, seasonYearMax: nextMax });
  }

  function commitMax(): void {
    const parsed = parseYear(maxText);
    if (parsed === undefined) {
      setMaxText(
        normalizedMax === null ? '' : String(Math.floor(hi / 4)),
      );
      return;
    }
    if (parsed === null) {
      onChange({ seasonYearMin: normalizedMin, seasonYearMax: null });
      return;
    }
    const target = parsed * 4 + 3;
    let index = options.length - 1;
    while (index > 0 && options[index]! > target) {
      index -= 1;
    }
    const encoded = options[index]!;
    const nextMax = encoded === lastOption ? null : encoded;
    const nextMin =
      normalizedMin !== null &&
      nextMax !== null &&
      normalizedMin > nextMax
        ? nextMax
        : normalizedMin;
    onChange({ seasonYearMin: nextMin, seasonYearMax: nextMax });
  }

  function onSliderChange([newLoIndex, newHiIndex]: [number, number]): void {
    onChange({
      seasonYearMin:
        newLoIndex === 0 ? null : options[newLoIndex]!,
      seasonYearMax:
        newHiIndex === options.length - 1 ? null : options[newHiIndex]!,
    });
  }

  // Arrow keys in a year input step that bound one season instead of
  // one year; the other bound is pushed along if they would cross.
  function onYearInputKeyDown(
    e: KeyboardEvent<HTMLInputElement>,
    bound: 'min' | 'max',
  ): void {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
      return;
    }
    const delta = arrowKeyStepDelta(e.key);
    if (delta === 0) return;
    e.preventDefault();
    const lastIndex = options.length - 1;
    const clampIndex = (index: number): number =>
      Math.min(Math.max(index, 0), lastIndex);
    if (bound === 'min') {
      const nextLo = clampIndex(loIndex + delta);
      onSliderChange([nextLo, Math.max(hiIndex, nextLo)]);
    } else {
      const nextHi = clampIndex(hiIndex + delta);
      onSliderChange([Math.min(loIndex, nextHi), nextHi]);
    }
  }

  return (
    <div ref={rootRef} className={`filter-chip ${active ? 'active' : ''}`}>
      <button
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        data-tooltip-help data-tooltip="Filter by season + year range"
      >
        {label}
      </button>
      {open && (
        <div className="filter-chip-menu filter-chip-menu-wide" role="menu">
          {!hasOptions ? (
            <div className="filter-chip-empty">
              (no candidates have a known season + year)
            </div>
          ) : (
            <>
              <div className="filter-chip-slider-row">
                <input
                  type="number"
                  min={sliderMinYear}
                  max={sliderMaxYear}
                  step={1}
                  value={minText}
                  onChange={(e) => setMinText(e.target.value)}
                  onBlur={commitMin}
                  onKeyDown={(e) => onYearInputKeyDown(e, 'min')}
                  className="filter-chip-slider-input"
                  placeholder={String(sliderMinYear)}
                  aria-label="season-year minimum (year)"
                />
                <DualRangeSlider
                  min={0}
                  max={options.length - 1}
                  value={[loIndex, hiIndex]}
                  onChange={onSliderChange}
                  ariaLabelMin="season-year range minimum"
                  ariaLabelMax="season-year range maximum"
                />
                <input
                  type="number"
                  min={sliderMinYear}
                  max={sliderMaxYear}
                  step={1}
                  value={maxText}
                  onChange={(e) => setMaxText(e.target.value)}
                  onBlur={commitMax}
                  onKeyDown={(e) => onYearInputKeyDown(e, 'max')}
                  className="filter-chip-slider-input"
                  placeholder={String(sliderMaxYear)}
                  aria-label="season-year maximum (year)"
                />
              </div>
              {/* Decoded season+year labels under the slider — the
                  year-only inputs hide the season precision available
                  via the slider drag, so surface it explicitly. */}
              <div className="filter-chip-slider-labels">
                <span>{formatSeasonYear(lo)}</span>
                <span>{formatSeasonYear(hi)}</span>
              </div>
              {active && (
                <button
                  type="button"
                  className="filter-chip-action"
                  onClick={() =>
                    onChange({ seasonYearMin: null, seasonYearMax: null })
                  }
                >
                  Clear range
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Per-user-score chip. The label stays "score" (the user has it
 * memorised) but the underlying semantics filter on the USER's own
 * AniList score, not the community `mean_score`. A tooltip on the
 * chip button clarifies this when the user hovers.
 *
 * Two layered controls:
 *   1. Rated / Unrated multi-select. This is the dominant control —
 *      it routes items into the rated vs unrated bucket BEFORE the
 *      slider is evaluated. Both selected (the default) means no
 *      rated/unrated filter; selecting only Unrated disables the
 *      slider (it'd be meaningless — unrated items have score 0 by
 *      definition). Deselecting both is treated as "both selected"
 *      (show everything), so the canonical state never lands on an
 *      empty/no-results bucket — see {@link toggleScoreBucket}.
 *   2. Dual-handle range slider (1..100) flanked by typed inputs.
 *      Only filters the rated bucket. The slider universe starts at 1
 *      because score=0 means "unrated" — that case is handled by the
 *      buckets, not the range. Slider edges (1 for min, 100 for max)
 *      collapse to null so the chip naturally turns off when dragged
 *      to the extreme.
 */
/**
 * Flip one of the two score buckets (rated / unrated) and map the
 * resulting selection back onto the canonical `userScoreInclude`
 * enum. The UI presents these as an independent multi-select, but the
 * three meaningful states collapse exactly onto the existing enum:
 *   - both selected   → 'any'  (no rated/unrated filter)
 *   - rated only      → 'rated'
 *   - unrated only    → 'unrated'
 *   - neither selected→ 'any'  (treated as "show both")
 * Keeping the enum means the filter engine, summary label, and tests
 * are untouched — only the chip presentation changes. When the result
 * no longer shows rated items the score range is zeroed, since the
 * slider only applies to the rated subset.
 */
/**
 * Standalone shape consumed by the reusable {@link ScoreRangeChip}.
 * Structurally identical to the relevant slice of
 * {@link AnilistFilterChipState}, but declared here without the
 * AniList tie-in so callers outside the sort flow (e.g. the
 * Franchise Scores tool panel) can host the chip with their own
 * form state.
 */
export type ScoreRangeChipState = {
  userScoreInclude: 'any' | 'rated' | 'unrated';
  scoreMin: number | null;
  scoreMax: number | null;
};

export function toggleScoreBucket(
  pill: ScoreRangeChipState['userScoreInclude'],
  bucket: 'rated' | 'unrated',
): Partial<ScoreRangeChipState> {
  const selected = {
    rated: pill === 'any' || pill === 'rated',
    unrated: pill === 'any' || pill === 'unrated',
  };
  selected[bucket] = !selected[bucket];

  let next: AnilistFilterChipState['userScoreInclude'];
  if (selected.rated && selected.unrated) {
    next = 'any';
  } else if (selected.rated) {
    next = 'rated';
  } else if (selected.unrated) {
    next = 'unrated';
  } else {
    next = 'any';
  }

  if (next === 'unrated') {
    return { userScoreInclude: next, scoreMin: null, scoreMax: null };
  }
  return { userScoreInclude: next };
}

/**
 * Exported so non-sort surfaces (e.g. the Franchise Scores tool panel)
 * can reuse the same chip without re-implementing the rated/unrated
 * pill + dual-range slider plumbing. The state type
 * ({@link ScoreRangeChipState}) is decoupled from
 * {@link AnilistFilterChipState} so external hosts don't pull in
 * unrelated AniList chip fields.
 */
export function ScoreRangeChip({
  pill,
  min,
  max,
  onChange,
  mode,
  onModeChange,
}: {
  pill: ScoreRangeChipState['userScoreInclude'];
  min: number | null;
  max: number | null;
  onChange: (patch: Partial<ScoreRangeChipState>) => void;
  /** Multi-user hosts: "one person" (any) vs "everyone" (all) must match. */
  mode?: 'any' | 'all';
  onModeChange?: (mode: 'any' | 'all') => void;
}): ReactNode {
  const SLIDER_MIN = 1;
  const SLIDER_MAX = 100;

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));
  const rangeActive = min !== null || max !== null;
  const pillActive = pill !== 'any';
  const active = pillActive || rangeActive;

  // Pill takes precedence in the chip's short label: "score · rated"
  // is more informative than "score · 60–80" when both are set, and
  // the user can see the range expanded in the menu anyway.
  let label = 'score';
  if (pill === 'rated') {
    label = rangeActive
      ? `score · rated, ${rangeLabel(min, max, String)}`
      : 'score · rated';
  } else if (pill === 'unrated') {
    label = 'score · unrated';
  } else if (rangeActive) {
    label = `score · ${rangeLabel(min, max, String)}`;
  }

  const sliderDisabled = pill === 'unrated';
  const lo = min ?? SLIDER_MIN;
  const hi = max ?? SLIDER_MAX;

  // Local string state for the inputs so users can type freely
  // (e.g. clear the field, type "65") without us coercing "" to 0
  // on every keystroke. Sync to chip state only on blur / Enter or
  // when the value is a valid integer in range.
  const [minText, setMinText] = useState<string>(min === null ? '' : String(min));
  const [maxText, setMaxText] = useState<string>(max === null ? '' : String(max));
  useEffect(() => {
    setMinText(min === null ? '' : String(min));
  }, [min]);
  useEffect(() => {
    setMaxText(max === null ? '' : String(max));
  }, [max]);

  function parseBound(text: string): number | null | undefined {
    if (text === '') return null;
    const n = Number(text);
    if (!Number.isFinite(n) || n < SLIDER_MIN || n > SLIDER_MAX) return undefined;
    return Math.round(n);
  }

  function commitMin(): void {
    const parsed = parseBound(minText);
    if (parsed === undefined) {
      setMinText(min === null ? '' : String(min));
      return;
    }
    // Collapse the slider edge (1) to null so the chip naturally
    // turns off — `>= 1` is a no-op filter on a 1..100 range.
    const collapsed = parsed === SLIDER_MIN ? null : parsed;
    // Don't let a typed min silently overshoot the current max — push
    // max up to match so the user's range is still self-consistent.
    const nextMax = max !== null && collapsed !== null && max < collapsed ? collapsed : max;
    onChange({ scoreMin: collapsed, scoreMax: nextMax });
  }

  function commitMax(): void {
    const parsed = parseBound(maxText);
    if (parsed === undefined) {
      setMaxText(max === null ? '' : String(max));
      return;
    }
    const collapsed = parsed === SLIDER_MAX ? null : parsed;
    const nextMin = min !== null && collapsed !== null && min > collapsed ? collapsed : min;
    onChange({ scoreMin: nextMin, scoreMax: collapsed });
  }

  function onSliderChange([newLo, newHi]: [number, number]): void {
    onChange({
      scoreMin: newLo === SLIDER_MIN ? null : newLo,
      scoreMax: newHi === SLIDER_MAX ? null : newHi,
    });
  }

  return (
    <div ref={rootRef} className={`filter-chip ${active ? 'active' : ''}`}>
      <button
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        data-tooltip-help data-tooltip={'user score — your personal score from your AniList list (1–100). Items with score 0 or no list entry are unrated.'}
      >
        {label}
      </button>
      {open && (
        <div className="filter-chip-menu filter-chip-menu-wide" role="menu">
          {/* Multi-select buckets: Rated / Unrated. Both selected (the
              default) means no rated/unrated filter; deselecting one
              narrows to the other. Deselecting both is treated as
              "both selected" — see toggleScoreBucket. */}
          {mode && onModeChange && (
            <div className="filter-chip-range-row">
              <div className="filter-chip-segmented filter-chip-segmented-fill">
                <button
                  type="button"
                  className={mode === 'any' ? 'active' : ''}
                  aria-pressed={mode === 'any'}
                  onClick={() => onModeChange('any')}
                  data-tooltip-help data-tooltip="Pass when at least one person matches; others may be unrated"
                >
                  One person
                </button>
                <button
                  type="button"
                  className={mode === 'all' ? 'active' : ''}
                  aria-pressed={mode === 'all'}
                  onClick={() => onModeChange('all')}
                  data-tooltip-help data-tooltip="Pass only when every person with the show matches"
                >
                  Everyone
                </button>
              </div>
            </div>
          )}
          <div className="filter-chip-range-row">
            <div className="filter-chip-segmented filter-chip-segmented-fill">
              <button
                type="button"
                className={pill === 'any' || pill === 'rated' ? 'active' : ''}
                aria-pressed={pill === 'any' || pill === 'rated'}
                onClick={() => onChange(toggleScoreBucket(pill, 'rated'))}
                data-tooltip-help data-tooltip="Items with a score > 0 in your AniList list"
              >
                Rated
              </button>
              <button
                type="button"
                className={pill === 'any' || pill === 'unrated' ? 'active' : ''}
                aria-pressed={pill === 'any' || pill === 'unrated'}
                onClick={() => onChange(toggleScoreBucket(pill, 'unrated'))}
                data-tooltip-help data-tooltip="Items you haven't scored yet (or that aren't on your list)"
              >
                Unrated
              </button>
            </div>
          </div>
          <div
            className={`filter-chip-slider-row ${sliderDisabled ? 'filter-chip-disabled' : ''}`}
            data-tooltip-help data-tooltip-focus data-tooltip={
              sliderDisabled
                ? 'Range is ignored when showing only unrated items'
                : undefined
            }
          >
            <input
              type="number"
              min={SLIDER_MIN}
              max={SLIDER_MAX}
              step={1}
              value={minText}
              onChange={(e) => setMinText(e.target.value)}
              onBlur={commitMin}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              className="filter-chip-slider-input"
              placeholder={String(SLIDER_MIN)}
              aria-label="score minimum"
              disabled={sliderDisabled}
            />
            <DualRangeSlider
              min={SLIDER_MIN}
              max={SLIDER_MAX}
              value={[lo, hi]}
              onChange={onSliderChange}
              ariaLabelMin="score range minimum"
              ariaLabelMax="score range maximum"
            />
            <input
              type="number"
              min={SLIDER_MIN}
              max={SLIDER_MAX}
              step={1}
              value={maxText}
              onChange={(e) => setMaxText(e.target.value)}
              onBlur={commitMax}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              className="filter-chip-slider-input"
              placeholder={String(SLIDER_MAX)}
              aria-label="score maximum"
              disabled={sliderDisabled}
            />
          </div>
          {active && (
            <button
              type="button"
              className="filter-chip-action"
              onClick={() =>
                onChange({
                  userScoreInclude: 'any',
                  scoreMin: null,
                  scoreMax: null,
                })
              }
            >
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const LIST_DATE_FIELD_BUTTONS: ReadonlyArray<{ field: ListDateField; label: string; title: string }> = [
  {
    field: 'active',
    label: 'Active',
    title:
      'On the go at some point in the range: started on or before the range end, and finished on or after the range start. Entries with no finish date (watching, paused, dropped) count as still going. e.g. started 2022/12, finished 2024/03 passes 2023/01 — 2023/12.',
  },
  { field: 'started', label: 'Started', title: 'Your list start date falls in the range' },
  { field: 'completed', label: 'Finished', title: 'Your list finish date falls in the range' },
];

/**
 * "watch dates" / "read dates" chip: filters on the user's own list-entry dates. Same
 * layout as {@link ScoreRangeChip}; the slider runs over indices into
 * `options` (like {@link SeasonYearChip}) so months nobody has dates in
 * are skipped. Slider edges collapse to null, and with no range set the
 * chip is a passthrough. Undated entries are hidden whenever a range is set.
 */
export function ListDateChip({
  options,
  value,
  onChange,
  mode,
  onModeChange,
  mediaType,
}: {
  /** Encoded months from {@link listDateOptions}, sorted ascending. */
  options: readonly number[];
  value: ListDateFilterState;
  onChange: (patch: Partial<ListDateFilterState>) => void;
  /** Multi-user hosts: "one person" (any) vs "everyone" (all) must match. */
  mode?: 'any' | 'all';
  onModeChange?: (mode: 'any' | 'all') => void;
  /** MANGA names the chip "read dates"; anything else "watch dates". */
  mediaType?: 'ANIME' | 'MANGA' | null;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));
  const { listDateField: field, listDateMin: min, listDateMax: max } = value;
  const active = listDateFilterActive(value);
  const name = listDateChipName(mediaType);
  const label = active
    ? `${name} · ${LIST_DATE_FIELD_LABELS[field]} ${rangeLabel(min, max, formatListMonth)}`
    : name;

  const hasOptions = options.length > 0;
  const lastIndex = Math.max(0, options.length - 1);
  const firstOption = hasOptions ? options[0]! : 0;
  const lastOption = hasOptions ? options[lastIndex]! : 0;
  const firstAtOrAfterMin = min === null ? 0 : options.findIndex((option) => option >= min);
  const loIndex = firstAtOrAfterMin === -1 ? lastIndex : firstAtOrAfterMin;
  let hiIndex = lastIndex;
  if (max !== null) {
    while (hiIndex > 0 && options[hiIndex]! > max) hiIndex -= 1;
  }

  // The boxes show only the year; the exact months are labelled under the slider.
  const boundText = (bound: number | null): string =>
    bound === null ? '' : String(listMonthYear(bound));
  const [minText, setMinText] = useState<string>(boundText(min));
  const [maxText, setMaxText] = useState<string>(boundText(max));
  useEffect(() => setMinText(boundText(min)), [min]);
  useEffect(() => setMaxText(boundText(max)), [max]);

  /** Sets the start (or end), collapsing the slider edge to null and pushing the other bound along. */
  function setBound(bound: 'min' | 'max', value: number | null): void {
    if (bound === 'min') {
      const next = value === null || value <= firstOption ? null : value;
      const nextMax = max !== null && next !== null && max < next ? next : max;
      onChange({ listDateMin: next, listDateMax: nextMax });
      setMinText(boundText(next));
    } else {
      const next = value === null || value >= lastOption ? null : value;
      const nextMin = min !== null && next !== null && min > next ? next : min;
      onChange({ listDateMin: nextMin, listDateMax: next });
      setMaxText(boundText(next));
    }
  }

  function commit(bound: 'min' | 'max'): void {
    const text = bound === 'min' ? minText : maxText;
    const current = bound === 'min' ? min : max;
    const parsed = parseListMonth(text, bound === 'min' ? 'start' : 'end');
    // A blurred box still showing the bound's own year keeps the bound's month.
    const unchangedYear = current !== null && text.trim() === boundText(current);
    if (parsed === undefined || unchangedYear) {
      (bound === 'min' ? setMinText : setMaxText)(boundText(current));
      return;
    }
    setBound(bound, parsed);
  }

  /** Up / Right steps one calendar month later, Down / Left one earlier, within the slider's span. */
  function onBoxKeyDown(e: KeyboardEvent<HTMLInputElement>, bound: 'min' | 'max'): void {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
      return;
    }
    const delta = arrowKeyStepDelta(e.key);
    if (delta === 0) return;
    e.preventDefault();
    const current = bound === 'min' ? (min ?? firstOption) : (max ?? lastOption);
    setBound(bound, Math.min(Math.max(current + delta, firstOption), lastOption));
  }

  function onSliderChange([newLo, newHi]: [number, number]): void {
    onChange({
      listDateMin: newLo === 0 ? null : options[newLo]!,
      listDateMax: newHi === lastIndex ? null : options[newHi]!,
    });
  }

  const clear = (): void => onChange({ listDateMin: null, listDateMax: null });

  return (
    <div ref={rootRef} className={`filter-chip ${active ? 'active' : ''}`}>
      <button
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        onContextMenu={(e) => {
          if (!active) return;
          e.preventDefault();
          clear();
        }}
        data-tooltip-help data-tooltip={`${name} — your list's start / finish dates. Undated entries are hidden while a range is set. Right-click to clear.`}
      >
        {label}
      </button>
      {open && (
        <div className="filter-chip-menu filter-chip-menu-wide" role="menu">
          {mode && onModeChange && (
            <div className="filter-chip-range-row">
              <div className="filter-chip-segmented filter-chip-segmented-fill">
                <button
                  type="button"
                  className={mode === 'any' ? 'active' : ''}
                  aria-pressed={mode === 'any'}
                  onClick={() => onModeChange('any')}
                  data-tooltip-help data-tooltip="Pass when at least one person's dates match"
                >
                  One person
                </button>
                <button
                  type="button"
                  className={mode === 'all' ? 'active' : ''}
                  aria-pressed={mode === 'all'}
                  onClick={() => onModeChange('all')}
                  data-tooltip-help data-tooltip="Pass only when every person with the show matches"
                >
                  Everyone
                </button>
              </div>
            </div>
          )}
          <div className="filter-chip-range-row">
            <div className="filter-chip-segmented filter-chip-segmented-fill">
              {LIST_DATE_FIELD_BUTTONS.map((button) => (
                <button
                  key={button.field}
                  type="button"
                  className={field === button.field ? 'active' : ''}
                  aria-pressed={field === button.field}
                  onClick={() => onChange({ listDateField: button.field })}
                  data-tooltip-help data-tooltip={button.title}
                >
                  {button.label}
                </button>
              ))}
            </div>
          </div>
          {!hasOptions ? (
            <div className="filter-chip-empty">(no list entries have dates)</div>
          ) : (
            <>
            <div className="filter-chip-slider-row">
              <input
                type="text"
                inputMode="numeric"
                value={minText}
                onChange={(e) => setMinText(e.target.value)}
                onBlur={() => commit('min')}
                onKeyDown={(e) => onBoxKeyDown(e, 'min')}
                className="filter-chip-slider-input"
                placeholder={String(listMonthYear(firstOption))}
                aria-label={`${name} from (year, or YYYYMM)`}
                data-tooltip-help data-tooltip="Type a year, or 202610 / 2026-10 for a month. Arrow keys step one month."
              />
              <DualRangeSlider
                min={0}
                max={lastIndex}
                value={[loIndex, Math.max(loIndex, hiIndex)]}
                onChange={onSliderChange}
                ariaLabelMin={`${name} range start`}
                ariaLabelMax={`${name} range end`}
              />
              <input
                type="text"
                inputMode="numeric"
                value={maxText}
                onChange={(e) => setMaxText(e.target.value)}
                onBlur={() => commit('max')}
                onKeyDown={(e) => onBoxKeyDown(e, 'max')}
                className="filter-chip-slider-input"
                placeholder={String(listMonthYear(lastOption))}
                aria-label={`${name} to (year, or YYYYMM)`}
                data-tooltip-help data-tooltip="Type a year, or 202610 / 2026-10 for a month. Arrow keys step one month."
              />
            </div>
            <div className="filter-chip-slider-labels">
              <span>{formatListMonth(min ?? firstOption)}</span>
              <span>{formatListMonth(max ?? lastOption)}</span>
            </div>
            </>
          )}
          {hasOptions && active && (
            <button type="button" className="filter-chip-action" onClick={clear}>
              Clear range
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** "60-90" / "≥ 60" / "≤ 90" depending on which bounds are present.
 *  Assumes the caller has already filtered out the both-null case. */
export function rangeLabel<T>(
  min: T | null,
  max: T | null,
  format: (v: T) => string,
): string {
  if (min !== null && max !== null) return `${format(min)} — ${format(max)}`;
  if (min !== null) return `≥ ${format(min)}`;
  if (max !== null) return `≤ ${format(max)}`;
  return '';
}

export type TagMark = 'none' | 'include' | 'exclude';

export type TagSelection = { tagNames: string[]; tagExclude: string[] };

export function tagMarkOf(selection: TagSelection, name: string): TagMark {
  if (selection.tagNames.includes(name)) return 'include';
  if (selection.tagExclude.includes(name)) return 'exclude';
  return 'none';
}

/** Sets `names` to `mark`, keeping each tag in at most one of include / exclude. */
export function markTags(
  selection: TagSelection,
  names: readonly string[],
  mark: TagMark,
): TagSelection {
  const drop = new Set(names);
  const tagNames = selection.tagNames.filter((n) => !drop.has(n));
  const tagExclude = selection.tagExclude.filter((n) => !drop.has(n));
  if (mark === 'include') tagNames.push(...names);
  if (mark === 'exclude') tagExclude.push(...names);
  return { tagNames, tagExclude };
}

const TAG_MARK_CYCLE: readonly TagMark[] = ['none', 'include', 'exclude'];

/** Left-click steps none → include → exclude → none; right-click steps back. */
export function cycleTagMark(
  selection: TagSelection,
  name: string,
  direction: 'forward' | 'back',
): TagSelection {
  const index = TAG_MARK_CYCLE.indexOf(tagMarkOf(selection, name));
  const step = direction === 'forward' ? 1 : TAG_MARK_CYCLE.length - 1;
  return markTags(selection, [name], TAG_MARK_CYCLE[(index + step) % TAG_MARK_CYCLE.length]!);
}

/** "tag · 2 ✓ · 1 ✗ · AND, rank ≥ 60"; each part only when set. */
export function tagFilterChipLabel(
  selection: TagSelection,
  mode: TagFilterMode,
  minRank: number,
): string {
  const parts: string[] = [];
  if (selection.tagNames.length > 0) parts.push(`${selection.tagNames.length} ✓`);
  if (selection.tagExclude.length > 0) parts.push(`${selection.tagExclude.length} ✗`);
  const options: string[] = [];
  if (mode === 'and') options.push('AND');
  if (minRank > 0) options.push(`rank ≥ ${minRank}`);
  if (options.length > 0) parts.push(options.join(', '));
  return parts.length > 0 ? `tag · ${parts.join(' · ')}` : 'tag';
}

/**
 * Combined tag chip for the sorter filter bar: tri-state rows (✓ include,
 * ✗ exclude) plus the OR / AND mode and min rank from {@link TagOptionsChip}.
 * Marked rows stay pinned on top while searching. "Select all" marks the
 * visible tags ✓; right-click it to mark them ✗ instead.
 */
export function TagFilterChip({
  options,
  tagNames,
  tagExclude,
  mode,
  minRank,
  onChange,
}: {
  options: readonly string[];
  tagNames: readonly string[];
  tagExclude: readonly string[];
  mode: TagFilterMode;
  minRank: number;
  onChange: (patch: Partial<TagSelection> & { tagMode?: TagFilterMode; tagMinRank?: number }) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  const selection: TagSelection = { tagNames: [...tagNames], tagExclude: [...tagExclude] };
  const markedCount = tagNames.length + tagExclude.length;
  const active = markedCount > 0 || mode !== 'or' || minRank > 0;
  const needle = search.trim().toLowerCase();
  const marked = options.filter((n) => tagNames.includes(n) || tagExclude.includes(n));
  const unmarked = options.filter(
    (n) => !tagNames.includes(n) && !tagExclude.includes(n) && (!needle || n.toLowerCase().includes(needle)),
  );
  const bulkTargets = needle ? options.filter((n) => n.toLowerCase().includes(needle)) : options;
  const bulkDisabled = (mark: TagMark): boolean =>
    bulkTargets.length === 0 || bulkTargets.every((n) => tagMarkOf(selection, n) === mark);

  const bulkMark = (mark: TagMark): void => {
    if (bulkDisabled(mark)) return;
    onChange(markTags(selection, bulkTargets, mark));
  };

  const renderRow = (name: string): ReactNode => {
    const mark = tagMarkOf(selection, name);
    const stateLabel = { none: 'not set', include: 'included', exclude: 'excluded' }[mark];
    return (
      <button
        key={name}
        type="button"
        role="menuitemcheckbox"
        aria-checked={mark === 'none' ? false : mark === 'include' ? true : 'mixed'}
        aria-label={`${name}: ${stateLabel}`}
        className={`filter-chip-option filter-chip-tristate filter-chip-tristate--${mark}`}
        onClick={() => onChange(cycleTagMark(selection, name, 'forward'))}
        onContextMenu={(e) => {
          e.preventDefault();
          onChange(cycleTagMark(selection, name, 'back'));
        }}
        data-tooltip-help data-tooltip="Include → exclude → off"
      >
        <span className="filter-chip-tristate-box" aria-hidden>
          {mark !== 'none' && (
            <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              {mark === 'include' ? <path d="M2 5.2 4.2 7.4 8 2.8" strokeLinejoin="round" /> : <path d="M2.5 2.5l5 5m0-5-5 5" />}
            </svg>
          )}
        </span>
        <span className="filter-chip-option-text">{name}</span>
      </button>
    );
  };

  return (
    <div ref={rootRef} className={`filter-chip ${active ? 'active' : ''}`}>
      <button
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        data-tooltip-help data-tooltip="Tags: click a tag to include (✓), again to exclude (✗)"
      >
        {tagFilterChipLabel(selection, mode, minRank)}
      </button>
      {open && (
        <div className={`filter-chip-menu ${FILTER_CHIP_MENU_CAPPED_CLASS}`} role="menu">
          <div className="filter-chip-menu-header">
            {options.length > 0 && (
              <input
                type="search"
                className="filter-chip-search"
                placeholder="Search tags…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                autoFocus
              />
            )}
            <div className="filter-chip-range-row">
              <span>mode</span>
              <div className="filter-chip-segmented">
                <button
                  type="button"
                  className={mode === 'or' ? 'active' : ''}
                  onClick={() => onChange({ tagMode: 'or' })}
                >
                  OR
                </button>
                <button
                  type="button"
                  className={mode === 'and' ? 'active' : ''}
                  onClick={() => onChange({ tagMode: 'and' })}
                >
                  AND
                </button>
              </div>
            </div>
            <label className="filter-chip-range-row">
              <span>rank ≥</span>
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                value={minRank}
                onChange={(e) => onChange({ tagMinRank: Number(e.target.value) || 0 })}
                className="filter-chip-number"
              />
            </label>
            {options.length > 0 && (
              <div className="filter-chip-toolbar">
                <TooltipButton
                  type="button"
                  className="filter-chip-action"
                  disabled={bulkDisabled('include') && bulkDisabled('exclude')}
                  onClick={() => bulkMark('include')}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    bulkMark('exclude');
                  }}
                  data-tooltip-help data-tooltip={`${needle ? 'Include every tag that matches the search' : 'Include every tag'}. Right-click to exclude them instead.`}
                >
                  {needle ? 'Select all visible' : 'Select all'}
                </TooltipButton>
                <TooltipButton
                  type="button"
                  className="filter-chip-action"
                  disabled={markedCount === 0}
                  onClick={() => onChange({ tagNames: [], tagExclude: [] })}
                  data-tooltip-help data-tooltip="Clear every included and excluded tag"
                >
                  Clear
                </TooltipButton>
              </div>
            )}
          </div>
          <div className="filter-chip-menu-scroll">
            {options.length === 0 && <div className="filter-chip-empty">(no options)</div>}
            {marked.map(renderRow)}
            {marked.length > 0 && unmarked.length > 0 && <div className="filter-chip-divider" />}
            {options.length > 0 && marked.length === 0 && unmarked.length === 0 && needle && (
              <div className="filter-chip-empty">(no matches)</div>
            )}
            {unmarked.map(renderRow)}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Combined tag-options chip: tag combination mode (OR / AND) and the
 * min rank threshold for both the `tag` and the (implicit) `exclude
 * tag` chips. Kept separate from the `tag` chip itself so the tag
 * dropdown stays focused on name selection.
 */
export function TagOptionsChip({
  mode,
  minRank,
  onChange,
  showModeToggle = true,
}: {
  mode: TagFilterMode;
  minRank: number;
  onChange: (patch: {
    tagMode?: TagFilterMode;
    tagMinRank?: number;
  }) => void;
  /** When false, only min rank is shown (e.g. Stats genres/tags charts). */
  showModeToggle?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));
  // "Active" when the user has nudged either control off its default
  // (OR mode + rank 0). Note that tagoption ALONE doesn't affect the
  // SQL output unless `tagNames` is also non-empty — but we still
  // surface "active" here so the user sees their non-default setting
  // even with no tags selected (otherwise the chip silently looks
  // off and they might re-set it later).
  const active = showModeToggle
    ? mode !== 'or' || minRank > 0
    : minRank > 0;
  const label = active
    ? showModeToggle
      ? `tag options · ${mode.toUpperCase()}${minRank > 0 ? `, rank ≥ ${minRank}` : ''}`
      : `tag options${minRank > 0 ? ` · rank ≥ ${minRank}` : ''}`
    : 'tag options';

  return (
    <div ref={rootRef} className={`filter-chip ${active ? 'active' : ''}`}>
      <button
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        data-tooltip-help data-tooltip={
          showModeToggle
            ? 'Tag combination mode and minimum rank'
            : 'Minimum AniList tag rank'
        }
      >
        {label}
      </button>
      {open && (
        <div className="filter-chip-menu" role="menu">
          {showModeToggle ? (
            <div className="filter-chip-range-row">
              <span>mode</span>
              <div className="filter-chip-segmented">
                <button
                  type="button"
                  className={mode === 'or' ? 'active' : ''}
                  onClick={() => onChange({ tagMode: 'or' })}
                >
                  OR
                </button>
                <button
                  type="button"
                  className={mode === 'and' ? 'active' : ''}
                  onClick={() => onChange({ tagMode: 'and' })}
                >
                  AND
                </button>
              </div>
            </div>
          ) : null}
          <label className="filter-chip-range-row">
            <span>rank ≥</span>
            <input
              type="number"
              min={0}
              max={100}
              step={5}
              value={minRank}
              onChange={(e) =>
                onChange({ tagMinRank: Number(e.target.value) || 0 })
              }
              className="filter-chip-number"
            />
          </label>
        </div>
      )}
    </div>
  );
}

/**
 * Voice-actor chip. Differs from MultiSelectChip in two ways:
 *   - An inline search input narrows the dropdown (VA universes can
 *     run into the hundreds even for a single slot).
 *   - A footer slot exposes the cached-cast count + the bulk-expand
 *     trigger so the user can see (and act on) the lazy-loading
 *     limitation without leaving the chip.
 *
 * Selected VAs are always shown at the top of the dropdown even when
 * they don't match the active search — otherwise toggling a selection
 * off after typing a different name would silently disappear from
 * view.
 */
function VoiceActorChip({
  options,
  selected,
  onToggle,
  onReplaceAll,
  selectedRoles,
  onToggleRole,
  cachedCount,
  totalCount,
  onBulkExpand,
  bulkExpandStatus,
}: {
  options: readonly VoiceActorOption[];
  selected: readonly number[];
  onToggle: (id: number) => void;
  onReplaceAll: (ids: number[]) => void;
  /** Active role refinement. Empty = "any role". */
  selectedRoles: readonly AnilistCharacterRole[];
  onToggleRole: (role: AnilistCharacterRole) => void;
  cachedCount: number;
  totalCount: number;
  onBulkExpand: () => void;
  bulkExpandStatus: BulkExpandStatus;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  useClickOutside(rootRef, open, () => setOpen(false));

  const needle = search.trim().toLowerCase();
  const selectedSet = new Set(selected);
  const selectedOptions = options.filter((o) => selectedSet.has(o.id));
  const unselectedOptions = options.filter((o) => !selectedSet.has(o.id));
  const matchingUnselected = needle
    ? unselectedOptions.filter((o) =>
        // Match every stored name variant (full + native), not just the
        // displayed label, so searching a romaji name finds a VA shown
        // in native script and vice versa.
        (o.searchTokens.length > 0 ? o.searchTokens : [o.name]).some((token) =>
          token.toLowerCase().includes(needle),
        ),
      )
    : unselectedOptions;

  const count = selected.length;
  const roleSet = new Set(selectedRoles);
  // Chip-summary suffix mirrors the popover state: VA count plus,
  // when role refinement is active, a compact tag like "·MAIN".
  // Showing it on the button (not just in the menu) prevents the
  // user from forgetting an active role filter after closing.
  const roleSummary =
    selectedRoles.length === 0
      ? ''
      : ` · ${selectedRoles
          .map((r) => r.slice(0, 3).toUpperCase())
          .join('+')}`;
  const uncachedCount = Math.max(0, totalCount - cachedCount);
  return (
    <div
      ref={rootRef}
      className={`filter-chip ${count > 0 ? 'active' : ''}`}
    >
      <button
        type="button"
        className="filter-chip-button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        data-tooltip-help data-tooltip="Filter by voice actor (cast cache only)"
      >
        voice actor
        {count > 0 ? ` · ${count}` : ''}
        {roleSummary}
      </button>
      {open && (
        <div
          className={`filter-chip-menu ${FILTER_CHIP_MENU_CAPPED_CLASS}`}
          role="menu"
        >
          <div className="filter-chip-menu-header">
            <div className="filter-chip-role-row">
              {ALL_CHARACTER_ROLES.map((role) => {
                const isOn = roleSet.has(role);
                return (
                  <button
                    key={role}
                    type="button"
                    className={`filter-chip-role-pill ${isOn ? 'on' : ''}`}
                    aria-pressed={isOn}
                    onClick={() => onToggleRole(role)}
                    data-tooltip-help data-tooltip={
                      isOn
                        ? `Remove ${role} from role filter`
                        : `Only count this VA's ${role} characters`
                    }
                  >
                    {role}
                  </button>
                );
              })}
            </div>
            <input
              type="search"
              className="filter-chip-search"
              placeholder="Search voice actors…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoFocus
            />
            {options.length > 0 && (
              <div className="filter-chip-toolbar">
                <TooltipButton
                  type="button"
                  className="filter-chip-action"
                  disabled={matchingUnselected.length === 0}
                  onClick={() =>
                    onReplaceAll([...selected, ...matchingUnselected.map((o) => o.id)])
                  }
                  data-tooltip-help data-tooltip={
                    needle
                      ? 'Add every voice actor that matches the current search'
                      : 'Select every voice actor'
                  }
                >
                  {needle ? 'Select all visible' : 'Select all'}
                </TooltipButton>
                <TooltipButton
                  type="button"
                  className="filter-chip-action"
                  disabled={count === 0}
                  onClick={() => onReplaceAll([])}
                  data-tooltip-help data-tooltip="Clear the current selection"
                >
                  Clear
                </TooltipButton>
              </div>
            )}
          </div>
          <div className="filter-chip-menu-scroll">
            {selectedOptions.map((o) => (
              <FilterChipSelectableOption
                key={`sel-${o.id}`}
                checked
                onToggle={() => onToggle(o.id)}
                anilistUrl={anilistUrlForStaffId(o.id)}
              >
                <span>{o.name}</span>
              </FilterChipSelectableOption>
            ))}
            {selectedOptions.length > 0 && matchingUnselected.length > 0 && (
              <div className="filter-chip-divider" />
            )}
            {matchingUnselected.length === 0 && (
              <div className="filter-chip-empty">
                {needle
                  ? '(no matches in cached cast)'
                  : '(no cast cached yet)'}
              </div>
            )}
            {matchingUnselected.map((o) => (
              <FilterChipSelectableOption
                key={o.id}
                checked={false}
                onToggle={() => onToggle(o.id)}
                anilistUrl={anilistUrlForStaffId(o.id)}
              >
                <span>{o.name}</span>
              </FilterChipSelectableOption>
            ))}
          </div>
          {/* Cast-coverage footer: pinned below the scroll list. */}
          <div className="filter-chip-footer">
            <div className="filter-chip-footer-status">
              cast cached: {cachedCount}/{totalCount}
              {bulkExpandStatus.kind === 'running' && (
                <>
                  {' '}— fetching {bulkExpandStatus.done}/
                  {bulkExpandStatus.total}…
                </>
              )}
              {bulkExpandStatus.kind === 'error' && (
                <>
                  {' '}—{' '}
                  <span className="filter-chip-error">
                    {bulkExpandStatus.message}
                  </span>
                </>
              )}
            </div>
            <TooltipButton
              type="button"
              className="filter-chip-action"
              disabled={
                uncachedCount === 0 || bulkExpandStatus.kind === 'running'
              }
              onClick={onBulkExpand}
              data-tooltip-help data-tooltip={
                uncachedCount === 0
                  ? 'Every candidate already has cached cast'
                  : `Fetch cast for ${uncachedCount} uncached show${
                      uncachedCount === 1 ? '' : 's'
                    } (sequential; may take a while)`
              }
            >
              {uncachedCount === 0
                ? 'All cast cached'
                : `Fetch cast for ${uncachedCount} show${uncachedCount === 1 ? '' : 's'}`}
            </TooltipButton>
          </div>
        </div>
      )}
    </div>
  );
}

/** Status of the VA chip's bulk-expansion job. Lives on the parent
 *  so re-opening the dropdown shows in-flight progress instead of
 *  resetting on close. */
type BulkExpandStatus =
  | { kind: 'idle' }
  | { kind: 'running'; done: number; total: number }
  | { kind: 'error'; message: string };

export function AnilistChips({
  externalIds,
  chipState,
  onChipStateChange,
  hideUserChips = false,
}: ChipsHostProps): ReactNode {
  const state = chipState as AnilistFilterChipState;
  const externalIdsArray = Array.from(externalIds, (x) => Number(x));
  // Discovery runs once per externalIds-identity. The shell already
  // memoises the bucket, so this re-runs only when the slot's anilist
  // items actually change.
  const [options, setOptions] = useState<ChipOptions>({
    genres: [],
    years: [],
    studios: [],
    sources: [],
    tagNames: [],
    seasonYearEncoded: [],
    voiceActors: [],
    cachedCastMediaIds: new Set(),
    mediaType: null,
    listDates: [],
  });
  // Bulk-expand status is local to the chip group (not persisted in
  // chipState — it's a transient job, not a filter selection). Bumps
  // `discoveryBust` on completion so the VA list re-discovers from
  // the now-larger cached-cast pool without remounting the chip.
  const [bulkExpandStatus, setBulkExpandStatus] = useState<BulkExpandStatus>({
    kind: 'idle',
  });
  const [discoveryBust, setDiscoveryBust] = useState(0);
  // useEffect's dep list compares the JSON shape so a brand-new Set
  // with the same contents doesn't re-run discovery.
  const idsKey = externalIdsArray.slice().sort((a, b) => a - b).join(',');
  useEffect(() => {
    let cancelled = false;
    void loadChipOptions(externalIdsArray).then((next) => {
      if (!cancelled) setOptions(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, discoveryBust]);

  const set = (patch: Partial<AnilistFilterChipState>) =>
    onChipStateChange(patchState(state, patch));
  const listDate = normalizeListDateFilter(state);
  const seasonYearOptions = seasonYearOptionsForSelectedYears(
    options.seasonYearEncoded,
    state.years,
  );

  function replaceYears(years: readonly number[]): void {
    const nextYears = [...years];
    const nextRange = normalizeSeasonYearRangeToOptions(
      seasonYearOptionsForSelectedYears(options.seasonYearEncoded, nextYears),
      state.seasonYearMin,
      state.seasonYearMax,
    );
    set({ years: nextYears, ...nextRange });
  }

  // Sequential bulk expansion. Cancelled callers get a stale-closure
  // race (the running flag in state guards the button so the user
  // can't double-fire), but we don't AbortController-the-fetches in
  // flight — runAnilistMediaLazyExpansion already coordinates via
  // the worker's scrape lock. After every batch we bump discoveryBust
  // so the chip's VA list reflects newly cached cast incrementally,
  // not just at the end.
  async function bulkExpandUncached(): Promise<void> {
    const uncached = externalIdsArray.filter(
      (id) => !options.cachedCastMediaIds.has(id),
    );
    if (uncached.length === 0) return;
    setBulkExpandStatus({ kind: 'running', done: 0, total: uncached.length });
    let done = 0;
    try {
      for (const id of uncached) {
        await runAnilistMediaLazyExpansion(id);
        done += 1;
        setBulkExpandStatus({
          kind: 'running',
          done,
          total: uncached.length,
        });
        // Refresh the VA option list periodically so the user sees
        // the cache grow. Batching every 5 keeps re-renders from
        // dominating CPU during a long expansion.
        if (done % 5 === 0) setDiscoveryBust((x) => x + 1);
      }
      setBulkExpandStatus({ kind: 'idle' });
      setDiscoveryBust((x) => x + 1);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setBulkExpandStatus({ kind: 'error', message });
      // Still refresh — partial progress matters.
      setDiscoveryBust((x) => x + 1);
    }
  }

  // Chip render order, per the agreed UX:
  //   list status, status, genre, format, year (multiselect),
  //   seasonYear (range), score (range), list date (range), studio,
  //   voice actor, source, tag (include / exclude + mode + rank).
  return (
    <>
      {!hideUserChips && (
        <MultiSelectChip<AnilistMediaListStatus>
          label="list status"
          options={ALL_LIST_STATUSES}
          selected={state.listStatuses}
          onToggle={(v) =>
            set({ listStatuses: toggleInArray(state.listStatuses, v) })
          }
          onReplaceAll={(vals) => set({ listStatuses: [...vals] })}
        />
      )}
      <MultiSelectChip
        label="status"
        options={ALL_STATUSES}
        selected={state.statuses}
        onToggle={(v) => set({ statuses: toggleInArray(state.statuses, v) })}
      />
      <MultiSelectChip
        label="genre"
        options={options.genres}
        allSelectedFilters
        selected={state.genres}
        onToggle={(v) => set({ genres: toggleInArray(state.genres, v) })}
      />
      <MultiSelectChip
        label="format"
        options={formatOptionsForType(options.mediaType)}
        selected={state.formats}
        onToggle={(v) => set({ formats: toggleInArray(state.formats, v) })}
        onReplaceAll={(values) => set({ formats: [...values] })}
      />
      <MultiSelectChip
        label="year"
        options={options.years}
        selected={state.years}
        onToggle={(v) => replaceYears(toggleInArray(state.years, v))}
        onReplaceAll={replaceYears}
      />
      {options.mediaType !== 'MANGA' && (
        <SeasonYearChip
          options={seasonYearOptions}
          min={state.seasonYearMin}
          max={state.seasonYearMax}
          onChange={(patch) => set(patch)}
        />
      )}
      {!hideUserChips && (
        <ScoreRangeChip
          pill={state.userScoreInclude}
          min={state.scoreMin}
          max={state.scoreMax}
          onChange={(patch) => set(patch)}
        />
      )}
      {!hideUserChips && (
        <ListDateChip
          options={listDateOptions(options.listDates, listDate.listDateField)}
          mediaType={options.mediaType}
          value={listDate}
          onChange={(patch) => set(patch)}
        />
      )}
      {options.mediaType !== 'MANGA' && (
        <MultiSelectChip<number>
          label="studio"
          options={options.studios.map((s) => s.id)}
          selected={state.studioIds}
          onToggle={(v) =>
            set({ studioIds: toggleInArray(state.studioIds, v) })
          }
          formatOption={(id) =>
            options.studios.find((s) => s.id === id)?.name ?? String(id)
          }
          onReplaceAll={(vals) => set({ studioIds: [...vals] })}
          searchable
          searchPlaceholder="Search studios…"
          menuClassName={FILTER_CHIP_MENU_CAPPED_CLASS}
        />
      )}
      {/* Voice actors only exist for anime — hide the chip entirely on
          a manga slot. Mixed/unknown slots keep it (some candidates may
          be anime). */}
      {options.mediaType !== 'MANGA' && (
        <VoiceActorChip
          options={options.voiceActors}
          selected={state.voiceActorIds}
          onToggle={(id) =>
            set({ voiceActorIds: toggleInArray(state.voiceActorIds, id) })
          }
          onReplaceAll={(ids) => set({ voiceActorIds: ids })}
          // Defensive `?? []`: persisted slot state from before this
          // field shipped will be missing `voiceActorRoles`. Reading
          // through a fallback keeps the chip working until the next
          // patch overwrites it with a real array.
          selectedRoles={state.voiceActorRoles ?? []}
          onToggleRole={(role) =>
            set({
              voiceActorRoles: toggleInArray(state.voiceActorRoles ?? [], role),
            })
          }
          cachedCount={options.cachedCastMediaIds.size}
          totalCount={externalIdsArray.length}
          onBulkExpand={() => {
            void bulkExpandUncached();
          }}
          bulkExpandStatus={bulkExpandStatus}
        />
      )}
      <MultiSelectChip<AnilistMediaSource>
        label="source"
        options={options.sources}
        selected={state.sources ?? []}
        formatOption={anilistMediaSourceLabel}
        onToggle={(v) => set({ sources: toggleInArray(state.sources ?? [], v) })}
        onReplaceAll={(values) => set({ sources: [...values] })}
      />
      <TagFilterChip
        options={options.tagNames}
        tagNames={state.tagNames}
        tagExclude={state.tagExclude}
        mode={state.tagMode}
        minRank={state.tagMinRank}
        onChange={(patch) => set(patch)}
      />
    </>
  );
}

// ---------------------------------------------------------------------
// Module registration
// ---------------------------------------------------------------------

export const anilistFilterModule: SourceFilterModule = {
  initialChipState: () => ({ ...ANILIST_INITIAL_CHIP_STATE }),
  // Return JSX (not a direct function-call) so React owns the hook
  // lifecycle of the AnilistChips component. The FilterBar shell
  // renders this directly as the chip group for the anilist bucket.
  renderChips: (props) => <AnilistChips {...props} />,
  computeAllowed: async (externalIds, chipState) => {
    const ids = Array.from(externalIds, (x) => Number(x));
    const allowed = await computeAllowedMediaIds(
      ids,
      chipState as AnilistFilterChipState,
    );
    return new Set<string | number>(allowed);
  },
  // The AniList chip group ships a non-trivial default (listStatuses
  // pre-selects 3 of 6 enum values) so FilterBar's default
  // shallow-equal check would call the chip "inactive" and skip the
  // actual filtering. Re-use `isInitialState` so the module's own
  // sense of "passthrough" stays the single source of truth.
  isPassthrough: (state) => isInitialState(state as AnilistFilterChipState),
};

// Idempotent UI-side registration. Kept out of `anilistSource.ts`
// because that file is imported by the worker bundle (via
// `db/client.ts`) — pulling React into the worker bundle would be
// wasteful. UI entry (App / start-screen mode loader) calls this once.
let filterModuleRegistered = false;

export function ensureAnilistFiltersRegistered(): void {
  if (filterModuleRegistered) return;
  registerSourceFilters(ANILIST_SOURCE_ID, anilistFilterModule);
  filterModuleRegistered = true;
}
