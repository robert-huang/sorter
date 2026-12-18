export type ThemeSongType = 'Opening' | 'Ending' | 'Insert';

export const THEME_SONG_TYPE_ORDER: readonly ThemeSongType[] = [
  'Opening',
  'Ending',
  'Insert',
];

export type AnisongdbRecording = {
  annSongId: number;
  titles: string[];
  artist: string | null;
  artistGroups: string[][];
  isGroup: boolean;
  preview: import('./anisongdbMatch').AnisongdbPreviewUrls | null;
};

export type MediaThemeSongRow = {
  anisongdb?: AnisongdbRecording;
  type: ThemeSongType;
  sortOrder: number;

  malRaw?: string;
  malTitle?: string;
  malArtist?: string;
  malEpisodes?: string;

  songKey?: string;
  aniTitles?: string[];
  aniArtists?: string[];
  /** One alias list per credited artist. Older caches only have flat matching aliases. */
  aniArtistGroups?: string[][];
  aniplaylistUrl?: string;

  displayTitle: string;
  displayArtist: string | null;
  spotifyUrl: string | null;
  /** Union of markets where any Spotify edition is playable, as reported by AniPlaylist. */
  spotifyAvailableMarkets?: string[];
  spotifyTrackIds: string[];
  spotifyIsrc: string | null;
  hasResolvableTrackId: boolean;
};

import type { ThemeSongSourcesHealth } from './themeSongSources';

export type MediaThemeSongsPayload = {
  version: 1;
  /** Legacy flag — kept in sync with `sources.aniplaylist.ok` when present. */
  aniplaylistAvailable: boolean;
  sources?: ThemeSongSourcesHealth;
  /** Row keys the user removed; filtered out on display and after re-fetch. */
  excludedRowKeys?: string[];
  rows: MediaThemeSongRow[];
};

export type MediaThemeSongsExpansion = {
  mediaId: number;
  malId: number | null;
  fetchedAt: number;
  payload: MediaThemeSongsPayload;
};
