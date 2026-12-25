import { describe, expect, it } from 'vitest';
import { encodeSeasonYear } from '../../lib/importers/anilist/filters';
import {
  buildWeeklyCalendarColumns,
  collectWeeklyCalendarMediaIds,
  collectWeeklyCalendarShows,
  compareWeeklyCalendarClassicOrder,
  computeAiredEpisodeCount,
  finalizeWeeklyCalendarResult,
  formatWeeklyCalendarEpisodeProgress,
  formatWeeklyCalendarDateRange,
  formatWeeklyCalendarDetailLines,
  formatWeeklyCalendarListStatusFilterLabel,
  buildWeeklyCalendarCustomSeasonYearOptions,
  buildWeeklyCalendarSeasonSegments,
  getWeeklyCalendarCustomSeasonMax,
  WEEKLY_CALENDAR_CUSTOM_SEASON_PAST_COUNT,
  defaultWeeklyCalendarCustomSeasonRange,
  getCurrentAnilistSeason,
  getNextAnilistSeason,
  getPreviousAnilistSeason,
  weeklyCalendarFetchKey,
  inferWeekdayFromPastAirings,
  isWeeklyCalendarSeasonScope,
  orderedWeekdayColumns,
  resolveEntrySchedule,
  resolveWeeklyCalendarSeasonSpecs,
  enumerateCustomSeasonSpecs,
  formatAnilistSeasonRangeLabel,
  WEEKLY_CALENDAR_NOT_ON_LIST_FILTER,
  WEEKLY_CALENDAR_NOT_ON_LIST_LABEL,
  entryMatchesWeeklyFormatFilters,
  entryMatchesWeeklyMediaStatusFilters,
  WEEKLY_CALENDAR_FORMAT_OPTIONS,
  WEEKLY_CALENDAR_MEDIA_STATUS_OPTIONS,
  entryMatchesWeeklyScoreFilters,
  formatWeeklyCalendarFormatFilterLabel,
  formatWeeklyCalendarMediaStatusFilterLabel,
  normalizeWeeklyCalendarFormatFilters,
  normalizeWeeklyCalendarMediaStatusFilters,
  DEFAULT_WEEKLY_CALENDAR_FORMAT_FILTERS,
  DEFAULT_WEEKLY_CALENDAR_MEDIA_STATUS_FILTERS,
  type WeeklyCalendarEntry,
  type WeeklyCalendarRawEntry,
  DEFAULT_WEEKLY_CALENDAR_FORM,
  describeWeeklyCalendarFilters,
  SPOTIFY_PLAYLIST_DESCRIPTION_MAX,
  weeklyCalendarPlaylistDefaultName,
} from '../panels/weeklyCalendarLogic';

function entry(
  overrides: Partial<WeeklyCalendarEntry> & Pick<WeeklyCalendarEntry, 'id' | 'title'>,
): WeeklyCalendarEntry {
  return {
    coverImage: null,
    format: 'TV',
    score: null,
    listStatus: 'CURRENT',
    progress: 0,
    totalEpisodes: null,
    popularity: 0,
    mediaStatus: 'RELEASING',
    startDate: null,
    endDate: null,
    nextAiringAt: null,
    airedCount: null,
    weekdayJs: null,
    airingTimeMinutes: null,
    inferredWeekday: false,
    ...overrides,
  };
}

describe('weeklyCalendarPlaylistDefaultName', () => {
  it('appends the local date', () => {
    const now = new Date(2026, 9, 3, 23, 30);
    expect(weeklyCalendarPlaylistDefaultName('Fall 2026', now)).toBe('Fall 2026 theme songs · 2026-10-03');
    expect(weeklyCalendarPlaylistDefaultName(null, now)).toBe('Weekly Calendar theme songs · 2026-10-03');
  });
});

