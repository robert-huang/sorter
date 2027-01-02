/**
 * Global, persisted preferences for the Anime Tools surface (separate from
 * per-panel forms). Modeled on `displayPreferences.ts` — a tiny in-memory cache
 * with a pub/sub for cross-component reactivity and cross-tab sync via the
 * `storage` event.
 */
import type {
  WeeklyCalendarTimezone,
  WeeklyCalendarWeekStartDay,
} from './panels/weeklyCalendarLogic';
import {
  DEFAULT_WEEKLY_CALENDAR_TIMEZONE,
  DEFAULT_WEEKLY_CALENDAR_WEEK_START_DAY,
  isWeeklyCalendarTimezone,
  isWeeklyCalendarWeekStartDay,
} from './weeklyCalendarSettings';

export type BumpChartStyle = 'full' | 'simplified';

export const BUMP_CHART_STYLE_OPTIONS: readonly {
  value: BumpChartStyle;
  label: string;
  title: string;
}[] = [
  { value: 'full', label: 'Full', title: 'Show every rank pill.' },
  {
    value: 'simplified',
    label: 'Simplified',
    title:
      "Hide the pills in the middle of an item's unchanged runs, keeping the first and last, so large charts render faster. Exports follow the live chart.",
  },
];

export type BumpChartCandidateLayout = 'grouped' | 'rows';

export const BUMP_CHART_CANDIDATE_LAYOUT_OPTIONS: readonly {
  value: BumpChartCandidateLayout;
  label: string;
  title: string;
}[] = [
  {
    value: 'grouped',
    label: 'One group',
    title:
      "Each order's candidates share one row at the bottom of the chart. Click a group to list its candidates.",
  },
  {
    value: 'rows',
    label: 'Separate rows',
    title:
      "Each candidate gets its own row. Every order's candidates end on the last row of the chart.",
  },
];

export type ToolsPreferences = {
  /**
   * When true, the Shared Staff compare chart lists every production credit
   * (Storyboard, Production Assistant, etc). When false (default), only the
   * core production roles defined in `staffRoleFilter#isKeyProductionRole`
   * are kept — matching the "key roles" default used by A2A.
   */
  productionAllRoles: boolean;
  /** Infer unique Bump Chart lineages from exact labels and title variants. */
  bumpChartBestMatchByTitle: boolean;
  /** Include available item images when exporting Bump Chart PNGs. */
  bumpChartIncludeExportImages: boolean;
  /** Try verified MyAnimeList images when exporting Bump Chart PNGs. */
  bumpChartMalExportImages: boolean;
  /** Simplified hides rank pills in the middle of unchanged runs. */
  bumpChartStyle: BumpChartStyle;
  /** Grouped puts each column's candidates on one shared last row; rows gives each candidate its own row. */
  bumpChartCandidateLayout: BumpChartCandidateLayout;
  /** Show rewatch counts and weight Seasonal Scores averages by total watches. */
  seasonalScoresShowRepeats: boolean;
  /** Place shows in every Seasonal Scores column their airing dates overlap. */
  seasonalScoresSpanAiringSeasons: boolean;
  /** Count `mal:` users' scores and statuses in Seasonal Scores instead of only placing their shows. */
  seasonalScoresIncludeMalScores: boolean;
  /** Include a Weekly Calendar column for entries with no known airing day. */
  weeklyCalendarShowUnscheduledColumn: boolean;
  /** Load and display cached theme songs in Weekly Calendar. */
  weeklyCalendarShowThemeSongs: boolean;
  /** Right-click a green theme-song dot to remove it from the Spotify playlist (also in media modals). */
  weeklyCalendarAllowPlaylistRemoval: boolean;
  /** First Weekly Calendar column. */
  weeklyCalendarWeekStartDay: WeeklyCalendarWeekStartDay;
  /** Shared Tools time zone. Keep the original key for existing installations. */
  weeklyCalendarTimezone: WeeklyCalendarTimezone;
  activityWeekStart: number;
  activityIncludeRecovered: boolean;
  activityIncludeInferred: boolean;
  activityHistoricalScores: boolean;
  activitySmoothGenres: boolean;
  activityMedium: 'Both' | 'Anime' | 'Manga';
  activityRuns: 'All runs' | 'First pass' | 'Repeats';
  /** Map User Scores z-scores onto the target mean / std dev below. */
  scoreComparisonRescale: boolean;
  scoreComparisonTargetMean: number;
  /** Always > 0. */
  scoreComparisonTargetStdDev: number;
  /**
   * Colour names whose cached AniList data is over 90 days old: shows by cast
   * (Stats, Shared Staff) and staff by filmography (Favourites, Shared Credits).
   */
  highlightStaleCast: boolean;
  groupToolsByCategory: boolean;
};

