import { compareGenres, encodeSeasonYear, formatOptionsForType } from '../../lib/importers/anilist/filters';
import { anilistMediaSourceLabel } from '../../lib/importers/anilist/mediaSourceLabel';
import { parseLinesOnePerLine } from '../parseToolLines';
import type { AnilistMediaSeason, AnilistMediaSource } from '../../lib/importers/anilist/types';
import { ALL_ANILIST_MEDIA_SOURCES } from '../../lib/importers/anilist/types';
import {
  DEFAULT_SCORE_FILTER,
  scoreFilterActive,
  scoresPassScoreFilter,
  type ComparisonScoreFilter,
} from './scoreFilterLogic';
import {
  DEFAULT_MULTI_USER_LIST_DATE_FILTER,
  listDateFilterActive,
  listDatesPassForUsers,
  type ListEntryDates,
  type MultiUserListDateFilter,
} from '../../lib/importers/anilist/listDateFilter';

export type SeasonalFuzzyDate = {
  year: number | null;
  month: number | null;
  day: number | null;
};

export type SeasonalShow = {
  id: number;
  title: string;
  titleSource?: import('../../lib/importers/anilist/mediaDisplayLabel').MediaTitleFields;
  coverImage?: string | null;
  /** MyAnimeList id: AniList `idMal`, or the MAL id itself for MAL-only shows. */
  malId?: number | null;
  /** `mal` for shows imported from a `mal:` user; such shows use `id = -malId`. */
  origin?: 'anilist' | 'mal';
  season: string | null;
  seasonYear: number | null;
  startDate?: SeasonalFuzzyDate | null;
  endDate?: SeasonalFuzzyDate | null;
  score: number | null;
  /** AniList rewatch count, excluding the initial watch. */
  repeat?: number | null;
  notes: string | null;
  /** AniList list status (e.g. PLANNING when include-planning fetch is enabled). */
  listStatus?: string | null;
  /** The user's list started / completed dates (list date chip). */
  listDates?: ListEntryDates;
  /** AniList MediaSource (ORIGINAL, LIGHT_NOVEL, …) — null when not yet imported. */
  source?: AnilistMediaSource | null;
  /** AniList MediaFormat (TV, MOVIE, …). */
  format?: string | null;
  genres?: string[];
  /** Per-user list entries behind a merged multi-user show. */
  entries?: SeasonalUserEntry[];
};

export type SeasonalUserEntry = {
  username: string;
  listStatus: string | null;
  score: number | null;
  repeat: number | null;
  notes: string | null;
  listDates?: ListEntryDates;
  /** From a `mal:` user; ignored for scores and hover unless MAL scores are included. */
  isMal?: boolean;
};

export type SeasonSpec = {
  label: string;
  season: string | null;
  year: number;
  /** Single merged column across the full list (ignores season/year matching). */
  matchAll?: boolean;
};

/**
 * `all` / `allseasons` substitute a fixed magic seasonText so the user can pick
 * a sensible default without typing. `custom` falls through to whatever they
 * type in the textarea (the existing free-form input).
 */
export type SeasonMode = 'alltime' | 'all' | 'allseasons' | 'custom';

/** One chip option per AniList MediaSource value. */
export const SEASONAL_SOURCE_FILTER_KEYS = ALL_ANILIST_MEDIA_SOURCES;

export type SeasonalSourceFilterKey = AnilistMediaSource;

/** @deprecated Pre–full-enum source chip set; used to migrate “all selected” saves. */
const LEGACY_SEASONAL_SOURCE_FILTER_KEYS = [
  'ORIGINAL',
  'MANGA',
  'LIGHT_NOVEL',
  'VISUAL_NOVEL',
  'NOVEL',
  'VIDEO_GAME',
  'OTHER',
] as const satisfies readonly AnilistMediaSource[];

/** Selected adaptation-source buckets (same chip model as list-status filters). */
export type SeasonalSourceFilters = SeasonalSourceFilterKey[];

export const DEFAULT_SEASONAL_SOURCE_FILTERS: SeasonalSourceFilters = [
  ...SEASONAL_SOURCE_FILTER_KEYS,
];

/** Coerce persisted/localStorage values into a valid source selection. */
export function normalizeSeasonalSourceFilters(raw: unknown): SeasonalSourceFilters {
  if (Array.isArray(raw)) {
    let selected = SEASONAL_SOURCE_FILTER_KEYS.filter((key) => raw.includes(key));
    const hadFullLegacySet = LEGACY_SEASONAL_SOURCE_FILTER_KEYS.every((key) =>
      raw.includes(key),
    );
    if (hadFullLegacySet) {
      for (const key of SEASONAL_SOURCE_FILTER_KEYS) {
        if (!selected.includes(key)) {
          selected = [...selected, key];
        }
      }
    }
    return selected.length > 0 ? selected : [...DEFAULT_SEASONAL_SOURCE_FILTERS];
  }
  if (raw && typeof raw === 'object') {
    // Legacy boolean-map shape from the first checkbox bar.
    const parsed = raw as Partial<Record<SeasonalSourceFilterKey, boolean>>;
    const selected = SEASONAL_SOURCE_FILTER_KEYS.filter((key) => parsed[key] !== false);
    return selected.length > 0 ? [...selected] : [...DEFAULT_SEASONAL_SOURCE_FILTERS];
  }
  return [...DEFAULT_SEASONAL_SOURCE_FILTERS];
}

const KNOWN_SEASONAL_SOURCE_KEYS = new Set<string>(SEASONAL_SOURCE_FILTER_KEYS);

export function seasonalSourceFilterLabel(key: SeasonalSourceFilterKey): string {
  return anilistMediaSourceLabel(key);
}

export function seasonalSourceFilterBucket(
  source: AnilistMediaSource | null | undefined,
): SeasonalSourceFilterKey {
  if (source && KNOWN_SEASONAL_SOURCE_KEYS.has(source)) {
    return source;
  }
  return 'OTHER';
}

export function isAllSeasonalSourcesSelected(selected: SeasonalSourceFilters): boolean {
  if (selected.length < SEASONAL_SOURCE_FILTER_KEYS.length) {
    return false;
  }
  const allowed = new Set(selected);
  return SEASONAL_SOURCE_FILTER_KEYS.every((key) => allowed.has(key));
}

