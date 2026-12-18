import type { Database } from '@sqlite.org/sqlite-wasm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openMemoryDb } from '../../../db/__tests__/testSqlite';
import { migrate } from '../../../db/migration-runner';
import { anilistSourceDescriptor } from '../anilistSource';
import * as api from '../themeSongs/anisongdbApi';
import * as mal from '../themeSongs/malThemeFetch';
import * as ani from '../themeSongs/aniplaylistApi';
import { themeSongRowKey } from '../themeSongs/themeSongRowKey';
import type { AnilistDbExecutor, AnilistImportContext } from '../context';
import {
  expandMediaThemeSongs,
  excludeMediaThemeSongRow,
  getMediaThemeSongsExpansion,
} from '../expandMediaThemeSongs';

type ExecCapable = { exec: (sql: string, opts?: { bind?: unknown }) => void };

function makeDbAdapter(db: Database): AnilistDbExecutor {
  return {
    async exec(sql, params) {
      if (/^\s*(select|pragma)/i.test(sql)) {
        return params && params.length > 0
          ? (db.selectObjects(sql, params as never) as never)
          : (db.selectObjects(sql) as never);
      }
      if (params && params.length > 0) {
        (db as unknown as ExecCapable).exec(sql, { bind: params });
      } else {
        db.exec(sql);
      }
      return [];
    },
    async execBatch(statements) {
      db.transaction(() => {
        for (const { sql, params } of statements) {
          if (params && params.length > 0) {
            (db as unknown as ExecCapable).exec(sql, { bind: params });
          } else {
            db.exec(sql);
          }
        }
      });
    },
  };
}

