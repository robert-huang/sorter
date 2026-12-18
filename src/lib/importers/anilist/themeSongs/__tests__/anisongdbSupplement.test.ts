import { describe, expect, it } from 'vitest';
import { anisongdbRows, supplementThemeSongs } from '../anisongdbSupplement';
import { themeSongRowKey } from '../themeSongRowKey';
import { borrowSharedSpotifyMetadata } from '../mergeThemeSongs';
import { dedupeThemeStrings } from '../tenraiApi';
import { resolveAnisongdbPreviewFromAnimeHits } from '../anisongdbMatch';
import type { MediaThemeSongRow, ThemeSongType } from '../types';

const htt = 'Ho-Kago Tea Time';
const club = 'Sakurakou K-ON Bu';
type Song = [number, ThemeSongType, string, string?];

function source(id: number, songs: Song[]) {
  return anisongdbRows(id, songs.map(([annSongId, songType, songName, songArtist = htt]) => ({
    annId: 1, annSongId, linked_ids: { anilist: id }, animeENName: '', animeJPName: '',
    songType, songName, songArtist, audio: `${annSongId}.mp3`, HQ: null, MQ: null,
    artists: [{ type: 'group', names: songArtist === htt ? [htt, 'Sakurakou K-On-bu'] : [songArtist] }],
  })));
}

function base(displayTitle: string, type: ThemeSongType = 'Insert', displayArtist = htt): MediaThemeSongRow {
  return {
    displayTitle, displayArtist, type, sortOrder: 0, songKey: type,
    spotifyTrackIds: [], spotifyUrl: null, spotifyIsrc: null, hasResolvableTrackId: false,
  };
}