export function applySeasonalSourceFilters(
  shows: SeasonalShow[],
  selected: SeasonalSourceFilters,
): SeasonalShow[] {
  if (selected.length === 0) {
    return [];
  }
  if (isAllSeasonalSourcesSelected(selected)) {
    return shows;
  }
  const allowed = new Set(selected);
  return shows.filter((show) => allowed.has(seasonalSourceFilterBucket(show.source)));
}

/** AniList list statuses on the status chip; the Include Planning checkbox mirrors PLANNING. */
export const SEASONAL_LIST_STATUS_OPTIONS = [
  'COMPLETED',
  'CURRENT',
  'REPEATING',
  'PAUSED',
  'DROPPED',
  'PLANNING',
] as const;

export type SeasonalListStatus = (typeof SEASONAL_LIST_STATUS_OPTIONS)[number];

export type SeasonalListStatusFilters = SeasonalListStatus[];

/** Every status except planning. */
export const DEFAULT_SEASONAL_LIST_STATUS_FILTERS: SeasonalListStatusFilters =
  SEASONAL_LIST_STATUS_OPTIONS.filter((status) => status !== 'PLANNING');

/** Coerce persisted/localStorage values into a valid list-status selection. */
export function normalizeSeasonalListStatusFilters(raw: unknown): SeasonalListStatusFilters {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_SEASONAL_LIST_STATUS_FILTERS];
  }
  const selected = SEASONAL_LIST_STATUS_OPTIONS.filter((status) => raw.includes(status));
  return selected.length > 0 ? [...selected] : [...DEFAULT_SEASONAL_LIST_STATUS_FILTERS];
}

export function isAllSeasonalListStatusesSelected(
  selected: SeasonalListStatusFilters,
): boolean {
  if (selected.length < SEASONAL_LIST_STATUS_OPTIONS.length) {
    return false;
  }
  const allowed = new Set(selected);
  return SEASONAL_LIST_STATUS_OPTIONS.every((status) => allowed.has(status));
}

export function applySeasonalListStatusFilters(
  shows: SeasonalShow[],
  selected: SeasonalListStatusFilters,
): SeasonalShow[] {
  if (selected.length === 0) {
    return [];
  }
  if (isAllSeasonalListStatusesSelected(selected)) {
    return shows;
  }
  const allowed = new Set<string>(selected);
  const known = new Set<string>(SEASONAL_LIST_STATUS_OPTIONS);
  // The chip only governs the statuses it lists; missing/unknown statuses pass.
  return shows.filter(
    (show) => show.listStatus == null || !known.has(show.listStatus) || allowed.has(show.listStatus),
  );
}

/** Selected genres; empty means every genre. A show matches when it has any selected genre. */
export type SeasonalGenreFilters = string[];

/** Selected AniList formats; empty means every format. */
export type SeasonalFormatFilters = string[];

/** Coerce persisted values into a string selection (genre / format chips). */
export function normalizeSeasonalStringFilters(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return [...new Set(raw.filter((value): value is string => typeof value === 'string'))];
}

/** Format chip options (Seasonal Scores is anime-only). */
export const SEASONAL_FORMAT_OPTIONS: readonly string[] = formatOptionsForType('ANIME');

function selectsEveryOption<T>(selected: readonly T[], options: readonly T[]): boolean {
  const allowed = new Set(selected);
  return options.every((option) => allowed.has(option));
}

/**
 * `allGenres` is the chip's option list (every genre on the loaded lists).
 * Selecting all of them is a no-op, so shows with no genres stay visible.
 */
export function applySeasonalGenreFilters(
  shows: SeasonalShow[],
  selected: SeasonalGenreFilters,
  allGenres: readonly string[],
): SeasonalShow[] {
  if (selected.length === 0 || selectsEveryOption(selected, allGenres)) {
    return shows;
  }
  const allowed = new Set(selected);
  return shows.filter((show) => (show.genres ?? []).some((genre) => allowed.has(genre)));
}

/** Selecting every format is a no-op, so shows with no format stay visible. */
export function applySeasonalFormatFilters(
  shows: SeasonalShow[],
  selected: SeasonalFormatFilters,
): SeasonalShow[] {
  if (selected.length === 0 || selectsEveryOption(selected, SEASONAL_FORMAT_OPTIONS)) {
    return shows;
  }
  const allowed = new Set(selected);
  return shows.filter((show) => show.format != null && allowed.has(show.format));
}

/** Distinct genres on the list, in the importer's genre chip order. */
export function discoverSeasonalGenres(shows: readonly SeasonalShow[]): string[] {
  const genres = new Set<string>();
  for (const show of shows) {
    for (const genre of show.genres ?? []) {
      genres.add(genre);
    }
  }
  return [...genres].sort(compareGenres);
}

/** Show count per value, for `name (count)` chip labels. */
export function countSeasonalShowsBy(
  shows: readonly SeasonalShow[],
  valuesOf: (show: SeasonalShow) => readonly string[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const show of shows) {
    for (const value of valuesOf(show)) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
}

/** Distinct AniList season years, newest first for the checkbox chip. */
export function discoverSeasonalYears(
  shows: readonly SeasonalShow[],
): number[] {
  const years = new Set<number>();
  for (const show of shows) {
    if (show.seasonYear != null && Number.isInteger(show.seasonYear)) {
      years.add(show.seasonYear);
    }
  }
  return [...years].sort((a, b) => b - a);
}

/** Empty means the year chip is inactive and every year is allowed. */
export type SeasonalYearFilters = number[];

export const DEFAULT_SEASONAL_YEAR_FILTERS: SeasonalYearFilters = [];

export function normalizeSeasonalYearFilters(raw: unknown): SeasonalYearFilters {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_SEASONAL_YEAR_FILTERS];
  }
  return [...new Set(raw)]
    .filter((year): year is number => typeof year === 'number' && Number.isInteger(year))
    .sort((a, b) => b - a);
}

/** `allYears` is the chip's option list; selecting all of it keeps shows with no season year. */
export function applySeasonalYearFilters(
  shows: SeasonalShow[],
  selected: SeasonalYearFilters,
  allYears: readonly number[],
): SeasonalShow[] {
  if (selected.length === 0 || selectsEveryOption(selected, allYears)) {
    return shows;
  }
  const allowed = new Set(selected);
  return shows.filter(
    (show) => show.seasonYear != null && allowed.has(show.seasonYear),
  );
}