describe('describeWeeklyCalendarFilters', () => {
  it('summarizes season, user and active filters, skipping formats when all are on', () => {
    expect(
      describeWeeklyCalendarFilters(
        {
          ...DEFAULT_WEEKLY_CALENDAR_FORM,
          username: ' robert ',
          seasonScope: 'current',
          listStatusFilters: ['CURRENT', 'NOT_ON_LIST'],
        },
        'Fall 2026',
      ),
    ).toBe(
      'Weekly Calendar theme songs · Fall 2026 · robert · list: current, not on list · airing: releasing, not yet released',
    );
  });

  it('includes formats, score and extra parts when narrowed', () => {
    expect(
      describeWeeklyCalendarFilters(
        {
          ...DEFAULT_WEEKLY_CALENDAR_FORM,
          formatFilters: ['TV', 'ONA'],
          userScoreInclude: 'rated',
          scoreMin: 70,
          scoreMax: null,
        },
        null,
        ['songs not on the playlist only'],
      ),
    ).toBe(
      'Weekly Calendar theme songs · user list · list: current, repeating · airing: releasing, not yet released · formats: TV, ONA · score rated 70–100 · songs not on the playlist only',
    );
  });

  it("stays within Spotify's description limit", () => {
    const description = describeWeeklyCalendarFilters(
      { ...DEFAULT_WEEKLY_CALENDAR_FORM, username: 'x'.repeat(400) },
      null,
    );
    expect(description).toHaveLength(SPOTIFY_PLAYLIST_DESCRIPTION_MAX);
    expect(description.endsWith('…')).toBe(true);
  });
});

describe('getCurrentAnilistSeason', () => {
  it('maps July to Summer of the same year', () => {
    expect(getCurrentAnilistSeason(new Date('2026-07-14T12:00:00Z'))).toEqual({
      season: 'SUMMER',
      year: 2026,
    });
  });
});

describe('getNextAnilistSeason', () => {
  it('rolls from Summer to Fall in the same year', () => {
    expect(getNextAnilistSeason({ season: 'SUMMER', year: 2026 })).toEqual({
      season: 'FALL',
      year: 2026,
    });
  });

  it('rolls from Fall to Winter next year', () => {
    expect(getNextAnilistSeason({ season: 'FALL', year: 2026 })).toEqual({
      season: 'WINTER',
      year: 2027,
    });
  });
});

describe('getPreviousAnilistSeason', () => {
  it('rolls from Spring to Winter in the same year', () => {
    expect(getPreviousAnilistSeason({ season: 'SPRING', year: 2026 })).toEqual({
      season: 'WINTER',
      year: 2026,
    });
  });

  it('rolls from Winter to Fall of the previous year', () => {
    expect(getPreviousAnilistSeason({ season: 'WINTER', year: 2026 })).toEqual({
      season: 'FALL',
      year: 2025,
    });
  });
});

describe('defaultWeeklyCalendarCustomSeasonRange', () => {
  it('defaults min and max to the current season', () => {
    const now = new Date('2026-07-14T12:00:00Z');
    const range = defaultWeeklyCalendarCustomSeasonRange(now);
    const encoded = encodeSeasonYear('SUMMER', 2026);
    expect(range).toEqual({
      customSeasonMinEncoded: encoded,
      customSeasonMaxEncoded: encoded,
    });
  });
});

describe('buildWeeklyCalendarCustomSeasonYearOptions', () => {
  it('spans configured past seasons through one year ahead', () => {
    const now = new Date('2026-04-15T12:00:00Z');
    const options = buildWeeklyCalendarCustomSeasonYearOptions(now);
    const max = getWeeklyCalendarCustomSeasonMax(now);
    expect(options).toHaveLength(WEEKLY_CALENDAR_CUSTOM_SEASON_PAST_COUNT + 5);
    expect(options[0]).toBe(encodeSeasonYear('SPRING', 2016));
    expect(options[options.length - 1]).toBe(encodeSeasonYear(max.season, max.year));
    expect(options[options.length - 1]).toBe(encodeSeasonYear('SPRING', 2027));
  });
});

describe('resolveWeeklyCalendarSeasonSpecs', () => {
  it('resolves the season immediately before the current season', () => {
    expect(
      resolveWeeklyCalendarSeasonSpecs(
        {
          seasonScope: 'previous',
          customSeasonMinEncoded: 0,
          customSeasonMaxEncoded: 0,
        },
        new Date('2026-07-14T12:00:00Z'),
      ),
    ).toEqual([{ season: 'SPRING', year: 2026 }]);
  });

  it('resolves custom encoded season range within the picker window', () => {
    const now = new Date('2026-04-15T12:00:00Z');
    const options = buildWeeklyCalendarCustomSeasonYearOptions(now);
    const winter2026 = encodeSeasonYear('WINTER', 2026);
    expect(
      resolveWeeklyCalendarSeasonSpecs(
        {
          seasonScope: 'custom',
          customSeasonMinEncoded: winter2026,
          customSeasonMaxEncoded: winter2026,
        },
        now,
      ),
    ).toEqual([{ season: 'WINTER', year: 2026 }]);

    const spring2016 = options[0]!;
    const maxSeason = options[options.length - 1]!;
    expect(
      resolveWeeklyCalendarSeasonSpecs(
        {
          seasonScope: 'custom',
          customSeasonMinEncoded: spring2016,
          customSeasonMaxEncoded: maxSeason,
        },
        now,
      ),
    ).toHaveLength(options.length);
  });
});

