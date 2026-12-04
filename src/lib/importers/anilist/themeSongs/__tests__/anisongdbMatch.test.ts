import { describe, expect, it } from 'vitest';
import type { AnisongdbSearchHit } from '../anisongdbApi';
import {
  parseAnisongdbSongType,
  pickBestAnisongdbHit,
  resolveAnisongdbPreviewFromAnimeHits,
  resolveAnisongdbPreviewFromHits,
} from '../anisongdbMatch';
import type { MediaThemeSongRow } from '../types';

const SAMPLE_HITS: AnisongdbSearchHit[] = [
  {
    annId: 37027,
    annSongId: 49725,
    animeENName: 'Grow Up Show',
    animeJPName: 'Grow Up Show: Himawari no Circus-dan',
    songType: 'Opening 1',
    songName: 'Yurari Yureru',
    songArtist: 'NOMELON NOLEMON',
    HQ: 'b9tbae.webm',
    MQ: null,
    audio: 'bbmoii.mp3',
    linked_ids: { anilist: 196017 },
  },
  {
    annId: 1736,
    annSongId: 3947,
    animeENName: 'Ghost Stories',
    animeJPName: 'Gakkou no Kaidan',
    songType: 'Opening 1',
    songName: 'Grow Up',
    songArtist: 'Hysteric Blue',
    HQ: null,
    MQ: 'mcrsbz.webm',
    audio: 'tc8ne4.mp3',
    linked_ids: { anilist: 1281 },
  },
  {
    annId: 20598,
    annSongId: 19095,
    animeENName: 'Uma Musume: Pretty Derby',
    animeJPName: 'Uma Musume: Pretty Derby',
    songType: 'Ending 1',
    songName: 'Grow Up Shine!',
    songArtist: 'Azumi Waki, Marika Kohno, Machico',
    HQ: '9egnoo.webm',
    MQ: null,
    audio: '94juo8.mp3',
    linked_ids: { anilist: 35249 },
  },
];

const FLASHBULB_HIT: AnisongdbSearchHit = {
  annId: 38789,
  annSongId: 49554,
  animeENName: 'Hana-Kimi',
  animeJPName: 'Hana-Kimi',
  animeAltName: ['Hanazakari no Kimi-tachi e'],
  songType: 'Opening 1',
  songName: 'FLASHBULB',
  songArtist: 'Omoinotake',
  HQ: 't02cpg.webm',
  MQ: null,
  audio: 'nx7o5a.mp3',
  linked_ids: { anilist: 209669 },
};

function row(overrides: Partial<MediaThemeSongRow> = {}): MediaThemeSongRow {
  return {
    type: 'Opening',
    sortOrder: 0,
    displayTitle: 'Grow Up',
    displayArtist: 'Hysteric Blue',
    spotifyUrl: null,
    spotifyTrackIds: [],
    spotifyIsrc: null,
    hasResolvableTrackId: false,
    ...overrides,
  };
}

describe('parseAnisongdbSongType', () => {
  it('parses opening and ending numbers', () => {
    expect(parseAnisongdbSongType('Opening 1')).toEqual({
      type: 'Opening',
      sortOrder: 0,
    });
    expect(parseAnisongdbSongType('Ending 2')).toEqual({
      type: 'Ending',
      sortOrder: 1,
    });
    expect(parseAnisongdbSongType('Insert Song')).toEqual({
      type: 'Insert',
      sortOrder: null,
    });
  });
});