const STORAGE_KEY = 'anime-tools:preferences:v1';
const LEGACY_SEASONAL_FORM_KEY = 'anime-tools-seasonal-scores-form';
const LEGACY_WEEKLY_CALENDAR_FORM_KEY = 'anime-tools-weekly-calendar-form';

export const DEFAULT_SCORE_COMPARISON_TARGET_MEAN = 70;
export const DEFAULT_SCORE_COMPARISON_TARGET_STD_DEV = 15;

const DEFAULT_PREFS: ToolsPreferences = {
  productionAllRoles: false,
  bumpChartBestMatchByTitle: true,
  bumpChartIncludeExportImages: false,
  bumpChartMalExportImages: false,
  bumpChartStyle: 'full',
  bumpChartCandidateLayout: 'grouped',
  seasonalScoresShowRepeats: false,
  seasonalScoresSpanAiringSeasons: false,
  seasonalScoresIncludeMalScores: false,
  weeklyCalendarShowUnscheduledColumn: false,
  weeklyCalendarShowThemeSongs: false,
  weeklyCalendarAllowPlaylistRemoval: false,
  weeklyCalendarWeekStartDay: DEFAULT_WEEKLY_CALENDAR_WEEK_START_DAY,
  weeklyCalendarTimezone: DEFAULT_WEEKLY_CALENDAR_TIMEZONE,
  activityWeekStart: 1,
  activityIncludeRecovered: true,
  activityIncludeInferred: true,
  activityHistoricalScores: false,
  activitySmoothGenres: true,
  activityMedium: 'Both',
  activityRuns: 'All runs',
  scoreComparisonRescale: false,
  scoreComparisonTargetMean: DEFAULT_SCORE_COMPARISON_TARGET_MEAN,
  scoreComparisonTargetStdDev: DEFAULT_SCORE_COMPARISON_TARGET_STD_DEV,
  highlightStaleCast: true,
  groupToolsByCategory: true,
};

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

let cached: ToolsPreferences | null = null;
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function readLegacyBoolean(storageKey: string, field: string): boolean {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed[field] === true;
  } catch {
    return false;
  }
}

/** A field from an old panel form, when it passes `isValid`. */
function readLegacyValue<T>(
  storageKey: string,
  field: string,
  isValid: (value: unknown) => value is T,
  fallback: T,
): T {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return fallback;
    }
    const value = (JSON.parse(raw) as Record<string, unknown>)[field];
    return isValid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

const isActivityWeek = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6;
const isActivityMedium = (v: unknown): v is ToolsPreferences['activityMedium'] =>
  v === 'Both' || v === 'Anime' || v === 'Manga';
const isActivityRuns = (v: unknown): v is ToolsPreferences['activityRuns'] =>
  v === 'All runs' || v === 'First pass' || v === 'Repeats';