describe('buildWeeklyCalendarSeasonSegments', () => {
  it('includes Previous in the five season-scope options', () => {
    expect(
      buildWeeklyCalendarSeasonSegments(
        new Date('2026-07-14T12:00:00Z'),
      ),
    ).toEqual([
      { value: 'previous', label: 'Spring 2026' },
      { value: 'watching', label: 'User List' },
      { value: 'current', label: 'Summer 2026' },
      { value: 'next', label: 'Fall 2026' },
      { value: 'custom', label: 'Custom' },
    ]);
  });
});

describe('enumerateCustomSeasonSpecs', () => {
  it('swaps inverted min/max bounds', () => {
    const now = new Date('2026-04-15T12:00:00Z');
    const options = buildWeeklyCalendarCustomSeasonYearOptions(now);
    const lo = options[1]!;
    const hi = options[3]!;
    expect(enumerateCustomSeasonSpecs(hi, lo, options)).toHaveLength(3);
  });
});

describe('formatAnilistSeasonRangeLabel', () => {
  it('collapses when min and max are the same season', () => {
    expect(
      formatAnilistSeasonRangeLabel(
        { season: 'SUMMER', year: 2026 },
        { season: 'SUMMER', year: 2026 },
      ),
    ).toBe('Summer 2026');
  });

  it('formats a range across seasons', () => {
    expect(
      formatAnilistSeasonRangeLabel(
        { season: 'SPRING', year: 2025 },
        { season: 'SUMMER', year: 2026 },
      ),
    ).toBe('Spring 2025 - Summer 2026');
  });
});

describe('weeklyCalendarFetchKey', () => {
  it('distinguishes each fetched calendar source', () => {
    const base = {
      customSeasonMinEncoded: encodeSeasonYear('FALL', 2025),
      customSeasonMaxEncoded: encodeSeasonYear('WINTER', 2026),
    };
    expect(weeklyCalendarFetchKey({ ...base, seasonScope: 'watching' })).toBe('watching');
    expect(weeklyCalendarFetchKey({ ...base, seasonScope: 'previous' })).toBe('previous');
    expect(weeklyCalendarFetchKey({ ...base, seasonScope: 'current' })).toBe('current');
    expect(weeklyCalendarFetchKey({ ...base, seasonScope: 'next' })).toBe('next');
  });

  it('includes encoded min/max values for custom scope', () => {
    const min = encodeSeasonYear('FALL', 2025);
    const max = encodeSeasonYear('WINTER', 2026);
    expect(
      weeklyCalendarFetchKey({
        seasonScope: 'custom',
        customSeasonMinEncoded: min,
        customSeasonMaxEncoded: max,
      }),
    ).toBe(`custom:${min}:${max}`);
  });
});

describe('isWeeklyCalendarSeasonScope', () => {
  it('treats Previous as season browsing rather than User List mode', () => {
    expect(isWeeklyCalendarSeasonScope('previous')).toBe(true);
    expect(isWeeklyCalendarSeasonScope('watching')).toBe(false);
  });
});

describe('computeAiredEpisodeCount', () => {
  it('prefers the reported broadcast over an estimate when numbering skips', () => {
    expect(computeAiredEpisodeCount({ episode: 3 }, { episode: 5 })).toBe(3);
  });

  it('estimates from the next episode, including a show awaiting its premiere', () => {
    expect(computeAiredEpisodeCount(null, { episode: 5 })).toBe(4);
    expect(computeAiredEpisodeCount(null, { episode: 1 })).toBe(0);
  });

  it('leaves the count unknown without broadcast data', () => {
    expect(computeAiredEpisodeCount(null, null)).toBeNull();
  });
});

