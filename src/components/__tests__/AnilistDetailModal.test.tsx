/**
 * Phase D: AnilistDetailModal lazy-expansion contract.
 *
 *   - First open with an empty `characters` array → triggers
 *     `runAnilistMediaLazyExpansion(id)` exactly once, re-reads detail.
 *   - First open with non-empty `characters` → does NOT trigger
 *     expansion (cached path).
 *   - The explicit Refresh button always triggers expansion + bumps
 *     loadTick so the cached read fires again.
 *
 * Mocks the read + runner modules to keep the test free of SQLite.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/importers/anilist/readQueries', () => ({
  productionReads: {
    getMediaDetail: vi.fn(),
    getMediaCastExpansionStatus: vi.fn(),
    getMediaRelationsExpansionFetchedAt: vi.fn(),
    getMediaThemeSongsExpansion: vi.fn(),
    getMediaThemeSongsExpansionFetchedAt: vi.fn(),
    getFavouriteEntityIdsForUsername: vi.fn(),
    getAnilistUserByName: vi.fn(),
    getListEntriesByMediaIds: vi.fn(),
  },
}));
vi.mock('../../lib/importers/anilist/runners', () => ({
  runAnilistMediaLazyExpansion: vi.fn(),
  runAnilistMediaRelationsRefresh: vi.fn(),
  runAnilistMediaThemeSongsExpansion: vi.fn(),
}));

import { productionReads } from '../../lib/importers/anilist/readQueries';
import {
  runAnilistMediaLazyExpansion,
  runAnilistMediaRelationsRefresh,
  runAnilistMediaThemeSongsExpansion,
} from '../../lib/importers/anilist/runners';
import {
  anilistUrlForCharacter,
  anilistUrlForMediaEntry,
  anilistUrlForStaffId,
} from '../../lib/importers/anilist/anilistLinks';
import { writeLastAnilistUsername } from '../../lib/importers/anilist/lastUsername';
import { AnilistDetailModal } from '../AnilistDetailModal';
import { WeeklyCalendarThemeSongGroups } from '../../tools/panels/WeeklyCalendarPanel';
import { anisongdbRows } from '../../lib/importers/anilist/themeSongs/anisongdbSupplement';
import * as spotify from '../../lib/spotify/spotifyPlaylist';
import * as preferences from '../../lib/spotify/spotifyLocalFileMatchPreferences';
import * as previewCache from '../../lib/importers/anilist/toolsPersistentCache';

const mockedGetMediaDetail = vi.mocked(productionReads.getMediaDetail);
const mockedGetExpansionStatus = vi.mocked(productionReads.getMediaCastExpansionStatus);
const mockedGetRelationsFetchedAt = vi.mocked(productionReads.getMediaRelationsExpansionFetchedAt);
const mockedGetThemeSongs = vi.mocked(productionReads.getMediaThemeSongsExpansion);
const mockedGetThemeSongsFetchedAt = vi.mocked(
  productionReads.getMediaThemeSongsExpansionFetchedAt,
);
const mockedGetFavouriteEntityIds = vi.mocked(
  productionReads.getFavouriteEntityIdsForUsername,
);
const mockedGetAnilistUserByName = vi.mocked(
  productionReads.getAnilistUserByName,
);
const mockedGetListEntries = vi.mocked(
  productionReads.getListEntriesByMediaIds,
);
const mockedExpand = vi.mocked(runAnilistMediaLazyExpansion);
const mockedRelationsRefresh = vi.mocked(runAnilistMediaRelationsRefresh);
const mockedThemeExpand = vi.mocked(runAnilistMediaThemeSongsExpansion);

function makeMedia(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: 'ANIME' as const,
    title_english: `EN-${id}`,
    title_romaji: null,
    title_native: null,
    cover_image: null,
    format: 'TV' as const,
    status: 'FINISHED' as const,
    episodes: 12,
    chapters: null,
    start_year: 2020,
    start_month: null,
    start_day: null,
    end_year: null,
    end_month: null,
    end_day: null,
    season: null,
    season_year: null,
    mean_score: null,
    favourites: null,
    country_of_origin: null,
    genres_json: null,
    synonyms_json: null,
    fetched_at: 0,
    updated_at: 0,
    source_fetched_at: null,
    ...overrides,
  };
}

function makeDetail(id: number, hasCharacters: boolean) {
  return {
    media: makeMedia(id),
    studios: [],
    tags: [],
    characters: hasCharacters
      ? [
          {
            character: {
              id: 1,
              name_full: 'Char',
              name_native: null,
              name_alternatives_json: null,
              name_alternatives_spoiler_json: null,
              image: null,
              age: null,
              gender: null,
              favourites: null,
              birth_year: null,
              birth_month: null,
              birth_day: null,
              fetched_at: 0,
              updated_at: 0,
            },
            role: 'MAIN',
            sortOrder: 0,
            voiceActors: [],
          },
        ]
      : [],
    productionStaff: [],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  // React 18 act() requires this opt-in flag in non-RTL test envs.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
});

function makeExpansionStatus(mediaId: number, complete: boolean) {
  return {
    mediaId,
    language: 'JAPANESE',
    charactersFetchedAt: complete ? 1_700_000_000_000 : null,
    staffFetchedAt: complete ? 1_700_000_000_000 : null,
    charactersComplete: complete,
    staffComplete: complete,
  };
}

beforeEach(() => {
  localStorage.removeItem('anilist:lastUsername');
  mockedGetMediaDetail.mockReset();
  mockedGetExpansionStatus.mockReset();
  mockedGetRelationsFetchedAt.mockReset();
  mockedGetThemeSongs.mockReset();
  mockedGetThemeSongsFetchedAt.mockReset();
  mockedGetFavouriteEntityIds.mockReset();
  mockedGetAnilistUserByName.mockReset();
  mockedGetListEntries.mockReset();
  mockedGetFavouriteEntityIds.mockResolvedValue({
    mediaIds: new Set(),
    characterIds: new Set(),
    staffIds: new Set(),
    studioIds: new Set(),
  });
  mockedGetAnilistUserByName.mockResolvedValue(null);
  mockedGetListEntries.mockResolvedValue(new Map());
  mockedGetRelationsFetchedAt.mockResolvedValue(null);
  mockedGetThemeSongsFetchedAt.mockResolvedValue(1_700_000_000_000);
  mockedGetThemeSongs.mockResolvedValue({
    mediaId: 1,
    malId: 1,
    fetchedAt: 1_700_000_000_000,
    payload: { version: 1, aniplaylistAvailable: true, rows: [] },
  });
  mockedThemeExpand.mockReset();
  mockedThemeExpand.mockResolvedValue({
    mediaId: 1,
    malId: 1,
    fetchedAt: 1_700_000_000_000,
    payload: { version: 1, aniplaylistAvailable: true, rows: [] },
    rowsWritten: 0,
    aniplaylistAvailable: true,
  });
  mockedGetExpansionStatus.mockImplementation(async (mediaId: number) =>
    makeExpansionStatus(mediaId, true),
  );
  mockedExpand.mockReset();
  mockedRelationsRefresh.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function flushPromises(): Promise<void> {
  // Detail modal chains: getMediaDetail -> (maybe) expand -> getMediaDetail.
  // Three Promise queue drains cover all three awaits comfortably.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('AnilistDetailModal — lazy expansion', () => {
  it('triggers runAnilistMediaLazyExpansion on first open when cast is not fully cached', async () => {
    mockedGetMediaDetail
      .mockResolvedValueOnce(makeDetail(42, false))
      .mockResolvedValueOnce(makeDetail(42, true));
    mockedGetExpansionStatus
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeExpansionStatus(42, true));
    mockedExpand.mockResolvedValueOnce(null);

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={42}
          fallbackTitle="EN-42"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(mockedExpand).toHaveBeenCalledTimes(1);
    // Second arg is the per-call onProgress callback wired by the
    // modal so the "Cast (refreshing…)" label can humanize stage
    // events while the expansion runs.
    expect(mockedExpand).toHaveBeenCalledWith(42, expect.any(Function), undefined);
    // Two reads: initial fetch + post-expansion refetch.
    expect(mockedGetMediaDetail).toHaveBeenCalledTimes(2);
  });

  it('does NOT trigger expansion when cast and staff are marked complete', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce(makeDetail(7, true));
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(7, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={7}
          fallbackTitle="EN-7"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(mockedExpand).not.toHaveBeenCalled();
    expect(mockedGetMediaDetail).toHaveBeenCalledTimes(1);
    const info = container.querySelector('[title="Media info cache"]');
    const freshnessTitles = Array.from(
      info?.parentElement?.querySelectorAll('[title]') ?? [],
    ).map((element) => element.getAttribute('title'));
    expect(info?.textContent).toContain('Info: unknown date (stale (>90d))');
    expect(freshnessTitles.slice(0, 3)).toEqual([
      'Media info cache',
      'Cast cache',
      'Staff credits cache',
    ]);
  });

  it('refresh button triggers expansion + relations refresh + re-read', async () => {
    mockedGetMediaDetail
      .mockResolvedValueOnce(makeDetail(9, true))
      .mockResolvedValueOnce(makeDetail(9, true));
    mockedGetExpansionStatus
      .mockResolvedValueOnce(makeExpansionStatus(9, true))
      .mockResolvedValueOnce(makeExpansionStatus(9, true));
    mockedGetRelationsFetchedAt
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(1_700_000_000_000);
    mockedExpand.mockResolvedValueOnce(null);
    mockedRelationsRefresh.mockResolvedValueOnce({
      media: { id: 9, title: { english: 'EN-9' } },
      edges: [],
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={9}
          fallbackTitle="EN-9"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();
    expect(mockedExpand).not.toHaveBeenCalled();

    const buttons = Array.from(container.querySelectorAll('button'));
    const refreshBtn = buttons.find((b) => /Refresh/.test(b.textContent ?? ''));
    expect(refreshBtn).toBeDefined();
    expect(refreshBtn?.querySelector('svg.circular-arrow-glyph')).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Close"] svg.icon-btn-glyph'),
    ).not.toBeNull();
    await act(async () => {
      refreshBtn!.click();
    });
    await flushPromises();

    expect(mockedExpand).toHaveBeenCalledWith(9, expect.any(Function), {
      scope: 'all',
      force: true,
    });
    expect(mockedRelationsRefresh).toHaveBeenCalledWith(9, expect.any(Function));
    expect(mockedThemeExpand).not.toHaveBeenCalled();
    expect(mockedGetMediaDetail).toHaveBeenCalledTimes(2);
  });

  it('shows the "couldn\u2019t find this entry" message when getMediaDetail returns null', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce(null);
    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={123}
          fallbackTitle="Unknown Title"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();
    expect(container.textContent).toMatch(/Couldn['\u2019]t find this entry/);
    expect(mockedExpand).not.toHaveBeenCalled();
  });

  it('loads theme songs for an uncached show without fetching cast or staff', async () => {
    mockedGetMediaDetail
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeDetail(123, false));
    mockedGetThemeSongs
      .mockResolvedValueOnce(null)
      .mockResolvedValue({
        mediaId: 123,
        malId: 321,
        fetchedAt: 1_700_000_000_000,
        payload: { version: 1, aniplaylistAvailable: true, rows: [] },
      });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={123}
          fallbackTitle="Unknown Title"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    const loadThemesButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Load theme songs"]',
    );
    expect(loadThemesButton).not.toBeNull();

    await act(async () => {
      loadThemesButton?.click();
    });
    await flushPromises();

    expect(mockedThemeExpand).toHaveBeenCalledWith(123, undefined, undefined);
    expect(mockedExpand).not.toHaveBeenCalled();
    expect(mockedGetMediaDetail).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Theme songs');
  });

  it('surfaces a load error inline when getMediaDetail throws', async () => {
    mockedGetMediaDetail.mockRejectedValueOnce(new Error('boom'));
    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={1}
          fallbackTitle="X"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();
    expect(container.textContent).toMatch(/boom/);
  });

  // The chip pipeline (pickTitle in AnilistStartMode + getFavouritesAsItems)
  // and the modal header both resolve via `pickMediaTitle`, which defaults
  // to romaji-first (romaji → english → native). The modal header is what
  // the user sees right after clicking a chip, so it MUST resolve to the
  // same title — otherwise the header flickers once detail loads. These
  // two tests pin that shared waterfall.
  it('prefers the romaji title by default when all are present (matches chip waterfall)', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      ...makeDetail(50, true),
      media: makeMedia(50, {
        title_romaji: 'Sousou no Frieren',
        title_english: 'Frieren: Beyond Journey\u2019s End',
        title_native: '\u846C\u9001\u306E\u30D5\u30EA\u30FC\u30EC\u30F3',
      }),
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={50}
          fallbackTitle="Sousou no Frieren"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    const heading = container.querySelector('h2,h3,.anilist-detail-title');
    const text = (heading?.textContent ?? container.textContent ?? '').toString();
    expect(text).toContain('Sousou no Frieren');
    expect(text).not.toContain('Beyond Journey');
  });

  it('falls back to english when native and romaji are missing', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      ...makeDetail(51, true),
      media: makeMedia(51, {
        title_romaji: null,
        title_english: 'English Only',
        title_native: null,
      }),
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={51}
          fallbackTitle="English Only"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(container.textContent).toContain('English Only');
  });
});

describe('AnilistDetailModal — metadata', () => {
  it('shows adaptation source in the metadata row', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      ...makeDetail(99750, true),
      media: makeMedia(99750, { source: 'OTHER', format: 'MOVIE', source_fetched_at: 1 }),
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={99750}
          fallbackTitle="Kimisui"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(container.textContent).toContain('Source: Other');
  });

  it('shows not-imported when source was never fetched', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      ...makeDetail(99, true),
      media: makeMedia(99, { source: null, source_fetched_at: null }),
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={99}
          fallbackTitle="EN-99"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(container.textContent).toContain('Source: Not imported');
  });

  it('shows unknown when source was fetched but AniList returned null', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      ...makeDetail(100, true),
      media: makeMedia(100, { source: null, source_fetched_at: 1 }),
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={100}
          fallbackTitle="EN-100"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(container.textContent).toContain('Source: Unknown');
  });
});

describe('AnilistDetailModal — empty cast/staff copy', () => {
  // Regression: an entry that genuinely has no cast still gets a
  // media_cast_expansion marker written (characters_complete = 1), so
  // the panel must NOT keep telling the user to Refresh once it's been
  // polled — that copy looped forever for cast-less entries.
  it('says "no cast listed" (not "cached yet") when a polled entry has no cast', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce(makeDetail(60, false));
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(60, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={60}
          fallbackTitle="EN-60"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    // Status is complete → no background expansion, and the misleading
    // "cached yet / Refresh" copy must be gone.
    expect(mockedExpand).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      'No cast listed for this entry on AniList.',
    );
    expect(container.textContent).not.toMatch(/No cast cached yet/);
    // Same disambiguation for the production credits section.
    expect(container.textContent).toContain(
      'No production credits listed for this entry on AniList.',
    );
  });

  it('still invites a Refresh when cast has not been fully polled', async () => {
    // Incomplete status → the modal kicks off a background expansion.
    // Once it settles with cast still empty AND incomplete, the copy
    // must invite a Refresh rather than claim AniList has no cast.
    mockedGetMediaDetail
      .mockResolvedValueOnce(makeDetail(61, false))
      .mockResolvedValueOnce(makeDetail(61, false));
    mockedGetExpansionStatus
      .mockResolvedValueOnce(makeExpansionStatus(61, false))
      .mockResolvedValueOnce(makeExpansionStatus(61, false));
    mockedExpand.mockResolvedValueOnce(null);

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={61}
          fallbackTitle="EN-61"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    expect(mockedExpand).toHaveBeenCalledTimes(1);
    expect(container.textContent).toMatch(/No cast cached yet\. Click .*Refresh/);
    expect(container.textContent).not.toContain('No cast listed for this entry');
  });
});

describe('AnilistDetailModal — clickable people (staff panel nav)', () => {
  function makeStaffRow(id: number, nameFull: string) {
    return {
      id,
      name_full: nameFull,
      name_native: null,
      image: null,
      age: null,
      gender: null,
      language_v2: 'Japanese',
      favourites: null,
      fetched_at: 0,
      updated_at: 0,
    };
  }

  function makeCharacterRow(id: number, nameFull: string) {
    return {
      id,
      name_full: nameFull,
      name_native: null,
      name_alternatives_json: null,
      name_alternatives_spoiler_json: null,
      image: null,
      age: null,
      gender: null,
      favourites: null,
      birth_year: null,
      birth_month: null,
      birth_day: null,
      fetched_at: 0,
      updated_at: 0,
    };
  }

  function findPersonLink(name: string): HTMLAnchorElement | undefined {
    return Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a.anilist-detail-person-link'),
    ).find((b) => (b.textContent ?? '').includes(name));
  }

  it('opens the staff panel when a production-staff name is clicked', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(70),
      studios: [],
      tags: [],
      characters: [],
      // "Director" survives the default key-role filter.
      productionStaff: [
        { staff: makeStaffRow(200, 'Hayao Miyazaki'), role: 'Director', sortOrder: 0 },
      ],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(70, true));
    const onOpenStaff = vi.fn();

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={70}
          fallbackTitle="EN-70"
          onClose={() => {}}
          onOpenStaff={onOpenStaff}
        />,
      );
    });
    await flushPromises();

    const btn = findPersonLink('Hayao Miyazaki');
    expect(btn).toBeDefined();
    await act(async () => {
      btn!.click();
    });
    expect(onOpenStaff).toHaveBeenCalledWith(200, 'Hayao Miyazaki');
  });

  it('opens the staff panel when a cast voice-actor name is clicked', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(71),
      studios: [],
      tags: [],
      characters: [
        {
          character: makeCharacterRow(300, 'Faye Valentine'),
          role: 'MAIN',
          sortOrder: 0,
          voiceActors: [makeStaffRow(201, 'Megumi Hayashibara')],
        },
      ],
      productionStaff: [],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(71, true));
    const onOpenStaff = vi.fn();

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={71}
          fallbackTitle="EN-71"
          onClose={() => {}}
          onOpenStaff={onOpenStaff}
        />,
      );
    });
    await flushPromises();

    const btn = findPersonLink('Megumi Hayashibara');
    expect(btn).toBeDefined();
    await act(async () => {
      btn!.click();
    });
    expect(onOpenStaff).toHaveBeenCalledWith(201, 'Megumi Hayashibara');
  });

  it('exposes AniList href on characters and voice actors', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(73),
      studios: [],
      tags: [],
      characters: [
        {
          character: makeCharacterRow(300, 'Faye Valentine'),
          role: 'MAIN',
          sortOrder: 0,
          voiceActors: [makeStaffRow(201, 'Megumi Hayashibara')],
        },
      ],
      productionStaff: [],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(73, true));
    const onOpenStaff = vi.fn();

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={73}
          fallbackTitle="EN-73"
          onClose={() => {}}
          onOpenStaff={onOpenStaff}
        />,
      );
    });
    await flushPromises();

    const charName = Array.from(
      container.querySelectorAll('a.anilist-detail-character-name'),
    ).find((el) => (el.textContent ?? '').includes('Faye Valentine'));
    expect(charName?.getAttribute('href')).toBe(anilistUrlForCharacter(300));

    const vaLink = findPersonLink('Megumi Hayashibara');
    expect(vaLink?.getAttribute('href')).toBe(anilistUrlForStaffId(201));
    expect(onOpenStaff).not.toHaveBeenCalled();
  });

  it('shows the last imported user score before the AniList mean score', async () => {
    writeLastAnilistUsername('tester');
    mockedGetAnilistUserByName.mockResolvedValueOnce({
      id: 900,
      name: 'tester',
      fetched_at: 1_700_000_000_000,
    });
    mockedGetListEntries.mockResolvedValueOnce(
      new Map([
        [
          75,
          {
            anilist_user_id: 900,
            media_id: 75,
            score: 94,
            status: 'COMPLETED',
            repeat: 0,
            started_year: null,
            started_month: null,
            started_day: null,
            completed_year: null,
            completed_month: null,
            completed_day: null,
            anilist_created_at: null,
            anilist_updated_at: null,
            notes: null,
            fetched_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
          },
        ],
      ]),
    );
    mockedGetMediaDetail.mockResolvedValueOnce({
      ...makeDetail(75, true),
      media: makeMedia(75, { mean_score: 82 }),
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={75}
          fallbackTitle="EN-75"
          onClose={() => {}}
        />,
      );
    });
    await flushPromises();

    const userScore = container.querySelector<HTMLElement>(
      '[title="User score"]',
    );
    const meanScore = container.querySelector<HTMLElement>(
      '[title="AniList mean score"]',
    );
    expect(userScore?.textContent).toBe('♥ 94');
    expect(meanScore?.textContent).toBe('⌀ 82');
    expect(container.textContent).not.toContain('/100');
    expect(userScore?.parentElement).toBe(meanScore?.parentElement);
    expect(
      Array.from(userScore!.parentElement!.children).indexOf(userScore!),
    ).toBeLessThan(
      Array.from(meanScore!.parentElement!.children).indexOf(meanScore!),
    );
  });

  it('marks cached favourite media, studios, characters and staff', async () => {
    localStorage.setItem('anilist:lastUsername', 'tester');
    mockedGetFavouriteEntityIds.mockResolvedValueOnce({
      mediaIds: new Set([74]),
      characterIds: new Set([300]),
      staffIds: new Set([201, 202]),
      studioIds: new Set([500]),
    });
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(74, { genres_json: '["Drama"]' }),
      studios: [
        {
          studio: { id: 500, name: 'Favourite Studio', fetched_at: 0 },
          sortOrder: 0,
          isMain: true,
        },
        {
          studio: { id: 501, name: 'Other Studio', fetched_at: 0 },
          sortOrder: 1,
          isMain: false,
        },
      ],
      tags: [],
      characters: [
        {
          character: makeCharacterRow(300, 'Faye Valentine'),
          role: 'MAIN',
          sortOrder: 0,
          voiceActors: [makeStaffRow(201, 'Megumi Hayashibara')],
        },
      ],
      productionStaff: [
        { staff: makeStaffRow(202, 'Yoko Kanno'), role: 'Music', sortOrder: 0 },
      ],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(74, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal
          mediaId={74}
          fallbackTitle="EN-74"
          onClose={() => {}}
          onOpenStaff={vi.fn()}
        />,
      );
    });
    await flushPromises();

    expect(mockedGetFavouriteEntityIds).toHaveBeenCalledWith('tester');
    const mediaTitle = container.querySelector(
      '.anilist-detail-media-title--favourite',
    );
    expect(mediaTitle?.textContent).toContain('EN-74');
    expect(
      mediaTitle?.querySelector('.anilist-detail-media-favourite-star')
        ?.textContent,
    ).toBe('★');
    const favouriteStudio = container.querySelector(
      '.anilist-detail-tag-item-studio--favourite',
    );
    expect(favouriteStudio?.textContent).toContain('Favourite Studio');
    expect(
      favouriteStudio?.querySelector('.anilist-detail-studio-favourite-star')
        ?.textContent,
    ).toBe('★');
    expect(
      container.querySelector('.anilist-detail-tag-item-genre')?.textContent,
    ).toBe('Drama');
    expect(
      Array.from(
        container.querySelectorAll('.anilist-detail-tag-item-studio'),
      ).map((studio) => studio.textContent),
    ).toEqual([
      expect.stringContaining('Favourite Studio'),
      'Other Studio',
    ]);
    const otherStudio = Array.from(
      container.querySelectorAll('.anilist-detail-tag-item-studio'),
    ).find((studio) => studio.textContent === 'Other Studio');
    expect(
      otherStudio?.classList.contains(
        'anilist-detail-tag-item-studio--favourite',
      ),
    ).toBe(false);
    expect(
      otherStudio?.querySelector('.anilist-detail-studio-favourite-star'),
    ).toBeNull();
    const characterLink = container.querySelector(
      '.anilist-detail-character-name--favourite',
    );
    expect(characterLink?.textContent).toContain('Faye Valentine');
    expect(
      characterLink?.querySelector('.anilist-detail-character-favourite-star')
        ?.textContent,
    ).toBe('★');
    const favouriteStaffLinks = Array.from(
      container.querySelectorAll('.anilist-detail-person-link--favourite'),
    );
    expect(
      favouriteStaffLinks.map((element) => element.textContent),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Megumi Hayashibara'),
        expect.stringContaining('Yoko Kanno'),
      ]),
    );
    expect(
      favouriteStaffLinks.map(
        (element) =>
          element.querySelector('.anilist-detail-person-favourite-star')
            ?.textContent,
      ),
    ).toEqual(['★', '★']);
  });

  it('re-reads favourite people when a successful import changes the last username', async () => {
    localStorage.setItem('anilist:lastUsername', 'previous-user');
    mockedGetFavouriteEntityIds
      .mockResolvedValueOnce({
        mediaIds: new Set(),
        characterIds: new Set(),
        staffIds: new Set([201]),
        studioIds: new Set(),
      })
      .mockResolvedValueOnce({
        mediaIds: new Set(),
        characterIds: new Set([127118]),
        staffIds: new Set(),
        studioIds: new Set(),
      });
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(75),
      studios: [],
      tags: [],
      characters: [
        {
          character: makeCharacterRow(127118, 'Sakura Yamauchi'),
          role: 'MAIN',
          sortOrder: 0,
          voiceActors: [makeStaffRow(201, 'Favourite VA')],
        },
      ],
      productionStaff: [],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(75, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={75} fallbackTitle="EN-75" onClose={() => {}} />,
      );
    });
    await flushPromises();

    expect(
      container.querySelector('.anilist-detail-character-name--favourite'),
    ).toBeNull();
    const favouriteVaLink = container.querySelector(
      '.anilist-detail-person-link--favourite',
    );
    expect(favouriteVaLink?.textContent).toContain('Favourite VA');
    expect(
      favouriteVaLink?.querySelector('.anilist-detail-person-favourite-star')
        ?.textContent,
    ).toBe('★');

    act(() => writeLastAnilistUsername('man'));
    await flushPromises();

    expect(mockedGetFavouriteEntityIds).toHaveBeenLastCalledWith('man');
    const characterLink = container.querySelector(
      '.anilist-detail-character-name--favourite',
    );
    expect(characterLink?.textContent).toContain('Sakura Yamauchi');
    expect(
      characterLink?.querySelector('.anilist-detail-character-favourite-star')
        ?.textContent,
    ).toBe('★');
  });

  it('wraps the cover image in an AniList link', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(74, { cover_image: 'https://example.com/cover.jpg' }),
      studios: [],
      tags: [],
      characters: [],
      productionStaff: [],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(74, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={74} fallbackTitle="EN-74" onClose={() => {}} />,
      );
    });
    await flushPromises();

    const cover = container.querySelector<HTMLImageElement>('img.anilist-detail-cover');
    expect(cover).toBeTruthy();
    const coverLink = cover?.closest('a');
    expect(coverLink?.getAttribute('href')).toBe(anilistUrlForMediaEntry('ANIME', 74));
    expect(
      container.querySelector<HTMLAnchorElement>('h3 a')?.getAttribute('href'),
    ).toBe(anilistUrlForMediaEntry('ANIME', 74));
    expect(
      container
        .querySelector<HTMLAnchorElement>('.anilist-detail-external-link')
        ?.getAttribute('href'),
    ).toBe(anilistUrlForMediaEntry('ANIME', 74));
    expect(
      container
        .querySelector('.modal-backdrop')
        ?.classList.contains('anilist-detail-media-backdrop'),
    ).toBe(true);
  });

  it('shows manga key production roles in the default key-role filter', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(75, { type: 'MANGA', format: 'MANGA' }),
      studios: [],
      tags: [],
      characters: [],
      productionStaff: [
        { staff: makeStaffRow(210, 'Author A'), role: 'Story', sortOrder: 0 },
        { staff: makeStaffRow(211, 'Artist B'), role: 'Art', sortOrder: 1 },
        { staff: makeStaffRow(212, 'Letterer C'), role: 'Lettering', sortOrder: 2 },
      ],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(75, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={75} fallbackTitle="Manga 75" onClose={() => {}} />,
      );
    });
    await flushPromises();

    expect(container.textContent).toContain('Author A');
    expect(container.textContent).toContain('Artist B');
    expect(container.textContent).not.toContain('Letterer C');
  });

  it('renders staff names as plain text when onOpenStaff is not wired', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce({
      media: makeMedia(72),
      studios: [],
      tags: [],
      characters: [],
      productionStaff: [
        { staff: makeStaffRow(202, 'Shinichiro Watanabe'), role: 'Director', sortOrder: 0 },
      ],
    });
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(72, true));

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={72} fallbackTitle="EN-72" onClose={() => {}} />,
      );
    });
    await flushPromises();

    expect(container.querySelector('a.anilist-detail-person-link')).toBeNull();
    expect(container.textContent).toContain('Shinichiro Watanabe');
  });

  it.each(['detail', 'calendar'])('shows the blue local match and embedded preview in %s', async (view) => {
    const title = 'Watashi no Koi wa Hotchkiss';
    const artist = 'Ho-Kago Tea Time';
    const rows = anisongdbRows(5680, [{
      annId: 10562, annSongId: 10082, linked_ids: { anilist: 5680 },
      animeENName: 'K-On!', animeJPName: 'K-On!', songType: 'Insert Song',
      songName: title, songArtist: artist, audio: 'preview.mp3', HQ: null, MQ: null,
    }]);
    const cache = {
      playlistId: 'local-music', fetchedAt: 1, tracks: [],
      localTracks: [spotify.parseLocalPlaylistTrackItemForTesting({
        item: { name: title, artists: [{ name: artist }], is_local: true },
      }, 1)!],
    };
    const active = vi.spyOn(spotify, 'getActivePlaylistCache').mockReturnValue(cache);
    const mode = vi.spyOn(preferences, 'loadSpotifyLocalFileMatchMode').mockReturnValue('local-first');
    const cached = vi.spyOn(previewCache, 'persistentCacheGet').mockResolvedValue({ hit: true, value: null });
    try {
      mockedGetMediaDetail.mockResolvedValueOnce(makeDetail(5680, true));
      mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(5680, true));
      mockedGetThemeSongs.mockResolvedValueOnce({
        mediaId: 5680, malId: 5680, fetchedAt: Date.now(),
        payload: { version: 1, aniplaylistAvailable: true, rows },
      });
      await act(async () => {
        root.render(view === 'detail'
          ? <AnilistDetailModal mediaId={5680} fallbackTitle="K-ON!" onClose={() => {}} />
          : <WeeklyCalendarThemeSongGroups mediaId={5680} animeTitle="K-ON!" rows={rows}
              showRows={rows} playlistCache={cache} playlistMatchOptions={{ localFileMatchMode: 'local-first' }} />);
      });
      await flushPromises();
      expect(container.querySelector('.is-metadata')?.getAttribute('data-tooltip')).toContain(title);
      expect(container.querySelector('.anilist-detail-theme-song-preview-toggle.is-ready')).toBeTruthy();
      expect(cached).not.toHaveBeenCalledWith(expect.stringContaining('anisongdb:preview'));
    } finally {
      active.mockRestore();
      mode.mockRestore();
      cached.mockRestore();
    }
  });

  it('does not auto-fetch theme songs on open when never cached', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce(makeDetail(11, true));
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(11, true));
    mockedGetThemeSongsFetchedAt.mockResolvedValueOnce(null);
    mockedGetThemeSongs.mockResolvedValueOnce(null);

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={11} fallbackTitle="EN-11" onClose={() => {}} />,
      );
    });
    await flushPromises();

    expect(mockedThemeExpand).not.toHaveBeenCalled();
    expect(mockedGetThemeSongs).toHaveBeenCalledWith(11);
    expect(container.textContent).toMatch(/Click Load next to Theme songs/);
  });

  it('Load button fetches theme songs without force on first load', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce(makeDetail(12, true));
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(12, true));
    mockedGetThemeSongsFetchedAt
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(1_700_000_000_000);
    mockedGetThemeSongs
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        mediaId: 12,
        malId: 12,
        fetchedAt: 1_700_000_000_000,
        payload: { version: 1, aniplaylistAvailable: true, rows: [] },
      });
    mockedThemeExpand.mockResolvedValueOnce({
      mediaId: 12,
      malId: 12,
      fetchedAt: 1_700_000_000_000,
      payload: { version: 1, aniplaylistAvailable: true, rows: [] },
      rowsWritten: 0,
      aniplaylistAvailable: true,
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={12} fallbackTitle="EN-12" onClose={() => {}} />,
      );
    });
    await flushPromises();

    const loadBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Load theme songs',
    );
    expect(loadBtn).toBeDefined();
    await act(async () => {
      loadBtn!.click();
    });
    await flushPromises();

    expect(mockedThemeExpand).toHaveBeenCalledTimes(1);
    expect(mockedThemeExpand).toHaveBeenCalledWith(12, undefined, undefined);
  });

  it('theme refresh button re-fetches with force after first load', async () => {
    mockedGetMediaDetail.mockResolvedValueOnce(makeDetail(13, true));
    mockedGetExpansionStatus.mockResolvedValueOnce(makeExpansionStatus(13, true));
    mockedThemeExpand.mockResolvedValueOnce({
      mediaId: 13,
      malId: 13,
      fetchedAt: 1_700_000_000_000,
      payload: { version: 1, aniplaylistAvailable: true, rows: [] },
      rowsWritten: 0,
      aniplaylistAvailable: true,
    });

    await act(async () => {
      root.render(
        <AnilistDetailModal mediaId={13} fallbackTitle="EN-13" onClose={() => {}} />,
      );
    });
    await flushPromises();

    const refreshBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Refresh theme songs',
    );
    expect(refreshBtn).toBeDefined();
    await act(async () => {
      refreshBtn!.click();
    });
    await flushPromises();

    expect(mockedThemeExpand).toHaveBeenCalledTimes(1);
    expect(mockedThemeExpand).toHaveBeenCalledWith(13, undefined, { force: true });
    expect(mockedGetThemeSongs).toHaveBeenCalledTimes(1);
  });
});