describe('pickBestAnisongdbHit', () => {
  it('picks Ghost Stories Grow Up by artist among similar titles', () => {
    const hit = pickBestAnisongdbHit(SAMPLE_HITS, {
      mediaId: 1281,
      animeTitle: 'Ghost Stories',
      row: row(),
      songTitle: 'Grow Up',
      songArtist: 'Hysteric Blue',
    });
    expect(hit?.annSongId).toBe(3947);
  });

  it('picks FLASHBULB for Omoinotake OP without requiring anilist id', () => {
    const hit = pickBestAnisongdbHit([FLASHBULB_HIT], {
      mediaId: 999999,
      animeTitle: 'Hanazakari no Kimitachi e 2nd Season',
      row: row({
        displayTitle: 'FLASHBULB',
        displayArtist: 'Omoinotake',
      }),
      songTitle: 'FLASHBULB',
      songArtist: 'Omoinotake',
    });
    expect(hit?.annSongId).toBe(49554);
  });

  it('rejects wrong song type when title and artist collide', () => {
    const hit = pickBestAnisongdbHit(SAMPLE_HITS, {
      mediaId: 1281,
      animeTitle: 'Ghost Stories',
      row: row({ type: 'Opening', displayTitle: 'Grow Up Shine!', displayArtist: 'Azumi Waki' }),
      songTitle: 'Grow Up Shine!',
      songArtist: 'Azumi Waki',
    });
    expect(hit).toBeNull();
  });

  it.each([
    'Kana Asumi, Saki Fujita & Eri Kitamura',
    'Popura Taneshima (Kana Asumi), Mahiru Inami (Saki Fujita), Yachiyo Todoroki (Eri Kitamura)',
    'Popura Taneshima (CV: Kana Asumi), Mahiru Inami (CV: Saki Fujita) and Yachiyo Todoroki (CV: Eri Kitamura)',
    // MAL's actual credit: characters first, voice actors grouped in one trailing bracket.
    'Popura Taneshima, Mahiru Inami, and Yachiyo Todoroki (Kana Asumi, Saki Fujita and Eri Kitamura)',
  ])('matches a multi-performer credit written as %s', (songArtist) => {
    const working: AnisongdbSearchHit = {
      annId: 11017,
      annSongId: 10462,
      animeENName: 'Wagnaria!!',
      animeJPName: 'Working!!',
      songType: 'Opening 1',
      songName: 'SOMEONE ELSE',
      songArtist: 'Kana Asumi, Saki Fujita, Eri Kitamura',
      HQ: 'wgwi8d.webm',
      MQ: 'fphl3r.webm',
      audio: '1vomvz.mp3',
      linked_ids: { anilist: 6956 },
    };
    const hit = pickBestAnisongdbHit([working], {
      mediaId: 6956,
      animeTitle: 'Working!!',
      row: row({ type: 'Opening', displayTitle: 'SOMEONE ELSE', displayArtist: songArtist }),
      songTitle: 'SOMEONE ELSE',
      songArtist,
    });
    expect(hit?.annSongId).toBe(10462);
  });

  it('rejects a credit list missing one of the performers', () => {
    const hit = pickBestAnisongdbHit(
      [{ ...SAMPLE_HITS[0]!, songArtist: 'Kana Asumi, Saki Fujita, Eri Kitamura' }],
      {
        mediaId: 196017,
        animeTitle: 'Grow Up Show',
        row: row(),
        songTitle: 'Yurari Yureru',
        songArtist: 'Kana Asumi & Saki Fujita',
      },
    );
    expect(hit).toBeNull();
  });
});

describe('resolveAnisongdbPreviewFromHits', () => {
  it('uses MQ webm when HQ is missing', () => {
    const preview = resolveAnisongdbPreviewFromHits(SAMPLE_HITS, {
      mediaId: 1281,
      animeTitle: 'Ghost Stories',
      row: row(),
      songTitle: 'Grow Up',
      songArtist: 'Hysteric Blue',
    });
    expect(preview?.videoUrl).toContain('mcrsbz.webm');
    expect(preview?.audioUrl).toContain('tc8ne4.mp3');
  });
});

describe('resolveAnisongdbPreviewFromAnimeHits', () => {
  const kanataHit = (overrides: Partial<AnisongdbSearchHit>): AnisongdbSearchHit => ({
    annId: 38727,
    annSongId: 2,
    animeENName: 'From Far Away',
    animeJPName: 'Kanata kara',
    songType: 'Ending 1',
    songName: 'Hikari no Soba de',
    songArtist: 'Nanashi no Taro',
    HQ: 'gwbwh4.webm',
    MQ: null,
    audio: '8epi9r.mp3',
    linked_ids: { myanimelist: 63753, anilist: 209463 },
    ...overrides,
  });
  const HITS = [
    kanataHit({
      annSongId: 1,
      songType: 'Opening 1',
      songName: 'Touhikou',
      songArtist: 'Genin wa Jibun ni Aru.',
    }),
    kanataHit({}),
  ];
  const ending = row({
    type: 'Ending',
    displayTitle: 'Hikari no Gawa de',
    displayArtist: 'Nanashi no Taro',
  });
  const input = {
    mediaId: 209463,
    animeTitle: 'Kanata Kara',
    row: ending,
    songTitle: 'Hikari no Gawa de',
    songArtist: 'Nanashi no Taro',
  };

  it('matches a differently romanized title by anime, slot and artist', () => {
    expect(resolveAnisongdbPreviewFromHits(HITS, input)).toBeNull();
    expect(resolveAnisongdbPreviewFromAnimeHits(HITS, input)?.videoUrl).toContain('gwbwh4.webm');
  });

  it('requires a matching artist', () => {
    expect(
      resolveAnisongdbPreviewFromAnimeHits(HITS, { ...input, songArtist: 'Someone Else' }),
    ).toBeNull();
    expect(resolveAnisongdbPreviewFromAnimeHits(HITS, { ...input, songArtist: null })).toBeNull();
  });

  it('gives up when the slot holds more than one song', () => {
    const twoEndings = [
      ...HITS,
      kanataHit({ annSongId: 3, songName: 'Other Song', HQ: 'zzzzzz.webm' }),
    ];
    expect(resolveAnisongdbPreviewFromAnimeHits(twoEndings, input)).toBeNull();
  });

  it('never matches an insert song without its title', () => {
    const insert = kanataHit({ songType: 'Insert Song' });
    expect(
      resolveAnisongdbPreviewFromAnimeHits([insert], {
        ...input,
        row: { ...ending, type: 'Insert' },
      }),
    ).toBeNull();
  });
});