describe('expandMediaThemeSongs', () => {
  let db: Database;
  let adapter: AnilistDbExecutor;
  let executeQuery: ReturnType<typeof vi.fn>;
  let dirty: ReturnType<typeof vi.fn>;
  let ctx: AnilistImportContext;

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'searchAnisongdbByAnime').mockResolvedValue([]);
    db = await openMemoryDb();
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, anilistSourceDescriptor);
    adapter = makeDbAdapter(db);
    executeQuery = vi.fn();
    dirty = vi.fn();
    ctx = {
      executeQuery,
      db: adapter,
      now: () => 1_700_000_000_000,
      onDirtyIncrement: dirty,
    };
  });

  it('refreshes providers without querying AniList and reuses searches only within one refresh', async () => {
    db.exec(`INSERT INTO media (id, type, title_english, id_mal, id_mal_fetched_at, fetched_at, updated_at)
      VALUES (206949, 'ANIME', 'Nia Liston', 63382, 1, 1, 1)`);
    const themes = vi.spyOn(mal, 'fetchMalThemeStrings').mockResolvedValue({
      status: 'ok', data: { openings: ['"Respawn!!" by Artist'], endings: ['"Respawn!!" by Artist'] },
    });
    const search = vi.spyOn(ani, 'searchAniplaylist').mockResolvedValue([]);
    for (let i = 0; i < 2; i++) {
      await expandMediaThemeSongs(ctx, 206949, { force: true });
    }
    expect(executeQuery).not.toHaveBeenCalled();
    expect(themes).toHaveBeenCalledTimes(2);
    expect(themes).toHaveBeenCalledWith(63382);
    expect(api.searchAnisongdbByAnime).toHaveBeenCalledTimes(2);
    expect(search.mock.calls.flat()).toEqual(['Nia Liston', 'Respawn!!', 'Nia Liston', 'Respawn!!']);
  });

  it.each([['Cached title', null], [null, 1]] as const)(
    'repairs incomplete media once (title %s, MAL checked at %s) without marking the show fresh',
    async (title, checked) => {
      await adapter.exec(`INSERT INTO media (id, type, title_english, id_mal_fetched_at, fetched_at, updated_at)
        VALUES (42, 'ANIME', ?, ?, 1, 1)`, [title, checked]);
      executeQuery.mockResolvedValueOnce({ Media: {
        id: 42, type: 'ANIME', idMal: 123, title: { english: null, romaji: 'Show', native: null },
      } });
      vi.spyOn(mal, 'fetchMalThemeStrings').mockResolvedValue({
        status: 'empty', data: { openings: [], endings: [] },
      });
      vi.spyOn(ani, 'searchAniplaylist').mockResolvedValue([]);
      await expandMediaThemeSongs(ctx, 42, { force: true });
      await expandMediaThemeSongs(ctx, 42, { force: true });
      expect(executeQuery).toHaveBeenCalledTimes(1);
      expect(db.selectObject('SELECT title_english, title_romaji, id_mal, id_mal_fetched_at, fetched_at FROM media')).toEqual({
        title_english: title, title_romaji: 'Show', id_mal: 123, id_mal_fetched_at: ctx.now(), fetched_at: 1,
      });
    },
  );

  it('reuses a legacy expansion link until a show refresh explicitly clears it', async () => {
    db.exec(`INSERT INTO media (id, type, title_romaji, fetched_at, updated_at)
      VALUES (42, 'ANIME', 'Show', 1, 1);
      INSERT INTO media_theme_songs_expansion (media_id, mal_id, fetched_at, payload_json)
      VALUES (42, 123, 1, '{"version":1,"aniplaylistAvailable":true,"rows":[]}')`);
    const themes = vi.spyOn(mal, 'fetchMalThemeStrings').mockResolvedValue({
      status: 'empty', data: { openings: [], endings: [] },
    });
    vi.spyOn(ani, 'searchAniplaylist').mockResolvedValue([]);
    expect((await expandMediaThemeSongs(ctx, 42, { force: true }))?.malId).toBe(123);
    db.exec('UPDATE media SET id_mal = NULL, id_mal_fetched_at = 2 WHERE id = 42');
    expect((await expandMediaThemeSongs(ctx, 42, { force: true }))?.malId).toBeNull();
    expect(themes).toHaveBeenCalledTimes(1);
    expect(executeQuery).not.toHaveBeenCalled();
    expect(api.searchAnisongdbByAnime).toHaveBeenCalledTimes(2);
  });

  it('fetches and persists the minimal media row when the show was not cached', async () => {
    executeQuery.mockResolvedValueOnce({
      Media: {
        id: 42,
        idMal: null,
        type: 'ANIME',
        title: {
          english: 'Uncached Show',
          romaji: 'Uncached Show Romaji',
          native: null,
        },
        coverImage: { large: 'https://example.test/cover.jpg' },
        format: 'TV',
        startDate: { year: 2026, month: 7, day: 1 },
        synonyms: ['Uncached'],
      },
    });

    const result = await expandMediaThemeSongs(ctx, 42);

    expect(result).toEqual({
      mediaId: 42,
      malId: null,
      fetchedAt: ctx.now(),
      payload: expect.objectContaining({ rows: [] }),
      rowsWritten: 0,
      aniplaylistAvailable: true,
    });
    expect(executeQuery).toHaveBeenCalledWith(
      expect.stringContaining('query MediaThemeSongs'),
      { id: 42 },
    );
    const mediaRows = await adapter.exec(
      `SELECT id, type, title_english, title_romaji
         FROM media WHERE id = ?`,
      [42],
    );
    expect(mediaRows).toEqual([
      {
        id: 42,
        type: 'ANIME',
        title_english: 'Uncached Show',
        title_romaji: 'Uncached Show Romaji',
      },
    ]);
    const expansionRows = await adapter.exec(
      'SELECT media_id, mal_id FROM media_theme_songs_expansion WHERE media_id = ?',
      [42],
    );
    expect(expansionRows).toEqual([{ media_id: 42, mal_id: null }]);
    expect(dirty).toHaveBeenCalledTimes(1);
    expect(dirty).toHaveBeenCalledWith({
      kind: 'media-theme-songs',
      mediaId: 42,
      payload: expect.objectContaining({ rows: [] }),
    });
  });

  it('loads once without MAL, keeps cached supplements on failure and resets exclusions on refresh', async () => {
    executeQuery.mockResolvedValue({ Media: {
      id: 5680, type: 'ANIME', idMal: null, title: { english: 'K-ON!', romaji: null, native: null },
      format: 'TV', coverImage: null, startDate: null, synonyms: [],
    } });
    const hit = {
      annId: 10562, annSongId: 10082, linked_ids: { anilist: 5680 },
      animeENName: 'K-On!', animeJPName: 'K-On!', songType: 'Insert Song',
      songName: 'Watashi no Koi wa Hotchkiss', songArtist: 'Ho-Kago Tea Time',
      audio: null, HQ: null, MQ: null,
    };
    const search = vi.mocked(api.searchAnisongdbByAnime).mockResolvedValue([
      hit, { ...hit, audio: 'preview.mp3' },
      { ...hit, annSongId: 1, songName: 'Rebroadcast', isRebroadcast: true },
      { ...hit, annSongId: 2, songName: 'Dub', isDub: true },
      { ...hit, annSongId: 3, songName: 'Different season', linked_ids: { anilist: 7791 } },
      { ...hit, annSongId: 4, songName: 'No link', linked_ids: {} },
      { ...hit, annSongId: 5, songName: 'No video' },
    ]);
    await expandMediaThemeSongs(ctx, 5680);
    expect((await expandMediaThemeSongs(ctx, 5680))?.rowsWritten).toBe(2);
    expect(search).toHaveBeenCalledTimes(1);
    expect(executeQuery).toHaveBeenCalledTimes(1);
    const read = async () => (await getMediaThemeSongsExpansion(adapter, 5680))!.payload;
    const initial = await read();
    expect(initial.rows[0].anisongdb?.preview?.videoUrl).toContain('preview.mp3');
    expect(initial.rows[1].anisongdb?.preview).toBeNull();
    search.mockRejectedValueOnce(new Error('offline'));
    await expandMediaThemeSongs(ctx, 5680, { force: true });
    expect((await read()).sources?.anisongdb?.ok).toBe(false);
    expect((await read()).rows).toEqual(initial.rows);
    const key = themeSongRowKey(initial.rows[0]);
    expect(key).toBe('anisongdb:Insert:10082');
    await excludeMediaThemeSongRow(ctx, 5680, key);
    expect((await read()).rows).toHaveLength(1);
    await expandMediaThemeSongs(ctx, 5680, { force: true });
    expect((await read()).rows).toEqual(initial.rows);
    expect((await read()).excludedRowKeys).toBeUndefined();
    expect(executeQuery).toHaveBeenCalledTimes(1);
  });

  it('refreshes MAL and AniSongDB independently when AniPlaylist fails', async () => {
    executeQuery.mockResolvedValue({ Media: {
      id: 5680, type: 'ANIME', idMal: 5680, title: { english: 'K-ON!', romaji: null, native: null },
      format: 'TV', coverImage: null, startDate: null, synonyms: [],
    } });
    vi.spyOn(mal, 'fetchMalThemeStrings').mockResolvedValue({
      status: 'ok', data: { openings: ['"Cagayake! GIRLS" by Sakurakou Keion-bu'], endings: [] },
    });
    vi.spyOn(ani, 'searchAniplaylistForMediaTitles').mockRejectedValue(new Error('offline'));
    vi.mocked(api.searchAnisongdbByAnime).mockResolvedValue([{
      annId: 10562, annSongId: 10082, linked_ids: { anilist: 5680 },
      animeENName: 'K-On!', animeJPName: 'K-On!', songType: 'Insert Song',
      songName: 'Watashi no Koi wa Hotchkiss', songArtist: 'Ho-Kago Tea Time',
      audio: null, HQ: null, MQ: null,
    }]);
    await expandMediaThemeSongs(ctx, 5680);
    const payload = (await getMediaThemeSongsExpansion(adapter, 5680))!.payload;
    expect(payload.sources).toMatchObject({
      jikan: { ok: true }, aniplaylist: { ok: false }, anisongdb: { ok: true },
    });
    expect(payload.rows.map((row) => row.displayTitle)).toEqual(['Cagayake! GIRLS', 'Watashi no Koi wa Hotchkiss']);
  });

  it('normalizes shared aliases when reading an existing cached payload', async () => {
    const spotifyUrl = 'https://open.spotify.com/track/4uU8sWDoApg5yFEdwrrxUd';
    const spotifyTrackIds = ['4uU8sWDoApg5yFEdwrrxUd'];
    const payload = {
      version: 1 as const,
      aniplaylistAvailable: true,
      rows: [
        {
          type: 'Insert' as const,
          sortOrder: 4,
          displayTitle: `You've Got Friends ~Anata ni wa Tomodachi ga Iru~`,
          displayArtist: 'Tao Tsuchiya',
          aniTitles: [
            `You've Got Friends ~Anata ni wa Tomodachi ga Iru~`,
            `You've Got Friends ~あなたには友達がいる~`,
          ],
          aniArtists: ['Tao Tsuchiya', '土屋太鳳'],
          spotifyUrl,
          spotifyTrackIds,
          spotifyIsrc: null,
          hasResolvableTrackId: true,
        },
        {
          type: 'Ending' as const,
          sortOrder: 0,
          displayTitle: `You've Got Friends (あなたには友達がい)`,
          displayArtist: 'Tao Tsuchiya',
          malTitle: `You've Got Friends (あなたには友達がい)`,
          malArtist: 'Tao Tsuchiya',
          spotifyUrl,
          spotifyTrackIds,
          spotifyIsrc: null,
          hasResolvableTrackId: true,
        },
      ],
    };
    const readDb: AnilistDbExecutor = {
      exec: vi.fn().mockResolvedValue([
        {
          media_id: 123899,
          mal_id: 42847,
          fetched_at: 1_700_000_000_000,
          payload_json: JSON.stringify(payload),
        },
      ]),
      execBatch: vi.fn(),
    };

    const expansion = await getMediaThemeSongsExpansion(readDb, 123899);

    expect(expansion?.payload.rows[1]).toMatchObject({
      aniTitles: payload.rows[0].aniTitles,
      aniArtists: payload.rows[0].aniArtists,
      spotifyTrackIds,
    });
  });
});
