import { describe, expect, it } from 'vitest';
import { parseMalThemes } from '../themeSongs/malThemeParser';
import { resolveThemeSongArtist } from '../themeSongs/themeSongDisplay';
import {
  applyAniplaylistRecordingAliases,
  artistsRoughlyMatch,
  borrowSharedSpotifyMetadata,
  compareThemeSongRowsWithinType,
  mergeThemeSongs,
  sortOrderFromAniplaylistSongKey,
  themeSongMinEpisode,
} from '../themeSongs/mergeThemeSongs';
import type { MediaThemeSongRow } from '../themeSongs/types';
import type { AniplaylistHit } from '../themeSongs/aniplaylistApi';
import {
  dedupeThemeStrings,
  unionTenraiThemesData,
} from '../themeSongs/tenraiApi';

describe('artistsRoughlyMatch', () => {
  it('matches flipped Latin name order with shared CV credit', () => {
    expect(
      artistsRoughlyMatch(
        'Chin-lan Chang (CV: Maki Kawase)',
        'Chang Chin-lan (CV: Maki Kawase)',
      ),
    ).toBe(true);
  });

  it('does not match different performers on the same title', () => {
    expect(artistsRoughlyMatch('Artist A', 'Artist B')).toBe(false);
  });

  it('matches Japanese romanization variants on artist tokens', () => {
    expect(artistsRoughlyMatch('Yuiko Oohara', 'Yuiko Ohara')).toBe(true);
  });
});

describe('sortOrderFromAniplaylistSongKey', () => {
  it('maps ED6 to sort order 5', () => {
    expect(sortOrderFromAniplaylistSongKey('ED6', 'Ending')).toBe(5);
  });

  it('parses ED prefix before episode suffix', () => {
    expect(sortOrderFromAniplaylistSongKey('ED6 (ep 1)', 'Ending')).toBe(5);
  });
});