describe('inferWeekdayFromPastAirings', () => {
  it('picks the most common weekday from past airing timestamps', () => {
    const inferred = inferWeekdayFromPastAirings(
      [1704153600, 1704758400, 1705363200],
      'UTC',
      1706000000,
    );
    expect(inferred?.weekdayJs).toBe(2);
  });
});

describe('orderedWeekdayColumns', () => {
  it('starts on Monday by default ordering', () => {
    expect(orderedWeekdayColumns('MONDAY').map((col) => col.label)).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);
  });
});

describe('buildWeeklyCalendarColumns', () => {
  it('buckets by weekday and sorts watching rows by airing time', () => {
    const columns = buildWeeklyCalendarColumns(
      [
        entry({
          id: 1,
          title: 'Late',
          weekdayJs: 2,
          airingTimeMinutes: 23 * 60,
        }),
        entry({
          id: 2,
          title: 'Early',
          weekdayJs: 2,
          airingTimeMinutes: 12 * 60,
        }),
      ],
      { weekStartDay: 'MONDAY', showUnscheduledColumn: false, seasonMode: false },
    );
    const tuesday = columns.find((col) => col.label === 'Tuesday');
    expect(tuesday?.shows.map((show) => show.title)).toEqual(['Early', 'Late']);
  });

  it('adds an unscheduled column when enabled', () => {
    const columns = buildWeeklyCalendarColumns(
      [entry({ id: 1, title: 'Mystery', weekdayJs: null })],
      { weekStartDay: 'MONDAY', showUnscheduledColumn: true, seasonMode: false },
    );
    const last = columns[columns.length - 1];
    expect(last?.label).toBe('Unknown');
    expect(last?.shows).toHaveLength(1);
  });
});

describe('compareWeeklyCalendarClassicOrder', () => {
  it('orders scored entries before watching without score', () => {
    const scored = entry({ id: 1, title: 'A', score: 90, listStatus: 'CURRENT' });
    const watching = entry({ id: 2, title: 'B', score: null, listStatus: 'CURRENT' });
    expect(compareWeeklyCalendarClassicOrder(scored, watching)).toBeLessThan(0);
  });
});