type SeasonYearFields = Partial<Pick<SeasonalShow, 'season' | 'seasonYear'>>;

/** Encoded (season, seasonYear) for seasonYear range filtering — mirrors AniList import chips. */
export function encodeSeasonalShowSeasonYear<T extends SeasonYearFields>(show: T): number | null {
  const season = show.season;
  const year = show.seasonYear;
  if (season == null || year == null) {
    return null;
  }
  if (season !== 'WINTER' && season !== 'SPRING' && season !== 'SUMMER' && season !== 'FALL') {
    return null;
  }
  return encodeSeasonYear(season as AnilistMediaSeason, year);
}

/** Distinct encoded season+year tuples in a show list, sorted ascending for the range chip. */
export function discoverSeasonalSeasonYearEncoded(
  shows: readonly SeasonYearFields[],
): number[] {
  const encoded = new Set<number>();
  for (const show of shows) {
    const value = encodeSeasonalShowSeasonYear(show);
    if (value != null) {
      encoded.add(value);
    }
  }
  return [...encoded].sort((a, b) => a - b);
}

export type SeasonalSeasonYearFilter = {
  seasonYearMin: number | null;
  seasonYearMax: number | null;
};

export const DEFAULT_SEASONAL_SEASON_YEAR_FILTER: SeasonalSeasonYearFilter = {
  seasonYearMin: null,
  seasonYearMax: null,
};

/** Coerce persisted/localStorage values into a valid seasonYear range. */
export function normalizeSeasonalSeasonYearFilter(raw: unknown): SeasonalSeasonYearFilter {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SEASONAL_SEASON_YEAR_FILTER };
  }
  const obj = raw as Record<string, unknown>;
  const seasonYearMin = typeof obj.seasonYearMin === 'number' ? obj.seasonYearMin : null;
  const seasonYearMax = typeof obj.seasonYearMax === 'number' ? obj.seasonYearMax : null;
  return { seasonYearMin, seasonYearMax };
}

export function isSeasonalSeasonYearFilterActive(filter: SeasonalSeasonYearFilter): boolean {
  return filter.seasonYearMin !== null || filter.seasonYearMax !== null;
}

export function applySeasonalSeasonYearFilters(
  shows: SeasonalShow[],
  filter: SeasonalSeasonYearFilter,
): SeasonalShow[] {
  if (!isSeasonalSeasonYearFilterActive(filter)) {
    return shows;
  }
  return shows.filter((show) => matchesSeasonYearRange(show, filter));
}

export function matchesSeasonYearRange(
  show: SeasonYearFields,
  filter: SeasonalSeasonYearFilter,
): boolean {
  if (!isSeasonalSeasonYearFilterActive(filter)) return true;
  const encoded = encodeSeasonalShowSeasonYear(show);
  return encoded != null &&
    (filter.seasonYearMin === null || encoded >= filter.seasonYearMin) &&
    (filter.seasonYearMax === null || encoded <= filter.seasonYearMax);
}

/** Per-bucket show counts for source-filter chip labels (e.g. Original (12)). */
export function countSeasonalShowsBySourceBucket(
  shows: readonly SeasonalShow[],
): Record<SeasonalSourceFilterKey, number> {
  const counts = Object.fromEntries(
    SEASONAL_SOURCE_FILTER_KEYS.map((key) => [key, 0]),
  ) as Record<SeasonalSourceFilterKey, number>;
  for (const show of shows) {
    counts[seasonalSourceFilterBucket(show.source)] += 1;
  }
  return counts;
}

export type SeasonalScoresForm = {
  usernames: string[];
  seasonText: string;
  seasonMode: SeasonMode;
  skipEmpty: boolean;
  airingNotesOnly: boolean;
  /** Optional only for callers restoring legacy form shapes. */
  notesFilter?: string;
  /** Bucket by broadcast start/end overlap instead of a single AniList season tag. */
  spanAiringSeasons: boolean;
};

/**
 * Resolve the form to what `buildSeasonalColumns` should actually parse.
 * The user's typed seasonText is preserved on the form object — we only
 * override `seasonText` for compute when `seasonMode` is a preset.
 */
export function effectiveSeasonalForm(form: SeasonalScoresForm): SeasonalScoresForm {
  if (form.seasonMode === 'alltime') {
    return { ...form, seasonText: 'alltime' };
  }
  if (form.seasonMode === 'all') {
    return { ...form, seasonText: 'all' };
  }
  if (form.seasonMode === 'allseasons') {
    return { ...form, seasonText: 'allseasons' };
  }
  return form;
}

export type SeasonColumn = {
  label: string;
  /** Carried through from the spec so the UI can build the matching AniList search URL. */
  season: string | null;
  year: number;
  matchAll?: boolean;
  ratedCount: number;
  average: number | null;
  shows: Array<{
    id: number;
    title: string;
    coverImage: string | null;
    malId?: number | null;
    origin?: SeasonalShow['origin'];
    score: number | null;
    repeat?: number | null;
    listStatus?: string | null;
    entries?: SeasonalUserEntry[];
    /** Span mode: placed via airing overlap, not the show's AniList season tag. */
    extendedPlacement?: boolean;
  }>;
};

export type SeasonalScoresResult =
  | { kind: 'empty'; message: string }
  | { kind: 'columns'; columns: SeasonColumn[] };

const SEASON_NAMES = ['WINTER', 'SPRING', 'SUMMER', 'FALL'] as const;

/** AniList POINT_100 list scores use 0 for "not rated". */
export function normalizeSeasonalListScore(score: number | null | undefined): number | null {
  if (score == null || score <= 0) {
    return null;
  }
  return score;
}

export type ScoreDisplayTone = 'high' | 'low';

/** Text colour for scored list entries: >80 green, <70 pink. */
export function scoreDisplayTone(
  score: number | null | undefined,
): ScoreDisplayTone | null {
  const normalized = normalizeSeasonalListScore(score);
  if (normalized == null) {
    return null;
  }
  if (normalized > 80) {
    return 'high';
  }
  if (normalized < 70) {
    return 'low';
  }
  return null;
}

export function scoreDisplayToneClass(score: number | null | undefined): string {
  const tone = scoreDisplayTone(score);
  return tone == null ? '' : `tool-score-tone--${tone}`;
}