describe('mergeThemeSongs', () => {
  const ending: AniplaylistHit = {
    id: 1,
    anime_id: 99,
    score: 50,
    titles: [`Don't Say "Lazy"`],
    song_key: 'ED',
    song_type: 'Ending',
    artists: [
      { names: ['Sakurakou K-ON Bu', '桜高軽音部'] },
      { names: ['Ritsu Tainaka', '田井中律 (CV: 佐藤聡美)', '田井中律(CV:佐藤聡美)'] },
      { names: ['Mio Akiyama', '秋山澪'] },
    ],
    links: [{ platform: 'spotify', link: 'https://open.spotify.com/track/2tlFYDs8Uql85FKK5kL7ha' }],
    other_link_ids: ['77LQNv3wdUvN5sXG9v5H9u'],
  };

  it.each([`Don't Say "Lazy"`, `Don’t Say “Lazy”`])('merges %s without changing the MAL title', (title) => {
    const mal = parseMalThemes([], [`"Don't say 'lazy'" by Sakurakou Keion-bu`]);
    const rows = mergeThemeSongs(mal, [{ ...ending, titles: [title] }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].displayTitle).toBe(`Don't say 'lazy'`);
    expect(rows[0].spotifyTrackIds).toEqual(['2tlFYDs8Uql85FKK5kL7ha', '77LQNv3wdUvN5sXG9v5H9u']);
    expect(resolveThemeSongArtist(rows[0], 'native')).toBe('桜高軽音部, 田井中律 (CV: 佐藤聡美), 秋山澪');
  });

  it('merges the K-ON!! ED2 across comma spacing without changing its title or losing links', () => {
    const mal = parseMalThemes([], ['2: "NO,Thank You!" by HTT (Houkago Tea Time) (eps 14-26)']);
    const ids = ['1xkOdZVDeRwM1Mo2c38EKl', '2mgtHRxfPqUGa8Sj66VLtI', '4zj3Y9S3WmbQg7AqnHvBnP'];
    const rows = mergeThemeSongs(mal, [{
      ...ending,
      anime_id: 135,
      song_key: 'ED2',
      titles: ['No, Thank You!'],
      artists: [{ names: ['Ho-kago Tea Time'] }],
      links: ids.map((id) => ({ platform: 'spotify', link: `https://open.spotify.com/track/${id}` })),
      other_link_ids: [],
    }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      displayTitle: 'NO,Thank You!',
      songKey: 'ED2',
      sortOrder: 1,
      malEpisodes: 'eps 14-26',
      spotifyTrackIds: ids,
    });
  });

  it('shows one alias per artist on an unmatched row, falling back per artist', () => {
    const [row] = mergeThemeSongs([], [{
      ...ending,
      artists: [...ending.artists!, { names: ['Guest'] }],
    }]);
    expect(resolveThemeSongArtist(row, 'english')).toBe('Sakurakou K-ON Bu, Ritsu Tainaka, Mio Akiyama, Guest');
    expect(resolveThemeSongArtist(row, 'native')).toBe('桜高軽音部, 田井中律 (CV: 佐藤聡美), 秋山澪, Guest');
  });

  it('outer-joins mal-only and aniplaylist-only rows', () => {
    const mal = parseMalThemes(['"Only MAL" by Singer'], []);
    const aniHit: AniplaylistHit = {
      id: 1,
      anime_id: 99,
      score: 50,
      titles: ['Only AniPlaylist'],
      song_key: 'IN ep 11',
      song_type: 'Insert',
      artists: [{ names: ['Band'] }],
      links: [],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    expect(rows.some((r) => r.displayTitle === 'Only MAL')).toBe(true);
    expect(rows.some((r) => r.displayTitle === 'Only AniPlaylist')).toBe(true);
  });

  it('merges matching mal and aniplaylist rows', () => {
    const mal = parseMalThemes(['"Kore Kaite Shine" by BURNOUT SYNDROMES'], []);
    const aniHit: AniplaylistHit = {
      id: 2,
      anime_id: 100,
      score: 60,
      titles: ['Kore Kaite Shine'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [{ names: ['BURNOUT SYNDROMES'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/0xiPPtrQgUp9dB0Z3oQ3x8',
        },
      ],
      other_link_ids: ['0xiPPtrQgUp9dB0Z3oQ3x8'],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.songKey).toBe('OP');
    expect(rows[0]?.malTitle).toBe('Kore Kaite Shine');
    expect(rows[0]?.hasResolvableTrackId).toBe(true);
  });

  it('coalesces the borrowed Ponpoko MAL and AniPlaylist ending rows', () => {
    const mal = parseMalThemes(
      [],
      [
        '"Itsu demo Dare ka ga (いつでも誰かが; Always, someone is...)" by Shang Shang Typhoon',
      ],
    );
    const aniHit: AniplaylistHit = {
      id: 15698,
      anime_id: 2460,
      score: 50,
      titles: ['Itsu demo Dareka ga', 'いつでも誰かが'],
      song_key: 'ED',
      song_type: 'Ending',
      artists: [{ names: ['Shang Shang Typhoon', '上々颱風', 'SST'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/3naMRyLXw84R6USrfjgc7E',
        },
      ],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'Ending',
      songKey: 'ED',
      malTitle: 'Itsu demo Dare ka ga (いつでも誰かが; Always, someone is...)',
      spotifyTrackIds: ['3naMRyLXw84R6USrfjgc7E'],
    });
  });

  it('coalesces the borrowed HELLO WORLD MAL and AniPlaylist opening rows', () => {
    const mal = parseMalThemes(
      [
        '"Opening Theme feat. AAAMYYY (オープニングテーマ feat.AAAMYYY)" by Okamoto Sho, Okamoto Kouki featuring AAAMYYY',
      ],
      [],
    );
    const aniHit: AniplaylistHit = {
      id: 27061,
      anime_id: 1602,
      score: 50,
      titles: ['Opening Theme', 'オープニングテーマ'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [
        { names: ['SHO OKAMOTO', 'オカモトショウ'] },
        { names: ['Koki Okamoto', 'オカモトコウキ'] },
        { names: ['AAAMYYY'] },
      ],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/4ESMHUDSoX6G5FQKzqJSEr',
        },
      ],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'Opening',
      songKey: 'OP',
      malTitle: 'Opening Theme feat. AAAMYYY (オープニングテーマ feat.AAAMYYY)',
      spotifyTrackIds: ['4ESMHUDSoX6G5FQKzqJSEr'],
    });
  });

  it('keeps one borrowed recording separate across opening, ending, and insert roles', () => {
    const mal = parseMalThemes(
      ['"Shared Song" by Shared Artist'],
      ['"Shared Song" by Shared Artist'],
    );
    const aniHit: AniplaylistHit = {
      id: 30,
      anime_id: 300,
      score: 50,
      titles: ['Shared Song'],
      song_key: 'IN',
      song_type: 'Insert',
      artists: [{ names: ['Shared Artist'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/4uU8sWDoApg5yFEdwrrxUd',
        },
      ],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);

    expect(rows.map((row) => row.type)).toEqual(['Opening', 'Ending', 'Insert']);
    expect(rows.every((row) => row.spotifyTrackIds.includes('4uU8sWDoApg5yFEdwrrxUd'))).toBe(
      true,
    );
  });

  it('merges the Aiura opening despite width and symbol-spacing differences', () => {
    const mal = parseMalThemes(
      ['"Kani☆Do-Luck! (カニ☆Do-Luck！)" by Aiu♥rabu (あいう♥らぶ)'],
      [],
    );
    const aniHit: AniplaylistHit = {
      id: 445,
      anime_id: 246,
      score: 50,
      titles: ['Kani ☆ Do - Luck!', 'カニ ☆ Do-Luck!'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [{ names: ['Aiu♥rabu', 'Aiu ♥ rabu', 'あいう ♥ らぶ', 'Aiurabu'] }],
      links: [],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.songKey).toBe('OP');
    expect(rows[0]?.malTitle).toBe('Kani☆Do-Luck! (カニ☆Do-Luck！)');
  });

  it('keeps one Angel Beats opening across episode-label variants', () => {
    const openings = dedupeThemeStrings([
      '1: "My Soul, Your Beats!" by Lia (eps TV: 2-3, 5-9, 11; BD/DVD: 1-3, 5-13)',
      '1: "My Soul, Your Beats!" by Lia (TV: eps 2-3, 5-9, 11; BD/DVD: eps 1-3, 5-13)',
    ]);
    const mal = parseMalThemes(openings, []);
    const aniHit: AniplaylistHit = {
      id: 17037,
      anime_id: 3882,
      score: 50,
      titles: ['My Soul, Your Beats!'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [{ names: ['Lia'] }],
      links: [],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.displayArtist).toBe('Lia');
    expect(rows[0]?.malEpisodes).toBe(
      'eps TV: 2-3, 5-9, 11; BD/DVD: 1-3, 5-13',
    );
  });

  it('keeps one Oshi no Ko opening when Tenrai and MAL use title aliases', () => {
    const themes = unionTenraiThemesData(
      {
        openings: ['"アイドル" by YOASOBI'],
        endings: [
          '1: "Idol (アイドル)" by YOASOBI (eps 1)',
          '2: "Mephisto (メフィスト)" by Ziyoou-vachi (eps 2-11)',
        ],
      },
      {
        openings: ['"Idol (アイドル)" by YOASOBI'],
        endings: [
          '1: "Idol (アイドル)" by YOASOBI (ep 1)',
          '2: "Mephisto (メフィスト)" by Ziyoou-vachi (eps 2-11)',
        ],
      },
    );
    const mal = parseMalThemes(themes.openings, themes.endings);
    const hits: AniplaylistHit[] = [
      {
        id: 20023,
        anime_id: 5852,
        score: 60,
        titles: ['Idol', 'アイドル'],
        song_key: 'OP',
        song_type: 'Opening',
        artists: [{ names: ['YOASOBI'] }],
        links: [
          {
            platform: 'spotify',
            main: true,
            link: 'https://open.spotify.com/track/7ovUcF5uHTBRzUpB6ZOmvt',
          },
        ],
      },
      {
        id: 20061,
        anime_id: 5852,
        score: 60,
        titles: ['Mephisto', 'メフィスト'],
        song_key: 'ED',
        song_type: 'Ending',
        artists: [{ names: ['QUEEN BEE', '女王蜂', 'Ziyoou-vachi'] }],
        links: [],
      },
    ];

    const rows = mergeThemeSongs(mal, hits);

    expect(rows.filter((row) => row.type === 'Opening')).toHaveLength(1);
    expect(rows.filter((row) => row.type === 'Ending')).toHaveLength(2);
    expect(
      rows.some(
        (row) =>
          row.type === 'Ending' &&
          row.displayTitle === 'Idol (アイドル)' &&
          row.malEpisodes === 'eps 1',
      ),
    ).toBe(true);

    const duplicatedMal = parseMalThemes(
      ['"アイドル" by YOASOBI', '"Idol (アイドル)" by YOASOBI'],
      themes.endings,
    );
    const rowsFromDuplicatedSources = mergeThemeSongs(duplicatedMal, hits);
    expect(
      rowsFromDuplicatedSources.filter((row) => row.type === 'Opening'),
    ).toHaveLength(1);
    expect(
      rowsFromDuplicatedSources.filter((row) => row.type === 'Ending'),
    ).toHaveLength(2);
  });

  it('persists the union of markets across Spotify editions', () => {
    const aniHit: AniplaylistHit = {
      id: 3095,
      anime_id: 1436,
      score: 50,
      titles: ['Karappo Capsule', 'からっぽカプセル'],
      song_key: 'ED',
      song_type: 'Ending',
      artists: [{ names: ['Maaya Uchida', '内田真礼'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/17Nkp414niqEx1XmfB0Q1k',
          link_markets: ['CA', 'JP', 'US'],
        },
        {
          platform: 'spotify',
          link: 'https://open.spotify.com/track/6V4ySJsF3NvRfr0XymF8NQ',
          link_markets: ['JP'],
        },
      ],
    };

    const [row] = mergeThemeSongs([], [aniHit]);

    expect(row?.spotifyUrl).toBe(
      'https://open.spotify.com/track/6V4ySJsF3NvRfr0XymF8NQ',
    );
    expect(row?.spotifyAvailableMarkets).toEqual(['CA', 'JP', 'US']);
  });

  it('merges MAL opening with AniPlaylist Theme Song / TS (Chainsaw Man Reze-hen)', () => {
    const mal = parseMalThemes(['"IRIS OUT" by Kenshi Yonezu (米津玄師)'], []);
    const aniHit: AniplaylistHit = {
      id: 25459,
      anime_id: 7113,
      score: 70.33,
      titles: ['IRIS OUT'],
      song_key: 'TS',
      song_type: 'Theme Song',
      artists: [{ names: ['Kenshi Yonezu', '米津玄師'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/59hVbgr8rfYkDbHfr8RcGI',
        },
      ],
      other_link_ids: ['3540533651'],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.malTitle).toBe('IRIS OUT');
    expect(rows[0]?.type).toBe('Opening');
    expect(rows[0]?.spotifyTrackIds).toContain('59hVbgr8rfYkDbHfr8RcGI');
    expect(rows[0]?.hasResolvableTrackId).toBe(true);
  });

  it('merges when aniplaylist artist name order differs from MAL', () => {
    const mal = parseMalThemes(
      [],
      ['6: "Kanjou Glass (感情グラス)" by Chin-lan Chang (CV: Maki Kawase)'],
    );
    const aniHit: AniplaylistHit = {
      id: 3,
      anime_id: 101,
      score: 55,
      titles: ['Kanjou Glass'],
      song_key: 'ED6',
      song_type: 'Ending',
      artists: [{ names: ['Chang Chin-lan (CV: Maki Kawase)'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/abc123def456ghi789jkl',
        },
      ],
      other_link_ids: ['abc123def456ghi789jkl'],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.malTitle).toBe('Kanjou Glass (感情グラス)');
    expect(rows[0]?.songKey).toBe('ED6');
    expect(rows[0]?.hasResolvableTrackId).toBe(true);
  });

  it('merges Takagi OP despite Oohara vs Ohara romanization', () => {
    const mal = parseMalThemes(['"Zero Centimeter" by Yuiko Oohara'], []);
    const aniHit: AniplaylistHit = {
      id: 5,
      anime_id: 1483,
      score: 60,
      titles: ['Zero Centimeter'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [{ names: ['Yuiko Ohara'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/abc123def456ghi789jkl',
        },
      ],
      other_link_ids: ['abc123def456ghi789jkl'],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.malTitle).toBe('Zero Centimeter');
    expect(rows[0]?.hasResolvableTrackId).toBe(true);
  });

  it('uses aniplaylist song_key sort order for orphan rows', () => {
    const aniHit: AniplaylistHit = {
      id: 4,
      anime_id: 102,
      score: 40,
      titles: ['Orphan ED'],
      song_key: 'ED6',
      song_type: 'Ending',
      artists: [{ names: ['Singer'] }],
      links: [],
    };

    const rows = mergeThemeSongs([], [aniHit]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sortOrder).toBe(5);
    expect(rows[0]?.songKey).toBe('ED6');
  });

  it('uses aniplaylist labels for orphans when MAL is missing', () => {
    const hits: AniplaylistHit[] = [
      {
        id: 10,
        anime_id: 38993,
        score: 50,
        titles: ['Kanade'],
        song_key: 'ED1 (ep 1)',
        song_type: 'Ending',
        artists: [{ names: ['Takagi-san'] }],
        links: [],
      },
      {
        id: 11,
        anime_id: 38993,
        score: 49,
        titles: ['Konayuki'],
        song_key: 'ED2 (ep 2)',
        song_type: 'Ending',
        artists: [{ names: ['Takagi-san'] }],
        links: [],
      },
    ];

    const rows = mergeThemeSongs([], hits);
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1]);
    expect(rows.every((r) => r.sortOrder < 100)).toBe(true);
  });

  it('borrows Spotify metadata when MAL duplicates the same song across OP and ED', () => {
    const mal = parseMalThemes(
      ['"終宵" by マカロニえんぴつ'],
      ['"終宵" by マカロニえんぴつ (ep 1)', '"名もない花" by 黒子首 (eps 1-)'],
    );
    const aniHit: AniplaylistHit = {
      id: 20,
      anime_id: 200,
      score: 60,
      titles: ['終宵'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [{ names: ['マカロニえんぴつ'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/shuuyoiTrackId12',
        },
      ],
      other_link_ids: ['shuuyoiTrackId12'],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    const op = rows.find((row) => row.type === 'Opening');
    const duplicateEd = rows.find(
      (row) => row.type === 'Ending' && row.displayTitle === '終宵',
    );
    const realEd = rows.find((row) => row.displayTitle === '名もない花');

    expect(op?.hasResolvableTrackId).toBe(true);
    expect(duplicateEd?.spotifyTrackIds).toEqual(op?.spotifyTrackIds);
    expect(duplicateEd?.hasResolvableTrackId).toBe(true);
    expect(realEd?.hasResolvableTrackId).toBe(false);
  });

  it('borrows Spotify metadata when OP uses romanized MAL strings (World Is Dancing)', () => {
    const mal = parseMalThemes(
      ['"Shuushou" by Macaroni Empitsu'],
      ['"終宵" by マカロニえんぴつ (ep 1)', '"名もない花" by 黒子首 (eps 1-)'],
    );
    const aniHit: AniplaylistHit = {
      id: 21,
      anime_id: 201,
      score: 60,
      titles: ['終宵', 'Shuushou'],
      song_key: 'OP',
      song_type: 'Opening',
      artists: [{ names: ['マカロニえんぴつ', 'Macaroni Empitsu'] }],
      links: [
        {
          platform: 'spotify',
          main: true,
          link: 'https://open.spotify.com/track/shuuyoiTrackId12',
        },
      ],
      other_link_ids: ['shuuyoiTrackId12'],
    };

    const rows = mergeThemeSongs(mal, [aniHit]);
    const duplicateEd = rows.find(
      (row) => row.type === 'Ending' && row.displayTitle === '終宵',
    );

    expect(duplicateEd?.spotifyTrackIds).toEqual(['shuuyoiTrackId12']);
    expect(duplicateEd?.hasResolvableTrackId).toBe(true);
  });

  it('pairs rotating Kanjou Glass endings to the correct MAL slot (Kamiina Botan)', () => {
    const mal = parseMalThemes(
      ['"Mebuku Toki (芽吹くとき)" by yonige'],
      [
        '1: "Kanjou Glass (感情グラス)" by Botan Kamiina (CV: Sayumi Suzushiro) (eps 1)',
        '2: "Kanjou Glass (感情グラス)" by Yaeka Kitamori (CV: Miyu Tomita) (eps 2,7)',
        '3: "Kanjou Glass (感情グラス)" by Kanade Gujou (CV: Minako Kotobuki) (eps 3,9)',
        '4: "Kanjou Glass (感情グラス)" by Akane Yusa (CV: Yurina Amami) (eps 4)',
        '5: "Kanjou Glass (感情グラス)" by Ibuki Tonami (CV: Yoshino Aoyama) (eps 5)',
        '6: "Kanjou Glass (感情グラス)" by Chin-lan Chang (CV: Maki Kawase) (eps 6,8)',
        '7: "Akaneiro no Yuuhi (茜色の夕日)" by Fujifabric (フジファブリック) (eps 10)',
      ],
    );
    const hits: AniplaylistHit[] = [
      {
        id: 26848,
        anime_id: 7610,
        score: 60,
        titles: ['Kanjou Glass', '感情グラス'],
        song_key: 'ED ep 2 & 7',
        song_type: 'Ending',
        artists: [{ names: ['Yaeka Kitamori (CV: Miyu Tomita)', '北杜やえか (CV: 富田美憂)'] }],
        links: [],
      },
      {
        id: 26791,
        anime_id: 7610,
        score: 61,
        titles: ['Kanjou Glass', '感情グラス'],
        song_key: 'ED ep 1 & 12',
        song_type: 'Ending',
        artists: [{ names: ['Botan Kamiina (CV: Sayumi Suzushiro)', '上伊那ぼたん (CV: 鈴代紗弓)'] }],
        links: [],
      },
      {
        id: 26944,
        anime_id: 7610,
        score: 59,
        titles: ['Kanjou Glass', '感情グラス'],
        song_key: 'ED ep 6 & 8',
        song_type: 'Ending',
        artists: [{ names: ['Chang Chin-lan (CV: Maki Kawase)', '張景嵐 (CV: 河瀬茉希)'] }],
        links: [],
      },
      {
        id: 26923,
        anime_id: 7610,
        score: 58,
        titles: ['Kanjou Glass', '感情グラス'],
        song_key: 'ED ep 5 & 11',
        song_type: 'Ending',
        artists: [{ names: ['Ibuki Tonami (CV: Yoshino Aoyama)', '砺波いぶき (CV: 青山吉能)'] }],
        links: [],
      },
      {
        id: 26885,
        anime_id: 7610,
        score: 57,
        titles: ['Kanjou Glass', '感情グラス'],
        song_key: 'ED ep 3 & 9',
        song_type: 'Ending',
        artists: [{ names: ['Kanade Gujou (CV: Minako Kotobuki)', '郡上かなで (CV: 寿美菜子)'] }],
        links: [],
      },
      {
        id: 26900,
        anime_id: 7610,
        score: 56,
        titles: ['Kanjou Glass', '感情グラス'],
        song_key: 'ED ep 4',
        song_type: 'Ending',
        artists: [{ names: ['Akane Yusa (CV: Yurina Amami)', '遊佐あかね (CV: 天海由梨奈)'] }],
        links: [],
      },
      {
        id: 27056,
        anime_id: 7610,
        score: 55,
        titles: ['Akaneiro no Yuuhi', '茜色の夕日'],
        song_key: 'ED ep 10',
        song_type: 'Ending',
        artists: [{ names: ['Fujifabric', 'フジファブリック'] }],
        links: [],
      },
    ];

    const rows = mergeThemeSongs(mal, hits).filter((row) => row.type === 'Ending');
    expect(rows.map((row) => row.songKey)).toEqual([
      'ED ep 1 & 12',
      'ED ep 2 & 7',
      'ED ep 3 & 9',
      'ED ep 4',
      'ED ep 5 & 11',
      'ED ep 6 & 8',
      'ED ep 10',
    ]);
    expect(rows.map((row) => row.sortOrder)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('merges Tenrai malformed ED quotes with AniPlaylist', () => {
    const mal = parseMalThemes(
      ['"Eureka Evrika (ユーレカ・エヴリカ)" by Luna Goami (五阿弥ルナ)'],
      [`''Soarin\u2019'' by Ginger Root`],
    );
    const hits: AniplaylistHit[] = [
      {
        id: 1,
        anime_id: 62856,
        score: 50,
        titles: ['ユーレカ・エヴリカ'],
        song_key: 'OP',
        song_type: 'Opening',
        artists: [{ names: ['五阿弥ルナ'] }],
        links: [],
      },
      {
        id: 2,
        anime_id: 62856,
        score: 49,
        titles: ["Soarin'"],
        song_key: 'ED',
        song_type: 'Ending',
        artists: [{ names: ['Ginger Root'] }],
        links: [
          {
            platform: 'spotify',
            main: true,
            link: 'https://open.spotify.com/track/soarinTrackId12',
          },
        ],
        other_link_ids: ['soarinTrackId12'],
      },
    ];

    const rows = mergeThemeSongs(mal, hits);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.type === 'Ending')).toHaveLength(1);
    expect(rows.find((r) => r.type === 'Ending')?.hasResolvableTrackId).toBe(true);
  });

  it('merges a MAL title whose alias mixes half- and full-width brackets (Working!! Golden Day)', () => {
    const mal = parseMalThemes(
      ['"SOMEONE ELSE" by Popura Taneshima (Kana Asumi), Mahiru Inami (Saki Fujita), Yachiyo Todoroki (Eri Kitamura)'],
      ['2: "Golden Day (ゴールデン・デイ）" by Mahiru Inami (Saki Fujita) (eps 9)'],
    );
    const hits: AniplaylistHit[] = [
      {
        id: 1,
        anime_id: 6956,
        score: 60,
        titles: ['ゴールデン・デイ', 'Golden Day'],
        song_key: 'ED ep 9',
        song_type: 'Ending',
        artists: [{ names: ['伊波まひる (CV: 藤田咲)', 'Mahiru Inami (CV: Saki Fujita)'] }],
        links: [],
      },
    ];

    const endings = mergeThemeSongs(mal, hits).filter((row) => row.type === 'Ending');
    expect(endings).toHaveLength(1);
    expect(endings[0]?.malTitle).toBe('Golden Day (ゴールデン・デイ）');
    expect(endings[0]?.songKey).toBe('ED ep 9');
  });

  it('merges Re:Zero Stay Alive after MAL theme dedupe (production path)', () => {
    const dedupedEndings = dedupeThemeStrings([
      '"Ender Ember" by TK from Ling tosite Sigure',
      '"Stay Alive ~Regain~" by Emilia (CV: Rie Takahashi) (ep 11)',
      '"Stay Alive 〜Regain〜" by エミリア (CV: 高橋李依) (ep 11)',
      '"Stay Alive ~Regain~" by エミリア (CV: 高橋李依) (ep 11)',
    ]);
    expect(dedupedEndings).toHaveLength(2);

    const mal = parseMalThemes(['"Recollect" by Konomi Suzuki'], dedupedEndings);
    const hits: AniplaylistHit[] = [
      {
        id: 1,
        anime_id: 7704,
        score: 70,
        titles: ['Recollect'],
        song_key: 'OP',
        song_type: 'Opening',
        artists: [{ names: ['鈴木このみ'] }],
        links: [
          {
            platform: 'spotify',
            main: true,
            link: 'https://open.spotify.com/track/recollectTrack',
          },
        ],
        other_link_ids: ['recollectTrack'],
      },
      {
        id: 2,
        anime_id: 7704,
        score: 65,
        titles: ['Ender Ember'],
        song_key: 'ED',
        song_type: 'Ending',
        artists: [{ names: ['TK from 凛として時雨'] }],
        links: [],
      },
      {
        id: 3,
        anime_id: 7704,
        score: 60,
        titles: ['Stay Alive ~Regain~'],
        song_key: 'ED ep 11',
        song_type: 'Ending',
        artists: [{ names: ['エミリア (CV: 高橋李依)'] }],
        links: [
          {
            platform: 'spotify',
            main: true,
            link: 'https://open.spotify.com/track/stayAliveTrack',
          },
        ],
        other_link_ids: ['stayAliveTrack'],
      },
    ];

    const rows = mergeThemeSongs(mal, hits);
    const endingRows = rows.filter((row) => row.type === 'Ending');
    expect(endingRows).toHaveLength(2);
    expect(endingRows.map((row) => row.displayTitle)).toEqual([
      'Ender Ember',
      'Stay Alive ~Regain~',
    ]);
    expect(endingRows.find((row) => row.displayTitle.includes('Stay Alive'))?.hasResolvableTrackId).toBe(
      true,
    );
  });
});

describe('compareThemeSongRowsWithinType', () => {
  function endingRow(
    partial: Partial<MediaThemeSongRow> & Pick<MediaThemeSongRow, 'displayTitle'>,
  ): MediaThemeSongRow {
    return {
      type: 'Ending',
      sortOrder: 0,
      displayArtist: null,
      spotifyUrl: null,
      spotifyTrackIds: [],
      spotifyIsrc: null,
      hasResolvableTrackId: false,
      ...partial,
    };
  }

  it('sorts by appearance index then earliest episode number', () => {
    const rows = [
      endingRow({ displayTitle: '感情グラス', songKey: 'ED (ep 6 & 8)' }),
      endingRow({ displayTitle: '感情グラス', songKey: 'ED (ep 1 & 12)' }),
      endingRow({ displayTitle: '感情グラス', songKey: 'ED (ep 4)' }),
      endingRow({ displayTitle: '茜色の夕日', songKey: 'ED (ep 10)' }),
      endingRow({ displayTitle: '感情グラス', songKey: 'ED (ep 3 & 9)' }),
    ].sort(compareThemeSongRowsWithinType);

    expect(rows.map((row) => themeSongMinEpisode(row))).toEqual([1, 3, 4, 6, 10]);
  });

  it('sorts OP before OP2', () => {
    const rows = [
      {
        type: 'Opening' as const,
        sortOrder: 1,
        displayTitle: 'OP2',
        displayArtist: null,
        spotifyUrl: null,
        spotifyTrackIds: [],
        spotifyIsrc: null,
        hasResolvableTrackId: false,
      },
      {
        type: 'Opening' as const,
        sortOrder: 0,
        displayTitle: 'OP',
        displayArtist: null,
        spotifyUrl: null,
        spotifyTrackIds: [],
        spotifyIsrc: null,
        hasResolvableTrackId: false,
      },
    ].sort(compareThemeSongRowsWithinType);

    expect(rows.map((row) => row.displayTitle)).toEqual(['OP', 'OP2']);
  });
});

describe('applyAniplaylistRecordingAliases', () => {
  it('adds confirmed aliases to a reused recording without changing its theme role', () => {
    const kanEnding: MediaThemeSongRow = {
      type: 'Ending',
      sortOrder: 3,
      displayTitle: 'Yukitoki (ユキトキ)',
      displayArtist: 'Nagi Yanagi',
      malTitle: 'Yukitoki (ユキトキ)',
      malArtist: 'Nagi Yanagi',
      malEpisodes: 'eps 12',
      spotifyUrl: null,
      spotifyTrackIds: [],
      spotifyIsrc: null,
      hasResolvableTrackId: false,
    };
    const baseOpening: AniplaylistHit = {
      id: 2437,
      anime_id: 1194,
      score: 60,
      song_key: 'OP',
      song_type: 'Opening',
      titles: ['Yuki Toki', 'ユキトキ'],
      artists: [
        {
          names: ['yanaginagi', 'Nagi Yanagi', 'Yanagi Nagi', 'やなぎなぎ'],
        },
      ],
      links: [],
    };

    const [enriched] = applyAniplaylistRecordingAliases(
      [kanEnding],
      [baseOpening],
    );

    expect(enriched?.type).toBe('Ending');
    expect(enriched?.aniTitles).toEqual(['Yuki Toki', 'ユキトキ']);
    expect(enriched?.aniArtists).toEqual([
      'yanaginagi',
      'Nagi Yanagi',
      'Yanagi Nagi',
      'やなぎなぎ',
    ]);
  });
});

describe('borrowSharedSpotifyMetadata', () => {
  it('borrows AniPlaylist aliases for the same recording under another theme role', () => {
    const donor: MediaThemeSongRow = {
      type: 'Insert',
      sortOrder: 4,
      displayTitle: `You've Got Friends ~Anata ni wa Tomodachi ga Iru~`,
      displayArtist: 'Tao Tsuchiya',
      aniTitles: [
        `You've Got Friends ~Anata ni wa Tomodachi ga Iru~`,
        `You've Got Friends ~あなたには友達がいる~`,
      ],
      aniArtists: ['Tao Tsuchiya', '土屋太鳳'],
      aniplaylistUrl: 'https://aniplaylist.com/song/youve-got-friends',
      spotifyUrl: 'https://open.spotify.com/track/4uU8sWDoApg5yFEdwrrxUd',
      spotifyAvailableMarkets: ['JP'],
      spotifyTrackIds: ['4uU8sWDoApg5yFEdwrrxUd'],
      spotifyIsrc: null,
      hasResolvableTrackId: true,
    };
    const recipient: MediaThemeSongRow = {
      type: 'Ending',
      sortOrder: 0,
      displayTitle: `You've Got Friends (あなたには友達がい)`,
      displayArtist: 'Tao Tsuchiya',
      malTitle: `You've Got Friends (あなたには友達がい)`,
      malArtist: 'Tao Tsuchiya',
      spotifyUrl: null,
      spotifyTrackIds: [],
      spotifyIsrc: null,
      hasResolvableTrackId: false,
    };

    const rows = borrowSharedSpotifyMetadata([donor, recipient]);

    expect(rows[1]).toMatchObject({
      aniTitles: donor.aniTitles,
      aniArtists: donor.aniArtists,
      aniplaylistUrl: donor.aniplaylistUrl,
      spotifyTrackIds: donor.spotifyTrackIds,
    });

    const cachedRecipient: MediaThemeSongRow = {
      ...recipient,
      spotifyUrl: donor.spotifyUrl,
      spotifyAvailableMarkets: donor.spotifyAvailableMarkets,
      spotifyTrackIds: [...donor.spotifyTrackIds],
      hasResolvableTrackId: true,
    };
    const cachedRows = borrowSharedSpotifyMetadata([donor, cachedRecipient]);
    expect(cachedRows[1]).toMatchObject({
      aniTitles: donor.aniTitles,
      aniArtists: donor.aniArtists,
      aniplaylistUrl: donor.aniplaylistUrl,
      spotifyTrackIds: donor.spotifyTrackIds,
    });
  });

  it('does not borrow across different songs', () => {
    const donor: MediaThemeSongRow = {
      type: 'Opening',
      sortOrder: 0,
      displayTitle: 'Song A',
      displayArtist: 'Artist A',
      spotifyUrl: 'https://open.spotify.com/track/a',
      spotifyTrackIds: ['track-a'],
      spotifyIsrc: null,
      hasResolvableTrackId: true,
    };
    const recipient: MediaThemeSongRow = {
      type: 'Ending',
      sortOrder: 0,
      displayTitle: 'Song B',
      displayArtist: 'Artist B',
      spotifyUrl: null,
      spotifyTrackIds: [],
      spotifyIsrc: null,
      hasResolvableTrackId: false,
    };

    const rows = borrowSharedSpotifyMetadata([donor, recipient]);
    expect(rows[1]?.spotifyTrackIds).toEqual([]);
  });

  it('does not borrow when titles match but artists differ', () => {
    const donor: MediaThemeSongRow = {
      type: 'Opening',
      sortOrder: 0,
      displayTitle: 'Go',
      displayArtist: 'Artist A',
      malTitle: 'Go',
      malArtist: 'Artist A',
      spotifyUrl: 'https://open.spotify.com/track/go-a',
      spotifyTrackIds: ['track-go-a'],
      spotifyIsrc: null,
      hasResolvableTrackId: true,
    };
    const recipient: MediaThemeSongRow = {
      type: 'Ending',
      sortOrder: 0,
      displayTitle: 'Go',
      displayArtist: 'Artist B',
      malTitle: 'Go',
      malArtist: 'Artist B',
      spotifyUrl: null,
      spotifyTrackIds: [],
      spotifyIsrc: null,
      hasResolvableTrackId: false,
    };

    const rows = borrowSharedSpotifyMetadata([donor, recipient]);
    expect(rows[1]?.spotifyTrackIds).toEqual([]);
  });
});

describe('mergeThemeSongs Houkiboshi (Futsutsuka na Akujo)', () => {
  it('collects Japan and global Spotify ids and prefers Japan display url', () => {
    const mal = parseMalThemes(
      ['"Sunny" by milet'],
      ['"ホウキボシ" by ロクデナシ'],
    );
    const hits: AniplaylistHit[] = [
      {
        id: 1,
        anime_id: 61240,
        score: 70,
        titles: ['Sunny'],
        song_key: 'OP',
        song_type: 'Opening',
        artists: [{ names: ['milet'] }],
        links: [
          {
            platform: 'spotify',
            main: true,
            link: 'https://open.spotify.com/track/6nmRFTaSwwoZ2e2Q45Pa9l',
          },
        ],
        other_link_ids: ['6nmRFTaSwwoZ2e2Q45Pa9l'],
      },
      {
        id: 2,
        anime_id: 61240,
        score: 70,
        titles: ['ホウキボシ'],
        song_key: 'ED',
        song_type: 'Ending',
        artists: [{ names: ['ロクデナシ'] }],
        links: [
          {
            platform: 'spotify',
            main: true,
            link: 'https://open.spotify.com/track/1ZD4E53dzpTyjkcrYZcdQB',
          },
          {
            platform: 'spotify',
            detail: 'Japan link',
            link: 'https://open.spotify.com/track/6gYV0M8HLVwW6tKQfzv7Jk',
          },
        ],
        other_link_ids: ['1ZD4E53dzpTyjkcrYZcdQB', '6gYV0M8HLVwW6tKQfzv7Jk'],
      },
    ];

    const rows = mergeThemeSongs(mal, hits);
    const ed = rows.find((row) => row.type === 'Ending');
    expect(ed?.spotifyTrackIds).toEqual(
      expect.arrayContaining(['1ZD4E53dzpTyjkcrYZcdQB', '6gYV0M8HLVwW6tKQfzv7Jk']),
    );
    expect(ed?.spotifyUrl).toContain('6gYV0M8HLVwW6tKQfzv7Jk');
    expect(ed?.hasResolvableTrackId).toBe(true);
  });
});