describe('per-role AniSongDB supplementation', () => {
  it('does not collapse a collaboration into a band recording or share its Spotify metadata', () => {
    const collaboration = {
      ...base('Song', 'Opening', 'Band A & Singer B'),
      aniArtists: ['Band A', 'Singer B'], aniArtistGroups: [['Band A'], ['Singer B']],
      spotifyTrackIds: ['track'], spotifyIsrc: 'collaboration',
    };
    const songs = source(1, [[1, 'Opening', 'Song', 'Band A'], [2, 'Ending', 'Song', 'Band A']]);
    const rows = borrowSharedSpotifyMetadata(supplementThemeSongs([collaboration], songs));
    expect(rows).toHaveLength(3);
    for (const row of rows.filter((r) => r.anisongdb)) {
      expect(row.spotifyTrackIds).toEqual([]);
      expect(row.spotifyIsrc).toBeNull();
    }
  });

  it('keeps version labels during upstream deduplication and rejects unrelated slot previews', () => {
    const titles = ['Cagayake! GIRLS', 'Cagayake! GIRLS (5-nin Ver.)'];
    const themes = titles.map((title) => `"${title}" by ${htt}`);
    expect(dedupeThemeStrings(themes)).toEqual(themes);
    const [row] = source(5680, [[10075, 'Opening', titles[1]]]);
    const hit = {
      annId: 10562, linked_ids: { anilist: 5680 }, animeENName: 'K-On!', animeJPName: 'K-On!',
      songType: 'Opening 1', songArtist: htt, HQ: null, MQ: null, audio: 'preview.mp3',
    };
    const input = { row, mediaId: 5680, animeTitle: 'K-ON!', songTitle: titles[1], songArtist: htt };
    expect(resolveAnisongdbPreviewFromAnimeHits([
      { ...hit, songName: titles[0], annSongId: 10076 },
    ], input)).toBeNull();
    expect(resolveAnisongdbPreviewFromAnimeHits([
      { ...hit, songName: titles[1], annSongId: 10075 },
    ], input)?.annSongId).toBe(10075);
  });

  it('adds two K-ON! recordings from a shorter list without replacing the original', () => {
    const opening = {
      ...base('Cagayake! GIRLS', 'Opening', 'Sakurakou Keion-bu (Aki Toyosaki, Yoko Hikasa)'),
      aniArtists: [club], aniArtistGroups: [[club], ['Yui Hirasawa (CV: Aki Toyosaki)']],
      spotifyTrackIds: ['original'], spotifyIsrc: 'original', hasResolvableTrackId: true,
    };
    const rows = supplementThemeSongs([
      opening, base("Don't say 'lazy'", 'Ending', club), base('Fuwa Fuwa Time', 'Insert', club),
      base('Fude Pen ~Ballpen~'), base('Tsubasa o Kudasai'), base('Happy!? Sorry!!'), base('Maddy Candy'),
    ], source(5680, [
      [10075, 'Opening', 'Cagayake! GIRLS (5-nin Ver.)'], [10076, 'Opening', 'Cagayake! GIRLS'],
      [10077, 'Ending', 'Don\'t say "lazy"'], [17961, 'Insert', 'Fuwa Fuwa Time'],
      [10079, 'Insert', 'Fude Pen ~Ball Pen~'], [10082, 'Insert', 'Watashi no Koi wa Hotchkiss'],
    ]));
    expect(rows).toHaveLength(9);
    const existing = rows.find((r) => r.anisongdb?.annSongId === 10076)!;
    expect(existing).toMatchObject(opening);
    expect(themeSongRowKey(existing)).toBe(themeSongRowKey(opening));
    expect(rows.filter((r) => !r.songKey).map((r) => r.anisongdb?.annSongId)).toEqual([10075, 10082]);
  });

  it('adds the six missing K-ON!! recordings without duplicating the nine existing songs', () => {
    const songs: Song[] = [
      [10643, 'Opening', 'GO! GO! MANIAC'], [10644, 'Opening', 'Utauyo!!MIRACLE'],
      [10645, 'Ending', 'Listen!!'], [10646, 'Ending', 'NO, Thank You!'],
      [10650, 'Insert', 'Love', 'DEATH DEVIL'], [10652, 'Insert', 'Pure Pure Heart'],
      [10653, 'Insert', 'Gohan wa Okazu'], [10654, 'Insert', 'Tenshi ni Fureta yo!'], [10655, 'Insert', 'U&I'],
      [10647, 'Insert', 'Fude Pen ~Ball Pen~ (YuiAzu Ver.)', 'YuiAzu Pair'],
      [10648, 'Insert', 'Fuwa Fuwa Time'], [20198, 'Insert', 'Amefuri', 'Aki Toyosaki & Madoka Yonezawa'],
      [28104, 'Insert', 'Sakuragaoka Joshi Koutougakkou Kouka', 'Sakurakou 3-2, Sakurakou 2-1'],
      [42073, 'Insert', 'RULE', 'BCS'], [42074, 'Insert', 'Actress', 'D-hoppers'],
    ];
    const existing = songs.slice(0, 9).map(([, role, title, artist]) =>
      base(title.replace(', ', ',').replace('!!M', '!! M'), role, artist));
    const rows = supplementThemeSongs(existing, source(7791, songs));
    expect(rows).toHaveLength(15);
    expect(new Set(rows.map((r) => r.anisongdb?.preview?.annSongId))).toEqual(new Set(songs.map(([id]) => id)));
  });

  it('preserves Hikari and adds six K-ON! Movie recordings', () => {
    const rows = supplementThemeSongs([
      base('Ichiban Ippai (いちばんいっぱい)', 'Opening', 'HTT (Houkago Tea Time)'),
      base('Singing!', 'Ending'), base('Samidare 20 Love'), base('Unmei ♪ wa♪ Endless!'), base('Hikari'),
    ], source(9617, [
      [11109, 'Opening', 'Ichiban Ippai'], [11110, 'Ending', 'Singing!'],
      [11115, 'Insert', 'Samidare 20 Love'], [11118, 'Insert', 'Unmei♪wa♪Endless!'],
      [11111, 'Insert', 'Curry Nochi Rice'], [11112, 'Ending', 'Fuwa Fuwa Time'],
      [11113, 'Insert', 'Gohan wa Okazu'], [11116, 'Insert', 'Tenshi ni Fureta yo!'],
      [11117, 'Insert', 'U&I'], [49465, 'Insert', 'Train-D', 'Andrew Mackinlay'],
    ]));
    expect(rows).toHaveLength(11);
    expect(rows.filter((r) => !r.songKey).map((r) => r.anisongdb?.annSongId))
      .toEqual([11112, 11111, 11113, 11116, 11117, 49465]);
  });

  it('preserves both Respawn!! roles and MAL ED2 despite AniSongDB numbering it ED1', () => {
    const artist = 'Watame Tsunomaki';
    const group = 'Magic Vision Hirome-tai';
    const rows = supplementThemeSongs([
      base('Respawn!!', 'Opening', artist), { ...base('Respawn!!', 'Ending', artist), malEpisodes: '1' },
      { ...base('Deux Livres', 'Opening', 'Honoka Inoue'), sortOrder: 1 },
      { ...base('Tokimeki Un, Deux, Trois♪', 'Ending', group), sortOrder: 1 },
    ], source(206949, [
      [50149, 'Opening', 'Respawn!!', artist], [50187, 'Opening', 'Deux Livres', 'Honoka Inoue'],
      [50150, 'Ending', 'Tokimeki Un Deux Trois♪', group],
    ]));
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.anisongdb?.preview?.annSongId)).toEqual([50149, 50187, 50149, 50150]);
    expect(rows[3]).toMatchObject({ sortOrder: 1, anisongdb: { annSongId: 50150 } });
  });
});