export function isSeasonalPlanningShow(show: Pick<SeasonalShow, 'listStatus'>): boolean {
  return show.listStatus === 'PLANNING';
}

/** Status letter shown in chart cells when on-list but unrated. */
export function listStatusScoreLabel(
  listStatus: string | null | undefined,
  score: number | null | undefined,
  mediaType?: string | null,
): 'P' | 'W' | 'R' | 'H' | 'D' | null {
  if (normalizeSeasonalListScore(score) != null) {
    return null;
  }
  if (listStatus === 'PLANNING') {
    return 'P';
  }
  if (listStatus === 'CURRENT' || listStatus === 'REPEATING') {
    return mediaType === 'MANGA' ? 'R' : 'W';
  }
  if (listStatus === 'PAUSED') {
    return 'H';
  }
  if (listStatus === 'DROPPED') {
    return 'D';
  }
  return null;
}

export function isSeasonalStatusLetterShow(
  show: Pick<SeasonalShow, 'listStatus' | 'score'>,
): boolean {
  return listStatusScoreLabel(show.listStatus, show.score) != null;
}

export function formatSeasonalScoreLabel(
  score: number | null | undefined,
  listStatus?: string | null,
): string {
  const statusLabel = listStatusScoreLabel(listStatus, score);
  if (statusLabel != null) {
    return statusLabel;
  }
  const normalized = normalizeSeasonalListScore(score);
  return normalized == null ? '—' : String(normalized);
}

export function seasonalShowWatchCount(
  show: Pick<SeasonalShow, 'repeat'>,
): number {
  const repeat =
    typeof show.repeat === 'number' && Number.isFinite(show.repeat)
      ? Math.max(0, Math.floor(show.repeat))
      : 0;
  return repeat + 1;
}

export function countRatedSeasonalShows(
  shows: SeasonalShow[],
  includeRepeats = false,
): number {
  return shows.reduce((count, show) => {
    if (isSeasonalStatusLetterShow(show)) {
      return count;
    }
    if (normalizeSeasonalListScore(show.score) == null) {
      return count;
    }
    return count + (includeRepeats ? seasonalShowWatchCount(show) : 1);
  }, 0);
}

function seasonalShowSortKey(show: SeasonalShow): number {
  const statusLabel = listStatusScoreLabel(show.listStatus, show.score);
  if (statusLabel === 'W' || statusLabel === 'R') {
    return -1;
  }
  if (statusLabel === 'H') {
    return -2;
  }
  if (statusLabel === 'P') {
    return -3;
  }
  if (statusLabel === 'D') {
    return -4;
  }
  return normalizeSeasonalListScore(show.score) ?? 0;
}

export function formatSeasonColumnLabel(label: string, ratedCount: number): string {
  return `${label} (${ratedCount})`;
}

export function parseSeasonLine(line: string): { season: string | null; year: number } | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split(/\s+/);
  const yearToken = parts[parts.length - 1];
  const year = Number.parseInt(yearToken, 10);
  if (!Number.isFinite(year)) {
    return null;
  }
  if (parts.length === 1) {
    return { season: null, year };
  }
  let season = parts.slice(0, -1).join(' ').toUpperCase();
  if (season === 'AUTUMN') {
    season = 'FALL';
  }
  return { season, year };
}

export function parseSeasonSpecs(
  text: string,
  shows: SeasonalShow[],
  selectedYears: readonly number[] = [],
): SeasonSpec[] {
  const lines = parseLinesOnePerLine(text);

  if (lines.length === 0) {
    return [];
  }

  const years = shows
    .map((s) => s.seasonYear)
    .filter((y): y is number => y !== null && y > 0);
  // No current-year fallback when the user has no usable seasonYear values
  // (empty list, list fetch returned `data: null`, user with only movies).
  // The previous fallback to `new Date().getFullYear()` silently rendered a
  // 2026-only chart that looked broken; surfacing zero specs instead lets
  // `buildSeasonalColumns` emit the empty-state message.
  const minYear = years.length > 0 ? Math.min(...years) : null;
  const maxYear = years.length > 0 ? Math.max(...years) : null;
  const filteredPresetYears = [...new Set(selectedYears)]
    .filter((year) => Number.isInteger(year) && year > 0)
    .sort((a, b) => a - b);
  const presetYears =
    filteredPresetYears.length > 0
      ? filteredPresetYears
      : minYear !== null && maxYear !== null
        ? Array.from(
            { length: maxYear - minYear + 1 },
            (_, index) => minYear + index,
          )
        : [];

  const specs: SeasonSpec[] = [];

  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower === 'alltime') {
      specs.push({ label: 'All Time', season: null, year: 0, matchAll: true });
      continue;
    }
    if (lower === 'all') {
      for (const year of presetYears) {
        specs.push({ label: String(year), season: null, year });
      }
      continue;
    }
    if (lower === 'allseasons') {
      for (const year of presetYears) {
        for (const season of SEASON_NAMES) {
          const label = `${season[0]}${season.slice(1).toLowerCase()} ${year}`;
          specs.push({ label, season, year });
        }
      }
      continue;
    }

    const parsed = parseSeasonLine(line);
    if (!parsed) {
      continue;
    }
    const label =
      parsed.season === null
        ? String(parsed.year)
        : `${parsed.season[0]}${parsed.season.slice(1).toLowerCase()} ${parsed.year}`;
    specs.push({ label, season: parsed.season, year: parsed.year });
  }

  return specs;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function calendarDateKey(year: number, month: number, day: number): number {
  return year * 10_000 + month * 100 + day;
}

/** Resolve an AniList fuzzy date to an inclusive calendar bound. */
export function fuzzyDateToCalendarKey(
  date: SeasonalFuzzyDate | null | undefined,
  bound: 'start' | 'end',
): number | null {
  if (!date || date.year == null) {
    return null;
  }
  const year = date.year;
  if (date.month == null) {
    return bound === 'start'
      ? calendarDateKey(year, 1, 1)
      : calendarDateKey(year, 12, 31);
  }
  const month = date.month;
  if (date.day == null) {
    return bound === 'start'
      ? calendarDateKey(year, month, 1)
      : calendarDateKey(year, month, daysInMonth(year, month));
  }
  return calendarDateKey(year, month, date.day);
}