function calendarPreferences(raw: Partial<ToolsPreferences> & { activityTimezone?: unknown } = {}) {
  const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
  const zone = [raw.weeklyCalendarTimezone, raw.activityTimezone].find(isWeeklyCalendarTimezone)
    ?? legacyWeeklyCalendarTimezone();
  return {
    weeklyCalendarTimezone: zone === 'UTC' ? 'utc' : zone,
    activityIncludeRecovered: isBoolean(raw.activityIncludeRecovered) ? raw.activityIncludeRecovered
      : readLegacyValue('tools:activitySummary:v1', 'recovered', isBoolean, DEFAULT_PREFS.activityIncludeRecovered),
    activityIncludeInferred: isBoolean(raw.activityIncludeInferred) ? raw.activityIncludeInferred
      : readLegacyValue('tools:activitySummary:v1', 'inferred', isBoolean, DEFAULT_PREFS.activityIncludeInferred),
    activityHistoricalScores: isBoolean(raw.activityHistoricalScores) ? raw.activityHistoricalScores
      : readLegacyValue('tools:activitySummary:v1', 'historical', isBoolean, false),
    activitySmoothGenres: isBoolean(raw.activitySmoothGenres) ? raw.activitySmoothGenres : DEFAULT_PREFS.activitySmoothGenres,
    activityMedium: isActivityMedium(raw.activityMedium) ? raw.activityMedium
      : readLegacyValue('tools:activitySummary:v1', 'medium', isActivityMedium, DEFAULT_PREFS.activityMedium),
    activityRuns: isActivityRuns(raw.activityRuns) ? raw.activityRuns
      : readLegacyValue('tools:activitySummary:v1', 'runs', isActivityRuns, DEFAULT_PREFS.activityRuns),
    activityWeekStart: isActivityWeek(raw.activityWeekStart) ? raw.activityWeekStart
      : readLegacyValue('tools:activitySummary:v1', 'week', isActivityWeek, DEFAULT_PREFS.activityWeekStart),
  };
}

/** Week start and time zone used to live in the Weekly Calendar form. */
function legacyWeeklyCalendarWeekStartDay(): WeeklyCalendarWeekStartDay {
  return readLegacyValue(
    LEGACY_WEEKLY_CALENDAR_FORM_KEY,
    'weekStartDay',
    isWeeklyCalendarWeekStartDay,
    DEFAULT_WEEKLY_CALENDAR_WEEK_START_DAY,
  );
}

function legacyWeeklyCalendarTimezone(): WeeklyCalendarTimezone {
  return readLegacyValue(
    LEGACY_WEEKLY_CALENDAR_FORM_KEY,
    'timezone',
    isWeeklyCalendarTimezone,
    readLegacyValue('tools:activitySummary:v1', 'zone', isWeeklyCalendarTimezone, DEFAULT_WEEKLY_CALENDAR_TIMEZONE),
  );
}

function defaultPreferencesWithLegacyPanelValues(): ToolsPreferences {
  return {
    ...DEFAULT_PREFS,
    ...calendarPreferences(),
    weeklyCalendarWeekStartDay: legacyWeeklyCalendarWeekStartDay(),
    seasonalScoresSpanAiringSeasons: readLegacyBoolean(
      LEGACY_SEASONAL_FORM_KEY,
      'spanAiringSeasons',
    ),
    weeklyCalendarShowUnscheduledColumn: readLegacyBoolean(
      LEGACY_WEEKLY_CALENDAR_FORM_KEY,
      'showUnscheduledColumn',
    ),
    weeklyCalendarShowThemeSongs: readLegacyBoolean(
      LEGACY_WEEKLY_CALENDAR_FORM_KEY,
      'showThemeSongs',
    ),
  };
}

function persistMigratedPreferences(prefs: ToolsPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore quota */
  }
}

// Cross-tab sync: another tab writing the same key fires `storage` here
// (never in the tab that wrote it). Drop the cache so the next read re-parses,
// then notify subscribers. Guarded for non-browser (test/SSR) environments.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) {
      return;
    }
    cached = null;
    emitChange();
  });
}

