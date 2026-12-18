import type { ThemeSongType } from './types';

export const ANISONGDB_SEARCH_ENDPOINT = 'https://anisongdb.com/api/search_request';
export const ANISONGDB_LOCAL_PROXY_PATH = '/api/anisongdb/search';

/** Default AMQ dist server (matches anisongdb.com default). */
export const ANISONGDB_DIST_BASE_URL = 'https://naedist.animemusicquiz.com/';

const ENV = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env) ?? {};

export type AnisongdbLinkedIds = {
  myanimelist?: number | null;
  anidb?: number | null;
  anilist?: number | null;
  kitsu?: number | null;
};

export type AnisongdbSearchHit = {
  annId: number;
  annSongId: number;
  amqSongId?: number;
  animeENName: string;
  animeJPName: string;
  animeAltName?: string[];
  songType: string;
  songName: string;
  songAltName?: string[];
  isDub?: boolean;
  isRebroadcast?: boolean;
  songArtist: string;
  artists?: Array<{ type: string; names: string[] }>;
  HQ: string | null;
  MQ: string | null;
  audio: string | null;
  linked_ids: AnisongdbLinkedIds;
};

export type AnisongdbPlayableSource = {
  videoUrl: string | null;
  audioUrl: string | null;
  annSongId: number;
};

/** English song title only — artist, anime, and song type are matched locally. */
export type AnisongdbSearchContext = {
  songTitle: string;
  themeType: ThemeSongType;
};

export function resolveAnisongdbSearchUrl(): string {
  const configured = ENV.VITE_ANISONGDB_PROXY_URL?.trim();
  if (configured) {
    return configured;
  }
  if (ENV.DEV) {
    return ANISONGDB_LOCAL_PROXY_PATH;
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return ANISONGDB_LOCAL_PROXY_PATH;
    }
  }
  return ANISONGDB_SEARCH_ENDPOINT;
}

/**
 * AnisongDB song names are stored in English/Roman letters — search by title only.
 * Narrow results locally: anime → artist → OP/ED/IN slot.
 */
export function buildAnisongdbSearchBody(songTitle: string): Record<string, unknown> {
  const title = songTitle.trim();
  const body: Record<string, unknown> = {
    ignore_duplicate: false,
  };
  if (title) {
    body.song_name_search_filter = { search: title, partial_match: true };
  }
  return body;
}

export function buildAnisongdbMediaUrl(
  filename: string | null | undefined,
  baseUrl = ANISONGDB_DIST_BASE_URL,
): string | null {
  const trimmed = filename?.trim();
  if (!trimmed) {
    return null;
  }
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${base}${trimmed}`;
}

export function pickPlayableSource(hit: AnisongdbSearchHit): AnisongdbPlayableSource {
  return {
    annSongId: hit.annSongId,
    videoUrl: buildAnisongdbMediaUrl(hit.HQ ?? hit.MQ),
    audioUrl: buildAnisongdbMediaUrl(hit.audio),
  };
}

export function hitHasPlayableMedia(hit: AnisongdbSearchHit): boolean {
  const source = pickPlayableSource(hit);
  return source.videoUrl !== null || source.audioUrl !== null;
}

function buildAnisongdbRequestHeaders(): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Client-Id': 'AnisongDB',
  };
}

/** Anime-name search: still allowed while song/artist search is disabled for AMQ Ranked. */
export function buildAnisongdbAnimeSearchBody(animeTitle: string): Record<string, unknown> {
  return {
    anime_search_filter: { search: animeTitle.trim(), partial_match: true },
    and_logic: false,
    ignore_duplicate: false,
  };
}

/** Song/artist text search returned 503 because AMQ Ranked is running. */
export class AnisongdbRankedError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = 'AnisongdbRankedError';
  }
}

// Mirrors anisongdb.com's client-side schedule (no API exposes it): daily 20:30–21:23 local in each region.
const RANKED_REGIONS: readonly { region: string; timeZone: string }[] = [
  { region: 'Central', timeZone: 'Europe/Copenhagen' },
  { region: 'Western', timeZone: 'America/Chicago' },
  { region: 'Eastern', timeZone: 'Asia/Tokyo' },
];
const RANKED_START_SECONDS = 1230 * 60;
const RANKED_END_SECONDS = 1283 * 60;

export type AnisongdbRankedStatus =
  | { active: true; region: string; remainingSeconds: number }
  | { active: false };

function localSecondsOfDay(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);
  const part = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part('hour') * 3600 + part('minute') * 60 + part('second');
}

export function anisongdbRankedStatus(now = new Date()): AnisongdbRankedStatus {
  for (const { region, timeZone } of RANKED_REGIONS) {
    const seconds = localSecondsOfDay(now, timeZone);
    if (seconds >= RANKED_START_SECONDS && seconds < RANKED_END_SECONDS) {
      return { active: true, region, remainingSeconds: RANKED_END_SECONDS - seconds };
    }
  }
  return { active: false };
}

async function postAnisongdbSearch(body: Record<string, unknown>): Promise<AnisongdbSearchHit[]> {
  const res = await fetch(resolveAnisongdbSearchUrl(), {
    method: 'POST',
    headers: buildAnisongdbRequestHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res
      .json()
      .then((json: unknown) => (json as { detail?: unknown } | null)?.detail)
      .catch(() => undefined);
    if (res.status === 503 && typeof detail === 'string' && /ranked/i.test(detail)) {
      throw new AnisongdbRankedError(detail);
    }
    throw new Error(`AnisongDB search failed (${res.status})`);
  }
  const data = (await res.json()) as AnisongdbSearchHit[] | unknown;
  if (!Array.isArray(data)) {
    throw new Error('Invalid AniSongDB response');
  }
  return data as AnisongdbSearchHit[];
}

export function searchAnisongdb(songTitle: string): Promise<AnisongdbSearchHit[]> {
  return postAnisongdbSearch(buildAnisongdbSearchBody(songTitle));
}

export async function searchAnisongdbByAnime(
  animeTitle: string,
  mediaId?: number,
): Promise<AnisongdbSearchHit[]> {
  const hits = await postAnisongdbSearch(buildAnisongdbAnimeSearchBody(animeTitle));
  if (!mediaId || hits.some((hit) => hit.linked_ids?.anilist === mediaId)) return hits;
  // "K-ON! Movie" is indexed as "K-On!: The Movie" and "Eiga K-On!".
  const base = animeTitle.trim().replace(/:?\s+(?:the\s+)?movie$/i, '').trim();
  if (!base || base === animeTitle.trim()) return hits;
  const related = await postAnisongdbSearch(buildAnisongdbAnimeSearchBody(base));
  return related.filter((hit) => hit.linked_ids?.anilist === mediaId);
}