describe('finalizeWeeklyCalendarResult', () => {
  it('filters by tagged season inclusively without changing the calendar fetch key', () => {
    const raw: WeeklyCalendarRawEntry[] = [
      { ...entry({ id: 1, title: 'Fall' }), season: 'FALL', seasonYear: 2025 },
      { ...entry({ id: 2, title: 'Winter' }), season: 'WINTER', seasonYear: 2026 },
      { ...entry({ id: 3, title: 'Spring' }), season: 'SPRING', seasonYear: 2026 },
      { ...entry({ id: 4, title: 'Unknown' }), season: null, seasonYear: 2026 },
    ];
    const base = { ...DEFAULT_WEEKLY_CALENDAR_FORM, showUnscheduledColumn: true };
    const range = {
      ...base,
      seasonYearMin: encodeSeasonYear('FALL', 2025),
      seasonYearMax: encodeSeasonYear('WINTER', 2026),
    };
    const ids = (form: typeof base) => {
      const result = finalizeWeeklyCalendarResult(raw, form, null);
      return result.kind === 'columns' ? collectWeeklyCalendarMediaIds(result).sort() : [];
    };
    expect(ids(base)).toEqual([1, 2, 3, 4]);
    expect(ids(range)).toEqual([1, 2]);
    expect(ids({ ...range, seasonYearMax: null })).toEqual([1, 2, 3]);
    expect(ids({ ...range, seasonScope: 'custom' })).toEqual([1, 2]);
    expect(weeklyCalendarFetchKey(range)).toBe(weeklyCalendarFetchKey(base));
    expect(describeWeeklyCalendarFilters(range, null)).toContain('seasonYear: Fall 2025–Winter 2026');
  });

  it('resolves next airing weekday into columns', () => {
    const raw: WeeklyCalendarRawEntry = {
      ...entry({ id: 1, title: 'Show', progress: 2 }),
      nextAiringAt: 1704153600, // 2024-01-02 00:00 UTC
      pastAiringAts: [],
      airedCount: 2,
    };
    const result = finalizeWeeklyCalendarResult(
      [raw],
      { ...DEFAULT_WEEKLY_CALENDAR_FORM, showUnscheduledColumn: false },
      null,
      new Date('2024-01-01T00:00:00Z'),
    );
    expect(result.kind).toBe('columns');
    if (result.kind === 'columns') {
      const total = result.columns.reduce((sum, col) => sum + col.shows.length, 0);
      expect(total).toBe(1);
    }
  });

  it('filters by list status selection', () => {
    const raw: WeeklyCalendarRawEntry = {
      ...entry({ id: 1, title: 'Show', listStatus: 'COMPLETED' }),
      pastAiringAts: [],
    };
    const result = finalizeWeeklyCalendarResult(
      [raw],
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        watchingListStatusFilters: ['CURRENT', 'REPEATING'],
      },
      null,
    );
    expect(result.kind).toBe('empty');
  });

  it('filters rated shows by score range', () => {
    const raw: WeeklyCalendarRawEntry[] = [
      {
        ...entry({ id: 1, title: 'Below range', score: 70 }),
        nextAiringAt: 1704153600,
        pastAiringAts: [],
      },
      {
        ...entry({ id: 2, title: 'In range', score: 85 }),
        nextAiringAt: 1704153600,
        pastAiringAts: [],
      },
    ];
    const result = finalizeWeeklyCalendarResult(
      raw,
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        userScoreInclude: 'rated',
        scoreMin: 80,
      },
      null,
    );
    expect(result.kind).toBe('columns');
    if (result.kind === 'columns') {
      expect(result.columns.flatMap((column) => column.shows).map((show) => show.title)).toEqual([
        'In range',
      ]);
    }
  });

  it('treats missing and zero scores as unrated', () => {
    const unratedOnly = {
      userScoreInclude: 'unrated' as const,
      scoreMin: null,
      scoreMax: null,
    };
    expect(entryMatchesWeeklyScoreFilters(null, unratedOnly)).toBe(true);
    expect(entryMatchesWeeklyScoreFilters(0, unratedOnly)).toBe(true);
    expect(entryMatchesWeeklyScoreFilters(85, unratedOnly)).toBe(false);
  });

  it('excludes FINISHED media by default airing status filter', () => {
    const raw: WeeklyCalendarRawEntry = {
      ...entry({
        id: 1,
        title: 'Replica Datte, Koi wo Suru.',
        listStatus: 'REPEATING',
        mediaStatus: 'FINISHED',
        progress: 10,
        totalEpisodes: 13,
      }),
      pastAiringAts: [1775572200, 1776177000],
    };
    const excluded = finalizeWeeklyCalendarResult(
      [raw],
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        watchingListStatusFilters: ['REPEATING'],
        showUnscheduledColumn: true,
      },
      null,
      new Date('2026-07-22T12:00:00Z'),
    );
    expect(excluded.kind).toBe('empty');

    const included = finalizeWeeklyCalendarResult(
      [raw],
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        watchingListStatusFilters: ['REPEATING'],
        mediaStatusFilters: ['FINISHED'],
        showUnscheduledColumn: true,
      },
      null,
      new Date('2026-07-22T12:00:00Z'),
    );
    expect(included.kind).toBe('columns');
  });

  it('defaults airing status filters to RELEASING and NOT_YET_RELEASED', () => {
    expect(DEFAULT_WEEKLY_CALENDAR_MEDIA_STATUS_FILTERS).toEqual(['RELEASING', 'NOT_YET_RELEASED']);
    expect(normalizeWeeklyCalendarMediaStatusFilters(undefined)).toEqual(
      DEFAULT_WEEKLY_CALENDAR_MEDIA_STATUS_FILTERS,
    );
    expect(entryMatchesWeeklyMediaStatusFilters('FINISHED', ['RELEASING'])).toBe(false);
    expect(
      entryMatchesWeeklyMediaStatusFilters(
        'RELEASING',
        DEFAULT_WEEKLY_CALENDAR_MEDIA_STATUS_FILTERS,
      ),
    ).toBe(true);
    expect(formatWeeklyCalendarMediaStatusFilterLabel('HIATUS')).toBe('HIATUS');
  });

  it('defaults to all anime formats and preserves a persisted subset', () => {
    expect(DEFAULT_WEEKLY_CALENDAR_FORMAT_FILTERS).toEqual([
      'TV',
      'TV_SHORT',
      'MOVIE',
      'SPECIAL',
      'OVA',
      'ONA',
      'MUSIC',
    ]);
    expect(normalizeWeeklyCalendarFormatFilters(undefined)).toEqual(
      DEFAULT_WEEKLY_CALENDAR_FORMAT_FILTERS,
    );
    expect(normalizeWeeklyCalendarFormatFilters(['TV', 'OVA', 'INVALID'])).toEqual(['TV', 'OVA']);
    expect(formatWeeklyCalendarFormatFilterLabel('TV_SHORT')).toBe('TV_SHORT');
  });

  it('keeps entries missing a format or airing status until an option is deselected', () => {
    expect(entryMatchesWeeklyFormatFilters(null, [...WEEKLY_CALENDAR_FORMAT_OPTIONS])).toBe(true);
    expect(entryMatchesWeeklyFormatFilters(null, ['TV'])).toBe(false);
    expect(entryMatchesWeeklyMediaStatusFilters(null, [...WEEKLY_CALENDAR_MEDIA_STATUS_OPTIONS])).toBe(true);
    expect(entryMatchesWeeklyMediaStatusFilters(null, DEFAULT_WEEKLY_CALENDAR_MEDIA_STATUS_FILTERS)).toBe(false);
  });

  it('filters movies when MOVIE is deselected', () => {
    const formatFilters = DEFAULT_WEEKLY_CALENDAR_FORMAT_FILTERS.filter(
      (format) => format !== 'MOVIE',
    );
    expect(entryMatchesWeeklyFormatFilters('TV', formatFilters)).toBe(true);
    expect(entryMatchesWeeklyFormatFilters('MOVIE', formatFilters)).toBe(false);

    const result = finalizeWeeklyCalendarResult(
      [
        {
          ...entry({ id: 1, title: 'Series', format: 'TV' }),
          nextAiringAt: 1704153600,
        },
        {
          ...entry({ id: 2, title: 'Movie', format: 'MOVIE' }),
          nextAiringAt: 1704153600,
        },
      ],
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        formatFilters,
      },
      null,
      new Date('2024-01-01T00:00:00Z'),
    );

    expect(result.kind).toBe('columns');
    if (result.kind === 'columns') {
      expect(result.columns.flatMap((column) => column.shows).map((show) => show.title)).toEqual([
        'Series',
      ]);
    }
  });

  it('includes NOT ON LIST shows when that filter is selected', () => {
    const raw: WeeklyCalendarRawEntry = {
      ...entry({ id: 1, title: 'Show', listStatus: null }),
      nextAiringAt: 1704153600,
      pastAiringAts: [],
      airedCount: 1,
    };
    const filteredOut = finalizeWeeklyCalendarResult(
      [raw],
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        seasonScope: 'current',
        listStatusFilters: ['CURRENT', 'REPEATING'],
        showUnscheduledColumn: false,
      },
      'Summer 2026',
    );
    expect(filteredOut.kind).toBe('empty');

    const included = finalizeWeeklyCalendarResult(
      [raw],
      {
        ...DEFAULT_WEEKLY_CALENDAR_FORM,
        seasonScope: 'current',
        listStatusFilters: [WEEKLY_CALENDAR_NOT_ON_LIST_FILTER],
        showUnscheduledColumn: false,
      },
      'Summer 2026',
      new Date('2026-07-14T12:00:00Z'),
    );
    expect(included.kind).toBe('columns');
  });

  it('labels NOT ON LIST for the status chip', () => {
    expect(formatWeeklyCalendarListStatusFilterLabel(WEEKLY_CALENDAR_NOT_ON_LIST_FILTER)).toBe(
      WEEKLY_CALENDAR_NOT_ON_LIST_LABEL,
    );
    expect(formatWeeklyCalendarListStatusFilterLabel('PLANNING')).toBe('PLANNING');
  });
});