function nowCalendarKey(now: Date): number {
  return calendarDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export type AiringInterval = {
  start: number;
  end: number;
};

/** Broadcast range; missing end extends through `now`. */
export function resolveShowAiringInterval(
  show: Pick<SeasonalShow, 'startDate' | 'endDate'>,
  now: Date,
): AiringInterval | null {
  const start = fuzzyDateToCalendarKey(show.startDate, 'start');
  if (start == null) {
    return null;
  }
  const end = fuzzyDateToCalendarKey(show.endDate, 'end') ?? nowCalendarKey(now);
  return { start, end: Math.max(start, end) };
}

function intervalsOverlap(a: AiringInterval, b: AiringInterval): boolean {
  return a.start <= b.end && a.end >= b.start;
}

type AnilistSeasonName = (typeof SEASON_NAMES)[number];

function parseCalendarKey(key: number): { year: number; month: number; day: number } {
  return {
    year: Math.floor(key / 10_000),
    month: Math.floor((key % 10_000) / 100),
    day: key % 100,
  };
}

function addDaysToCalendarKey(key: number, deltaDays: number): number {
  const { year, month, day } = parseCalendarKey(key);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + deltaDays);
  return calendarDateKey(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function anilistSeasonAt(key: number): { season: AnilistSeasonName; year: number } {
  const { year, month } = parseCalendarKey(key);
  if (month <= 3) {
    return { season: 'WINTER', year };
  }
  if (month <= 6) {
    return { season: 'SPRING', year };
  }
  if (month <= 9) {
    return { season: 'SUMMER', year };
  }
  return { season: 'FALL', year };
}

function firstDayOfNextAnilistSeason(
  season: AnilistSeasonName,
  year: number,
): number {
  switch (season) {
    case 'WINTER':
      return calendarDateKey(year, 4, 1);
    case 'SPRING':
      return calendarDateKey(year, 7, 1);
    case 'SUMMER':
      return calendarDateKey(year, 10, 1);
    case 'FALL':
      return calendarDateKey(year + 1, 1, 1);
  }
}

function lastDayOfPreviousAnilistSeason(
  season: AnilistSeasonName,
  year: number,
): number {
  switch (season) {
    case 'WINTER':
      return calendarDateKey(year - 1, 12, 31);
    case 'SPRING':
      return calendarDateKey(year, 3, 31);
    case 'SUMMER':
      return calendarDateKey(year, 6, 30);
    case 'FALL':
      return calendarDateKey(year, 9, 30);
  }
}

export const SEASON_BOUNDARY_OVERFLOW_DAYS = 10;

function isInSeasonEndOverflowWindow(key: number): boolean {
  const { season, year } = anilistSeasonAt(key);
  const bounds = seasonSpecCalendarInterval({ label: '', season, year });
  const overflowStart = addDaysToCalendarKey(
    bounds.end,
    -(SEASON_BOUNDARY_OVERFLOW_DAYS - 1),
  );
  return key >= overflowStart && key <= bounds.end;
}

function isInSeasonStartOverflowWindow(key: number): boolean {
  const { season, year } = anilistSeasonAt(key);
  const bounds = seasonSpecCalendarInterval({ label: '', season, year });
  const overflowEnd = addDaysToCalendarKey(
    bounds.start,
    SEASON_BOUNDARY_OVERFLOW_DAYS - 1,
  );
  return key >= bounds.start && key <= overflowEnd;
}

/**
 * Trim boundary leakage: starts in a season's final overflow window don't
 * count toward it; ends in the next season's opening window don't count there.
 */
export function clampAiringIntervalSeasonBoundaries(
  interval: AiringInterval,
): AiringInterval | null {
  let { start, end } = interval;

  if (isInSeasonEndOverflowWindow(start)) {
    const { season, year } = anilistSeasonAt(start);
    start = firstDayOfNextAnilistSeason(season, year);
  }
  if (isInSeasonStartOverflowWindow(end)) {
    const { season, year } = anilistSeasonAt(end);
    end = lastDayOfPreviousAnilistSeason(season, year);
  }

  if (start > end) {
    return null;
  }
  return { start, end };
}

/** AniList season calendar windows (inclusive). */
export function seasonSpecCalendarInterval(spec: SeasonSpec): AiringInterval {
  if (spec.season === null) {
    return {
      start: calendarDateKey(spec.year, 1, 1),
      end: calendarDateKey(spec.year, 12, 31),
    };
  }
  switch (spec.season) {
    case 'WINTER':
      return {
        start: calendarDateKey(spec.year, 1, 1),
        end: calendarDateKey(spec.year, 3, 31),
      };
    case 'SPRING':
      return {
        start: calendarDateKey(spec.year, 4, 1),
        end: calendarDateKey(spec.year, 6, 30),
      };
    case 'SUMMER':
      return {
        start: calendarDateKey(spec.year, 7, 1),
        end: calendarDateKey(spec.year, 9, 30),
      };
    case 'FALL':
      return {
        start: calendarDateKey(spec.year, 10, 1),
        end: calendarDateKey(spec.year, 12, 31),
      };
    default:
      return {
        start: calendarDateKey(spec.year, 1, 1),
        end: calendarDateKey(spec.year, 12, 31),
      };
  }
}

function matchesSeasonYearAndTag(
  show: Pick<SeasonalShow, 'season' | 'seasonYear'>,
  spec: SeasonSpec,
): boolean {
  if (show.seasonYear !== spec.year) {
    return false;
  }
  if (spec.season && show.season !== spec.season) {
    return false;
  }
  return true;
}

/** Span mode: faded when this column is an extra season beyond the show's tagged slot. */
export function showAppearsInTaggedSeasonColumn(
  show: SeasonalShow,
  specs: SeasonSpec[],
  options: { spanAiringSeasons: boolean; now: Date },
): boolean {
  if (show.seasonYear == null) {
    return false;
  }
  for (const taggedSpec of specs) {
    if (!matchesSeasonYearAndTag(show, taggedSpec)) {
      continue;
    }
    if (showMatchesSeasonSpec(show, taggedSpec, options)) {
      return true;
    }
  }
  return false;
}

export function isExtendedSeasonPlacement(
  show: SeasonalShow,
  spec: SeasonSpec,
  spanAiringSeasons: boolean,
  appearsInTaggedSeasonColumn: boolean,
): boolean {
  if (!spanAiringSeasons || matchesSeasonYearAndTag(show, spec)) {
    return false;
  }
  return appearsInTaggedSeasonColumn;
}

export function showMatchesSeasonSpec(
  show: SeasonalShow,
  spec: SeasonSpec,
  options: { spanAiringSeasons: boolean; now: Date },
): boolean {
  if (spec.matchAll) {
    return true;
  }
  if (!options.spanAiringSeasons) {
    return matchesSeasonYearAndTag(show, spec);
  }
  const airing = resolveShowAiringInterval(show, options.now);
  if (airing == null) {
    return matchesSeasonYearAndTag(show, spec);
  }
  const clamped = clampAiringIntervalSeasonBoundaries(airing);
  if (clamped == null) {
    return matchesSeasonYearAndTag(show, spec);
  }
  return intervalsOverlap(clamped, seasonSpecCalendarInterval(spec));
}

/** Shows in one season column. List status and notes are per-user entry filters, applied earlier. */
export function bucketShowsForSeason(
  shows: SeasonalShow[],
  spec: SeasonSpec,
  spanAiringSeasons: boolean,
  now: Date = new Date(),
): SeasonalShow[] {
  return shows
    .filter((show) => showMatchesSeasonSpec(show, spec, { spanAiringSeasons, now }))
    .sort((a, b) => seasonalShowSortKey(b) - seasonalShowSortKey(a));
}

export type SeasonalEntryFilterOptions = {
  listStatusFilters: SeasonalListStatusFilters;
  airingNotesOnly: boolean;
  notesFilter: string;
};

/** Filters one user's list entries (status and notes belong to the entry, not the show). */
export function applySeasonalEntryFilters(
  shows: SeasonalShow[],
  options: SeasonalEntryFilterOptions,
): SeasonalShow[] {
  const byStatus = applySeasonalListStatusFilters(shows, options.listStatusFilters);
  if (!options.airingNotesOnly) {
    return byStatus;
  }
  return byStatus.filter((show) => (show.notes ?? '').includes(options.notesFilter));
}

export type SeasonalUserShows = {
  username: string;
  shows: SeasonalShow[];
};

/** The notes filter alone, ahead of every chip (it narrows what the chip counts start from). */
export function applySeasonalNotesFilterToLists(
  perUser: readonly SeasonalUserShows[],
  form: Pick<SeasonalScoresForm, 'airingNotesOnly' | 'notesFilter'>,
): SeasonalUserShows[] {
  const options: SeasonalEntryFilterOptions = {
    listStatusFilters: [...SEASONAL_LIST_STATUS_OPTIONS],
    airingNotesOnly: form.airingNotesOnly,
    notesFilter: form.notesFilter ?? '#airing',
  };
  return perUser.map((user) => ({
    ...user,
    shows: applySeasonalEntryFilters(user.shows, options),
  }));
}

/** Unrated entries pick the most active status for the merged status letter. */
const UNRATED_STATUS_PRIORITY = ['CURRENT', 'REPEATING', 'PAUSED', 'PLANNING', 'DROPPED'];

function mergedUnratedStatus(entries: readonly SeasonalUserEntry[]): string | null {
  for (const status of UNRATED_STATUS_PRIORITY) {
    if (entries.some((entry) => entry.listStatus === status)) {
      return status;
    }
  }
  return entries[0]?.listStatus ?? null;
}

function mergeSeasonalShowEntries(
  base: SeasonalShow,
  entries: SeasonalUserEntry[],
  includeRepeats: boolean,
): SeasonalShow {
  const raters = entries.filter((entry) => normalizeSeasonalListScore(entry.score) != null);
  const watches =
    entries.length === 1
      ? entries[0]!.repeat
      : entries.reduce((total, entry) => total + seasonalShowWatchCount(entry), 0) - 1;
  if (raters.length === 0) {
    return {
      ...base,
      score: null,
      repeat: watches,
      listStatus: mergedUnratedStatus(entries),
      entries,
    };
  }
  let weightedTotal = 0;
  let weight = 0;
  for (const rater of raters) {
    const raterWeight = includeRepeats ? seasonalShowWatchCount(rater) : 1;
    weightedTotal += normalizeSeasonalListScore(rater.score)! * raterWeight;
    weight += raterWeight;
  }
  return {
    ...base,
    score: Math.round((weightedTotal / weight) * 10) / 10,
    repeat: watches,
    listStatus: raters[0]!.listStatus,
    entries,
  };
}

function isMalShow(show: Pick<SeasonalShow, 'origin'>): boolean {
  return show.origin === 'mal';
}

/** AniList id per MAL id, so MAL entries land on the AniList show instead of a duplicate row. */
function anilistIdsByMalId(perUser: readonly SeasonalUserShows[]): Map<number, number> {
  const byMalId = new Map<number, number>();
  for (const { shows } of perUser) {
    for (const show of shows) {
      if (!isMalShow(show) && show.malId != null && !byMalId.has(show.malId)) {
        byMalId.set(show.malId, show.id);
      }
    }
  }
  return byMalId;
}

/** MAL-only rows with MAL scores ignored: placed in their season, but no score, status or hover. */
function plainMalShow(base: SeasonalShow): SeasonalShow {
  return { ...base, score: null, repeat: null, listStatus: null, entries: [] };
}

/**
 * One show per media id across users. The score is the mean of the users who
 * rated it (watch-weighted when repeats are on); unrated shows keep a status letter.
 *
 * `mal:` users' shows merge onto the AniList show with the same `malId` (AniList
 * title, cover and link win); unmatched ones stay MAL-only rows keyed by `-malId`.
 * Unless `includeMalScores`, MAL entries are dropped before scoring, so they never
 * change a score, average, count or hover.
 */
export function mergeSeasonalUserLists(
  perUser: readonly SeasonalUserShows[],
  includeRepeats = false,
  includeMalScores = false,
): SeasonalShow[] {
  const anilistIdByMalId = anilistIdsByMalId(perUser);
  const grouped = new Map<number, { base: SeasonalShow; entries: SeasonalUserEntry[] }>();
  for (const { username, shows } of perUser) {
    for (const show of shows) {
      const isMal = isMalShow(show);
      const entry: SeasonalUserEntry = {
        username,
        listStatus: show.listStatus ?? null,
        score: normalizeSeasonalListScore(show.score),
        repeat: show.repeat ?? null,
        notes: show.notes,
        listDates: show.listDates,
        isMal,
      };
      const key = isMal && show.malId != null ? (anilistIdByMalId.get(show.malId) ?? show.id) : show.id;
      const group = grouped.get(key);
      if (!group) {
        grouped.set(key, { base: show, entries: [entry] });
        continue;
      }
      if (isMalShow(group.base) && !isMal) group.base = show;
      group.entries.push(entry);
    }
  }
  return [...grouped.values()].map(({ base, entries }) => {
    const scored = includeMalScores ? entries : entries.filter((entry) => !entry.isMal);
    if (scored.length === 0) return plainMalShow(base);
    return mergeSeasonalShowEntries(base, scored, includeRepeats);
  });
}

/** Hover text for a show's score: status counts, then one line per user. */
export function seasonalScoreTooltip(
  entries: readonly SeasonalUserEntry[] | undefined,
): string | undefined {
  if (!entries || entries.length === 0) {
    return undefined;
  }
  const countWhere = (predicate: (entry: SeasonalUserEntry) => boolean): number =>
    entries.filter(predicate).length;
  const parts = [
    `${countWhere((e) => e.listStatus === 'COMPLETED')} completed`,
    `${countWhere((e) => normalizeSeasonalListScore(e.score) != null)} rated`,
    `${countWhere((e) => e.listStatus === 'CURRENT' || e.listStatus === 'REPEATING')} watching`,
  ];
  const paused = countWhere((e) => e.listStatus === 'PAUSED');
  if (paused > 0) {
    parts.push(`${paused} paused`);
  }
  parts.push(`${countWhere((e) => e.listStatus === 'PLANNING')} planning`);
  const dropped = countWhere((e) => e.listStatus === 'DROPPED');
  if (dropped > 0) {
    parts.push(`${dropped} dropped`);
  }
  const userLines = entries.map((entry) => {
    const score = normalizeSeasonalListScore(entry.score);
    const detail = score ?? (entry.listStatus ?? 'on list').toLowerCase().replace('current', 'watching');
    return `${entry.username}: ${detail}`;
  });
  return [parts.join(', '), ...userLines].join('\n');
}

/** Status letters for the repeat hover; watching, rewatching and completed stay unmarked. */
const REPEAT_TOOLTIP_STATUS_LETTERS: Record<string, string> = {
  PLANNING: 'P',
  PAUSED: 'H',
  DROPPED: 'D',
};

/** Hover text for a merged ×N badge, one item per user, e.g. "robert ×2, alexp, mannerpots (P)". */
export function seasonalRepeatTooltip(
  entries: readonly SeasonalUserEntry[] | undefined,
): string | undefined {
  if (!entries || entries.length === 0) {
    return undefined;
  }
  return entries
    .map((entry) => {
      const watches = seasonalShowWatchCount(entry);
      const status = entry.listStatus ? REPEAT_TOOLTIP_STATUS_LETTERS[entry.listStatus] : undefined;
      return [entry.username, watches > 1 ? `×${watches}` : null, status ? `(${status})` : null]
        .filter(Boolean)
        .join(' ');
    })
    .join(', ');
}

export function averageScore(
  shows: SeasonalShow[],
  includeRepeats = false,
): number | null {
  let scoreTotal = 0;
  let ratedCount = 0;
  for (const show of shows) {
    if (isSeasonalStatusLetterShow(show)) {
      continue;
    }
    const score = normalizeSeasonalListScore(show.score);
    if (score == null) {
      continue;
    }
    const watchCount = includeRepeats ? seasonalShowWatchCount(show) : 1;
    scoreTotal += score * watchCount;
    ratedCount += watchCount;
  }
  if (ratedCount === 0) {
    return null;
  }
  return Math.round((scoreTotal / ratedCount) * 1000) / 1000;
}

/** Column indices tied for the highest non-null average (empty when none rated). */
export function seasonColumnIndicesWithTopAverage(
  columns: ReadonlyArray<Pick<SeasonColumn, 'average'>>,
): Set<number> {
  let max: number | null = null;
  const indices: number[] = [];
  columns.forEach((col, index) => {
    if (col.average == null) {
      return;
    }
    if (max === null || col.average > max) {
      max = col.average;
      indices.length = 0;
      indices.push(index);
    } else if (col.average === max) {
      indices.push(index);
    }
  });
  return new Set(indices);
}

export type BuildSeasonalColumnsOptions = {
  /** Injectable clock for spanning-mode tests. */
  now?: Date;
  /** Client-side checkbox filter paired with the seasonYear slider. */
  yearFilters?: SeasonalYearFilters;
  /** Client-side seasonYear range filter (instant toggle over cached shows). */
  seasonYearFilter?: SeasonalSeasonYearFilter;
  /** Client-side list-status filter (instant toggle over cached shows). */
  listStatusFilters?: SeasonalListStatusFilters;
  genreFilters?: SeasonalGenreFilters;
  formatFilters?: SeasonalFormatFilters;
  /** Client-side adaptation-source filter (instant toggle over cached shows). */
  sourceFilters?: SeasonalSourceFilters;
  /** Weight each rated score by total watches and expose repeat counts. */
  includeRepeats?: boolean;
  /** Count `mal:` users' scores, statuses and hover lines like AniList users. */
  includeMalScores?: boolean;
  /** User Scores' score chip, matched against each show's per-user entries. */
  scoreFilter?: ComparisonScoreFilter;
  /** List date chip, matched against each show's per-user entries like the score chip. */
  listDateFilter?: SeasonalListDateFilter;
};

export type SeasonalListDateFilter = MultiUserListDateFilter;

/** Shows whose counted users' list dates pass ("one person" vs "everyone"). */
export function applySeasonalListDateFilter(
  shows: SeasonalShow[],
  filter: SeasonalListDateFilter,
): SeasonalShow[] {
  if (!listDateFilterActive(filter.state)) return shows;
  return shows.filter((show) =>
    listDatesPassForUsers(
      (show.entries ?? []).map((entry) => entry.listDates),
      filter.state,
      filter.mode,
    ),
  );
}

/** Shows whose counted users pass the score chip ("one person" vs "everyone"). */
export function applySeasonalScoreFilter(
  shows: SeasonalShow[],
  filter: ComparisonScoreFilter,
): SeasonalShow[] {
  if (!scoreFilterActive(filter)) return shows;
  return shows.filter((show) =>
    scoresPassScoreFilter(
      (show.entries ?? []).map((entry) => normalizeSeasonalListScore(entry.score) ?? 0),
      filter,
    ),
  );
}

/** Single-list convenience wrapper over {@link buildMultiUserSeasonalColumns}. */
export function buildSeasonalColumns(
  shows: SeasonalShow[],
  form: SeasonalScoresForm,
  options?: BuildSeasonalColumnsOptions,
): SeasonalScoresResult {
  return buildMultiUserSeasonalColumns(
    [{ username: form.usernames[0] ?? '', shows }],
    form,
    options,
  );
}

/** Entry filters per user, then merge by show, then show filters (see {@link mergeSeasonalUserLists}). */
export function mergeFilteredSeasonalUserLists(
  perUser: readonly SeasonalUserShows[],
  form: Pick<SeasonalScoresForm, 'airingNotesOnly' | 'notesFilter'>,
  options?: Pick<
    BuildSeasonalColumnsOptions,
    'listStatusFilters' | 'includeRepeats' | 'includeMalScores'
  >,
): SeasonalShow[] {
  const entryOptions: SeasonalEntryFilterOptions = {
    listStatusFilters: options?.listStatusFilters ?? DEFAULT_SEASONAL_LIST_STATUS_FILTERS,
    airingNotesOnly: form.airingNotesOnly,
    notesFilter: form.notesFilter ?? '#airing',
  };
  return mergeSeasonalUserLists(
    perUser.map((user) => ({
      username: user.username,
      shows: applySeasonalEntryFilters(user.shows, entryOptions),
    })),
    options?.includeRepeats === true,
    options?.includeMalScores === true,
  );
}

export function buildMultiUserSeasonalColumns(
  perUser: readonly SeasonalUserShows[],
  form: SeasonalScoresForm,
  options?: BuildSeasonalColumnsOptions,
): SeasonalScoresResult {
  const now = options?.now ?? new Date();
  const fetchedCount = perUser.reduce((total, user) => total + user.shows.length, 0);
  const allShows = perUser.flatMap((user) => user.shows);
  let filteredShows = applySeasonalYearFilters(
    mergeFilteredSeasonalUserLists(perUser, form, options),
    options?.yearFilters ?? DEFAULT_SEASONAL_YEAR_FILTERS,
    discoverSeasonalYears(allShows),
  );
  filteredShows = applySeasonalSeasonYearFilters(
    filteredShows,
    options?.seasonYearFilter ?? DEFAULT_SEASONAL_SEASON_YEAR_FILTER,
  );
  filteredShows = applySeasonalGenreFilters(
    filteredShows,
    options?.genreFilters ?? [],
    discoverSeasonalGenres(allShows),
  );
  filteredShows = applySeasonalFormatFilters(filteredShows, options?.formatFilters ?? []);
  filteredShows = applySeasonalSourceFilters(
    filteredShows,
    options?.sourceFilters ?? DEFAULT_SEASONAL_SOURCE_FILTERS,
  );
  filteredShows = applySeasonalScoreFilter(
    filteredShows,
    options?.scoreFilter ?? DEFAULT_SCORE_FILTER,
  );
  filteredShows = applySeasonalListDateFilter(
    filteredShows,
    options?.listDateFilter ?? DEFAULT_MULTI_USER_LIST_DATE_FILTER,
  );
  const specs = parseSeasonSpecs(
    form.seasonText,
    filteredShows,
    options?.yearFilters,
  );
  if (specs.length === 0) {
    // Disambiguate so the user knows whether to type a season or
    // refresh — the `all`/`allseasons`/`alltime` presets only fail to emit specs
    // when the fetched list itself has no usable seasonYear values.
    const trimmed = form.seasonText.trim().toLowerCase();
    const isPreset =
      trimmed === 'alltime' || trimmed === 'all' || trimmed === 'allseasons';
    if (isPreset && fetchedCount === 0) {
      return {
        kind: 'empty',
        message:
          "AniList didn't return any list entries for this user — the list may be private or the response was empty. Right-click Compare to force a fresh fetch.",
      };
    }
    if (isPreset) {
      return {
        kind: 'empty',
        message:
          trimmed === 'alltime'
            ? 'No shows matched the current source filters.'
            : 'None of the fetched shows have a season/year — try the Custom mode and enter seasons manually.',
      };
    }
    return { kind: 'empty', message: 'Enter at least one season or year to compare.' };
  }

  const columns: SeasonColumn[] = [];
  const matchOptions = { spanAiringSeasons: form.spanAiringSeasons, now };
  const appearsInTaggedSeasonById = new Map<number, boolean>();
  for (const show of filteredShows) {
    appearsInTaggedSeasonById.set(
      show.id,
      showAppearsInTaggedSeasonColumn(show, specs, matchOptions),
    );
  }

  for (const spec of specs) {
    const bucket = bucketShowsForSeason(filteredShows, spec, form.spanAiringSeasons, now);
    if (form.skipEmpty && bucket.length === 0) {
      continue;
    }
    columns.push({
      label: spec.label,
      season: spec.season,
      year: spec.year,
      matchAll: spec.matchAll,
      ratedCount: countRatedSeasonalShows(
        bucket,
        options?.includeRepeats === true,
      ),
      average: averageScore(bucket, options?.includeRepeats === true),
      shows: bucket.map((show) => ({
        id: show.id,
        title: show.title,
        coverImage: show.coverImage ?? null,
        malId: show.malId ?? null,
        origin: show.origin,
        score: normalizeSeasonalListScore(show.score),
        repeat: show.repeat ?? null,
        listStatus: show.listStatus ?? null,
        entries: show.entries,
        extendedPlacement: isExtendedSeasonPlacement(
          show,
          spec,
          form.spanAiringSeasons,
          appearsInTaggedSeasonById.get(show.id) ?? false,
        ),
      })),
    });
  }

  if (columns.length === 0) {
    return { kind: 'empty', message: 'No scored shows matched those seasons.' };
  }

  return { kind: 'columns', columns };
}