export function loadToolsPreferences(): ToolsPreferences {
  if (cached) {
    return cached;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cached = defaultPreferencesWithLegacyPanelValues();
      if (
        cached.seasonalScoresSpanAiringSeasons ||
        cached.weeklyCalendarShowUnscheduledColumn ||
        cached.weeklyCalendarShowThemeSongs ||
        cached.weeklyCalendarWeekStartDay !== DEFAULT_PREFS.weeklyCalendarWeekStartDay ||
        cached.weeklyCalendarTimezone !== DEFAULT_PREFS.weeklyCalendarTimezone ||
        !cached.activityIncludeRecovered || !cached.activityIncludeInferred || cached.activityHistoricalScores ||
        cached.activityMedium !== DEFAULT_PREFS.activityMedium || cached.activityRuns !== DEFAULT_PREFS.activityRuns
      ) {
        persistMigratedPreferences(cached);
      }
      return cached;
    }
    const parsed = JSON.parse(raw) as Partial<ToolsPreferences>;
    cached = {
      productionAllRoles: parsed.productionAllRoles === true,
      bumpChartBestMatchByTitle:
        parsed.bumpChartBestMatchByTitle !== false,
      bumpChartIncludeExportImages:
        parsed.bumpChartIncludeExportImages === true,
      bumpChartMalExportImages: parsed.bumpChartMalExportImages === true,
      bumpChartStyle:
        parsed.bumpChartStyle === 'simplified' ? 'simplified' : 'full',
      bumpChartCandidateLayout:
        parsed.bumpChartCandidateLayout === 'rows' ? 'rows' : 'grouped',
      seasonalScoresShowRepeats:
        parsed.seasonalScoresShowRepeats === true,
      seasonalScoresIncludeMalScores: parsed.seasonalScoresIncludeMalScores === true,
      seasonalScoresSpanAiringSeasons:
        typeof parsed.seasonalScoresSpanAiringSeasons === 'boolean'
          ? parsed.seasonalScoresSpanAiringSeasons
          : readLegacyBoolean(
              LEGACY_SEASONAL_FORM_KEY,
              'spanAiringSeasons',
            ),
      weeklyCalendarShowUnscheduledColumn:
        typeof parsed.weeklyCalendarShowUnscheduledColumn === 'boolean'
          ? parsed.weeklyCalendarShowUnscheduledColumn
          : readLegacyBoolean(
              LEGACY_WEEKLY_CALENDAR_FORM_KEY,
              'showUnscheduledColumn',
            ),
      weeklyCalendarShowThemeSongs:
        typeof parsed.weeklyCalendarShowThemeSongs === 'boolean'
          ? parsed.weeklyCalendarShowThemeSongs
          : readLegacyBoolean(
              LEGACY_WEEKLY_CALENDAR_FORM_KEY,
              'showThemeSongs',
            ),
      weeklyCalendarAllowPlaylistRemoval: parsed.weeklyCalendarAllowPlaylistRemoval === true,
      weeklyCalendarWeekStartDay: isWeeklyCalendarWeekStartDay(parsed.weeklyCalendarWeekStartDay)
        ? parsed.weeklyCalendarWeekStartDay
        : legacyWeeklyCalendarWeekStartDay(),
      ...calendarPreferences(parsed),
      scoreComparisonRescale: parsed.scoreComparisonRescale === true,
      scoreComparisonTargetMean: finiteOr(
        parsed.scoreComparisonTargetMean,
        DEFAULT_PREFS.scoreComparisonTargetMean,
      ),
      scoreComparisonTargetStdDev: positiveOr(
        parsed.scoreComparisonTargetStdDev,
        DEFAULT_PREFS.scoreComparisonTargetStdDev,
      ),
      highlightStaleCast: parsed.highlightStaleCast !== false,
      groupToolsByCategory: parsed.groupToolsByCategory !== false,
    };
    if (
      typeof parsed.seasonalScoresSpanAiringSeasons !== 'boolean' ||
      typeof parsed.weeklyCalendarShowUnscheduledColumn !== 'boolean' ||
      typeof parsed.weeklyCalendarShowThemeSongs !== 'boolean' ||
      !isWeeklyCalendarWeekStartDay(parsed.weeklyCalendarWeekStartDay) ||
      'activityTimezone' in parsed ||
      typeof parsed.activityIncludeRecovered !== 'boolean' ||
      typeof parsed.activityIncludeInferred !== 'boolean' ||
      typeof parsed.activityHistoricalScores !== 'boolean' ||
      !isActivityMedium(parsed.activityMedium) || !isActivityRuns(parsed.activityRuns) ||
      !isWeeklyCalendarTimezone(parsed.weeklyCalendarTimezone)
    ) {
      persistMigratedPreferences(cached);
    }
    return cached;
  } catch {
    cached = defaultPreferencesWithLegacyPanelValues();
    return cached;
  }
}

export function saveToolsPreferences(patch: Partial<ToolsPreferences>): ToolsPreferences {
  const next = { ...loadToolsPreferences(), ...patch };
  cached = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota */
  }
  emitChange();
  return next;
}

export function getProductionAllRoles(): boolean {
  return loadToolsPreferences().productionAllRoles;
}

export function subscribeToolsPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test-only reset. */
export function _clearToolsPreferencesForTesting(): void {
  cached = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