describe('formatWeeklyCalendarEpisodeProgress', () => {
  it('uses total episode count as the denominator when known', () => {
    expect(formatWeeklyCalendarEpisodeProgress(3, 12)).toBe('ep 3/12');
  });

  it('uses ? when total episode count is unknown', () => {
    expect(formatWeeklyCalendarEpisodeProgress(3, null)).toBe('ep 3/?');
  });

  it('omits progress when unwatched and total is unknown', () => {
    expect(formatWeeklyCalendarEpisodeProgress(0, null)).toBeNull();
  });
});

describe('formatWeeklyCalendarDateRange', () => {
  it('formats start and end dates', () => {
    expect(
      formatWeeklyCalendarDateRange(
        { year: 2026, month: 1, day: 5 },
        { year: 2026, month: 3, day: 28 },
      ),
    ).toBe('2026-01-05 - 2026-03-28');
  });

  it('preserves unknown fuzzy-date components', () => {
    expect(formatWeeklyCalendarDateRange({ year: 2026, month: 10, day: null }, null)).toBe(
      '2026-10-?? - ?',
    );
    expect(formatWeeklyCalendarDateRange({ year: 2026, month: null, day: null }, null)).toBe(
      '2026-??-?? - ?',
    );
  });

  it('uses ? when end date is missing', () => {
    expect(formatWeeklyCalendarDateRange({ year: 2026, month: 1, day: 5 }, null)).toBe(
      '2026-01-05 - ?',
    );
  });

  it('returns null when both dates are missing', () => {
    expect(formatWeeklyCalendarDateRange(null, null)).toBeNull();
  });
});

describe('formatWeeklyCalendarDetailLines', () => {
  it('puts metadata on separate lines with airing time last', () => {
    const lines = formatWeeklyCalendarDetailLines(
      entry({
        id: 1,
        title: 'Show',
        progress: 3,
        airedCount: 5,
        startDate: { year: 2026, month: 1, day: 5 },
        endDate: { year: 2026, month: 3, day: 28 },
        totalEpisodes: 12,
        nextAiringAt: 1704153600,
      }),
      'UTC',
    );
    expect(lines.primary).toContain('ep 3/12');
    expect(lines.primary).toContain('2026-01-05 - 2026-03-28');
    expect(lines.primary).not.toContain('episodes left');
    expect(lines.episodesLeft).toBe('9 episodes left');
    expect(lines.secondary).toBeTruthy();
    expect(lines.primary).not.toContain('Tue');
  });

  it('omits episodes left when list status is COMPLETED', () => {
    const lines = formatWeeklyCalendarDetailLines(
      entry({
        id: 1,
        title: 'Show',
        listStatus: 'COMPLETED',
        progress: 8,
        totalEpisodes: 12,
      }),
      'UTC',
    );
    expect(lines.episodesLeft).toBeNull();
  });
});

describe('resolveEntrySchedule', () => {
  it('prefers next airing over inferred schedule', () => {
    const schedule = resolveEntrySchedule(
      entry({ id: 1, title: 'A', nextAiringAt: 1704153600 }),
      [1704758400],
      'UTC',
      new Date('2024-01-01T00:00:00Z'),
    );
    expect(schedule.inferredWeekday).toBe(false);
    expect(schedule.weekdayJs).not.toBeNull();
  });
});

describe('collectWeeklyCalendarMediaIds', () => {
  it('returns unique media ids across columns', () => {
    const result = {
      kind: 'columns' as const,
      seasonLabel: null,
      columns: [
        {
          key: 'mon',
          label: 'Mon',
          weekdayJs: 1,
          shows: [entry({ id: 10, title: 'A' }), entry({ id: 20, title: 'B' })],
        },
        {
          key: 'tue',
          label: 'Tue',
          weekdayJs: 2,
          shows: [entry({ id: 20, title: 'B' }), entry({ id: 30, title: 'C' })],
        },
      ],
    };
    expect(collectWeeklyCalendarMediaIds(result).sort((a, b) => a - b)).toEqual([10, 20, 30]);
  });
});

describe('collectWeeklyCalendarShows', () => {
  it('dedupes shows by id and sorts by title', () => {
    const result = {
      kind: 'columns' as const,
      seasonLabel: null,
      columns: [
        {
          key: 'mon',
          label: 'Mon',
          weekdayJs: 1,
          shows: [entry({ id: 2, title: 'Beta' })],
        },
        {
          key: 'tue',
          label: 'Tue',
          weekdayJs: 2,
          shows: [entry({ id: 1, title: 'Alpha' }), entry({ id: 2, title: 'Beta' })],
        },
      ],
    };
    const shows = collectWeeklyCalendarShows(result);
    expect(shows.map((show) => show.id)).toEqual([1, 2]);
    expect(shows.map((show) => show.title)).toEqual(['Alpha', 'Beta']);
  });
});
